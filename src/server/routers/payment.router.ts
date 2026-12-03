// ===========================================
// Aim Expense — Payment Router
// CRUD รายการจ่าย + calc + approve + mark paid + clear reconciliation
// ===========================================

import { roundMoney } from "@/lib/money";
import { z } from "zod";
import { router, orgProcedure, permissionProcedure } from "../trpc";
import { getSheetsService, ensureTabsCached } from "../lib/sheets-context";
import { GoogleSheetsService, SHEET_TABS } from "../services/google-sheets.service";
import { prisma } from "@/lib/prisma";
import { calculatePayment, assertVatOverride } from "@/lib/calculations";
import { TRPCError } from "@trpc/server";
import { scopedEventIds } from "@/lib/permissions";
import { todayBangkok } from "@/lib/utils/date";
import { autoSaveWhtCert } from "../lib/wht-cert-pdf";
import { safeAuditLog } from "@/server/lib/audit";
import { materialChanges, statusAfterReapproval, reapprovalSnapshot, revertReapproval } from "@/lib/payment-reapproval";
import { NON_DEDUCTIBLE_VALUES, resolveNonDeductibleVat } from "@/lib/input-vat-rules";
import { findDuplicateBills, duplicateWarningText } from "@/lib/duplicate-bill";
import { assertPeriodOpen, assertPaymentPeriodOpen, getClosedThrough } from "../lib/period-lock";
import { canApprovePayments, initialPaymentStatus, selfApprovalViolations, nextReapprovalBy } from "@/lib/approval-policy";
import { vatClaimMonthFor, lateClaimPatch } from "@/lib/period-close";
import { activePurchaseNotes } from "@/lib/purchase-note";

const PaymentInputSchema = z.object({
  eventId: z.string().min(1),
  payeeId: z.string().min(1),
  expenseType: z.enum(["team", "account"]),
  companyBankId: z.string().optional(),
  invoiceNumber: z.string().max(50).optional(),
  description: z.string().min(1, "กรอกรายละเอียด").max(500),
  costPerUnit: z.number().min(0),
  days: z.number().min(1).default(1),
  numberOfPeople: z.number().min(1).default(1),
  pctWTH: z.number().min(0).max(100).default(0),
  // WHT-19: ประเภทหัก ณ ที่จ่ายที่เลือก (id ใน lib/wth-types) — ใช้พิมพ์ประเภทเงินได้บน 50 ทวิ
  wthTypeId: z.string().max(40).optional(),
  isVatPayee: z.boolean().default(false),
  // PUR-02: VAT ตามใบกำกับจริง (ไม่ส่ง = 7% ของฐาน)
  vatAmount: z.number().min(0).optional(),
  dueDate: z.string().min(1),
  notes: z.string().max(1000).optional(),
  // ===== R5: Tax compliance fields =====
  // PUR-04: tax_invoice_abbr = ใบกำกับภาษีอย่างย่อ (ขอคืน VAT ไม่ได้ ม.82/5(6))
  documentType: z.enum(["receipt", "tax_invoice", "tax_invoice_abbr", "id_card", "substitute_receipt"]).optional(),
  // PUR-03: ภาษีซื้อต้องห้าม (ม.82/5) — "" = ขอคืนได้ · หมวดค่ารับรองถูกบังคับเป็นต้องห้ามเสมอ
  nonDeductibleVat: z.enum(["", ...NON_DEDUCTIBLE_VALUES]).optional(),
  expenseNature: z.enum(["goods", "service"]).optional(),
  categoryMain: z.string().max(100).optional(),
  categorySub: z.string().max(100).optional(),
  requesterName: z.string().max(100).optional(),
  // ===== Approval flow: skip approval for expense recording =====
  // "pending" = ตั้งเบิก (ต้องอนุมัติ), "paid" = บันทึกค่าใช้จ่าย (จ่ายแล้ว ข้ามอนุมัติ)
  initialStatus: z.enum(["pending", "paid"]).default("pending"),
  // วันที่จ่ายเงินจริง (YYYY-MM-DD) สำหรับ "บันทึกค่าใช้จ่าย" — ปกติคือวันที่ตามใบเสร็จ
  // ไม่ส่ง = วันนี้ · ใช้ออกหนังสือรับรองหัก ณ ที่จ่าย และลงงวดรายงานภาษี
  paymentDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  // PUR-06b: รายการที่เพิ่งสร้างจากใบเดียวกัน (แยกหลายบรรทัด) — ไม่นับเป็นบิลซ้ำ
  excludeDuplicateOf: z.array(z.string()).max(50).optional(),
});

/** CTRL-04b: สมาชิกคนอื่น (active) ที่อนุมัติรายการจ่ายได้ — 0 = องค์กรมีผู้อนุมัติคนเดียว (อนุมัติเองได้) */
async function otherApproverCount(orgId: string, selfUserId: string): Promise<number> {
  const members = await prisma.orgMember.findMany({
    where: { orgId, status: "active", userId: { not: selfUserId } },
    select: { userId: true, role: true },
  });
  if (members.length === 0) return 0;
  const perms = await prisma.userPermission.findMany({
    where: { orgId, userId: { in: members.map((m) => m.userId) }, approvePayments: true },
    select: { userId: true },
  });
  const withPerm = new Set(perms.map((p) => p.userId));
  return members.filter((m) => m.role === "admin" || withPerm.has(m.userId)).length;
}

/** PUR-11: ห้ามยกเลิก/ลบรายการที่ยังมีใบลด/เพิ่มหนี้จากผู้ขายอ้างอยู่ (ยกเลิกใบเหล่านั้นก่อน) */
async function assertNoActivePurchaseNotes(sheets: GoogleSheetsService, paymentIds: string[]): Promise<void> {
  const notes = await sheets.getAll(SHEET_TABS.PURCHASE_NOTES).catch(() => [] as Record<string, string>[]);
  const hit = paymentIds.flatMap((id) => activePurchaseNotes(notes, id));
  if (hit.length > 0) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `รายการนี้มีใบลด/เพิ่มหนี้จากผู้ขายอ้างอยู่ (${hit
        .slice(0, 3)
        .map((n) => n.VendorDocNumber || n.NoteID)
        .join(", ")}) — ยกเลิกใบเหล่านั้นก่อน`,
    });
  }
}

function toPaymentRow(payment: Record<string, string>) {
  const ttl = parseFloat(payment.TTLAmount) || 0;
  const wth = parseFloat(payment.WTHAmount) || 0;
  const vat = parseFloat(payment.VATAmount) || 0;
  const gttl = parseFloat(payment.GTTLAmount) || 0;
  return {
    paymentId: payment.PaymentID,
    eventId: payment.EventID,
    payeeId: payment.PayeeID,
    expenseType: (payment.ExpenseType as "team" | "account") || "account",
    companyBankId: payment.CompanyBankID || "",
    invoiceNumber: payment.InvoiceNumber || "",
    invoiceFileUrl: payment.InvoiceFileURL || "",
    description: payment.Description || "",
    costPerUnit: parseFloat(payment.CostPerUnit) || 0,
    days: parseInt(payment.Days || "1", 10) || 1,
    numberOfPeople: parseInt(payment.NoOfPPL || "1", 10) || 1,
    ttlAmount: ttl,
    pctWTH: parseFloat(payment.PctWTH) || 0,
    wthTypeId: payment.WthTypeId || "",
    wthAmount: wth,
    vatAmount: vat,
    gttlAmount: gttl,
    status: (payment.Status as "pending" | "approved" | "paid" | "rejected" | "cleared" | "cancelled") || "pending",
    paymentDate: payment.PaymentDate || "",
    dueDate: payment.DueDate || "",
    approvedBy: payment.ApprovedBy || "",
    approvedAt: payment.ApprovedAt || "",
    paidAt: payment.PaidAt || "",
    batchId: payment.BatchID || "",
    isCleared: payment.IsCleared === "TRUE",
    clearedAt: payment.ClearedAt || "",
    receiptUrl: payment.ReceiptURL || "",
    receiptNumber: payment.ReceiptNumber || "",
    receiptDate: payment.ReceiptDate || "",
    // R5: tax fields
    documentType: (payment.DocumentType as "receipt" | "tax_invoice" | "") || "",
    expenseNature: (payment.ExpenseNature as "goods" | "service" | "") || "",
    categoryMain: payment.CategoryMain || "",
    categorySub: payment.CategorySub || "",
    requesterName: payment.RequesterName || "",
    vendorTaxIdSnapshot: payment.VendorTaxIdSnapshot || "",
    vendorBranchInfo: payment.VendorBranchInfo || "",
    actualExpense: parseFloat(payment.ActualExpense) || 0,
    generatedDocUrl: payment.GeneratedDocUrl || "",
    // CTRL-04: รออนุมัติใหม่หลังแก้ (สถานะเดิม) · PUR-03: ภาษีซื้อต้องห้าม · PUR-06: อาจซ้ำกับ
    reapprovalOf: payment.ReapprovalOf || "",
    approveTo: payment.ApproveTo || "", // CTRL-04b
    reapprovalBy: payment.ReapprovalBy || "", // CTRL-04e: หน้าอนุมัติรู้ว่ารายการไหนอนุมัติเองไม่ได้
    lineSenderId: payment.LineSenderId || "",
    vatClaimMonth: payment.VatClaimMonth || "", // PUR-08
    // CTRL-15: ยอดจ่ายก่อนแก้ (ปฏิเสธ = คืนยอดนี้)
    reapprovalPrevAmount: (() => {
      try {
        return parseFloat(JSON.parse(payment.ReapprovalSnapshot || "{}").GTTLAmount) || 0;
      } catch {
        return 0;
      }
    })(),
    nonDeductibleVat: payment.NonDeductibleVat || "",
    duplicateOf: payment.DuplicateOf || "",
    generatedDocType: payment.GeneratedDocType || "",
    notes: payment.Notes || "",
    createdAt: payment.CreatedAt || "",
    createdBy: payment.CreatedBy || "",
    createdByUserId: payment.CreatedByUserId || "", // R6: ownership check
    updatedAt: payment.UpdatedAt || "",
  };
}

/**
 * Project-manager write scope.
 *
 * PM has updatePayments/deletePayments enabled (the capability gate), but a PM
 * may only write a payment that is inside one of their assigned events
 * (ctx.org.eventScope) AND is either:
 *   (a) a team expense (ExpenseType === "team") — e.g. submitted via LINE group, or
 *   (b) a row the PM created themselves (their own ตั้งเบิก, any expense type).
 *
 * All other roles are unaffected — this is a no-op unless role is
 * project_manager. Throws FORBIDDEN when out of scope.
 *
 * Pass `eventId` to enforce the assigned-scope check. Pass `expenseType`
 * (+ optionally `createdByUserId`) to enforce the team-or-own check. Omit a
 * field to skip its check — e.g. on create we only check scope, since a PM may
 * record either expense type for their own project.
 */
function assertPmWriteScope(
  ctx: { org: { role: string; eventScope: string[] }; session: { userId: string } },
  opts: { eventId?: string; expenseType?: string; createdByUserId?: string },
): void {
  if (ctx.org.role !== "project_manager") return;

  if (opts.eventId !== undefined) {
    const inScope = ctx.org.eventScope.includes((opts.eventId || "").trim());
    if (!inScope) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "Project Manager จัดการได้เฉพาะโปรเจกต์ที่ได้รับมอบหมายเท่านั้น",
      });
    }
  }

  if (opts.expenseType !== undefined) {
    const isTeam = opts.expenseType === "team";
    const isOwner =
      !!opts.createdByUserId && opts.createdByUserId === ctx.session.userId;
    if (!isTeam && !isOwner) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "Project Manager จัดการได้เฉพาะรายการ Team Expense หรือรายการที่ตัวเองสร้างเท่านั้น",
      });
    }
  }
}

export const paymentRouter = router({
  list: orgProcedure
    .input(
      z.object({
        eventId: z.string().optional(),
        payeeId: z.string().optional(),
        status: z.string().optional(),
        expenseType: z.enum(["team", "account"]).optional(),
        companyBankId: z.string().optional(),
        dueDate: z.string().optional(),
        dueDateFrom: z.string().optional(),
        dueDateTo: z.string().optional(),
        paymentDate: z.string().optional(),
        paymentDateFrom: z.string().optional(),
        paymentDateTo: z.string().optional(),
      }).optional()
    )
    .query(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      await ensureTabsCached(sheets, ctx.org.orgId);

      let payments = await sheets.getPayments();

      // Project-scoped roles only see payments in their assigned events.
      const scope = scopedEventIds(ctx.org);
      if (scope !== null)
        payments = payments.filter((p) => scope.includes((p.EventID || "").trim()));

      if (input?.eventId) payments = payments.filter((p) => p.EventID === input.eventId);
      if (input?.payeeId) payments = payments.filter((p) => p.PayeeID === input.payeeId);
      if (input?.status) payments = payments.filter((p) => p.Status === input.status);
      if (input?.expenseType)
        payments = payments.filter((p) => (p.ExpenseType || "account") === input.expenseType);
      if (input?.companyBankId)
        payments = payments.filter((p) => p.CompanyBankID === input.companyBankId);
      if (input?.dueDate) payments = payments.filter((p) => p.DueDate === input.dueDate);
      if (input?.dueDateFrom)
        payments = payments.filter((p) => p.DueDate >= input.dueDateFrom!);
      if (input?.dueDateTo)
        payments = payments.filter((p) => p.DueDate <= input.dueDateTo!);
      if (input?.paymentDate)
        payments = payments.filter((p) => p.PaymentDate === input.paymentDate);
      if (input?.paymentDateFrom)
        payments = payments.filter((p) => p.PaymentDate >= input.paymentDateFrom!);
      if (input?.paymentDateTo)
        payments = payments.filter((p) => p.PaymentDate <= input.paymentDateTo!);

      return payments.map(toPaymentRow);
    }),

  getById: orgProcedure
    .input(z.object({ paymentId: z.string() }))
    .query(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      const p = await sheets.getById(SHEET_TABS.PAYMENTS, "PaymentID", input.paymentId);
      if (!p) return null;
      // Project-scoped roles can't open payments outside their assigned events.
      const scope = scopedEventIds(ctx.org);
      if (scope !== null && !scope.includes((p.EventID || "").trim())) return null;
      return toPaymentRow(p);
    }),

  preview: orgProcedure
    .input(z.object({
      costPerUnit: z.number().min(0),
      days: z.number().min(1).default(1),
      numberOfPeople: z.number().min(1).default(1),
      pctWTH: z.number().min(0).max(100).default(0),
      isVatPayee: z.boolean().default(false),
    }))
    .query(({ input }) => calculatePayment(input)),

  create: permissionProcedure("updatePayments")
    .input(PaymentInputSchema)
    .mutation(async ({ ctx, input }) => {
      if (input.expenseType === "account" && !input.companyBankId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Account Expense ต้องเลือกบัญชีต้นทาง",
        });
      }

      // PM may only record into their assigned events.
      assertPmWriteScope(ctx, { eventId: input.eventId });
      // CTRL-01: บันทึกค่าใช้จ่ายที่จ่ายแล้ว (เข้ารายงานทันที) ลงงวดที่ปิดแล้วไม่ได้
      if (input.initialStatus === "paid") {
        await assertPeriodOpen(ctx.org.orgId, input.paymentDate || todayBangkok(), "บันทึกค่าใช้จ่าย");
      }
      // PUR-15: ใบรับรองแทนใบเสร็จ (ผู้ขายไม่ออกเอกสาร) ขอคืน VAT ไม่ได้
      if (input.documentType === "substitute_receipt" && input.isVatPayee) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "ใบรับรองแทนใบเสร็จรับเงินไม่มี VAT — ยกเลิกการติ๊ก VAT" });
      }

      const sheets = await getSheetsService(ctx.org.orgId);
      await ensureTabsCached(sheets, ctx.org.orgId);

      const calc = calculatePayment({
        costPerUnit: input.costPerUnit,
        days: input.days,
        numberOfPeople: input.numberOfPeople,
        pctWTH: input.pctWTH,
        isVatPayee: input.isVatPayee,
        vatOverride: input.isVatPayee ? input.vatAmount : undefined,
      });
      if (input.isVatPayee && input.vatAmount !== undefined) assertVatOverride(calc.ttlAmount, input.vatAmount);

      // R5: snapshot vendor info from Payee (กันข้อมูลเปลี่ยนภายหลัง)
      let vendorTaxIdSnapshot = "";
      let vendorBranchInfo = "";
      try {
        const payee = await sheets.getById(SHEET_TABS.PAYEES, "PayeeID", input.payeeId);
        if (payee) {
          vendorTaxIdSnapshot = payee.TaxID || "";
          if (payee.BranchType === "Branch" && payee.BranchNumber) {
            vendorBranchInfo = `สาขา ${payee.BranchNumber}`;
          } else if (payee.BranchType === "HQ") {
            vendorBranchInfo = "สำนักงานใหญ่";
          }
        }
      } catch {
        // best-effort — skip if payee lookup fails
      }

      // PUR-06: บิลซ้ำ (เลขผู้ขาย + เลขที่เอกสาร) → เตือน ไม่บล็อก · อ่านไม่ได้ = ข้าม (ไม่ล้มการบันทึก)
      let duplicates: ReturnType<typeof findDuplicateBills> = [];
      try {
        duplicates = findDuplicateBills(await sheets.getPayments(), {
          vendorTaxId: vendorTaxIdSnapshot,
          docNumbers: [input.invoiceNumber],
          excludePaymentIds: input.excludeDuplicateOf,
        });
      } catch (err) {
        console.warn("[payment.create] duplicate check skipped", err);
      }

      const paymentId = GoogleSheetsService.generateId("PMT");
      const now = new Date().toISOString();
      // CTRL-04b: "บันทึกค่าใช้จ่าย (จ่ายแล้ว)" ข้ามอนุมัติได้เฉพาะผู้มีสิทธิ์อนุมัติ
      // ไม่มีสิทธิ์ → รออนุมัติ (ApproveTo=paid) อนุมัติแล้วเป็นจ่ายแล้วตามวันที่จ่ายเดิม
      const { status, approveTo } = initialPaymentStatus(
        input.initialStatus || "pending",
        canApprovePayments(ctx.org.role, ctx.org.permissions),
      );
      const isPaidDirect = status === "paid";
      // วันที่จ่าย/วันที่ใบเสร็จที่ผู้ใช้กรอก — เก็บไว้ทั้งกรณีจ่ายแล้วทันทีและรออนุมัติแบบจ่ายแล้ว
      const paidRequested = input.initialStatus === "paid";

      // ใช้ appendRowByHeaders เพื่อ map ตาม column name ใน Sheet จริง
      // (ป้องกัน column misalignment ถ้า Sheet order ไม่ตรงกับ SHEET_HEADERS)
      await sheets.appendRowByHeaders(SHEET_TABS.PAYMENTS, {
        PaymentID: paymentId,
        EventID: input.eventId,
        PayeeID: input.payeeId,
        ExpenseType: input.expenseType,
        CompanyBankID: input.companyBankId || "",
        InvoiceNumber: input.invoiceNumber || "",
        InvoiceFileURL: "",
        Description: input.description,
        CostPerUnit: input.costPerUnit,
        Days: input.days,
        NoOfPPL: input.numberOfPeople,
        TTLAmount: calc.ttlAmount,
        PctWTH: input.pctWTH,
        WthTypeId: input.pctWTH > 0 ? input.wthTypeId || "" : "",
        WTHAmount: calc.wthAmount,
        VATAmount: calc.vatAmount,
        GTTLAmount: calc.gttlAmount,
        Status: status,
        // วันที่จ่ายเงิน = วันที่ตามเอกสาร/ใบเสร็จที่ผู้ใช้กรอก (ไม่ใช่วันที่คีย์รายการ)
        PaymentDate: paidRequested ? input.paymentDate || todayBangkok() : "",
        DueDate: input.dueDate,
        ApprovedBy: isPaidDirect ? ctx.session.documentName : "", // ชื่อบนเอกสาร
        ApprovedAt: isPaidDirect ? now : "",
        PaidAt: isPaidDirect ? now : "",
        BatchID: "",
        IsCleared: "FALSE",
        ClearedAt: "",
        ReceiptURL: "",
        ReceiptNumber: "",
        ReceiptDate: paidRequested ? input.paymentDate || "" : "",
        ApproveTo: approveTo, // CTRL-04b
        // R5: tax compliance fields
        DocumentType: input.documentType || "",
        NonDeductibleVat: resolveNonDeductibleVat(input.categoryMain, input.nonDeductibleVat), // PUR-03
        ExpenseNature: input.expenseNature || "",
        CategoryMain: input.categoryMain || "",
        CategorySub: input.categorySub || "",
        RequesterName: input.requesterName || ctx.session.documentName,
        VendorTaxIdSnapshot: vendorTaxIdSnapshot,
        VendorBranchInfo: vendorBranchInfo,
        Notes: input.notes || "",
        DuplicateOf: duplicates.map((d) => d.paymentId).join(","), // PUR-06
        CreatedAt: now,
        CreatedBy: ctx.session.displayName,
        CreatedByUserId: ctx.session.userId, // R6: stable userId for ownership check
        UpdatedAt: now,
      });

      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "create",
          entityType: "payment",
          entityRef: paymentId,
          summary: `${isPaidDirect ? "บันทึกค่าใช้จ่าย" : approveTo ? "บันทึกค่าใช้จ่าย (รออนุมัติ — ไม่มีสิทธิ์อนุมัติ)" : "ตั้งเบิก"} ${calc.gttlAmount.toLocaleString()} บาท (${input.expenseType === "team" ? "เบิกสด" : "โอนบัญชี"})`,
        },
      });

      // spec: 50 ทวิ บันทึกลง Drive อัตโนมัติ (ข้ามเองถ้าไม่มี WHT/ยังไม่มีวันที่/มีไฟล์แล้ว — ไม่ throw)
      await autoSaveWhtCert({ orgId: ctx.org.orgId, paymentId: paymentId, userId: ctx.session.userId, spreadsheetId: ctx.org.googleSpreadsheetId });
      return {
        success: true,
        paymentId,
        calc,
        duplicateWarning: duplicateWarningText(duplicates),
        // CTRL-04b: ขอบันทึกจ่ายแล้วแต่ไม่มีสิทธิ์อนุมัติ → แจ้งผู้ใช้ว่ารออนุมัติ
        pendingApproval: approveTo === "paid",
      };
    }),

  update: permissionProcedure("updatePayments")
    .input(z.object({ paymentId: z.string() }).merge(PaymentInputSchema.partial()))
    .mutation(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      await ensureTabsCached(sheets, ctx.org.orgId); // คอลัมน์ ReapprovalOf/WthTypeId ในชีตเดิม (updateById ข้ามคอลัมน์ที่ไม่มีเงียบ ๆ)
      const existing = await sheets.getById(SHEET_TABS.PAYMENTS, "PaymentID", input.paymentId);
      if (!existing) throw new Error("ไม่พบรายการจ่าย");
      // CTRL-01: รายการที่จ่ายแล้วในงวดที่ปิด แก้ไม่ได้ (ภาษีซื้อ/ภ.ง.ด. ที่ยื่นแล้วจะเปลี่ยน)
      await assertPaymentPeriodOpen(ctx.org.orgId, [existing], "แก้ไขรายการ");

      // R6 Ownership Gate:
      // - admin / manager → แก้ของใครก็ได้
      // - project_manager → แก้ team expense ในโปรเจกต์ที่ได้รับมอบหมายได้ทั้งหมด
      //   (รวมรายการที่ส่งผ่าน LINE กลุ่ม ซึ่งสร้างโดยคนอื่น)
      // - role อื่น (มี updatePayments เช่น accountant) → แก้ได้เฉพาะของตัวเองเท่านั้น
      const role = ctx.org.role;
      const isAdminOrManager = role === "admin" || role === "manager";
      const isOwner =
        !!existing.CreatedByUserId && existing.CreatedByUserId === ctx.session.userId;
      const isPmInScope =
        role === "project_manager" &&
        ctx.org.eventScope.includes((existing.EventID || "").trim()) &&
        (existing.ExpenseType || "") === "team";
      if (!isAdminOrManager && !isOwner && !isPmInScope) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "คุณไม่มีสิทธิ์แก้ไขรายการที่สร้างโดยผู้อื่น — เฉพาะ Admin/Manager เท่านั้น",
        });
      }

      // A PM must not move a payment out of their assigned scope, nor change a
      // team expense into a non-team one (which would remove it from their reach).
      if (role === "project_manager") {
        if (input.eventId !== undefined)
          assertPmWriteScope(ctx, { eventId: input.eventId });
        if (input.expenseType !== undefined)
          assertPmWriteScope(ctx, {
            expenseType: input.expenseType,
            createdByUserId: existing.CreatedByUserId,
          });
      }

      // Permission gate (post-approval):
      // - "pending" / "rejected" → user ที่มี updatePayments ทุกคนแก้ได้
      // - "approved" / "paid" / "cleared" → ต้องมี editPaymentAfterApproval ด้วย
      const isPostApproval =
        existing.Status !== "pending" && existing.Status !== "rejected";
      if (isPostApproval && !ctx.org.permissions.editPaymentAfterApproval) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "รายการนี้ถูกอนุมัติแล้ว — เฉพาะผู้มีอำนาจ (Admin/Manager) เท่านั้นที่แก้ไขได้",
        });
      }

      const updates: Record<string, string | number> = {};
      const needsRecalc =
        input.costPerUnit !== undefined ||
        input.days !== undefined ||
        input.numberOfPeople !== undefined ||
        input.pctWTH !== undefined ||
        input.isVatPayee !== undefined ||
        input.vatAmount !== undefined;

      if (needsRecalc) {
        const existingVat = parseFloat(existing.VATAmount) || 0;
        const isVatPayee = input.isVatPayee ?? existingVat > 0;
        const base = {
          costPerUnit: input.costPerUnit ?? parseFloat(existing.CostPerUnit) ?? 0,
          days: input.days ?? parseInt(existing.Days, 10) ?? 1,
          numberOfPeople: input.numberOfPeople ?? parseInt(existing.NoOfPPL, 10) ?? 1,
          pctWTH: input.pctWTH ?? parseFloat(existing.PctWTH) ?? 0,
          isVatPayee,
        };
        // PUR-02: ส่ง VAT ตามใบมา → ใช้ตามนั้น · ไม่ส่งและฐานเดิม + ยังเป็นผู้จด VAT
        // (เช่นแก้แค่ % หัก ณ ที่จ่าย) → คง VAT เดิมไว้ (VAT จริงจากใบเสร็จ LINE ไม่ถูกทับด้วย 7%)
        const ttlBefore = parseFloat(existing.TTLAmount) || 0;
        const ttlAfter = roundMoney(base.costPerUnit * base.days * base.numberOfPeople);
        const sameBase = Math.abs(ttlAfter - ttlBefore) < 0.005;
        const vatOverride =
          !isVatPayee
            ? undefined
            : input.vatAmount !== undefined
              ? input.vatAmount
              : sameBase && existingVat > 0
                ? existingVat
                : undefined;
        const calc = calculatePayment({ ...base, vatOverride });
        if (isVatPayee && input.vatAmount !== undefined) assertVatOverride(calc.ttlAmount, input.vatAmount);
        updates.TTLAmount = calc.ttlAmount;
        updates.WTHAmount = calc.wthAmount;
        updates.VATAmount = calc.vatAmount;
        updates.GTTLAmount = calc.gttlAmount;
        if (input.costPerUnit !== undefined) updates.CostPerUnit = input.costPerUnit;
        if (input.days !== undefined) updates.Days = input.days;
        if (input.numberOfPeople !== undefined) updates.NoOfPPL = input.numberOfPeople;
        if (input.pctWTH !== undefined) updates.PctWTH = input.pctWTH;
      }
      if (input.wthTypeId !== undefined) updates.WthTypeId = input.wthTypeId;

      if (input.eventId !== undefined) updates.EventID = input.eventId;
      if (input.payeeId !== undefined) updates.PayeeID = input.payeeId;
      if (input.expenseType !== undefined) updates.ExpenseType = input.expenseType;
      if (input.companyBankId !== undefined) updates.CompanyBankID = input.companyBankId;
      if (input.invoiceNumber !== undefined) updates.InvoiceNumber = input.invoiceNumber;
      if (input.description !== undefined) updates.Description = input.description;
      if (input.dueDate !== undefined) updates.DueDate = input.dueDate;
      if (input.notes !== undefined) updates.Notes = input.notes;
      // R5: tax compliance fields
      if (input.documentType !== undefined) updates.DocumentType = input.documentType;
      if (input.expenseNature !== undefined) updates.ExpenseNature = input.expenseNature;
      if (input.categoryMain !== undefined) updates.CategoryMain = input.categoryMain;
      if (input.categorySub !== undefined) updates.CategorySub = input.categorySub;
      if (input.requesterName !== undefined) updates.RequesterName = input.requesterName;
      // PUR-03: หมวด/เหตุต้องห้ามเปลี่ยน → คิดใหม่ (ค่ารับรองบังคับเสมอ)
      if (input.categoryMain !== undefined || input.nonDeductibleVat !== undefined) {
        updates.NonDeductibleVat = resolveNonDeductibleVat(
          input.categoryMain ?? existing.CategoryMain,
          input.nonDeductibleVat ?? existing.NonDeductibleVat,
        );
      }
      // If payeeId changed, refresh vendor snapshot
      if (input.payeeId !== undefined && input.payeeId !== existing.PayeeID) {
        try {
          const newPayee = await sheets.getById(SHEET_TABS.PAYEES, "PayeeID", input.payeeId);
          if (newPayee) {
            updates.VendorTaxIdSnapshot = newPayee.TaxID || "";
            updates.VendorBranchInfo =
              newPayee.BranchType === "Branch" && newPayee.BranchNumber
                ? `สาขา ${newPayee.BranchNumber}`
                : newPayee.BranchType === "HQ"
                ? "สำนักงานใหญ่"
                : "";
          }
        } catch {
          /* skip */
        }
      }
      updates.UpdatedAt = new Date().toISOString();

      // CTRL-04: แก้สาระสำคัญหลังอนุมัติ → กลับไปรออนุมัติ (เก็บสถานะเดิมไว้คืนตอนอนุมัติใหม่)
      const material = materialChanges(existing, updates);
      const changed = isPostApproval ? material : [];
      const requiresReapproval = changed.length > 0;
      // CTRL-04d: แก้สาระสำคัญระหว่างรออนุมัติ → ผู้แก้อนุมัติรายการนี้เองไม่ได้ (ห้ามอนุมัติรายการที่ตัวเองแก้)
      if (!isPostApproval && material.length > 0) {
        updates.ReapprovalBy = nextReapprovalBy(existing.ReapprovalBy, ctx.session.userId, false);
      }
      if (requiresReapproval) {
        updates.Status = "pending";
        updates.ReapprovalOf = existing.ReapprovalOf || existing.Status;
        // CTRL-15: เก็บค่าที่เคยอนุมัติไว้ — ผู้อนุมัติ "ปฏิเสธ" = คืนค่าเดิม (ไม่ใช่ทิ้งรายการที่จ่ายแล้ว)
        updates.ReapprovalSnapshot = reapprovalSnapshot(existing);
        updates.ReapprovalBy = nextReapprovalBy(existing.ReapprovalBy, ctx.session.userId, true); // CTRL-04b
        updates.ApprovedBy = "";
        updates.ApprovedAt = "";
      }

      const ok = await sheets.updateById(SHEET_TABS.PAYMENTS, "PaymentID", input.paymentId, updates);
      if (!ok) throw new Error("แก้ไขไม่สำเร็จ");

      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "update",
          entityType: "payment",
          entityRef: input.paymentId,
          summary: requiresReapproval
            ? `แก้ไขรายการจ่ายหลังอนุมัติ (${changed.join(", ")}) → กลับไปรออนุมัติ (เดิม ${existing.Status} · ยอดจ่ายเดิม ${existing.GTTLAmount})`
            : `แก้ไขรายการจ่าย`,
        },
      });

      // spec: 50 ทวิ บันทึกลง Drive อัตโนมัติ (ข้ามเองถ้าไม่มี WHT/ยังไม่มีวันที่/มีไฟล์แล้ว — ไม่ throw)
      await autoSaveWhtCert({ orgId: ctx.org.orgId, paymentId: input.paymentId, userId: ctx.session.userId, spreadsheetId: ctx.org.googleSpreadsheetId });
      return { success: true, requiresReapproval };
    }),

  /**
   * Stage 2: บันทึกข้อมูลใบเสร็จ/ใบกำกับภาษี (หลังจากจ่ายเงินแล้ว)
   * - อัปโหลดไฟล์แยก ผ่าน /api/payments/upload (fileType=receipt) → ได้ URL
   * - แล้วเรียก mutation นี้เก็บ metadata (เลขที่ใบเสร็จ + วันที่)
   */
  recordReceipt: permissionProcedure("updatePayments")
    .input(
      z.object({
        paymentId: z.string(),
        receiptUrl: z.string().url().optional().or(z.literal("")),
        receiptNumber: z.string().max(50).optional(),
        receiptDate: z.string().optional(), // ISO YYYY-MM-DD
        // PUR-01/07: แนบใบกำกับภาษีจริงทีหลัง → เปลี่ยนประเภทเอกสารให้เข้าภาษีซื้อได้
        documentType: z.enum(["receipt", "tax_invoice", "tax_invoice_abbr"]).optional(),
        // PUR-03: ภาษีซื้อต้องห้าม (เลือกตอนแนบใบกำกับ)
        nonDeductibleVat: z.enum(["", ...NON_DEDUCTIBLE_VALUES]).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      await ensureTabsCached(sheets, ctx.org.orgId); // คอลัมน์ NonDeductibleVat / DuplicateOf ในชีตเดิม
      const existing = await sheets.getById(SHEET_TABS.PAYMENTS, "PaymentID", input.paymentId);
      if (!existing) throw new Error("ไม่พบรายการ");
      // PUR-08: ใบกำกับมาถึงช้า (ลงวันที่ในเดือนที่ปิดงวดแล้ว) ของรายการที่จ่ายแล้ว → ใช้สิทธิ์เดือนแรกที่ยังเปิด
      const settledNow = existing.Status === "paid" || existing.Status === "cleared";
      const receiptDateChanged =
        input.receiptDate !== undefined && input.receiptDate.slice(0, 10) !== (existing.ReceiptDate || "").slice(0, 10);
      const claim =
        settledNow && receiptDateChanged
          ? vatClaimMonthFor(
              input.receiptDate,
              existing.PaymentDate || (existing.PaidAt || "").slice(0, 10) || todayBangkok(),
              await getClosedThrough(ctx.org.orgId),
            )
          : null;
      // CTRL-01: แนบ/แก้ใบเสร็จของรายการที่จ่ายแล้ว — ทั้งงวดเดิมและงวดใหม่ต้องยังเปิด
      await assertPaymentPeriodOpen(
        ctx.org.orgId,
        [
          existing,
          {
            ...existing,
            ReceiptDate: input.receiptDate ?? existing.ReceiptDate,
            ...(claim ? { VatClaimMonth: claim.claimMonth } : {}),
          },
        ],
        "แก้ข้อมูลใบเสร็จ",
      );
      if (existing.Status !== "approved" && existing.Status !== "paid" && existing.Status !== "cleared") {
        throw new Error("บันทึกใบเสร็จได้เฉพาะรายการที่อนุมัติหรือจ่ายแล้ว");
      }

      // PM may only attach receipts to team expenses in their assigned events.
      assertPmWriteScope(ctx, {
        eventId: existing.EventID,
        expenseType: existing.ExpenseType,
        createdByUserId: existing.CreatedByUserId,
      });

      // CTRL-05: เปลี่ยนวันที่ใบเสร็จ/ใบกำกับที่บันทึกไว้แล้ว ของรายการที่จ่ายแล้ว = ย้ายงวดภาษีซื้อ/ภ.ง.ด.
      // → ต้องมีสิทธิ์แก้หลังอนุมัติ (เหมือน payment.update) · แนบครั้งแรก (ยังไม่มีวันที่) ทำได้ตามเดิม
      const changesFiledDate =
        input.receiptDate !== undefined &&
        !!existing.ReceiptDate &&
        input.receiptDate.slice(0, 10) !== existing.ReceiptDate.slice(0, 10);
      if (
        changesFiledDate &&
        (existing.Status === "paid" || existing.Status === "cleared") &&
        ctx.org.role !== "admin" &&
        !ctx.org.permissions.editPaymentAfterApproval
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "เปลี่ยนวันที่ใบเสร็จของรายการที่จ่ายแล้วได้เฉพาะผู้มีสิทธิ์แก้ไขหลังอนุมัติ (งวดภาษีจะเปลี่ยน)",
        });
      }

      const updates: Record<string, string | number> = {
        UpdatedAt: new Date().toISOString(),
      };
      if (input.receiptUrl !== undefined) updates.ReceiptURL = input.receiptUrl;
      if (input.receiptNumber !== undefined) updates.ReceiptNumber = input.receiptNumber;
      if (input.receiptDate !== undefined) updates.ReceiptDate = input.receiptDate;
      if (input.documentType !== undefined) updates.DocumentType = input.documentType;
      if (input.nonDeductibleVat !== undefined) {
        updates.NonDeductibleVat = resolveNonDeductibleVat(existing.CategoryMain, input.nonDeductibleVat); // PUR-03
      }
      // PUR-08: "เกิน 6 เดือน" ระบบตั้ง (เช่น route แนบไฟล์ตั้งไว้ก่อน) — ฟอร์มส่ง "" มาไม่ล้างค่า
      if (!claim && existing.NonDeductibleVat === "late_claim" && updates.NonDeductibleVat === "") {
        updates.NonDeductibleVat = "late_claim";
      }
      if (claim) {
        updates.VatClaimMonth = claim.claimMonth; // PUR-08
        Object.assign(
          updates,
          lateClaimPatch(
            {
              DocumentType: String(updates.DocumentType ?? existing.DocumentType ?? ""),
              NonDeductibleVat: String(updates.NonDeductibleVat ?? existing.NonDeductibleVat ?? ""),
            },
            claim.lateClaim,
          ),
        );
      }
      // PUR-06: เลขที่ใบเสร็จ/ใบกำกับที่แนบ ซ้ำกับรายการอื่นของผู้ขายเดียวกัน → เตือน ไม่บล็อก
      let duplicates: ReturnType<typeof findDuplicateBills> = [];
      try {
        duplicates = findDuplicateBills(await sheets.getPayments(), {
          vendorTaxId: existing.VendorTaxIdSnapshot,
          docNumbers: [input.receiptNumber ?? existing.ReceiptNumber, existing.InvoiceNumber],
          excludePaymentId: input.paymentId,
        });
      } catch (err) {
        console.warn("[payment.recordReceipt] duplicate check skipped", err);
      }
      updates.DuplicateOf = duplicates.map((d) => d.paymentId).join(",");

      const ok = await sheets.updateById(SHEET_TABS.PAYMENTS, "PaymentID", input.paymentId, updates);
      if (!ok) throw new Error("บันทึกไม่สำเร็จ");

      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "record_receipt",
          entityType: "payment",
          entityRef: input.paymentId,
          summary: `บันทึกใบเสร็จ${input.receiptNumber ? ` ${input.receiptNumber}` : ""}`,
        },
      });

      // spec: 50 ทวิ บันทึกลง Drive อัตโนมัติ (ข้ามเองถ้าไม่มี WHT/ยังไม่มีวันที่/มีไฟล์แล้ว — ไม่ throw)
      await autoSaveWhtCert({ orgId: ctx.org.orgId, paymentId: input.paymentId, userId: ctx.session.userId, spreadsheetId: ctx.org.googleSpreadsheetId });
      return { success: true, duplicateWarning: duplicateWarningText(duplicates) };
    }),

  /** CTRL-04e: ข้อมูลให้หน้าอนุมัติรู้ว่ารายการไหนเป็นของผู้ดูเอง (กติกาเดียวกับ approve) */
  approvalContext: permissionProcedure("approvePayments").query(async ({ ctx }) => {
    const [user, otherApprovers] = await Promise.all([
      prisma.user.findUnique({ where: { id: ctx.session.userId }, select: { lineUserId: true } }),
      otherApproverCount(ctx.org.orgId, ctx.session.userId),
    ]);
    return { userId: ctx.session.userId, lineUserId: user?.lineUserId ?? null, otherApprovers };
  }),

  approve: permissionProcedure("approvePayments")
    .input(
      z.object({
        paymentIds: z.array(z.string()).min(1),
        // วันที่จ่ายเงิน (optional) — ถ้าใส่ → กำหนดใน PaymentDate column ตอนอนุมัติ
        // รายการจะไปปรากฏในหน้า "เตรียมจ่าย" ตามวันที่จ่ายนี้
        paymentDate: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      await ensureTabsCached(sheets, ctx.org.orgId); // คอลัมน์ ReapprovalSnapshot
      const now = new Date().toISOString();
      let success = 0;
      const restoredPaid: string[] = [];
      // CTRL-16/17: อ่านทั้งชุดและตรวจปิดงวดก่อนเขียน — รายการที่จะคืนเป็น "จ่ายแล้ว" ต้องไม่ลงงวดที่ปิด
      // (ปิดงวดหลังจากถูกแก้ = รายงานที่ยื่นไม่มีรายการนี้) · ห้ามทำครึ่งชุดแล้วค่อย error
      const rows = (
        await Promise.all(input.paymentIds.map((id) => sheets.getById(SHEET_TABS.PAYMENTS, "PaymentID", id)))
      ).filter((r): r is Record<string, string> => !!r && r.Status === "pending");
      // CTRL-04b: ห้ามอนุมัติรายการที่ตัวเองสร้าง/แก้ — ยกเว้นองค์กรไม่มีผู้อนุมัติคนอื่น
      const approverLineId =
        (await prisma.user.findUnique({ where: { id: ctx.session.userId }, select: { lineUserId: true } }))?.lineUserId ?? null;
      const selfRows = selfApprovalViolations(
        rows,
        ctx.session.userId,
        await otherApproverCount(ctx.org.orgId, ctx.session.userId),
        approverLineId,
      );
      if (selfRows.length > 0) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: `อนุมัติรายการที่ตัวเองสร้างหรือแก้ไม่ได้ (แบ่งแยกหน้าที่) — ให้ผู้อนุมัติคนอื่นอนุมัติ: ${selfRows
            .slice(0, 3)
            .map((r) => r.Description || r.PaymentID)
            .join(", ")}${selfRows.length > 3 ? ` และอีก ${selfRows.length - 3} รายการ` : ""}`,
        });
      }
      const nextOf = (r: Record<string, string>) => statusAfterReapproval(r.ReapprovalOf || r.ApproveTo);
      await assertPaymentPeriodOpen(
        ctx.org.orgId,
        rows.map((r) => ({ ...r, Status: nextOf(r) })),
        "อนุมัติ (เป็นจ่ายแล้ว)",
      );
      for (const existing of rows) {
        const id = existing.PaymentID;
        // CTRL-04: รายการที่กลับมารออนุมัติเพราะแก้หลังอนุมัติ → คืนสถานะเดิม (จ่ายแล้ว = วันที่จ่ายเดิม)
        const nextStatus = nextOf(existing);
        const updates: Record<string, string | number> = {
          Status: nextStatus,
          ApprovedBy: ctx.session.documentName, // ชื่อบนเอกสาร
          ApprovedAt: now,
          ReapprovalOf: "",
          ReapprovalSnapshot: "",
          ReapprovalBy: "",
          ApproveTo: "",
          UpdatedAt: now,
        };
        // CTRL-04b: บันทึกจ่ายแล้วที่รออนุมัติ → จ่ายแล้ว ณ ตอนอนุมัติ (วันที่จ่ายตามที่บันทึกไว้)
        if (nextStatus === "paid" && !existing.PaidAt) updates.PaidAt = now;
        // วันที่จ่ายใหม่ใช้กับรายการที่ยังไม่จ่ายเท่านั้น (รายการที่จ่ายแล้ว วันจ่ายจริงคงเดิม)
        if (input.paymentDate && nextStatus === "approved") {
          updates.PaymentDate = input.paymentDate;
        }
        const ok = await sheets.updateById(SHEET_TABS.PAYMENTS, "PaymentID", id, updates);
        if (ok) {
          success++;
          if (nextStatus !== "approved" && (parseFloat(existing.WTHAmount) || 0) > 0) restoredPaid.push(id);
        }
      }
      // CTRL-04: จ่ายแล้วที่ยอดเปลี่ยน → 50 ทวิ ฉบับใหม่ (เวอร์ชันใหม่ ไม่ทับ)
      for (const id of restoredPaid) {
        await autoSaveWhtCert({ orgId: ctx.org.orgId, paymentId: id, userId: ctx.session.userId, spreadsheetId: ctx.org.googleSpreadsheetId });
      }

      if (success > 0) {
        await safeAuditLog({
          data: {
            orgId: ctx.org.orgId,
            userId: ctx.session.userId,
            action: "approve",
            entityType: "payment",
            entityRef: input.paymentIds.join(","),
            summary: `อนุมัติ ${success} รายการ${
              input.paymentDate ? ` (วันจ่าย ${input.paymentDate})` : ""
            }`,
          },
        });
      }
      return { success: true, approved: success };
    }),

  reject: permissionProcedure("approvePayments")
    .input(z.object({
      paymentIds: z.array(z.string()).min(1),
      reason: z.string().max(500).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      await ensureTabsCached(sheets, ctx.org.orgId);
      const now = new Date().toISOString();
      let success = 0;
      let reverted = 0;
      const rows = (
        await Promise.all(input.paymentIds.map((id) => sheets.getById(SHEET_TABS.PAYMENTS, "PaymentID", id)))
      ).filter((r): r is Record<string, string> => !!r && r.Status === "pending");
      // CTRL-15: รายการที่กลับมาเพราะถูกแก้หลังอนุมัติ → ปฏิเสธ "การแก้" = คืนค่าเดิม + สถานะเดิม
      // (คืนเป็นจ่ายแล้ว → ตรวจปิดงวดทั้งชุดก่อนเขียน CTRL-16/17)
      await assertPaymentPeriodOpen(
        ctx.org.orgId,
        rows.filter((r) => r.ReapprovalOf).map((r) => ({ ...r, ...revertReapproval(r) })),
        "ปฏิเสธการแก้ไข (คืนค่าเดิม)",
      );
      for (const existing of rows) {
        const id = existing.PaymentID;
        const reason = input.reason ? ` | เหตุผล: ${input.reason}` : "";
        const updates: Record<string, string> = existing.ReapprovalOf
          ? {
              ...revertReapproval(existing),
              Notes: (existing.Notes || "") + ` | ปฏิเสธการแก้ไข — คืนค่าเดิม${reason}`,
              UpdatedAt: now,
            }
          : {
              Status: "rejected",
              Notes: (existing.Notes || "") + reason,
              UpdatedAt: now,
            };
        const ok = await sheets.updateById(SHEET_TABS.PAYMENTS, "PaymentID", id, updates);
        if (ok) {
          success++;
          if (existing.ReapprovalOf) reverted++;
        }
      }

      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "reject",
          entityType: "payment",
          entityRef: input.paymentIds.join(","),
          summary: `ปฏิเสธ ${success} รายการ${reverted ? ` (คืนค่าเดิม ${reverted} รายการที่ถูกแก้หลังอนุมัติ)` : ""}${input.reason ? " — " + input.reason : ""}`,
        },
      });

      return { success: true, rejected: success - reverted, reverted };
    }),

  // ยกเลิกรายการที่ "อนุมัติแล้ว/จ่ายแล้ว/เคลียร์แล้ว" — ลบไม่ได้ (delete จำกัด pending/rejected)
  // จึงใช้ cancel เพื่อ soft-cancel: Status → "cancelled" และ "cancelled" จะไม่ถูกนับเป็นค่าใช้จ่าย
  // (กรองออกทุกจุดคำนวณเช่นเดียวกับ "rejected")
  cancel: permissionProcedure("approvePayments")
    .input(z.object({
      paymentIds: z.array(z.string()).min(1),
      reason: z.string().max(500).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      const now = new Date().toISOString();
      const CANCELLABLE = ["approved", "paid", "cleared"];
      let success = 0;
      // CTRL-17: ตรวจปิดงวดทั้งชุดก่อน — ไม่ยกเลิกครึ่งชุดแล้วค่อย error
      const rows = (
        await Promise.all(input.paymentIds.map((id) => sheets.getById(SHEET_TABS.PAYMENTS, "PaymentID", id)))
      ).filter((r): r is Record<string, string> => !!r && CANCELLABLE.includes(r.Status));
      await assertPaymentPeriodOpen(ctx.org.orgId, rows, "ยกเลิกรายการ"); // CTRL-01
      await assertNoActivePurchaseNotes(sheets, rows.map((r) => r.PaymentID)); // PUR-11
      for (const existing of rows) {
        const id = existing.PaymentID;
        const ok = await sheets.updateById(SHEET_TABS.PAYMENTS, "PaymentID", id, {
          Status: "cancelled",
          Notes: (existing.Notes || "") + (input.reason ? ` | ยกเลิก: ${input.reason}` : " | ยกเลิกรายการ"),
          UpdatedAt: now,
        });
        if (ok) success++;
      }

      if (success > 0) {
        await safeAuditLog({
          data: {
            orgId: ctx.org.orgId,
            userId: ctx.session.userId,
            action: "cancel",
            entityType: "payment",
            entityRef: input.paymentIds.join(","),
            summary: `ยกเลิก ${success} รายการ${input.reason ? " — " + input.reason : ""}`,
          },
        });
      }

      return { success: true, cancelled: success };
    }),

  markPaid: permissionProcedure("approvePayments")
    .input(z.object({
      paymentIds: z.array(z.string()).min(1),
      batchId: z.string().optional(),
      paymentDate: z.string().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      const now = new Date().toISOString();
      const batchId = input.batchId || GoogleSheetsService.generateId("BATCH");
      // วันที่จ่าย default = "วันนี้" ตามเวลาไทย (ISO/UTC ให้วันก่อนหน้าช่วง 00:00–07:00) DOC-05
      const paymentDate = input.paymentDate || todayBangkok();
      await assertPeriodOpen(ctx.org.orgId, paymentDate, "บันทึกจ่ายเงิน"); // CTRL-01: วันที่จ่ายย้อนเข้างวดที่ปิดไม่ได้
      await ensureTabsCached(sheets, ctx.org.orgId); // คอลัมน์ VatClaimMonth
      const closedThrough = await getClosedThrough(ctx.org.orgId); // PUR-08
      let success = 0;
      const paidWithWht: string[] = [];

      for (const id of input.paymentIds) {
        const existing = await sheets.getById(SHEET_TABS.PAYMENTS, "PaymentID", id);
        if (!existing) continue;
        if (existing.Status !== "approved") continue;
        // PUR-08: เดือนของใบกำกับปิดงวดไปแล้ว → ใช้สิทธิ์ภาษีซื้อเดือนแรกที่เปิด · เกิน 6 เดือน = ขอคืนไม่ได้
        const claim = vatClaimMonthFor(existing.ReceiptDate, paymentDate, closedThrough);
        const ok = await sheets.updateById(SHEET_TABS.PAYMENTS, "PaymentID", id, {
          Status: "paid",
          PaidAt: now,
          PaymentDate: paymentDate,
          BatchID: batchId,
          UpdatedAt: now,
          ...(claim.claimMonth ? { VatClaimMonth: claim.claimMonth } : {}),
          ...lateClaimPatch(existing, claim.lateClaim),
        });
        if (ok) {
          success++;
          if ((parseFloat(existing.WTHAmount) || 0) > 0) paidWithWht.push(id);
        }
      }

      // spec: 50 ทวิ บันทึกลง Drive อัตโนมัติ — ทีละรายการภายในงบเวลา 20 วิ (รายการที่เหลือ
      // หน้า payment-prep สั่งต่อเอง / เปิดดูเอกสารแล้วบันทึกได้ — lock + อ่านสดกันไฟล์ซ้ำ)
      const whtDeadline = Date.now() + 20_000;
      for (const id of paidWithWht) {
        if (Date.now() > whtDeadline) break;
        await autoSaveWhtCert({ orgId: ctx.org.orgId, paymentId: id, userId: ctx.session.userId, spreadsheetId: ctx.org.googleSpreadsheetId });
      }

      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "mark_paid",
          entityType: "payment",
          entityRef: batchId,
          summary: `จ่าย ${success} รายการ (batch ${batchId})`,
        },
      });

      return { success: true, paid: success, batchId };
    }),

  clearReconciliation: permissionProcedure("approvePayments")
    .input(z.object({
      paymentId: z.string(),
      receiptUrl: z.string().url().optional().or(z.literal("")),
      notes: z.string().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      const existing = await sheets.getById(SHEET_TABS.PAYMENTS, "PaymentID", input.paymentId);
      if (!existing) throw new Error("ไม่พบรายการ");
      if (existing.ExpenseType !== "team") {
        throw new Error("เคลียร์ได้เฉพาะ Team Expense");
      }

      const now = new Date().toISOString();
      const ok = await sheets.updateById(SHEET_TABS.PAYMENTS, "PaymentID", input.paymentId, {
        IsCleared: "TRUE",
        ClearedAt: now,
        Status: "cleared",
        ReceiptURL: input.receiptUrl || existing.ReceiptURL,
        Notes: input.notes !== undefined ? input.notes : existing.Notes,
        UpdatedAt: now,
      });
      if (!ok) throw new Error("เคลียร์ไม่สำเร็จ");

      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "clear",
          entityType: "payment",
          entityRef: input.paymentId,
          summary: `เคลียร์งบรายการ team expense`,
        },
      });

      return { success: true };
    }),

  /**
   * Staff อัปเดตค่าใช้จ่ายจริงหลังจบงาน
   * เทียบกับ gttlAmount ที่ตั้งเบิกไว้ → ส่วนต่างต้องคืน
   */
  updateExpense: permissionProcedure("updatePayments")
    .input(
      z.object({
        paymentId: z.string(),
        actualExpense: z.number().min(0, "ค่าใช้จ่ายจริงต้องไม่ติดลบ"),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      const existing = await sheets.getById(SHEET_TABS.PAYMENTS, "PaymentID", input.paymentId);
      if (!existing) throw new Error("ไม่พบรายการ");

      // อนุญาตเฉพาะรายการที่จ่ายแล้ว (paid/cleared)
      if (existing.Status !== "paid" && existing.Status !== "cleared") {
        throw new Error("อัปเดตค่าใช้จ่ายจริงได้เฉพาะรายการที่จ่ายแล้ว");
      }

      // R6 Ownership Gate: staff แก้ได้เฉพาะของตัวเอง, admin/manager แก้ได้ทั้งหมด,
      // project_manager แก้ team expense ในโปรเจกต์ที่ได้รับมอบหมายได้ทั้งหมด
      const role = ctx.org.role;
      const isAdminOrManager = role === "admin" || role === "manager";
      const isOwner = !!existing.CreatedByUserId && existing.CreatedByUserId === ctx.session.userId;
      const isPmInScope =
        role === "project_manager" &&
        ctx.org.eventScope.includes((existing.EventID || "").trim()) &&
        (existing.ExpenseType || "") === "team";
      if (!isAdminOrManager && !isOwner && !isPmInScope) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "คุณไม่มีสิทธิ์แก้ไขรายการที่สร้างโดยผู้อื่น",
        });
      }

      const ok = await sheets.updateById(SHEET_TABS.PAYMENTS, "PaymentID", input.paymentId, {
        ActualExpense: input.actualExpense,
        UpdatedAt: new Date().toISOString(),
      });
      if (!ok) throw new Error("อัปเดตไม่สำเร็จ");

      const gttl = parseFloat(existing.GTTLAmount) || 0;
      const diff = gttl - input.actualExpense;

      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "update_expense",
          entityType: "payment",
          entityRef: input.paymentId,
          summary: `อัปเดตค่าใช้จ่ายจริง ฿${input.actualExpense.toLocaleString()} (ตั้งเบิก ฿${gttl.toLocaleString()}, ส่วนต่าง ฿${diff.toLocaleString()})`,
        },
      });

      // spec: 50 ทวิ บันทึกลง Drive อัตโนมัติ (ข้ามเองถ้าไม่มี WHT/ยังไม่มีวันที่/มีไฟล์แล้ว — ไม่ throw)
      await autoSaveWhtCert({ orgId: ctx.org.orgId, paymentId: input.paymentId, userId: ctx.session.userId, spreadsheetId: ctx.org.googleSpreadsheetId });
      return { success: true, actualExpense: input.actualExpense, budgeted: gttl, difference: diff };
    }),

  delete: permissionProcedure("deletePayments")
    .input(z.object({ paymentId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      const existing = await sheets.getById(SHEET_TABS.PAYMENTS, "PaymentID", input.paymentId);
      if (!existing) throw new Error("ไม่พบรายการ");
      await assertNoActivePurchaseNotes(sheets, [input.paymentId]); // PUR-11
      // Admin ลบได้ทุกสถานะ (เช่น รายการที่คีย์ผิด/ทดสอบ ซึ่ง "บันทึกค่าใช้จ่าย" ข้ามอนุมัติเป็น paid ทันที)
      // คนอื่นลบได้เฉพาะรายการที่ยังไม่อนุมัติ
      const isAdmin = ctx.org.role === "admin";
      if (!isAdmin && existing.Status !== "pending" && existing.Status !== "rejected") {
        throw new Error("ลบได้เฉพาะรายการที่ยังไม่อนุมัติ (รายการที่อนุมัติ/จ่ายแล้ว ให้ Admin เป็นผู้ลบ)");
      }
      // CTRL-02: ออกเลข 50 ทวิ ไปแล้ว → ห้ามลบถาวรแม้เป็น Admin (เลขที่ออกแล้วจะถูกใช้ซ้ำ + สำเนา
      // หนังสือรับรองต้องเก็บไว้ ม.50 ทวิ / พ.ร.บ.การบัญชี ม.14) → ใช้ "ยกเลิก" แทน (เก็บแถว+เลขไว้)
      if (existing.WhtCertNo) {
        throw new Error(
          "รายการนี้ออกหนังสือรับรองหัก ณ ที่จ่าย (50 ทวิ) แล้ว ลบไม่ได้ — ให้ใช้ \"ยกเลิกรายการ\" แทน เพื่อเก็บเลขที่และหลักฐานไว้",
        );
      }
      await assertPaymentPeriodOpen(ctx.org.orgId, [existing], "ลบรายการ"); // CTRL-01

      // PM may only delete team expenses inside their assigned events.
      assertPmWriteScope(ctx, {
        eventId: existing.EventID,
        expenseType: existing.ExpenseType,
        createdByUserId: existing.CreatedByUserId,
      });

      const ok = await sheets.deleteById(SHEET_TABS.PAYMENTS, "PaymentID", input.paymentId);
      if (!ok) throw new Error("ลบไม่สำเร็จ");

      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "delete",
          entityType: "payment",
          entityRef: input.paymentId,
          summary: `ลบรายการจ่าย: ${existing.Description || "-"} · ${existing.GTTLAmount || "0"} บาท · สถานะ ${existing.Status}${existing.PaymentDate ? ` · จ่าย ${existing.PaymentDate}` : ""}`,
        },
      });

      return { success: true };
    }),
});
