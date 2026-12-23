// ===========================================
// Aim Expense — Quotation Router (S23)
// ใบเสนอราคา CRUD + state transitions
// State machine: draft → sent → accepted | rejected | void  (+ converted in S24)
// ===========================================

import { byDocNumberDesc } from "@/lib/doc-number-order";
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
import { computeNextDocNumber, withDocNumberLock, docPeriod } from "../lib/doc-number";
import { assertVatAllowed } from "../lib/org-vat";
import { isDocInScope } from "../lib/doc-scope";
import { todayBangkok } from "@/lib/utils/date";
import { resolveIssuerBranch } from "../lib/issuer-branch";
import { customerBranchSnapshot, inheritCustomerBranch } from "@/lib/branch-label";
import { prisma } from "@/lib/prisma";
import { safeAuditLog } from "@/server/lib/audit";

// ===== Schemas =====

const QuotationLineInput = z.object({
  description: z.string().min(1, "กรุณากรอกรายละเอียด").max(500),
  quantity: z.number().min(0.01, "จำนวนต้องมากกว่า 0"),
  unit: z.string().trim().max(20, "หน่วยยาวไม่เกิน 20 ตัวอักษร").optional(), // UNIT-01 ไม่บังคับ
  unitPrice: z.number().min(0),
  discountPercent: z.number().min(0).max(100).default(0),
  notes: z.string().max(200).optional(),
});

const QuotationStatus = z.enum([
  "draft",
  "sent",
  "accepted",
  "rejected",
  "void",
  "converted",
]);

const QuotationCreateInput = z.object({
  docDate: z.string().min(1), // YYYY-MM-DD
  validUntil: z.string().min(1),
  customerId: z.string().min(1),
  branchId: z.string().optional(), // issuing branch — omit = HQ
  eventId: z.string().optional(),
  projectName: z.string().max(200).optional(),
  vatIncluded: z.boolean(),
  // false = ไม่มี VAT เลย (ธุรกิจไม่จดทะเบียน VAT) — default true เพื่อไม่กระทบ flow เดิม
  isVat: z.boolean().default(true),
  discountAmount: z.number().min(0).default(0),
  notes: z.string().max(1000).optional(),
  terms: z.string().max(1000).optional(),
  lines: z.array(QuotationLineInput).min(1, "ต้องมีอย่างน้อย 1 รายการ"),
});

// ===== Helpers =====

/**
 * Round to 2 decimal places (banker's rounding not needed — half-up acceptable for SME)
 */
function round2(n: number): number {
  return roundMoney(n); // RPT-09
}

/**
 * Compute totals from line items + VAT mode
 *
 * vatIncluded = false → ราคาเป็น net, บวก VAT 7% ทับ
 *   subtotal = sum(lineTotals) - discountAmount
 *   vatAmount = subtotal × 0.07
 *   grandTotal = subtotal + vatAmount
 *
 * vatIncluded = true → ราคารวม VAT แล้ว, ดึง VAT ออกมาแสดง
 *   grandTotalRaw = sum(lineTotals) - discountAmount  (this is the inclusive total)
 *   vatAmount = grandTotalRaw × 7/107
 *   subtotal = grandTotalRaw - vatAmount
 */
export function computeQuotationTotals(
  lines: { quantity: number; unitPrice: number; discountPercent: number }[],
  vatIncluded: boolean,
  discountAmount: number,
  isVat: boolean = true
): {
  lineTotals: number[];
  subtotal: number;
  vatAmount: number;
  grandTotal: number;
} {
  const lineTotals = lines.map((l) =>
    round2(l.quantity * l.unitPrice * (1 - l.discountPercent / 100))
  );
  const sumLines = lineTotals.reduce((a, b) => a + b, 0);

  // ไม่มี VAT (ธุรกิจไม่จด VAT) → ไม่มีบรรทัด VAT, GrandTotal = Subtotal
  if (!isVat) {
    const subtotal = round2(sumLines - discountAmount);
    return { lineTotals, subtotal, vatAmount: 0, grandTotal: subtotal };
  }

  if (vatIncluded) {
    const grandTotalRaw = round2(sumLines - discountAmount);
    const vatAmount = round2((grandTotalRaw * 7) / 107);
    const subtotal = round2(grandTotalRaw - vatAmount);
    return { lineTotals, subtotal, vatAmount, grandTotal: grandTotalRaw };
  } else {
    const subtotal = round2(sumLines - discountAmount);
    const vatAmount = round2(subtotal * 0.07);
    const grandTotal = round2(subtotal + vatAmount);
    return { lineTotals, subtotal, vatAmount, grandTotal };
  }
}

// ===== Output shape =====

function shapeHeader(r: Record<string, string>) {
  return {
    quotationId: r.QuotationID,
    docNumber: r.DocNumber,
    docDate: r.DocDate,
    validUntil: r.ValidUntil,
    customerId: r.CustomerID,
    customerNameSnapshot: r.CustomerNameSnapshot,
    customerTaxIdSnapshot: r.CustomerTaxIdSnapshot,
    customerAddressSnapshot: r.CustomerAddressSnapshot,
    status: (r.Status || "draft") as
      | "draft"
      | "sent"
      | "accepted"
      | "rejected"
      | "void"
      | "converted",
    eventId: r.EventID || "",
    projectName: r.ProjectName || "",
    subtotal: parseFloat(r.Subtotal) || 0,
    discountAmount: parseFloat(r.DiscountAmount) || 0,
    vatAmount: parseFloat(r.VATAmount) || 0,
    vatIncluded: r.VATIncluded === "TRUE" || r.VATIncluded === "true",
    // legacy rows (คอลัมน์ว่าง) = มี VAT
    isVat: r.IsVAT !== "FALSE",
    grandTotal: parseFloat(r.GrandTotal) || 0,
    notes: r.Notes || "",
    terms: r.Terms || "",
    preparedBy: r.PreparedBy || "",
    preparedByUserId: r.PreparedByUserId || "",
    createdAt: r.CreatedAt || "",
    updatedAt: r.UpdatedAt || "",
    pdfUrl: r.PdfUrl || "",
    pdfFor: r.PdfFor || "",
  };
}

function shapeLine(r: Record<string, string>) {
  return {
    lineId: r.LineID,
    quotationId: r.QuotationID,
    lineNumber: parseInt(r.LineNumber, 10) || 0,
    description: r.Description || "",
    quantity: parseFloat(r.Quantity) || 0,
    unit: r.Unit || "",
    unitPrice: parseFloat(r.UnitPrice) || 0,
    discountPercent: parseFloat(r.DiscountPercent) || 0,
    lineTotal: parseFloat(r.LineTotal) || 0,
    notes: r.Notes || "",
  };
}

/**
 * แก้วันที่เอกสารข้ามเดือนหลังมีเลขแล้ว → เลขยังเป็นของเดือนเดิม (ไม่ renumber เพราะเลขอาจถูก
 * ส่งให้ลูกค้าแล้ว) — คืนข้อความเตือนให้ UI แสดง; undefined = ไม่ต้องเตือน (DOC-07)
 */
function monthMoveWarning(
  oldDate: string | undefined,
  newDate: string,
  docNumber: string | undefined
): string | undefined {
  if (!docNumber || !oldDate) return undefined;
  const a = docPeriod(oldDate);
  const b = docPeriod(newDate);
  if (a.yyyy === b.yyyy && a.mm === b.mm) return undefined;
  return `วันที่เอกสารถูกย้ายไปเดือนอื่น แต่เลขที่ ${docNumber} ยังเป็นเลขรันของเดือนเดิม (${a.mm}/${a.yyyy})`;
}

// ===== Router =====

export const quotationRouter = router({
  list: featureProcedure("revenueModule")
    .input(
      z
        .object({
          status: QuotationStatus.optional(),
          customerId: z.string().optional(),
          from: z.string().optional(),
          to: z.string().optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      await ensureTabsCached(sheets, ctx.org.orgId);
      const all = await sheets.getQuotations();
      // project_manager เห็นเฉพาะเอกสารของโปรเจกต์ในขอบเขตตัวเอง หรือที่ตัวเองสร้าง (CO-07/CO-07b)

      const filtered = all.filter((r) => {
        if (!isDocInScope(ctx.org, ctx.session.userId, r.EventID, r.PreparedByUserId)) return false;
        if (input?.status && r.Status !== input.status) return false;
        if (input?.customerId && r.CustomerID !== input.customerId)
          return false;
        if (input?.from && r.DocDate < input.from) return false;
        if (input?.to && r.DocDate > input.to) return false;
        return true;
      });

      // SORT-01: เรียงตามเลขที่ใบเสนอราคา (ใหม่ → เก่า)
      filtered.sort(byDocNumberDesc());

      return filtered.map(shapeHeader);
    }),

  getById: featureProcedure("revenueModule")
    .input(z.object({ quotationId: z.string() }))
    .query(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      // batchGet — fetch header tab + lines tab in 1 HTTP call (saves ~50-100ms)
      const batch = await sheets.getAllBatch([
        SHEET_TABS.QUOTATIONS,
        SHEET_TABS.QUOTATION_LINES,
      ]);
      const header = (batch[SHEET_TABS.QUOTATIONS] || []).find(
        (r) => r.QuotationID === input.quotationId
      );
      if (!header) return null;
      // project_manager: นอกขอบเขตและไม่ใช่ของตัวเอง = ไม่พบ (CO-07/CO-07b)
      if (!isDocInScope(ctx.org, ctx.session.userId, header.EventID, header.PreparedByUserId)) {
        throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบใบเสนอราคา" });
      }
      const lines = (batch[SHEET_TABS.QUOTATION_LINES] || [])
        .filter((r) => r.QuotationID === input.quotationId)
        .sort(
          (a, b) =>
            (parseInt(a.LineNumber, 10) || 0) -
            (parseInt(b.LineNumber, 10) || 0)
        );
      return {
        // NAME-05: ผู้จัดทำ = ชื่อบนเอกสารปัจจุบันของคนออก (ตรงกับที่พิมพ์บนเอกสาร)
        header: { ...shapeHeader(header), preparedBy: await printedPreparerName(header) },
        lines: lines.map(shapeLine),
      };
    }),

  create: featureProcedure("revenueModule", "manageQuotations")
    .input(QuotationCreateInput)
    .mutation(async ({ ctx, input }) => {
      // org ไม่จด VAT ออกเอกสารมี VAT ไม่ได้ — บังคับฝั่ง server (DOC-06)
      await assertVatAllowed(ctx.org.orgId, input.isVat, "ใบเสนอราคา");
      const sheets = await getSheetsService(ctx.org.orgId);
      await ensureTabsCached(sheets, ctx.org.orgId);

      // 1. Snapshot customer
      const customer = await sheets.getCustomerById(input.customerId);
      if (!customer) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "ไม่พบลูกค้า",
        });
      }

      const quotationId = GoogleSheetsService.generateId("QT");
      let docNumber = "";

      const totals = computeQuotationTotals(
        input.lines,
        input.vatIncluded,
        input.discountAmount,
        input.isVat
      );

      // Snapshot issuing branch (HQ unless a branch is chosen)
      const issuer = await resolveIssuerBranch(ctx.org.orgId, input.branchId);

      const now = new Date().toISOString();

      // 2. Header write — wrap whole flow in try/catch + cleanup
      try {
        // เลขเอกสาร: อ่าน max สด + append header ภายใน lock ต่อ org/ประเภท/เดือน (DOC-03 / CO-04)
        docNumber = await withDocNumberLock(ctx.org.orgId, "QT", input.docDate, async () => {
          const no = await computeNextDocNumber(
            sheets,
            "QT",
            input.docDate,
            SHEET_TABS.QUOTATIONS,
            undefined,
            "DocNumber",
            { spreadsheetId: ctx.org.googleSpreadsheetId }
          );
          await sheets.appendRowByHeaders(SHEET_TABS.QUOTATIONS, {
            QuotationID: quotationId,
            DocNumber: no,
            DocDate: input.docDate,
            ValidUntil: input.validUntil,
            CustomerID: customer.CustomerID,
            CustomerNameSnapshot: customer.CustomerName || "",
            CustomerTaxIdSnapshot: customer.TaxID || "",
            ...customerBranchSnapshot(customer), // BRANCH-NAME
            CustomerAddressSnapshot: customer.Address || "",
            IssuerBranchSnapshot: issuer.branchLabel,
            IssuerAddressSnapshot: issuer.address,
            Status: "draft",
            EventID: input.eventId || "",
            ProjectName: input.projectName || "",
            Subtotal: totals.subtotal,
            DiscountAmount: input.discountAmount,
            VATAmount: totals.vatAmount,
            VATIncluded: input.vatIncluded ? "TRUE" : "FALSE",
            IsVAT: input.isVat ? "TRUE" : "FALSE",
            GrandTotal: totals.grandTotal,
            Notes: input.notes || "",
            Terms: input.terms || "",
            PreparedBy: ctx.session.documentName || "", // ชื่อบนเอกสาร (ตั้งได้ที่ โปรไฟล์ของฉัน)
            PreparedByUserId: ctx.session.userId,
            CreatedAt: now,
            UpdatedAt: now,
            PdfUrl: "",
          });
          return no;
        });

        // 3. Lines
        await sheets.appendRowsByHeaders(
          SHEET_TABS.QUOTATION_LINES,
          input.lines.map((l, i) => ({
            LineID: GoogleSheetsService.generateId("QTL"),
            QuotationID: quotationId,
            LineNumber: i + 1,
            Description: l.description,
            Quantity: l.quantity,
            Unit: l.unit || "",
            UnitPrice: l.unitPrice,
            DiscountPercent: l.discountPercent,
            LineTotal: totals.lineTotals[i],
            Notes: l.notes || "",
          }))
        );
      } catch (e) {
        // Cleanup: try to delete header to avoid orphan
        try {
          await sheets.deleteById(
            SHEET_TABS.QUOTATIONS,
            "QuotationID",
            quotationId
          );
          // Best-effort delete of any lines that were written
          await sheets.deleteRowsWhere(
            SHEET_TABS.QUOTATION_LINES,
            "QuotationID",
            quotationId
          );
        } catch {
          /* ignore cleanup errors */
        }
        throw e;
      }

      // 4. Audit
      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "create",
          entityType: "quotation",
          entityRef: quotationId,
          summary: `สร้างใบเสนอราคา ${docNumber}`,
        },
      });

      return { success: true, quotationId, docNumber };
    }),

  /**
   * Update — only allowed when Status === "draft"
   * Replace strategy: header update + delete-and-reinsert lines (simpler than diff)
   */
  update: featureProcedure("revenueModule", "manageQuotations")
    .input(
      z.object({ quotationId: z.string() }).merge(QuotationCreateInput)
    )
    .mutation(async ({ ctx, input }) => {
      await assertVatAllowed(ctx.org.orgId, input.isVat, "ใบเสนอราคา"); // DOC-06
      const sheets = await getSheetsService(ctx.org.orgId);
      await ensureTabsCached(sheets, ctx.org.orgId); // IsVAT column on older sheets
      const existing = await sheets.getQuotationById(input.quotationId);
      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบใบเสนอราคา" });
      }
      if (existing.Status !== "draft") {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `แก้ไขไม่ได้ — สถานะปัจจุบัน: ${existing.Status}`,
        });
      }

      const customer = await sheets.getCustomerById(input.customerId);
      if (!customer) {
        throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบลูกค้า" });
      }

      const totals = computeQuotationTotals(
        input.lines,
        input.vatIncluded,
        input.discountAmount,
        input.isVat
      );

      // Update header
      await sheets.updateById(
        SHEET_TABS.QUOTATIONS,
        "QuotationID",
        input.quotationId,
        {
          DocDate: input.docDate,
          ValidUntil: input.validUntil,
          CustomerID: customer.CustomerID,
          CustomerNameSnapshot: customer.CustomerName || "",
          CustomerTaxIdSnapshot: customer.TaxID || "",
          ...customerBranchSnapshot(customer), // BRANCH-NAME
          CustomerAddressSnapshot: customer.Address || "",
          EventID: input.eventId || "",
          ProjectName: input.projectName || "",
          Subtotal: totals.subtotal,
          DiscountAmount: input.discountAmount,
          VATAmount: totals.vatAmount,
          VATIncluded: input.vatIncluded ? "TRUE" : "FALSE",
          IsVAT: input.isVat ? "TRUE" : "FALSE",
          GrandTotal: totals.grandTotal,
          Notes: input.notes || "",
          Terms: input.terms || "",
          UpdatedAt: new Date().toISOString(),
        }
      );

      // Delete existing lines + reinsert
      await sheets.deleteRowsWhere(
            SHEET_TABS.QUOTATION_LINES,
            "QuotationID",
            input.quotationId
          );
      await sheets.appendRowsByHeaders(
          SHEET_TABS.QUOTATION_LINES,
          input.lines.map((l, i) => ({
          LineID: GoogleSheetsService.generateId("QTL"),
          QuotationID: input.quotationId,
          LineNumber: i + 1,
          Description: l.description,
          Quantity: l.quantity,
          Unit: l.unit || "",
          UnitPrice: l.unitPrice,
          DiscountPercent: l.discountPercent,
          LineTotal: totals.lineTotals[i],
          Notes: l.notes || "",
        }))
        );

      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "update",
          entityType: "quotation",
          entityRef: input.quotationId,
          summary: `แก้ไขใบเสนอราคา ${existing.DocNumber}`,
        },
      });

      // ย้าย DocDate ข้ามเดือนหลังมีเลขแล้ว: คงเลขเดิม (เลขรันเป็นของเดือนที่ออก) แต่เตือนผู้ใช้ (DOC-07)
      return { success: true, warning: monthMoveWarning(existing.DocDate, input.docDate, existing.DocNumber) };
    }),

  // ===== State transitions =====

  send: featureProcedure("revenueModule", "manageQuotations")
    .input(z.object({ quotationId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return transitionStatus(ctx, input.quotationId, "draft", "sent", "ส่ง");
    }),

  accept: featureProcedure("revenueModule", "manageQuotations")
    .input(z.object({ quotationId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return transitionStatus(
        ctx,
        input.quotationId,
        "sent",
        "accepted",
        "ลูกค้ายืนยัน"
      );
    }),

  reject: featureProcedure("revenueModule", "manageQuotations")
    .input(z.object({ quotationId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return transitionStatus(
        ctx,
        input.quotationId,
        "sent",
        "rejected",
        "ลูกค้าปฏิเสธ"
      );
    }),

  void: featureProcedure("revenueModule", "manageQuotations")
    .input(z.object({ quotationId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      const existing = await sheets.getQuotationById(input.quotationId);
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "ไม่พบใบเสนอราคา",
        });
      }
      if (existing.Status === "void" || existing.Status === "converted") {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `ยกเลิกไม่ได้ — สถานะปัจจุบัน: ${existing.Status}`,
        });
      }
      await sheets.updateById(
        SHEET_TABS.QUOTATIONS,
        "QuotationID",
        input.quotationId,
        {
          Status: "void",
          UpdatedAt: new Date().toISOString(),
        }
      );
      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "update",
          entityType: "quotation",
          entityRef: input.quotationId,
          summary: `ยกเลิกใบเสนอราคา ${existing.DocNumber}`,
        },
      });
      return { success: true };
    }),

  /**
   * Convert accepted quotation → billing
   *
   * - Quotation ต้องอยู่ใน status "accepted"
   * - สร้าง Billing header + lines copy จาก quotation (ลูกค้า + lines + totals)
   * - SourceQuotationID = quotation.QuotationID
   * - DueDate ใช้ input (default = docDate + 30 days)
   * - WHTPercent ใช้ input (default = customer.DefaultWHTPercent)
   * - Mark quotation Status = "converted" (lock)
   * - Audit log ทั้ง 2 entries (billing.create + quotation.converted)
   *
   * Permission: manageBillings (ไม่ใช่ manageQuotations) — เพราะคนที่ทำ billing
   * จะเป็นคนตัดสินใจค่าจ่าย แม้ quotation อาจจะถูกสร้างโดยคนอื่น
   */
  convertToBilling: featureProcedure("revenueModule", "manageBillings")
    .input(
      z.object({
        quotationId: z.string(),
        docDate: z.string().min(1).optional(), // default = today
        dueDate: z.string().min(1), // required
        whtPercent: z.number().min(0).max(15).optional(), // default = customer
      })
    )
    .mutation(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      await ensureTabsCached(sheets, ctx.org.orgId);

      const q = await sheets.getQuotationById(input.quotationId);
      if (!q) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "ไม่พบใบเสนอราคา",
        });
      }
      if (q.Status !== "accepted") {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `ใบเสนอราคาต้องอยู่ในสถานะ accepted (ปัจจุบัน: ${q.Status})`,
        });
      }

      const customer = await sheets.getCustomerById(q.CustomerID);
      if (!customer) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "ไม่พบลูกค้าของใบเสนอราคานี้",
        });
      }

      const qLines = await sheets.getQuotationLines(input.quotationId);
      qLines.sort(
        (a, b) =>
          (parseInt(a.LineNumber, 10) || 0) -
          (parseInt(b.LineNumber, 10) || 0)
      );

      // Build totals from existing quotation values (don't recompute — preserve)
      const subtotal = parseFloat(q.Subtotal) || 0;
      const discountAmount = parseFloat(q.DiscountAmount) || 0;
      const vatAmount = parseFloat(q.VATAmount) || 0;
      const grandTotal = parseFloat(q.GrandTotal) || 0;
      const vatIncluded = q.VATIncluded === "TRUE" || q.VATIncluded === "true";
      const isVat = q.IsVAT !== "FALSE";
      // SALE-12: ด่าน VAT เดียวกับ create/update (DOC-06) — org ที่ไม่ได้จด VAT แปลงใบเสนอราคาที่มี VAT
      // (รวมแถวเก่าที่ IsVAT ว่าง = มี VAT) เป็นใบวางบิล/ใบเสร็จที่เก็บ VAT ไม่ได้ (ม.86/13, ม.90/4)
      await assertVatAllowed(ctx.org.orgId, isVat, "ใบวางบิล");
      // parseFloat("") = NaN และ `NaN ?? 0` ยังเป็น NaN → กันด้วย Number.isFinite (DOC-07)
      const customerWht = parseFloat(customer.DefaultWHTPercent);
      const whtPercent =
        input.whtPercent ?? (Number.isFinite(customerWht) ? customerWht : 0);
      const whtAmount = roundMoney(((subtotal * whtPercent) / 100));
      const amountReceivable = roundMoney((grandTotal - whtAmount));

      const billingId = GoogleSheetsService.generateId("BIL");
      const docDate = input.docDate || todayBangkok(); // DOC-05
      let docNumber = "";

      const now = new Date().toISOString();

      try {
        // เลขเอกสาร: อ่าน max สด + append header ภายใน lock ต่อ org/ประเภท/เดือน (DOC-03 / CO-04)
        docNumber = await withDocNumberLock(ctx.org.orgId, "BIL", docDate, async () => {
          const no = await computeNextDocNumber(
            sheets,
            "BIL",
            docDate,
            SHEET_TABS.BILLINGS,
            undefined,
            "DocNumber",
            { spreadsheetId: ctx.org.googleSpreadsheetId }
          );
          await sheets.appendRowByHeaders(SHEET_TABS.BILLINGS, {
            BillingID: billingId,
            DocNumber: no,
            DocDate: docDate,
            DueDate: input.dueDate,
            CustomerID: customer.CustomerID,
            CustomerNameSnapshot: q.CustomerNameSnapshot || customer.CustomerName,
            CustomerTaxIdSnapshot:
              q.CustomerTaxIdSnapshot || customer.TaxID || "",
            ...inheritCustomerBranch(q, customer), // BRANCH-NAME
            CustomerAddressSnapshot:
              q.CustomerAddressSnapshot ||
              customer.BillingAddress ||
              customer.Address ||
              "",
            // BRANCH-NAME: ใบวางบิลจากใบเสนอราคา = สาขาผู้ออกเดียวกับใบเสนอราคา
            IssuerBranchSnapshot: q.IssuerBranchSnapshot || "",
            IssuerAddressSnapshot: q.IssuerAddressSnapshot || "",
            SourceQuotationID: q.QuotationID,
            EventID: q.EventID || "",
            ProjectName: q.ProjectName || "",
            Status: "draft",
            Subtotal: subtotal,
            DiscountAmount: discountAmount,
            VATAmount: vatAmount,
            VATIncluded: vatIncluded ? "TRUE" : "FALSE",
            IsVAT: isVat ? "TRUE" : "FALSE",
            WHTPercent: whtPercent,
            WHTAmount: whtAmount,
            GrandTotal: grandTotal,
            AmountReceivable: amountReceivable,
            PaidAmount: 0,
            PaidDate: "",
            PaymentMethod: "",
            BankAccountID: "",
            Notes: q.Notes || "",
            Terms: q.Terms || "",
            PreparedBy: ctx.session.documentName || "", // ชื่อบนเอกสาร (ตั้งได้ที่ โปรไฟล์ของฉัน)
            PreparedByUserId: ctx.session.userId,
            CreatedAt: now,
            UpdatedAt: now,
            PdfUrl: "",
          });
          return no;
        });

        await sheets.appendRowsByHeaders(
          SHEET_TABS.BILLING_LINES,
          qLines.map((ql, i) => ({
            LineID: GoogleSheetsService.generateId("BILL"),
            BillingID: billingId,
            LineNumber: i + 1,
            Description: ql.Description || "",
            Quantity: parseFloat(ql.Quantity) || 0,
            Unit: ql.Unit || "",
            UnitPrice: parseFloat(ql.UnitPrice) || 0,
            DiscountPercent: parseFloat(ql.DiscountPercent) || 0,
            LineTotal: parseFloat(ql.LineTotal) || 0,
            Notes: ql.Notes || "",
          }))
        );
      } catch (e) {
        // Cleanup orphan billing
        try {
          await sheets.deleteById(SHEET_TABS.BILLINGS, "BillingID", billingId);
          await sheets.deleteRowsWhere(
            SHEET_TABS.BILLING_LINES,
            "BillingID",
            billingId
          );
        } catch {
          /* ignore */
        }
        throw e;
      }

      // Mark quotation as converted (locks it from further state changes)
      await sheets.updateById(
        SHEET_TABS.QUOTATIONS,
        "QuotationID",
        input.quotationId,
        {
          Status: "converted",
          UpdatedAt: new Date().toISOString(),
        }
      );

      // Audit (2 entries)
      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "create",
          entityType: "billing",
          entityRef: billingId,
          summary: `สร้างใบวางบิล ${docNumber} จากใบเสนอราคา ${q.DocNumber}`,
        },
      });
      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "update",
          entityType: "quotation",
          entityRef: input.quotationId,
          summary: `แปลงใบเสนอราคา ${q.DocNumber} → ใบวางบิล ${docNumber}`,
        },
      });

      return { success: true, billingId, docNumber };
    }),
});

// ===== Helper: state transition =====

async function transitionStatus(
  ctx: { org: { orgId: string }; session: { userId: string } },
  quotationId: string,
  expected: string,
  next: string,
  actionLabel: string
) {
  const sheets = await getSheetsService(ctx.org.orgId);
  const existing = await sheets.getQuotationById(quotationId);
  if (!existing) {
    throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบใบเสนอราคา" });
  }
  if (existing.Status !== expected) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `${actionLabel}ไม่ได้ — สถานะปัจจุบัน: ${existing.Status}`,
    });
  }
  await sheets.updateById(SHEET_TABS.QUOTATIONS, "QuotationID", quotationId, {
    Status: next,
    UpdatedAt: new Date().toISOString(),
  });
  await safeAuditLog({
    data: {
      orgId: ctx.org.orgId,
      userId: ctx.session.userId,
      action: "update",
      entityType: "quotation",
      entityRef: quotationId,
      summary: `${actionLabel}ใบเสนอราคา ${existing.DocNumber} (${expected} → ${next})`,
    },
  });
  return { success: true };
}
