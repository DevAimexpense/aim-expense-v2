// ===========================================
// Aim Expense — Tax Invoice Router (S25B)
// ใบกำกับภาษี CRUD + state machine + convert flows
//
// State: draft → issued → void
// Critical compliance: DocNumber computed AT ISSUE (sequential, no gaps).
// Once issued, fields locked — void (with reason) or TI-RESET: edit in place with a reason and save
// = re-issued with the same DocNumber at once, no draft step (Pim 2026-12-22, see update).
//
// Linkage: SourceBillingID OR SourceQuotationID (optional — direct sale OK)
// ===========================================

import { roundMoney } from "@/lib/money";
import { printedPreparerName } from "../lib/preparer-name";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, featureProcedure } from "../trpc";
import { getSheetsService, ensureTabsCached } from "../lib/sheets-context";
import {
  GoogleSheetsService,
  SHEET_TABS,
} from "../services/google-sheets.service";
import { computeNextDocNumber, withDocNumberLock } from "../lib/doc-number";
import { withLock, withLocks } from "../lib/lock";
import { invalidateTab } from "../lib/cache";
import { assertVatAllowed } from "../lib/org-vat";
import { isDocInScope } from "../lib/doc-scope";
import { todayBangkok } from "@/lib/utils/date";
import { resolveIssuerBranch } from "../lib/issuer-branch";
import { prisma } from "@/lib/prisma";
import { safeAuditLog } from "@/server/lib/audit";
import { replacementNote, withReplacementNote } from "../lib/ti-replacement";
import { filedVatPeriodWarning } from "../lib/vat-period";
import { assertPeriodOpen } from "../lib/period-lock";
import { activeNotesFor } from "./creditNote.router";
import { linkSourceBlockReason, linkableTaxInvoices, type LinkCandidate } from "../lib/receipt-output-vat";
import { createIssueRollback, isResetDraft, resetDraftDateBlockReason, tiResetBlockReason, tiResetContext, tiResetReasonFor } from "../lib/ti-reset";

// ===== Schemas =====

const TaxInvoiceLineInput = z.object({
  description: z.string().min(1, "กรุณากรอกรายละเอียด").max(500),
  expenseNature: z.enum(["goods", "service"]).default("service"),
  quantity: z.number().min(0.01, "จำนวนต้องมากกว่า 0"),
  unitPrice: z.number().min(0),
  discountPercent: z.number().min(0).max(100).default(0),
  notes: z.string().max(200).optional(),
});

const TaxInvoiceStatus = z.enum(["draft", "issued", "void"]);

const TaxInvoiceCreateInput = z.object({
  docDate: z.string().min(1),
  customerId: z.string().min(1),
  branchId: z.string().optional(), // issuing branch — omit = HQ
  sourceBillingId: z.string().optional(),
  sourceQuotationId: z.string().optional(),
  eventId: z.string().optional(),
  projectName: z.string().max(200).optional(),
  vatIncluded: z.boolean(),
  discountAmount: z.number().min(0).default(0),
  notes: z.string().max(1000).optional(),
  /** TI-WHT: ลูกค้าหัก ณ ที่จ่ายเรา (%) — ไม่ส่ง (update) = คงค่าเดิม */
  whtPercent: z.number().min(0).max(15).optional(),
  /** TI-PAY: ฟอร์มจะบันทึกรับชำระต่อทันที — ตรวจวันที่รับเงินก่อนออกเลข (ไม่ออกเลขแล้วค่อยพบว่ารับเงินไม่ได้) */
  paymentDate: z.string().optional(),
  lines: z.array(TaxInvoiceLineInput).min(1, "ต้องมีอย่างน้อย 1 รายการ"),
});

/**
 * TI-WHT: ยอดหัก ณ ที่จ่าย = ฐานภาษี × % (สูตรเดียวกับใบวางบิล)
 * ไม่หัก = เว้นว่าง (ไม่ใช่ "0") — ลายนิ้วมือ PDF ข้ามค่าว่าง ใบเก่าที่รีเซ็ตโดยไม่เปลี่ยนเนื้อหาจึงไม่เกิดไฟล์เวอร์ชันใหม่ (TI-WHT-03)
 */
function whtFields(subtotal: number, whtPercent: number): { WHTPercent: number | ""; WHTAmount: number | "" } {
  const pct = Math.max(0, whtPercent || 0);
  if (pct === 0) return { WHTPercent: "", WHTAmount: "" };
  return { WHTPercent: pct, WHTAmount: roundMoney((subtotal * pct) / 100) };
}

// ===== Helpers =====

/** วันที่รับชำระ: ไม่ใช่อนาคต และไม่อยู่ในงวดที่ปิดแล้ว (CTRL-01 · PRE-01) · previous = วันรับเงินเดิมตอนแก้ไข */
async function assertPaymentDateOk(orgId: string, paidDate: string | undefined, previous?: string) {
  if (!paidDate) return;
  if (paidDate > todayBangkok()) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "วันที่รับชำระต้องไม่เป็นวันในอนาคต" });
  }
  await assertPeriodOpen(orgId, [previous, paidDate], "บันทึกการรับชำระ");
}

function round2(n: number): number {
  return roundMoney(n); // RPT-09
}

/**
 * Compute totals — same shape as Billing but no WHT (TI is the tax document; WHT lives on Billing/payment)
 */
export function computeTaxInvoiceTotals(
  lines: { quantity: number; unitPrice: number; discountPercent: number }[],
  vatIncluded: boolean,
  discountAmount: number,
): {
  lineTotals: number[];
  subtotal: number;
  vatAmount: number;
  grandTotal: number;
} {
  const lineTotals = lines.map((l) =>
    round2(l.quantity * l.unitPrice * (1 - l.discountPercent / 100)),
  );
  const sumLines = lineTotals.reduce((a, b) => a + b, 0);

  let subtotal: number;
  let vatAmount: number;
  let grandTotal: number;

  if (vatIncluded) {
    grandTotal = round2(sumLines - discountAmount);
    vatAmount = round2((grandTotal * 7) / 107);
    subtotal = round2(grandTotal - vatAmount);
  } else {
    subtotal = round2(sumLines - discountAmount);
    vatAmount = round2(subtotal * 0.07);
    grandTotal = round2(subtotal + vatAmount);
  }

  return { lineTotals, subtotal, vatAmount, grandTotal };
}

/**
 * Branch label per Revenue Department convention.
 * "00000" = HQ; "00001"+ = branches (5-digit zero-padded).
 */
function branchLabelOf(branchType: string, branchNumber: string): string {
  if (branchType === "HQ") return "00000";
  if (branchType === "Branch" && branchNumber) {
    return branchNumber.padStart(5, "0");
  }
  return "";
}

/**
 * Validate doc-date: warn if backdated >7 days, block future dates entirely.
 * Per S25B carry-forward: ±7d soft, future hard-block.
 */
function validateDocDate(docDate: string): { warn?: string } {
  // "วันนี้" ตามเวลาไทย — ISO/UTC ทำให้ 00:00–07:00 ไทยออกใบวันนี้ไม่ได้ ("วันที่ในอนาคต") DOC-05
  const today = todayBangkok();
  if (docDate > today) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "ไม่สามารถออกใบกำกับภาษีล่วงหน้าได้ (วันที่ในอนาคต)",
    });
  }
  const docTime = new Date(docDate).getTime();
  const todayTime = new Date(today).getTime();
  const diffDays = Math.floor((todayTime - docTime) / (1000 * 60 * 60 * 24));
  if (diffDays > 7) {
    return {
      warn: `วันที่เอกสาร backdate ${diffDays} วัน — โปรดตรวจสอบความถูกต้อง`,
    };
  }
  return {};
}

// ===== Output shape =====

function shapeHeader(r: Record<string, string>) {
  return {
    taxInvoiceId: r.TaxInvoiceID,
    docNumber: r.DocNumber || "",
    docDate: r.DocDate,
    customerId: r.CustomerID,
    customerNameSnapshot: r.CustomerNameSnapshot,
    customerTaxIdSnapshot: r.CustomerTaxIdSnapshot,
    customerBranchSnapshot: r.CustomerBranchSnapshot || "",
    customerAddressSnapshot: r.CustomerAddressSnapshot,
    sourceBillingId: r.SourceBillingID || "",
    sourceQuotationId: r.SourceQuotationID || "",
    eventId: r.EventID || "",
    projectName: r.ProjectName || "",
    status: (r.Status || "draft") as "draft" | "issued" | "void",
    subtotal: parseFloat(r.Subtotal) || 0,
    discountAmount: parseFloat(r.DiscountAmount) || 0,
    vatAmount: parseFloat(r.VATAmount) || 0,
    vatIncluded: r.VATIncluded === "TRUE" || r.VATIncluded === "true",
    grandTotal: parseFloat(r.GrandTotal) || 0,
    whtPercent: parseFloat(r.WHTPercent) || 0,
    whtAmount: parseFloat(r.WHTAmount) || 0,
    notes: r.Notes || "",
    preparedBy: r.PreparedBy || "",
    preparedByUserId: r.PreparedByUserId || "",
    issuedAt: r.IssuedAt || "",
    voidedAt: r.VoidedAt || "",
    voidReason: r.VoidReason || "",
    creditNoteId: r.CreditNoteID || "",
    createdAt: r.CreatedAt || "",
    updatedAt: r.UpdatedAt || "",
    pdfUrl: r.PdfUrl || "",
    pdfFor: r.PdfFor || "",
    // Payment tracking (Phase 2)
    paidAmount: parseFloat(r.PaidAmount) || 0,
    paidDate: r.PaidDate || "",
    paymentMethod: (r.PaymentMethod || "") as "" | "cash" | "transfer" | "cheque",
    paymentWHTPercent: parseFloat(r.PaymentWHTPercent) || 0,
    paymentWHTAmount: parseFloat(r.PaymentWHTAmount) || 0,
    paymentAdjustmentAmount: parseFloat(r.PaymentAdjustmentAmount) || 0,
    paymentAdjustmentNote: r.PaymentAdjustmentNote || "",
    paymentEvidenceUrl: r.PaymentEvidenceUrl || "",
    whtCertUrl: r.WHTCertUrl || "",
    paymentRecordedAt: r.PaymentRecordedAt || "",
    isPaid: (parseFloat(r.PaidAmount) || 0) > 0,
  };
}

function shapeLine(r: Record<string, string>) {
  return {
    lineId: r.LineID,
    taxInvoiceId: r.TaxInvoiceID,
    lineNumber: parseInt(r.LineNumber, 10) || 0,
    description: r.Description || "",
    expenseNature: (r.ExpenseNature || "service") as "goods" | "service",
    quantity: parseFloat(r.Quantity) || 0,
    unitPrice: parseFloat(r.UnitPrice) || 0,
    discountPercent: parseFloat(r.DiscountPercent) || 0,
    lineTotal: parseFloat(r.LineTotal) || 0,
    notes: r.Notes || "",
  };
}

// ===== Router =====

/** ctx ที่การออกเลขใช้ (ส่วนหนึ่งของ org context ของ tRPC) */
type IssueCtx = {
  org: { orgId: string; googleSpreadsheetId?: string | null };
  session: { userId: string };
};

/**
 * ออกเลขใบกำกับภาษีที่เป็นร่าง — ใช้ร่วมกันโดย `issue` และ `create`/`update` แบบบันทึกเอกสาร (ออกเลขทันที)
 * กติกา RD: ต้องมีเลขผู้เสียภาษี + สาขา · เลขเรียงต่อเนื่อง (นับ issued+void) ภายใน lock ต่อเดือน
 */
async function issueDraftTaxInvoice(
  ctx: IssueCtx,
  sheets: Awaited<ReturnType<typeof getSheetsService>>,
  taxInvoiceId: string,
): Promise<{ docNumber: string; warning: string | undefined }> {
  const existing = await sheets.getTaxInvoiceById(taxInvoiceId);
  if (!existing) {
    throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบใบกำกับภาษี" });
  }
  if (existing.Status !== "draft") {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `ออกเลขไม่ได้ — สถานะปัจจุบัน: ${existing.Status}`,
    });
  }
  // RD compliance — must have TaxID + Branch snapshot
  if (!existing.CustomerTaxIdSnapshot) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "ลูกค้าไม่มีเลขประจำตัวผู้เสียภาษี — กรุณาเพิ่มก่อนออกใบกำกับภาษี",
    });
  }
  if (!existing.CustomerBranchSnapshot) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "ลูกค้าไม่มีข้อมูลสาขา (สำนักงานใหญ่/สาขาเลขที่) — กรุณาเพิ่มก่อนออกใบกำกับภาษี",
    });
  }

  await assertVatAllowed(ctx.org.orgId, true, "ใบกำกับภาษี"); // DOC-06

  const docDate = existing.DocDate || todayBangkok();
  await assertPeriodOpen(ctx.org.orgId, docDate, "ออกเลขใบกำกับภาษี"); // CTRL-01
  // Sequential numbering — นับ issued **และ void** (เลขที่ยกเลิกต้องคงอยู่ในลำดับตามกฎสรรพากร
  // ห้ามนำกลับมาใช้ซ้ำ — DOC-01) · ข้าม draft (ยังไม่มีเลข)
  // อ่าน max สด + เขียน ภายใน lock ต่อ org/ประเภท/เดือน กันเลขชนเมื่อออกพร้อมกัน (DOC-03)
  // TI-RESET: ร่างที่รีเซ็ตมาใช้เลขเดิม (เลขยังเป็นของใบนี้) — ไม่ออกเลขใหม่
  const keptNumber = isResetDraft(existing) ? existing.DocNumber : "";
  if (keptNumber) {
    const dateBlock = resetDraftDateBlockReason(keptNumber, docDate);
    if (dateBlock) throw new TRPCError({ code: "PRECONDITION_FAILED", message: dateBlock });
  }
  const docNumber = await withDocNumberLock(ctx.org.orgId, "TI", docDate, async () => {
    // กดออกเลขซ้ำ/2 หน้าต่างพร้อมกัน → ใบที่ 2 ต้องไม่ได้เลขใหม่ทับเลขแรก — อ่านสถานะสดใน lock
    if (ctx.org.googleSpreadsheetId) await invalidateTab(ctx.org.googleSpreadsheetId, SHEET_TABS.TAX_INVOICES);
    const fresh = await sheets.getTaxInvoiceById(taxInvoiceId);
    if (!fresh || fresh.Status !== "draft") {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `ใบนี้ออกเลข ${fresh?.DocNumber || ""} ไปแล้ว — โหลดหน้าใหม่`,
      });
    }
    // นับทุกแถวที่มีเลข (issued / void / ร่างที่รีเซ็ตมา) — ร่างที่รีเซ็ตยังจองเลขไว้ ห้ามออกซ้ำ
    const no =
      keptNumber ||
      (await computeNextDocNumber(
        sheets,
        "TI",
        docDate,
        SHEET_TABS.TAX_INVOICES,
        undefined,
        "DocNumber",
        { spreadsheetId: ctx.org.googleSpreadsheetId },
      ));
    const now = new Date().toISOString();
    await sheets.updateById(
      SHEET_TABS.TAX_INVOICES,
      "TaxInvoiceID",
      taxInvoiceId,
      {
        DocNumber: no,
        Status: "issued",
        IssuedAt: now,
        UpdatedAt: now,
      },
    );
    return no;
  });

  await safeAuditLog({
    data: {
      orgId: ctx.org.orgId,
      userId: ctx.session.userId,
      action: "update",
      entityType: "tax_invoice",
      entityRef: taxInvoiceId,
      summary: keptNumber
        ? `ออกใบกำกับภาษี ${docNumber} อีกครั้งหลังรีเซ็ตแก้ไข (เลขเดิม)`
        : `ออกใบกำกับภาษี ${docNumber} (lock)`,
    },
  });

  // CTRL-13: ลงวันที่ในงวด ภ.พ.30 ที่เลยกำหนดยื่นแล้ว → เตือน (ไม่บล็อก)
  return { docNumber, warning: filedVatPeriodWarning(docDate, todayBangkok()) };
}

export const taxInvoiceRouter = router({
  list: featureProcedure("revenueModule")
    .input(
      z
        .object({
          status: TaxInvoiceStatus.optional(),
          customerId: z.string().optional(),
          from: z.string().optional(),
          to: z.string().optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      await ensureTabsCached(sheets, ctx.org.orgId);
      const all = await sheets.getTaxInvoices();
      // project_manager เห็นเฉพาะเอกสารของโปรเจกต์ในขอบเขตตัวเอง หรือที่ตัวเองสร้าง (CO-07/CO-07b)

      const filtered = all.filter((r) => {
        if (!isDocInScope(ctx.org, ctx.session.userId, r.EventID, r.PreparedByUserId)) return false;
        if (input?.status && r.Status !== input.status) return false;
        if (input?.customerId && r.CustomerID !== input.customerId) return false;
        if (input?.from && r.DocDate < input.from) return false;
        if (input?.to && r.DocDate > input.to) return false;
        return true;
      });

      filtered.sort((a, b) => {
        // Issued docs first (by doc number desc), then drafts (by createdAt desc)
        const aIssued = a.Status === "issued";
        const bIssued = b.Status === "issued";
        if (aIssued !== bIssued) return aIssued ? -1 : 1;
        const d = (b.DocDate || "").localeCompare(a.DocDate || "");
        if (d !== 0) return d;
        return (b.CreatedAt || "").localeCompare(a.CreatedAt || "");
      });

      // UX-02: เหตุผลที่รีเซ็ตไม่ได้ — ให้เมนูปิดปุ่มพร้อมบอกเหตุผล (server ตรวจซ้ำตอนกดอยู่แล้ว)
      // อ่านไม่ได้ → ไม่บอกล่วงหน้า (ปุ่มยังกดได้ server ปฏิเสธเอง)
      const hasIssued = filtered.some((r) => r.Status === "issued");
      const [notes, billings] = hasIssued
        ? await Promise.all([
            sheets.getAll(SHEET_TABS.CREDIT_NOTES).catch(() => [] as Record<string, string>[]),
            sheets.getAll(SHEET_TABS.BILLINGS).catch(() => [] as Record<string, string>[]),
          ])
        : [[], []];
      return filtered.map((r) => ({ ...shapeHeader(r), resetBlockReason: tiResetReasonFor(r, notes, billings) }));
    }),

  getById: featureProcedure("revenueModule")
    .input(z.object({ taxInvoiceId: z.string() }))
    .query(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      // batchGet — fetch header tab + lines tab in 1 HTTP call
      const batch = await sheets.getAllBatch([
        SHEET_TABS.TAX_INVOICES,
        SHEET_TABS.TAX_INVOICE_LINES,
      ]);
      const header = (batch[SHEET_TABS.TAX_INVOICES] || []).find(
        (r) => r.TaxInvoiceID === input.taxInvoiceId,
      );
      if (!header) return null;
      // project_manager: นอกขอบเขตและไม่ใช่ของตัวเอง = ไม่พบ (CO-07/CO-07b)
      if (!isDocInScope(ctx.org, ctx.session.userId, header.EventID, header.PreparedByUserId)) {
        throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบใบกำกับภาษี" });
      }
      const lines = (batch[SHEET_TABS.TAX_INVOICE_LINES] || [])
        .filter((r) => r.TaxInvoiceID === input.taxInvoiceId)
        .sort(
          (a, b) =>
            (parseInt(a.LineNumber, 10) || 0) -
            (parseInt(b.LineNumber, 10) || 0),
        );
      return {
        // NAME-05: ผู้จัดทำ = ชื่อบนเอกสารปัจจุบันของคนออก (ตรงกับที่พิมพ์บนเอกสาร)
        header: {
          ...shapeHeader(header),
          preparedBy: await printedPreparerName(header),
          // UX-02: เหตุผลที่รีเซ็ตไม่ได้ (กติกาเดียวกับ server)
          resetBlockReason:
            header.Status === "issued"
              ? tiResetReasonFor(
                  header,
                  await sheets.getAll(SHEET_TABS.CREDIT_NOTES).catch(() => [] as Record<string, string>[]),
                  header.SourceBillingID
                    ? [await sheets.getBillingById(header.SourceBillingID).catch(() => null)].filter(
                        (b): b is Record<string, string> => !!b,
                      )
                    : [],
                )
              : null,
        },
        lines: lines.map(shapeLine),
      };
    }),

  /**
   * ข้อมูลตั้งต้นของฟอร์มสร้างใบกำกับภาษีจากใบวางบิล/ใบเสนอราคา (แทน convertFrom* ที่สร้างร่างทันที)
   * ผู้ใช้ตรวจ/แก้ในฟอร์มแล้วกด "บันทึกเอกสาร" = ออกเลขทันที · มีใบกำกับของต้นทางนี้แล้ว → คืน existingTaxInvoiceId
   */
  prefill: featureProcedure("revenueModule", "manageTaxInvoices")
    .input(z.object({ billingId: z.string().optional(), quotationId: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      const srcId = input.billingId || input.quotationId;
      if (!srcId) throw new TRPCError({ code: "BAD_REQUEST", message: "ไม่ระบุเอกสารต้นทาง" });
      const sheets = await getSheetsService(ctx.org.orgId);
      const label = input.billingId ? "ใบวางบิล" : "ใบเสนอราคา";
      const tis = await sheets.getAll(SHEET_TABS.TAX_INVOICES);
      const same = tis.filter((t) => (input.billingId ? t.SourceBillingID === input.billingId : t.SourceQuotationID === input.quotationId));
      const existing = same.find((t) => t.Status !== "void");
      if (existing) return { existingTaxInvoiceId: existing.TaxInvoiceID as string, data: null };

      const src = input.billingId ? await sheets.getBillingById(input.billingId) : await sheets.getQuotationById(input.quotationId || "");
      if (!src) throw new TRPCError({ code: "NOT_FOUND", message: `ไม่พบ${label}` });
      if (src.Status === "void" || src.Status === "rejected") {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${label}ถูกยกเลิก/ปฏิเสธ — ออกใบกำกับภาษีไม่ได้` });
      }
      if (src.IsVAT === "FALSE") {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${label}นี้ออกแบบไม่มี VAT — ออกใบกำกับภาษีไม่ได้ (ใบกำกับภาษีต้องมี VAT 7% เสมอ)` });
      }
      const lines = input.billingId ? await sheets.getBillingLines(input.billingId) : await sheets.getQuotationLines(input.quotationId || "");
      if (lines.length === 0) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${label}ไม่มีรายการสินค้า/บริการ` });
      }
      return {
        existingTaxInvoiceId: null as string | null,
        data: {
          sourceDocNumber: (src.DocNumber || "") as string,
          customerId: (src.CustomerID || "") as string,
          projectName: (src.ProjectName || "") as string,
          eventId: (src.EventID || "") as string,
          vatIncluded: src.VATIncluded === "TRUE",
          discountAmount: parseFloat(src.DiscountAmount) || 0,
          // TI-WHT: ใบวางบิล = % ตามใบ · ใบเสนอราคา = ค่าเริ่มต้นของลูกค้า (DefaultWHTPercent)
          whtPercent: input.billingId
            ? parseFloat(src.WHTPercent) || 0
            : parseFloat((src.CustomerID ? await sheets.getCustomerById(src.CustomerID).catch(() => null) : null)?.DefaultWHTPercent || "") || 0,
          /** TI-PAY: รับเงินที่ใบวางบิลไปแล้ว → ฟอร์มไม่เปิดช่องรับชำระซ้ำ */
          sourcePaidAmount: input.billingId ? parseFloat(src.PaidAmount) || 0 : 0,
          // SALE-17: ใบออกแทนฉบับที่ยกเลิก → อ้างเลขฉบับเดิม (create เติมให้อีกชั้น — ไม่ใส่ซ้ำในฟอร์ม)
          notes: (src.Notes || "") as string,
          lines: lines.map((l) => ({
            description: (l.Description || "") as string,
            expenseNature: "service" as "goods" | "service",
            quantity: parseFloat(l.Quantity) || 0,
            unitPrice: parseFloat(l.UnitPrice) || 0,
            discountPercent: parseFloat(l.DiscountPercent) || 0,
            notes: (l.Notes || "") as string,
          })),
        },
      };
    }),

  create: featureProcedure("revenueModule", "manageTaxInvoices")
    .input(
      TaxInvoiceCreateInput.extend({
        /** บันทึกเอกสาร = ออกเลขทันที (ไม่มีร่าง — Pim 22/12/2569) */
        issue: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const run = async () => {
        validateDocDate(input.docDate);
        // ใบกำกับภาษีมี VAT เสมอ — org ไม่จด VAT ออกไม่ได้ (DOC-06)
        await assertVatAllowed(ctx.org.orgId, true, "ใบกำกับภาษี");

        const sheets = await getSheetsService(ctx.org.orgId);
        await ensureTabsCached(sheets, ctx.org.orgId);

        const customer = await sheets.getCustomerById(input.customerId);
        if (!customer) {
          throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบลูกค้า" });
        }
        // บันทึกเอกสาร = ออกเลขทันที (Pim 22/12/2569 — ไม่มีร่าง) · ตรวจเงื่อนไขออกเลขก่อนเขียนอะไรลงชีต
        if (input.issue) {
          if (!customer.TaxID) {
            throw new TRPCError({ code: "PRECONDITION_FAILED", message: "ลูกค้าไม่มีเลขประจำตัวผู้เสียภาษี — กรุณาเพิ่มที่หน้าลูกค้าก่อนออกใบกำกับภาษี" });
          }
          if (!branchLabelOf(customer.BranchType || "", customer.BranchNumber || "")) {
            throw new TRPCError({ code: "PRECONDITION_FAILED", message: "ลูกค้าไม่มีข้อมูลสาขา (สำนักงานใหญ่/สาขาเลขที่) — กรุณาเพิ่มที่หน้าลูกค้าก่อนออกใบกำกับภาษี" });
          }
          await assertPeriodOpen(ctx.org.orgId, input.docDate, "ออกเลขใบกำกับภาษี"); // CTRL-01
        }
        await assertPaymentDateOk(ctx.org.orgId, input.paymentDate); // TI-PAY: ก่อนเขียนชีต
        // SALE-05: เอกสารต้นทางเดียวกันมีใบกำกับได้ใบเดียว (ตรวจซ้ำใน lock — กดซ้ำ/2 แท็บ)
        const srcId = input.sourceBillingId || input.sourceQuotationId || "";
        let billingQuotationId = ""; // ใบวางบิลที่มาจากใบเสนอราคา → ใบกำกับอ้างใบเสนอราคาด้วย (เหมือน convertFromBilling)
        if (srcId) {
          if (ctx.org.googleSpreadsheetId) await invalidateTab(ctx.org.googleSpreadsheetId, SHEET_TABS.TAX_INVOICES);
          const src = input.sourceBillingId
            ? await sheets.getBillingById(input.sourceBillingId)
            : await sheets.getQuotationById(input.sourceQuotationId || "");
          const label = input.sourceBillingId ? "ใบวางบิล" : "ใบเสนอราคา";
          if (!src) throw new TRPCError({ code: "NOT_FOUND", message: `ไม่พบ${label}ต้นทาง` });
          if (src.Status === "void" || src.Status === "rejected") {
            throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${label}ถูกยกเลิก/ปฏิเสธ — ออกใบกำกับภาษีไม่ได้` });
          }
          if (src.IsVAT === "FALSE") {
            throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${label}นี้ออกแบบไม่มี VAT — ออกใบกำกับภาษีไม่ได้ (ใบกำกับภาษีต้องมี VAT 7% เสมอ)` });
          }
          if (input.sourceBillingId) billingQuotationId = src.SourceQuotationID || "";
        }
        const sameSourceTis = srcId
          ? (await sheets.getAll(SHEET_TABS.TAX_INVOICES)).filter((t) =>
              input.sourceBillingId ? t.SourceBillingID === input.sourceBillingId : t.SourceQuotationID === input.sourceQuotationId,
            )
          : [];
        const dup = sameSourceTis.find((t) => t.Status !== "void");
        if (dup) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `เอกสารต้นทางนี้มีใบกำกับภาษี ${dup.DocNumber || "(ร่าง)"} อยู่แล้ว — เปิดใบเดิมแทน`,
          });
        }

        const taxInvoiceId = GoogleSheetsService.generateId("TI");
        const totals = computeTaxInvoiceTotals(
          input.lines,
          input.vatIncluded,
          input.discountAmount,
        );

        const issuer = await resolveIssuerBranch(ctx.org.orgId, input.branchId);
        // SALE-17: สร้างจากเอกสารต้นทางที่เคยมีใบกำกับถูกยกเลิก → อ้างฉบับเดิม
        const sourceNote = srcId ? replacementNote(sameSourceTis) : "";

        const now = new Date().toISOString();

        try {
          await sheets.appendRowByHeaders(SHEET_TABS.TAX_INVOICES, {
            TaxInvoiceID: taxInvoiceId,
            DocNumber: "", // empty until issued
            DocDate: input.docDate,
            CustomerID: customer.CustomerID,
            CustomerNameSnapshot: customer.CustomerName || "",
            CustomerTaxIdSnapshot: customer.TaxID || "",
            CustomerBranchSnapshot: branchLabelOf(
              customer.BranchType || "",
              customer.BranchNumber || "",
            ),
            CustomerAddressSnapshot: customer.Address || customer.BillingAddress || "",
            IssuerBranchSnapshot: issuer.branchLabel,
            IssuerAddressSnapshot: issuer.address,
            SourceBillingID: input.sourceBillingId || "",
            SourceQuotationID: input.sourceQuotationId || billingQuotationId,
            EventID: input.eventId || "",
            ProjectName: input.projectName || "",
            Status: "draft",
            Subtotal: totals.subtotal,
            DiscountAmount: input.discountAmount,
            VATAmount: totals.vatAmount,
            VATIncluded: input.vatIncluded ? "TRUE" : "FALSE",
            GrandTotal: totals.grandTotal,
            ...whtFields(totals.subtotal, input.whtPercent ?? 0),
            Notes: withReplacementNote(input.notes || "", sourceNote),
            PreparedBy: ctx.session.documentName || "", // ชื่อบนเอกสาร (ตั้งได้ที่ โปรไฟล์ของฉัน)
            PreparedByUserId: ctx.session.userId,
            IssuedAt: "",
            VoidedAt: "",
            VoidReason: "",
            CreditNoteID: "",
            CreatedAt: now,
            UpdatedAt: now,
            PdfUrl: "",
          });

          await sheets.appendRowsByHeaders(
            SHEET_TABS.TAX_INVOICE_LINES,
            input.lines.map((l, i) => ({
              LineID: GoogleSheetsService.generateId("TIL"),
              TaxInvoiceID: taxInvoiceId,
              LineNumber: i + 1,
              Description: l.description,
              ExpenseNature: l.expenseNature,
              Quantity: l.quantity,
              UnitPrice: l.unitPrice,
              DiscountPercent: l.discountPercent,
              LineTotal: totals.lineTotals[i],
              Notes: l.notes || "",
            }))
          );
        } catch (e) {
          try {
            await sheets.deleteById(
              SHEET_TABS.TAX_INVOICES,
              "TaxInvoiceID",
              taxInvoiceId,
            );
            await sheets.deleteRowsWhere(
              SHEET_TABS.TAX_INVOICE_LINES,
              "TaxInvoiceID",
              taxInvoiceId
            );
          } catch {
            /* ignore */
          }
          throw e;
        }

        await safeAuditLog({
          data: {
            orgId: ctx.org.orgId,
            userId: ctx.session.userId,
            action: "create",
            entityType: "tax_invoice",
            entityRef: taxInvoiceId,
            summary: `สร้างใบกำกับภาษี${input.issue ? "" : " (draft)"} สำหรับ ${customer.CustomerName}`,
          },
        });


        // บันทึกเอกสาร = ออกเลขทันที · ออกเลขไม่สำเร็จ → ลบใบที่เพิ่งสร้าง (ยังไม่มีเลข) ไม่ทิ้งร่างค้าง
        if (input.issue) {
          try {
            const r = await issueDraftTaxInvoice(ctx, sheets, taxInvoiceId);
            return { success: true, taxInvoiceId, docNumber: r.docNumber, warning: r.warning };
          } catch (e) {
            // NODRAFT-02: error อาจมาหลังเขียนเลขลงชีตสำเร็จแล้ว (Google ตอบช้า/ปล่อย lock ล้ม)
            // → อ่านแถวสดก่อน · ออกเลขแล้ว = สำเร็จ (ห้ามลบ — เลขขาดช่วง) · ลบเฉพาะร่างที่ยังไม่มีเลข
            let fresh: Record<string, string> | null = null;
            try {
              if (ctx.org.googleSpreadsheetId) await invalidateTab(ctx.org.googleSpreadsheetId, SHEET_TABS.TAX_INVOICES);
              fresh = await sheets.getTaxInvoiceById(taxInvoiceId);
            } catch {
              throw e; // อ่านไม่ได้ → ไม่ลบอะไร (ร่างไม่มีเลขที่ค้าง ลบเองได้ · ต้นทางเดิมกดซ้ำจะพาไปใบนี้)
            }
            const action = createIssueRollback(fresh);
            if (fresh && action === "issued") {
              await safeAuditLog({
                data: {
                  orgId: ctx.org.orgId,
                  userId: ctx.session.userId,
                  action: "update",
                  entityType: "tax_invoice",
                  entityRef: taxInvoiceId,
                  summary: `ออกใบกำกับภาษี ${fresh.DocNumber} (ระบบตอบกลับผิดพลาดแต่ออกเลขสำเร็จแล้ว)`,
                },
              });
              return {
                success: true,
                taxInvoiceId,
                docNumber: fresh.DocNumber,
                warning: filedVatPeriodWarning(fresh.DocDate || input.docDate, todayBangkok()),
              };
            }
            if (action === "delete") {
              try {
                await sheets.deleteById(SHEET_TABS.TAX_INVOICES, "TaxInvoiceID", taxInvoiceId);
                await sheets.deleteRowsWhere(SHEET_TABS.TAX_INVOICE_LINES, "TaxInvoiceID", taxInvoiceId);
              } catch {
                /* ลบไม่สำเร็จ → เหลือร่าง (ไม่มีเลข) ให้ลบเองได้ */
              }
            }
            throw e;
          }
        }

        return { success: true, taxInvoiceId, docNumber: "", warning: undefined as string | undefined };
      };
      // SALE-05: lock เดียวกับ convertFrom* ต่อเอกสารต้นทาง
      const srcLockId = input.sourceBillingId || input.sourceQuotationId;
      return srcLockId ? withLock(`ti-from-src:${ctx.org.orgId}:${srcLockId}`, run, { ttlMs: 60_000 }) : run();
    }),

  /**
   * Update a tax invoice.
   * - ร่าง → แก้ตามปกติ
   * - TI-RESET (Pim 22/12/2569): ใบที่ออกแล้ว + resetReason → แก้ในที่เดิม บันทึก = ออกใบใหม่ด้วยเลขเดิมทันที
   *   (ไม่ผ่านร่าง — ไม่ต้องกด "ออกใบอีกครั้ง") · กติกาห้ามเดียวกับปุ่มรีเซ็ต (tiResetBlockReason) + ห้ามย้ายเดือน
   * - ยกเลิกแล้ว → แก้ไม่ได้
   */
  update: featureProcedure("revenueModule", "manageTaxInvoices")
    .input(
      z
        .object({
          taxInvoiceId: z.string(),
          /** TI-RESET: เหตุผลที่แก้ใบที่ออกเลขแล้ว (บังคับเมื่อใบออกแล้ว) */
          resetReason: z.string().trim().max(500).optional(),
          /** ร่าง (ค้างจากก่อนหน้า) + บันทึกเอกสาร = ออกเลขทันที */
          issue: z.boolean().optional(),
        })
        .merge(TaxInvoiceCreateInput),
    )
    .mutation(async ({ ctx, input }) => {
      validateDocDate(input.docDate);
      await assertVatAllowed(ctx.org.orgId, true, "ใบกำกับภาษี"); // DOC-06

      const sheets = await getSheetsService(ctx.org.orgId);
      await ensureTabsCached(sheets, ctx.org.orgId); // TI-WHT: คอลัมน์ WHTPercent/WHTAmount ในชีตเก่า
      await assertPaymentDateOk(ctx.org.orgId, input.paymentDate); // TI-PAY: ก่อนเขียนชีต
      const existing = await sheets.getTaxInvoiceById(input.taxInvoiceId);
      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบใบกำกับภาษี" });
      }
      if (existing.Status === "void") {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "แก้ไขไม่ได้ — ใบกำกับภาษีถูกยกเลิกแล้ว" });
      }

      const customer = await sheets.getCustomerById(input.customerId);
      if (!customer) {
        throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบลูกค้า" });
      }

      const totals = computeTaxInvoiceTotals(
        input.lines,
        input.vatIncluded,
        input.discountAmount,
      );

      const writeContent = async () => {
        await sheets.updateById(
          SHEET_TABS.TAX_INVOICES,
          "TaxInvoiceID",
          input.taxInvoiceId,
          {
            DocDate: input.docDate,
            CustomerID: customer.CustomerID,
            CustomerNameSnapshot: customer.CustomerName || "",
            CustomerTaxIdSnapshot: customer.TaxID || "",
            CustomerBranchSnapshot: branchLabelOf(
              customer.BranchType || "",
              customer.BranchNumber || "",
            ),
            CustomerAddressSnapshot:
              customer.Address || customer.BillingAddress || "",
            EventID: input.eventId || "",
            ProjectName: input.projectName || "",
            Subtotal: totals.subtotal,
            DiscountAmount: input.discountAmount,
            VATAmount: totals.vatAmount,
            VATIncluded: input.vatIncluded ? "TRUE" : "FALSE",
            GrandTotal: totals.grandTotal,
            // TI-WHT: ไม่ส่ง % มา = คงค่าเดิม (คิดยอดใหม่จากฐานภาษีใหม่)
            ...whtFields(totals.subtotal, input.whtPercent ?? (parseFloat(existing.WHTPercent) || 0)),
            Notes: input.notes || "",
            UpdatedAt: new Date().toISOString(),
          },
        );
        await sheets.deleteRowsWhere(
          SHEET_TABS.TAX_INVOICE_LINES,
          "TaxInvoiceID",
          input.taxInvoiceId,
        );
        await sheets.appendRowsByHeaders(
          SHEET_TABS.TAX_INVOICE_LINES,
          input.lines.map((l, i) => ({
            LineID: GoogleSheetsService.generateId("TIL"),
            TaxInvoiceID: input.taxInvoiceId,
            LineNumber: i + 1,
            Description: l.description,
            ExpenseNature: l.expenseNature,
            Quantity: l.quantity,
            UnitPrice: l.unitPrice,
            DiscountPercent: l.discountPercent,
            LineTotal: totals.lineTotals[i],
            Notes: l.notes || "",
          })),
        );
      };

      // ===== TI-RESET: ใบที่ออกแล้ว → แก้ในที่เดิม ออกใหม่ด้วยเลขเดิม =====
      if (existing.Status === "issued") {
        const reason = (input.resetReason || "").trim();
        if (reason.length < 3) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `ใบ ${existing.DocNumber} ออกเลขแล้ว — กรุณาระบุเหตุผลที่รีเซ็ตแก้ไข (อย่างน้อย 3 ตัวอักษร)`,
          });
        }
        // lock เดียวกับออกใบลด/เพิ่มหนี้ (note-src) และบันทึกรับเงิน (billing) — ลำดับ note-src → billing ทุกที่
        const docNumber = await withLocks(
          [`note-src:${ctx.org.orgId}:${input.taxInvoiceId}`, `billing:${ctx.org.orgId}:${input.taxInvoiceId}`],
          async () => {
            if (ctx.org.googleSpreadsheetId) {
              await invalidateTab(ctx.org.googleSpreadsheetId, SHEET_TABS.TAX_INVOICES);
              await invalidateTab(ctx.org.googleSpreadsheetId, SHEET_TABS.CREDIT_NOTES);
            }
            const fresh = await sheets.getTaxInvoiceById(input.taxInvoiceId);
            if (!fresh || !isDocInScope(ctx.org, ctx.session.userId, fresh.EventID, fresh.PreparedByUserId)) {
              throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบใบกำกับภาษี" });
            }
            if (fresh.Status !== "issued") {
              throw new TRPCError({
                code: "PRECONDITION_FAILED",
                message: `สถานะใบ ${fresh.DocNumber || ""} เปลี่ยนไปแล้ว — โหลดหน้าใหม่แล้วลองอีกครั้ง`,
              });
            }
            await assertPeriodOpen(ctx.org.orgId, [fresh.DocDate, input.docDate], "รีเซ็ตแก้ไขใบกำกับภาษี"); // CTRL-01
            let notes: Record<string, string>[];
            try {
              notes = await sheets.getAll(SHEET_TABS.CREDIT_NOTES);
            } catch {
              throw new TRPCError({
                code: "INTERNAL_SERVER_ERROR",
                message: "อ่านข้อมูลใบลด/เพิ่มหนี้ไม่สำเร็จ — ยังไม่ได้แก้ไขเอกสาร ลองบันทึกอีกครั้งในอีกสักครู่",
              });
            }
            const source = fresh.SourceBillingID ? await sheets.getBillingById(fresh.SourceBillingID) : null;
            const blocked =
              tiResetBlockReason(fresh, tiResetContext(fresh, notes, source ? [source] : [])) ||
              resetDraftDateBlockReason(fresh.DocNumber || "", input.docDate);
            if (blocked) throw new TRPCError({ code: "PRECONDITION_FAILED", message: blocked });
            // RD: ใบที่ออกแล้วต้องมีเลขผู้เสียภาษี + สาขาของผู้ซื้อ (กติกาเดียวกับตอนออกเลข)
            if (!customer.TaxID) {
              throw new TRPCError({ code: "PRECONDITION_FAILED", message: "ลูกค้าไม่มีเลขประจำตัวผู้เสียภาษี — กรุณาเพิ่มก่อนบันทึกใบกำกับภาษี" });
            }
            if (!branchLabelOf(customer.BranchType || "", customer.BranchNumber || "")) {
              throw new TRPCError({ code: "PRECONDITION_FAILED", message: "ลูกค้าไม่มีข้อมูลสาขา (สำนักงานใหญ่/สาขาเลขที่) — กรุณาเพิ่มก่อนบันทึกใบกำกับภาษี" });
            }
            // TI-01: เขียนหัว → ลบรายการเดิม → เพิ่มรายการใหม่ — พังกลางทาง (Sheets 429/5xx) ใบที่ออกแล้วอาจรายการไม่ครบ
            // บอกให้กดบันทึกซ้ำ (เขียนใหม่ทั้งชุด) + บันทึก audit ไว้ตามรอย
            try {
              await writeContent(); // Status = issued · DocNumber/IssuedAt เดิม
            } catch (e) {
              await safeAuditLog({
                data: {
                  orgId: ctx.org.orgId,
                  userId: ctx.session.userId,
                  action: "update",
                  entityType: "tax_invoice",
                  entityRef: input.taxInvoiceId,
                  summary: `รีเซ็ตแก้ไขใบกำกับภาษี ${fresh.DocNumber} เขียนไม่ครบ (${e instanceof Error ? e.message.slice(0, 200) : "error"}) — รอบันทึกซ้ำ`,
                },
              });
              throw new TRPCError({
                code: "INTERNAL_SERVER_ERROR",
                message: `บันทึกใบกำกับภาษี ${fresh.DocNumber} ไม่ครบ (ระบบ Google Sheets ขัดข้องชั่วคราว) — กด "บันทึก" อีกครั้ง (ใช้ข้อมูลเดิม) เพื่อให้หัวเอกสารและรายการตรงกัน`,
              });
            }
            return fresh.DocNumber || "";
          },
          { ttlMs: 60_000 },
        );

        await safeAuditLog({
          data: {
            orgId: ctx.org.orgId,
            userId: ctx.session.userId,
            action: "update",
            entityType: "tax_invoice",
            entityRef: input.taxInvoiceId,
            summary: `รีเซ็ตแก้ไขใบกำกับภาษี ${docNumber} แล้วออกใหม่ด้วยเลขเดิม: ${reason}`,
          },
        });

        // CTRL-13: แก้ใบในงวด ภ.พ.30 ที่เลยกำหนดยื่นแล้ว → เตือนให้ยื่นเพิ่มเติม (ไม่บล็อก)
        return { success: true, docNumber, warning: filedVatPeriodWarning(input.docDate, todayBangkok()) };
      }

      // ===== ร่าง =====
      // TI-03: lock เดียวกับทางใบที่ออกแล้ว + อ่านสดใน lock — 2 แท็บบันทึกร่างเดียวกันพร้อมกัน
      // ใบที่ 2 ต้องไม่เขียนทับเนื้อหาใบที่ใบแรกเพิ่งออกเลขไป
      // ออกเลขอยู่ใน lock เดียวกัน — ไม่งั้นอีกแท็บเขียนเนื้อหาแทรกระหว่าง "บันทึก" กับ "ออกเลข" ได้
      const issued = await withLocks(
        [`note-src:${ctx.org.orgId}:${input.taxInvoiceId}`, `billing:${ctx.org.orgId}:${input.taxInvoiceId}`],
        async () => {
          if (ctx.org.googleSpreadsheetId) {
            await invalidateTab(ctx.org.googleSpreadsheetId, SHEET_TABS.TAX_INVOICES);
          }
          const fresh = await sheets.getTaxInvoiceById(input.taxInvoiceId);
          if (!fresh || fresh.Status !== "draft") {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: `สถานะใบ ${fresh?.DocNumber || ""} เปลี่ยนไปแล้ว (อาจออกเลขจากอีกหน้าต่าง) — โหลดหน้าใหม่แล้วตรวจอีกครั้ง`,
            });
          }
          // ร่างที่มีเลข (รีเซ็ตแบบเดิมก่อน 22/12/2569 ค้างอยู่) — เลขรันรายเดือน ห้ามย้ายเดือน · งวดเดิม/ใหม่ต้องยังเปิด
          if (isResetDraft(fresh)) {
            const dateBlock = resetDraftDateBlockReason(fresh.DocNumber, input.docDate);
            if (dateBlock) throw new TRPCError({ code: "PRECONDITION_FAILED", message: dateBlock });
            await assertPeriodOpen(ctx.org.orgId, [fresh.DocDate, input.docDate], "แก้ไขใบกำกับภาษี"); // CTRL-01
          }
          await writeContent();
          await safeAuditLog({
            data: {
              orgId: ctx.org.orgId,
              userId: ctx.session.userId,
              action: "update",
              entityType: "tax_invoice",
              entityRef: input.taxInvoiceId,
              summary: `แก้ไขใบกำกับภาษี draft`,
            },
          });
          // ร่างค้าง + บันทึกเอกสาร = ออกเลขทันที (ร่างที่มีเลขแบบเดิม → เลขเดิม)
          return input.issue ? await issueDraftTaxInvoice(ctx, sheets, input.taxInvoiceId) : null;
        },
        { ttlMs: 60_000 },
      );

      if (issued) return { success: true, docNumber: issued.docNumber, warning: issued.warning };

      return { success: true, docNumber: existing.DocNumber || "", warning: undefined as string | undefined };
    }),

  /**
   * Issue a draft tax invoice — assigns sequential DocNumber + locks all fields.
   *
   * Compliance critical (RD requirement):
   * - Customer TaxID + Branch must be present (cannot issue without)
   * - DocNumber computed from MAX of issued+year+1 → strictly sequential
   * - Once issued, only `void` action is allowed; all fields immutable
   */
  issue: featureProcedure("revenueModule", "manageTaxInvoices")
    .input(z.object({ taxInvoiceId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      // lock เดียวกับการบันทึกร่าง (TI-03) — กดออกเลขจากรายการระหว่างที่อีกหน้าต่างกำลังบันทึกร่างใบเดียวกัน
      const r = await withLocks(
        [`note-src:${ctx.org.orgId}:${input.taxInvoiceId}`, `billing:${ctx.org.orgId}:${input.taxInvoiceId}`],
        () => issueDraftTaxInvoice(ctx, sheets, input.taxInvoiceId),
        { ttlMs: 60_000 },
      );
      // CTRL-13: ลงวันที่ในงวด ภ.พ.30 ที่เลยกำหนดยื่นแล้ว → เตือน (ไม่บล็อก)
      return { success: true, ...r };
    }),

  /**
   * Void an issued tax invoice — sets status=void with timestamp + reason.
   * Per RD: voided numbers stay in the sequence (do not re-use).
   * Phase 2 (future): link to a credit-note that replaces it.
   */
  void: featureProcedure("revenueModule", "manageTaxInvoices")
    .input(
      z.object({
        taxInvoiceId: z.string(),
        reason: z.string().min(3, "กรุณาระบุเหตุผลในการยกเลิก").max(500),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      const existing = await sheets.getTaxInvoiceById(input.taxInvoiceId);
      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบใบกำกับภาษี" });
      }
      if (existing.Status === "void") {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "ใบกำกับภาษีถูกยกเลิกแล้ว",
        });
      }
      if (existing.Status === "draft" && !isResetDraft(existing)) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "ลบ draft แทนการยกเลิกได้เลย — void สำหรับใบที่ออกเลขแล้วเท่านั้น",
        });
      }
      await assertPeriodOpen(ctx.org.orgId, existing.DocDate, "ยกเลิกใบกำกับภาษี"); // CTRL-01
      // SALE-02: มีใบลด/เพิ่มหนี้ที่ใช้อยู่ → ต้องยกเลิกใบเหล่านั้นก่อน (ไม่งั้นอ้างใบกำกับที่ไม่มีผลแล้ว)
      const activeNotes = await activeNotesFor(sheets, input.taxInvoiceId);
      if (activeNotes.length > 0) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `ใบกำกับนี้มีใบลด/เพิ่มหนี้ ${activeNotes.join(", ")} — ยกเลิกใบเหล่านั้นก่อน`,
        });
      }

      const now = new Date().toISOString();
      await sheets.updateById(
        SHEET_TABS.TAX_INVOICES,
        "TaxInvoiceID",
        input.taxInvoiceId,
        {
          Status: "void",
          VoidedAt: now,
          VoidReason: input.reason,
          UpdatedAt: now,
        },
      );

      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "update",
          entityType: "tax_invoice",
          entityRef: input.taxInvoiceId,
          summary: `ยกเลิกใบกำกับภาษี ${existing.DocNumber}: ${input.reason}`,
        },
      });

      return { success: true };
    }),

  /**
   * TI-02: วิธีรีเซ็ตเดิม (กลับเป็นร่าง) ถูกแทนด้วยการแก้ในที่เดิม (update + resetReason) — คงไว้ให้แท็บที่เปิดค้าง
   * ก่อน deploy ได้ข้อความภาษาไทยแทน error "No procedure" · ไม่แตะข้อมูล · ลบได้ในรอบถัดไป
   */
  reset: featureProcedure("revenueModule", "manageTaxInvoices")
    .input(z.object({ taxInvoiceId: z.string(), reason: z.string().optional() }))
    .mutation(async () => {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "ระบบเปลี่ยนวิธีรีเซ็ตแล้ว (แก้แล้วบันทึก = ออกใหม่ด้วยเลขเดิมทันที) — โหลดหน้าใหม่ แล้วกด \"รีเซ็ตเพื่อแก้ไข\" อีกครั้ง",
      });
    }),

  /**
   * Delete a draft tax invoice (only drafts — issued/void are immutable per RD).
   */
  delete: featureProcedure("revenueModule", "manageTaxInvoices")
    .input(z.object({ taxInvoiceId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      const existing = await sheets.getTaxInvoiceById(input.taxInvoiceId);
      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบใบกำกับภาษี" });
      }
      if (existing.Status !== "draft") {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "ลบไม่ได้ — ใบกำกับภาษีที่ออกเลขแล้วต้องใช้ 'ยกเลิก' (void) แทน",
        });
      }
      if (isResetDraft(existing)) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `ลบไม่ได้ — ใบนี้มีเลข ${existing.DocNumber} แล้ว (เลขต้องคงอยู่ในลำดับ) ให้กดออกใบอีกครั้ง หรือ 'ยกเลิก' แทน`,
        });
      }

      await sheets.deleteById(
        SHEET_TABS.TAX_INVOICES,
        "TaxInvoiceID",
        input.taxInvoiceId,
      );
      await sheets.deleteRowsWhere(
            SHEET_TABS.TAX_INVOICE_LINES,
            "TaxInvoiceID",
            input.taxInvoiceId
          );

      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "delete",
          entityType: "tax_invoice",
          entityRef: input.taxInvoiceId,
          summary: `ลบใบกำกับภาษี draft`,
        },
      });

      return { success: true };
    }),

  /**
   * SALE-20 / RPT-03: ใบกำกับของใบวางบิลนี้ — ที่ผูกแล้ว (ออกเลข) และที่ออกแยกไว้ซึ่งน่าจะเป็นรายการเดียวกัน
   * (ลูกค้าเดียวกัน VAT เท่ากัน ยังไม่ผูก) · ผู้ดูเห็นเฉพาะใบกำกับในขอบเขตตัวเอง (SCOPE-01)
   */
  forBilling: featureProcedure("revenueModule")
    .input(z.object({ billingId: z.string() }))
    .query(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      const [doc, all] = await Promise.all([
        sheets.getBillingById(input.billingId),
        sheets.getAll(SHEET_TABS.TAX_INVOICES),
      ]);
      if (!doc) return { linked: null, candidates: [] as LinkCandidate[] };
      const visible = all.filter((t) => isDocInScope(ctx.org, ctx.session.userId, t.EventID, t.PreparedByUserId));
      const linkedRow = visible.find((t) => t.SourceBillingID === input.billingId && t.Status === "issued");
      const vat = parseFloat(doc.VATAmount) || 0;
      return {
        linked: linkedRow ? { taxInvoiceId: linkedRow.TaxInvoiceID, docNumber: linkedRow.DocNumber || "" } : null,
        candidates:
          linkedRow || doc.Status === "void" || doc.IsVAT === "FALSE" || doc.TaxDocMode === "combined"
            ? []
            : linkableTaxInvoices(doc.CustomerID || "", vat, visible),
      };
    }),

  /**
   * SALE-01c/01d: ผูกใบกำกับภาษีที่ออกไว้แยก (ไม่มีเอกสารต้นทาง) กับใบเสร็จออกตรง/ใบวางบิลของรายการเดียวกัน
   * → ภาษีขายนับที่ใบกำกับครั้งเดียว (ใบเสร็จไม่ถูกนับซ้ำ / ใบวางบิลหลุดจากรายการยกเว้น)
   * ไม่แก้เนื้อหาใบกำกับ (ออกเลขแล้วแก้ไม่ได้) — ตั้งแค่ SourceBillingID
   */
  linkSource: featureProcedure("revenueModule", "manageTaxInvoices")
    .input(z.object({ taxInvoiceId: z.string(), billingId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      await ensureTabsCached(sheets, ctx.org.orgId);
      return withLock(`receipt-ti:${ctx.org.orgId}:${input.billingId}`, async () => {
        if (ctx.org.googleSpreadsheetId) {
          await invalidateTab(ctx.org.googleSpreadsheetId, SHEET_TABS.TAX_INVOICES);
          await invalidateTab(ctx.org.googleSpreadsheetId, SHEET_TABS.BILLINGS);
        }
        const tis = await sheets.getAll(SHEET_TABS.TAX_INVOICES);
        const ti = tis.find((t) => t.TaxInvoiceID === input.taxInvoiceId);
        const doc = await sheets.getBillingById(input.billingId);
        const block = linkSourceBlockReason(ti, doc, tis);
        if (block) throw new TRPCError({ code: "PRECONDITION_FAILED", message: block });
        // CTRL-01: ผูกแล้วยอดภาษีขายของทั้งสองเดือนเปลี่ยน
        await assertPeriodOpen(ctx.org.orgId, [ti!.DocDate, doc!.ReceiptDate || doc!.DocDate], "ผูกใบกำกับภาษี");
        await sheets.updateById(SHEET_TABS.TAX_INVOICES, "TaxInvoiceID", input.taxInvoiceId, {
          SourceBillingID: input.billingId,
        });
        // ใบเสร็จออกตรงเก่าที่ยังไม่มีโหมด → ถือเป็นโหมดแยก (มีใบกำกับคู่แล้ว)
        if (doc!.DocKind === "receipt" && !doc!.TaxDocMode) {
          await sheets.updateById(SHEET_TABS.BILLINGS, "BillingID", input.billingId, { TaxDocMode: "separate" });
        }
        const docNo = doc!.DocKind === "receipt" ? doc!.ReceiptNumber || doc!.DocNumber : doc!.DocNumber;
        await safeAuditLog({
          data: {
            orgId: ctx.org.orgId,
            userId: ctx.session.userId,
            action: "update",
            entityType: "tax_invoice",
            entityRef: input.taxInvoiceId,
            summary: `ผูกใบกำกับภาษี ${ti!.DocNumber} กับ${doc!.DocKind === "receipt" ? "ใบเสร็จ" : "ใบวางบิล"} ${docNo} (ภาษีขายนับที่ใบกำกับครั้งเดียว)`,
          },
        });
        return { success: true };
      }, { ttlMs: 30_000 });
    }),

  /**
   * Convert from a Billing → create a draft Tax Invoice with snapshots.
   * Billing remains untouched (TI is the tax doc; billing was just the demand-for-payment).
   */
  convertFromBilling: featureProcedure("revenueModule", "manageTaxInvoices")
    .input(z.object({ billingId: z.string(), docDate: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      // SALE-05: ออกใบกำกับภาษีจากใบวางบิลเดียวกันได้ใบเดียว — มีใบที่ยังไม่ยกเลิกอยู่แล้ว (draft/issued)
      // คืนใบเดิมแทนการสร้างใหม่ (กดซ้ำ/รีเฟรชหน้า = draft ซ้ำ → issue ทั้งคู่ = ภาษีขายนับซ้ำ)
      return withLock(`ti-from-src:${ctx.org.orgId}:${input.billingId}`, async () => {
      if (ctx.org.googleSpreadsheetId) {
        await invalidateTab(ctx.org.googleSpreadsheetId, SHEET_TABS.TAX_INVOICES);
      }
      const sameSourceTis = (await (await getSheetsService(ctx.org.orgId)).getAll(SHEET_TABS.TAX_INVOICES)).filter(
        (t) => t.SourceBillingID === input.billingId,
      );
      const existingTi = sameSourceTis.find((t) => t.Status !== "void");
      if (existingTi) {
        return { success: true, taxInvoiceId: existingTi.TaxInvoiceID, existing: true as boolean };
      }
      const sheets = await getSheetsService(ctx.org.orgId);
      await ensureTabsCached(sheets, ctx.org.orgId);

      const billing = await sheets.getBillingById(input.billingId);
      if (!billing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบใบวางบิล" });
      }
      if (billing.Status === "void") {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "ใบวางบิลถูกยกเลิก ไม่สามารถออกใบกำกับภาษีได้",
        });
      }
      // ใบกำกับภาษีต้องมี VAT เสมอ — เอกสารต้นทางที่ออกแบบ "ไม่มี VAT" แปลงไม่ได้
      if (billing.IsVAT === "FALSE") {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "ใบวางบิลนี้ออกแบบไม่มี VAT — ออกใบกำกับภาษีไม่ได้ (ใบกำกับภาษีต้องมี VAT 7% เสมอ)",
        });
      }

      const billingLines = await sheets.getBillingLines(input.billingId);
      if (billingLines.length === 0) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "ใบวางบิลไม่มีรายการสินค้า/บริการ",
        });
      }

      const customer = await sheets.getCustomerById(billing.CustomerID);
      if (!customer) {
        throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบลูกค้า" });
      }

      const taxInvoiceId = GoogleSheetsService.generateId("TI");
      const docDate = input.docDate || todayBangkok();
      validateDocDate(docDate);
      await assertVatAllowed(ctx.org.orgId, true, "ใบกำกับภาษี"); // DOC-06

      const now = new Date().toISOString();

      try {
        await sheets.appendRowByHeaders(SHEET_TABS.TAX_INVOICES, {
          TaxInvoiceID: taxInvoiceId,
          DocNumber: "", // empty until issued
          DocDate: docDate,
          CustomerID: customer.CustomerID,
          CustomerNameSnapshot:
            billing.CustomerNameSnapshot || customer.CustomerName,
          CustomerTaxIdSnapshot:
            billing.CustomerTaxIdSnapshot || customer.TaxID || "",
          CustomerBranchSnapshot: branchLabelOf(
            customer.BranchType || "",
            customer.BranchNumber || "",
          ),
          // SALE-09: ใบกำกับต้องใช้ที่อยู่ตาม ภ.พ.20 ของผู้ซื้อ (Address) — ใบวางบิล snapshot "ที่อยู่ส่งบิล"
          CustomerAddressSnapshot:
            customer.Address ||
            billing.CustomerAddressSnapshot ||
            customer.BillingAddress ||
            "",
          SourceBillingID: billing.BillingID,
          SourceQuotationID: billing.SourceQuotationID || "",
          EventID: billing.EventID || "",
          ProjectName: billing.ProjectName || "",
          Status: "draft",
          Subtotal: parseFloat(billing.Subtotal) || 0,
          DiscountAmount: parseFloat(billing.DiscountAmount) || 0,
          VATAmount: parseFloat(billing.VATAmount) || 0,
          VATIncluded: billing.VATIncluded || "FALSE",
          GrandTotal: parseFloat(billing.GrandTotal) || 0,
          // TI-WHT: หัก ณ ที่จ่ายตามใบวางบิล (ไม่หัก = เว้นว่าง)
          WHTPercent: parseFloat(billing.WHTPercent) || "",
          WHTAmount: parseFloat(billing.WHTPercent) ? parseFloat(billing.WHTAmount) || 0 : "",
          // SALE-17: ใบออกแทนฉบับที่ยกเลิก → อ้างเลขฉบับเดิม + เหตุผล
          Notes: withReplacementNote(billing.Notes || "", replacementNote(sameSourceTis)),
          PreparedBy: ctx.session.documentName || "", // ชื่อบนเอกสาร (ตั้งได้ที่ โปรไฟล์ของฉัน)
          PreparedByUserId: ctx.session.userId,
          IssuedAt: "",
          VoidedAt: "",
          VoidReason: "",
          CreditNoteID: "",
          CreatedAt: now,
          UpdatedAt: now,
          PdfUrl: "",
        });

        await sheets.appendRowsByHeaders(
          SHEET_TABS.TAX_INVOICE_LINES,
          billingLines.map((bl, i) => ({
            LineID: GoogleSheetsService.generateId("TIL"),
            TaxInvoiceID: taxInvoiceId,
            LineNumber: i + 1,
            Description: bl.Description || "",
            ExpenseNature: "service", // default — user can edit before issue
            Quantity: parseFloat(bl.Quantity) || 0,
            UnitPrice: parseFloat(bl.UnitPrice) || 0,
            DiscountPercent: parseFloat(bl.DiscountPercent) || 0,
            LineTotal: parseFloat(bl.LineTotal) || 0,
            Notes: bl.Notes || "",
          }))
        );
      } catch (e) {
        try {
          await sheets.deleteById(
            SHEET_TABS.TAX_INVOICES,
            "TaxInvoiceID",
            taxInvoiceId,
          );
          await sheets.deleteRowsWhere(
            SHEET_TABS.TAX_INVOICE_LINES,
            "TaxInvoiceID",
            taxInvoiceId
          );
        } catch {
          /* ignore */
        }
        throw e;
      }

      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "create",
          entityType: "tax_invoice",
          entityRef: taxInvoiceId,
          summary: `สร้างใบกำกับภาษี draft จากใบวางบิล ${billing.DocNumber}`,
        },
      });

      return { success: true, taxInvoiceId, existing: false as boolean };
      }, { ttlMs: 60_000 });
    }),

  /**
   * Convert from a Quotation → create a draft Tax Invoice (skip Billing).
   * Quotation status is NOT modified (a quotation may convert to multiple TIs over time).
   */
  convertFromQuotation: featureProcedure("revenueModule", "manageTaxInvoices")
    .input(z.object({ quotationId: z.string(), docDate: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      // SALE-05: ออกใบกำกับภาษีจากใบเสนอราคาเดียวกันได้ใบเดียว — มีใบที่ยังไม่ยกเลิกอยู่แล้ว (draft/issued)
      // คืนใบเดิมแทนการสร้างใหม่ (กดซ้ำ/รีเฟรชหน้า = draft ซ้ำ → issue ทั้งคู่ = ภาษีขายนับซ้ำ)
      return withLock(`ti-from-src:${ctx.org.orgId}:${input.quotationId}`, async () => {
      if (ctx.org.googleSpreadsheetId) {
        await invalidateTab(ctx.org.googleSpreadsheetId, SHEET_TABS.TAX_INVOICES);
      }
      const sameSourceTis = (await (await getSheetsService(ctx.org.orgId)).getAll(SHEET_TABS.TAX_INVOICES)).filter(
        (t) => t.SourceQuotationID === input.quotationId,
      );
      const existingTi = sameSourceTis.find((t) => t.Status !== "void");
      if (existingTi) {
        return { success: true, taxInvoiceId: existingTi.TaxInvoiceID, existing: true as boolean };
      }
      const sheets = await getSheetsService(ctx.org.orgId);
      await ensureTabsCached(sheets, ctx.org.orgId);

      const quotation = await sheets.getQuotationById(input.quotationId);
      if (!quotation) {
        throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบใบเสนอราคา" });
      }
      if (
        quotation.Status === "void" ||
        quotation.Status === "rejected"
      ) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "ใบเสนอราคาถูกยกเลิก/ปฏิเสธ ไม่สามารถออกใบกำกับภาษีได้",
        });
      }
      // ใบกำกับภาษีต้องมี VAT เสมอ — เอกสารต้นทางที่ออกแบบ "ไม่มี VAT" แปลงไม่ได้
      if (quotation.IsVAT === "FALSE") {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "ใบเสนอราคานี้ออกแบบไม่มี VAT — ออกใบกำกับภาษีไม่ได้ (ใบกำกับภาษีต้องมี VAT 7% เสมอ)",
        });
      }

      const qLines = await sheets.getQuotationLines(input.quotationId);
      if (qLines.length === 0) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "ใบเสนอราคาไม่มีรายการสินค้า/บริการ",
        });
      }

      const customer = await sheets.getCustomerById(quotation.CustomerID);
      if (!customer) {
        throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบลูกค้า" });
      }

      const taxInvoiceId = GoogleSheetsService.generateId("TI");
      const docDate = input.docDate || todayBangkok();
      validateDocDate(docDate);
      await assertVatAllowed(ctx.org.orgId, true, "ใบกำกับภาษี"); // DOC-06

      const now = new Date().toISOString();

      try {
        await sheets.appendRowByHeaders(SHEET_TABS.TAX_INVOICES, {
          TaxInvoiceID: taxInvoiceId,
          DocNumber: "",
          DocDate: docDate,
          CustomerID: customer.CustomerID,
          CustomerNameSnapshot:
            quotation.CustomerNameSnapshot || customer.CustomerName,
          CustomerTaxIdSnapshot:
            quotation.CustomerTaxIdSnapshot || customer.TaxID || "",
          CustomerBranchSnapshot: branchLabelOf(
            customer.BranchType || "",
            customer.BranchNumber || "",
          ),
          // SALE-09: ที่อยู่ตาม ภ.พ.20 (Address) ก่อนที่อยู่ส่งบิลที่ใบเสนอราคา snapshot ไว้
          CustomerAddressSnapshot:
            customer.Address ||
            quotation.CustomerAddressSnapshot ||
            customer.BillingAddress ||
            "",
          SourceBillingID: "",
          SourceQuotationID: quotation.QuotationID,
          EventID: quotation.EventID || "",
          ProjectName: quotation.ProjectName || "",
          Status: "draft",
          Subtotal: parseFloat(quotation.Subtotal) || 0,
          DiscountAmount: parseFloat(quotation.DiscountAmount) || 0,
          VATAmount: parseFloat(quotation.VATAmount) || 0,
          VATIncluded: quotation.VATIncluded || "FALSE",
          GrandTotal: parseFloat(quotation.GrandTotal) || 0,
          // SALE-17: ใบออกแทนฉบับที่ยกเลิก → อ้างเลขฉบับเดิม + เหตุผล
          Notes: withReplacementNote(quotation.Notes || "", replacementNote(sameSourceTis)),
          PreparedBy: ctx.session.documentName || "", // ชื่อบนเอกสาร (ตั้งได้ที่ โปรไฟล์ของฉัน)
          PreparedByUserId: ctx.session.userId,
          IssuedAt: "",
          VoidedAt: "",
          VoidReason: "",
          CreditNoteID: "",
          CreatedAt: now,
          UpdatedAt: now,
          PdfUrl: "",
        });

        await sheets.appendRowsByHeaders(
          SHEET_TABS.TAX_INVOICE_LINES,
          qLines.map((ql, i) => ({
            LineID: GoogleSheetsService.generateId("TIL"),
            TaxInvoiceID: taxInvoiceId,
            LineNumber: i + 1,
            Description: ql.Description || "",
            ExpenseNature: "service",
            Quantity: parseFloat(ql.Quantity) || 0,
            UnitPrice: parseFloat(ql.UnitPrice) || 0,
            DiscountPercent: parseFloat(ql.DiscountPercent) || 0,
            LineTotal: parseFloat(ql.LineTotal) || 0,
            Notes: ql.Notes || "",
          }))
        );
      } catch (e) {
        try {
          await sheets.deleteById(
            SHEET_TABS.TAX_INVOICES,
            "TaxInvoiceID",
            taxInvoiceId,
          );
          await sheets.deleteRowsWhere(
            SHEET_TABS.TAX_INVOICE_LINES,
            "TaxInvoiceID",
            taxInvoiceId
          );
        } catch {
          /* ignore */
        }
        throw e;
      }

      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "create",
          entityType: "tax_invoice",
          entityRef: taxInvoiceId,
          summary: `สร้างใบกำกับภาษี draft จากใบเสนอราคา ${quotation.DocNumber}`,
        },
      });

      return { success: true, taxInvoiceId, existing: false as boolean };
      }, { ttlMs: 60_000 });
    }),

  /**
   * Record customer payment on an issued tax invoice (S25B Phase 2).
   *
   * Captures:
   *   - paidDate, paymentMethod, paymentEvidenceUrl
   *   - WHT (% + computed baht) — if customer ลูกค้าหัก ณ ที่จ่าย
   *   - adjustment amount (positive=เพิ่ม, negative=ลด) + optional note
   *   - netReceived (defaults to grandTotal − WHT − adjustment, but user can override)
   *   - whtCertUrl (optional — สามารถแนบทีหลังผ่าน attachWhtCert)
   *
   * Single-shot: re-calling overwrites previous payment record (no installments).
   * Once recorded, status stays "issued" (TI compliance is on issuance, not on
   * settlement). To reverse, void the TI.
   */
  recordPayment: featureProcedure("revenueModule", "manageTaxInvoices")
    .input(
      z.object({
        taxInvoiceId: z.string(),
        paidDate: z.string().min(1, "กรุณาระบุวันที่รับชำระ"),
        paymentMethod: z.enum(["cash", "transfer", "cheque"]),
        netReceived: z.number().min(0, "ยอดรับสุทธิต้องไม่ติดลบ"),
        whtPercent: z.number().min(0).max(15).default(0),
        whtAmount: z.number().min(0).default(0),
        adjustmentAmount: z.number().default(0), // can be negative
        adjustmentNote: z.string().max(500).optional(),
        paymentEvidenceUrl: z.string().optional(),
        whtCertUrl: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      // lock ต่อเอกสาร + อ่านสด (ไม่ใช้ cache 90 วิ) กันกดซ้ำ/2 คนพร้อมกันแล้วเขียนทับกัน (CO-04)
      const existing = await withLock(`billing:${ctx.org.orgId}:${input.taxInvoiceId}`, async () => {
        if (ctx.org.googleSpreadsheetId) {
          await invalidateTab(ctx.org.googleSpreadsheetId, SHEET_TABS.TAX_INVOICES);
        }
        const fresh = await sheets.getTaxInvoiceById(input.taxInvoiceId);
        if (!fresh) {
          throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบใบกำกับภาษี" });
        }
        if (fresh.Status !== "issued") {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `บันทึกการชำระเงินไม่ได้ — สถานะปัจจุบัน: ${fresh.Status} (ต้อง issued)`,
          });
        }
        // PRE-01 (CTRL-01): วันที่รับเงิน (ใหม่ และเดิมถ้าแก้ไข) ต้องไม่อยู่ในงวดที่ปิดแล้ว
        await assertPaymentDateOk(ctx.org.orgId, input.paidDate, fresh.PaidDate);

        const now = new Date().toISOString();
        await sheets.updateById(
          SHEET_TABS.TAX_INVOICES,
          "TaxInvoiceID",
          input.taxInvoiceId,
          {
            PaidAmount: round2(input.netReceived),
            PaidDate: input.paidDate,
            PaymentMethod: input.paymentMethod,
            PaymentWHTPercent: input.whtPercent,
            PaymentWHTAmount: round2(input.whtAmount),
            PaymentAdjustmentAmount: round2(input.adjustmentAmount),
            PaymentAdjustmentNote: input.adjustmentNote || "",
            PaymentEvidenceUrl: input.paymentEvidenceUrl || "",
            WHTCertUrl: input.whtCertUrl || fresh.WHTCertUrl || "",
            PaymentRecordedAt: now,
            UpdatedAt: now,
          },
        );
        return fresh;
      });

      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "update",
          entityType: "tax_invoice",
          entityRef: input.taxInvoiceId,
          summary: `บันทึกการชำระเงิน ${input.netReceived.toLocaleString()} บาท (${input.paymentMethod}) ใบกำกับภาษี ${existing.DocNumber}`,
        },
      });

      return { success: true, netReceived: input.netReceived };
    }),

  /**
   * Attach uploaded URL (evidence or WHT cert) to a tax invoice.
   * Used by the upload API route after the file is on Drive.
   */
  attachUploadedFile: featureProcedure("revenueModule", "manageTaxInvoices")
    .input(
      z.object({
        taxInvoiceId: z.string(),
        fileType: z.enum(["evidence", "whtCert"]),
        url: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      const existing = await sheets.getTaxInvoiceById(input.taxInvoiceId);
      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบใบกำกับภาษี" });
      }
      const updates: Record<string, string> = {
        UpdatedAt: new Date().toISOString(),
      };
      if (input.fileType === "evidence") {
        updates.PaymentEvidenceUrl = input.url;
      } else {
        updates.WHTCertUrl = input.url;
      }
      await sheets.updateById(
        SHEET_TABS.TAX_INVOICES,
        "TaxInvoiceID",
        input.taxInvoiceId,
        updates,
      );
      return { success: true };
    }),
});
