// ===========================================
// Aim Expense — Google Sheets Service
// Proxy ทุก CRUD operation ไปยัง Google Sheets ของ user
// ข้อมูลธุรกิจทั้งหมดอยู่ที่นี่ ไม่ได้อยู่ server
// ===========================================

import { google, sheets_v4 } from "googleapis";
import {
  SHEETS_TTL_SEC,
  ttlForTab,
  setCache,
  getOrFetch,
  invalidateTab,
  mgetCache,
  msetCache,
  sheetsConfigMapKey,
  sheetsTabKey,
  sheetsTabKeys,
} from "@/server/lib/cache";
import { withLock } from "@/server/lib/lock";
import { isFileAccessError, isGoogleAuthError } from "@/lib/google/errors";

// ===== Sheet Tab Names =====
export const SHEET_TABS = {
  EVENTS: "Events",
  PAYEES: "Payees",
  BANKS: "Banks", // Master list of bank names (for Payee dropdown)
  COMPANY_BANKS: "CompanyBanks", // Company's own bank accounts (for Quotation/Invoice/Payment source)
  PAYMENTS: "Payments",
  EVENT_ASSIGNMENTS: "EventAssignments",
  CONFIG: "Config",
  // ===== S23: Revenue module =====
  CUSTOMERS: "Customers",
  QUOTATIONS: "Quotations",
  QUOTATION_LINES: "QuotationLines",
  // ===== S24: Billings =====
  BILLINGS: "Billings",
  BILLING_LINES: "BillingLines",
  // ===== S25B: Tax Invoices =====
  TAX_INVOICES: "TaxInvoices",
  TAX_INVOICE_LINES: "TaxInvoiceLines",
  BANK_STATEMENTS: "BankStatements", // statement ธนาคารรายเดือน (ไฟล์อยู่ใน Drive Reports/ปี/เดือน) — ส่งสำนักงานบัญชี
  CREDIT_NOTES: "CreditNotes", // SALE-02: ใบลดหนี้/ใบเพิ่มหนี้ (ม.86/9-10) — อ้างใบกำกับภาษีเดิม
  PURCHASE_NOTES: "PurchaseNotes", // PUR-11: ใบลด/เพิ่มหนี้ที่ได้รับจากผู้ขาย (ม.82/9-10) — อ้างรายการจ่ายเดิม
} as const;

// ===== Column Headers per Tab =====
export const SHEET_HEADERS: Record<string, string[]> = {
  [SHEET_TABS.EVENTS]: [
    "EventID",
    "EventName",
    "Budget",
    "StartDate",
    "EndDate",
    "Status",
    "Description",
    "CreatedAt",
    "CreatedBy",
  ],
  [SHEET_TABS.PAYEES]: [
    "PayeeID",
    "PayeeName",
    "TaxID",
    "BranchType", // "HQ" | "Branch" — สำนักงานใหญ่ / สาขา
    "BranchNumber", // เลขสาขา 5 หลัก (เช่น "00000" สำหรับ HQ, "00001" สำหรับสาขา 1)
    "BankAccount",
    "BankName",
    "IsVAT",
    "DefaultWTH",
    "Phone",
    "Email",
    "Address",
  ],
  [SHEET_TABS.BANKS]: [
    // Master Bank List (used as dropdown in Payee form)
    // Note: AccountNumber/AccountName/Branch/IsDefault kept for backward compat
    // but not used in new "Master List" model. Company's own banks are in CompanyBanks tab.
    "BankID",
    "BankName",
    "AccountNumber",
    "AccountName",
    "Branch",
    "IsDefault",
  ],
  [SHEET_TABS.COMPANY_BANKS]: [
    "CompanyBankID",
    "BankName",
    "AccountNumber",
    "AccountName",
    "Branch",
    "IsDefault",
    "UseForQuotation", // แสดงในใบเสนอราคา
    "UseForBilling",   // แสดงในใบวางบิล
    "UseForPayment",   // ใช้เป็น source สำหรับ Account expense
    "CreatedAt",
  ],
  [SHEET_TABS.PAYMENTS]: [
    "PaymentID",
    "EventID",
    "PayeeID",
    "ExpenseType", // "team" | "account"
    "CompanyBankID", // bank source (for account expense)
    "InvoiceNumber", // เลขที่ invoice/ใบแจ้งหนี้
    "InvoiceFileURL", // Stage 1: ใบแจ้งหนี้/ใบเสนอราคา
    "Description",
    "CostPerUnit",
    "Days",
    "NoOfPPL",
    "TTLAmount",
    "PctWTH",
    "WTHAmount",
    "VATAmount",
    "GTTLAmount",
    "Status", // "pending" | "approved" | "paid" | "rejected" | "cleared"
    "PaymentDate", // วันที่ชำระจริง
    "DueDate",
    "ApprovedBy",
    "ApprovedAt",
    "PaidAt",
    "BatchID",
    "IsCleared",
    "ClearedAt",
    "ReceiptURL", // Stage 2: ใบเสร็จ/ใบกำกับภาษี (หลังชำระ)
    "ReceiptNumber", // Stage 2: เลขที่ใบเสร็จ/ใบกำกับ (จาก OCR หรือ user กรอก)
    "ReceiptDate", // Stage 2: วันที่ออกใบเสร็จ
    // ===== R5: Tax compliance fields (ภพ.30) =====
    "DocumentType", // "receipt" | "tax_invoice" — ใบเสร็จรับเงิน vs ใบกำกับภาษี
    "ExpenseNature", // "goods" | "service" — สินค้า vs บริการ
    "CategoryMain", // หมวดหมู่หลัก เช่น "ค่าใช้จ่ายสำนักงาน"
    "CategorySub", // หมวดหมู่ย่อย เช่น "เครื่องเขียน"
    "RequesterName", // ผู้ขออนุญาตเบิกจ่าย (display name)
    "VendorTaxIdSnapshot", // เลขผู้เสียภาษีของร้าน (snapshot from Payee at create time)
    "VendorBranchInfo", // "สำนักงานใหญ่" / "สาขา 00001" snapshot
    // ===== End R5 =====
    "ActualExpense", // ค่าใช้จ่ายจริงหลังจบงาน (staff กรอก — เทียบกับ GTTLAmount ที่ตั้งเบิก)
    "GeneratedDocUrl", // Phase 3: URL ของ PDF เอกสารระบบออก ใน Drive (WHT cert / ใบรับรองแทน / ใบสำคัญรับเงิน)
    "GeneratedDocType", // "wht-cert" | "substitute-receipt" | "receipt-voucher"
    "Notes",
    "CreatedAt",
    "CreatedBy", // display name (denormalized) — สำหรับโชว์ใน UI
    "CreatedByUserId", // R6: stable userId — ใช้เช็ค ownership permission (display name เปลี่ยนได้)
    "UpdatedAt",
    "WhtCertNo", // DOC-04: เลขหนังสือรับรอง 50 ทวิ ที่ออกครั้งแรก "เล่มที่|เลขที่" — คงที่ ไม่คำนวณใหม่
    "WhtCertFor", // WHT-03: ลายนิ้วมือข้อมูล (ยอด/อัตรา/ผู้รับเงิน/วันที่/รายละเอียด) ที่ใช้สร้าง 50 ทวิ ใน Drive — ไม่ตรง = เขียนทับไฟล์เดิม
    "WthTypeId", // WHT-19: ประเภทหัก ณ ที่จ่ายที่เลือกตอนบันทึก (lib/wth-types) — ใช้พิมพ์ประเภทเงินได้บน 50 ทวิ
    "ReapprovalOf", // CTRL-04: แก้สาระสำคัญหลังอนุมัติ → กลับไป pending · เก็บสถานะเดิม (approved/paid/cleared) ไว้คืนตอนอนุมัติใหม่
    "ReapprovalSnapshot", // CTRL-15: ค่าสาระสำคัญก่อนแก้ (JSON) — "ปฏิเสธ" = คืนค่าเดิม + สถานะเดิม
    "ReapprovalBy", // CTRL-04b: ผู้แก้สาระสำคัญล่าสุด — อนุมัติการแก้ของตัวเองไม่ได้
    "ApproveTo", // CTRL-04b: "paid" = บันทึกจ่ายแล้วโดยผู้ไม่มีสิทธิ์อนุมัติ → อนุมัติแล้วเป็นจ่ายแล้ว
    "VatClaimMonth", // PUR-08: เดือนที่ใช้สิทธิ์ภาษีซื้อ (YYYY-MM) เมื่อเดือนของใบปิดงวดไปแล้ว — ว่าง = เดือนของใบ
    "LineSenderId", // CTRL-04b: LINE userId ของผู้ส่งจริง (กลุ่ม LINE บันทึกในนามแอดมินที่ผูกกลุ่ม)
    "NonDeductibleVat", // PUR-03: ภาษีซื้อต้องห้าม ม.82/5 — รหัสเหตุ ("" = ขอคืนได้) ดู lib/input-vat-rules.ts
    "DuplicateOf", // PUR-06: บิลนี้อาจซ้ำกับรายการ (PaymentID) — เตือน ไม่บล็อก
  ],
  [SHEET_TABS.EVENT_ASSIGNMENTS]: [
    "AssignmentID",
    "EventID",
    "UserID",
    "AssignedBy",
    "AssignedAt",
  ],
  [SHEET_TABS.CONFIG]: ["Key", "Value"],
  // ===== S23: Revenue module =====
  [SHEET_TABS.CUSTOMERS]: [
    "CustomerID",
    "CustomerName",
    "TaxID",
    "BranchType", // "HQ" | "Branch"
    "BranchNumber", // 5 หลัก
    "IsVAT", // info-only — ไม่ block ออก tax invoice
    "ContactPerson",
    "Phone",
    "Email",
    "Address", // ที่อยู่ตามทะเบียน (สำหรับ tax invoice)
    "BillingAddress", // ที่อยู่จัดส่งใบวางบิล
    "PaymentTerms", // "NET 30" | "COD" | custom
    "DefaultWHTPercent", // % ลูกค้าหัก ณ ที่จ่ายเรา (1/3/5)
    "Notes",
    "CreatedAt",
    "CreatedBy",
    "BranchName", // BRANCH-NAME: ชื่อสาขา (ไม่บังคับ) เช่น "คลองเตย" — ต่อท้าย ไม่ขยับคอลัมน์เดิม
  ],
  [SHEET_TABS.QUOTATIONS]: [
    "QuotationID",
    "DocNumber", // QT-2026-0001 (per-org prefix configurable)
    "DocDate",
    "ValidUntil",
    "CustomerID",
    "CustomerNameSnapshot",
    "CustomerTaxIdSnapshot",
    "CustomerAddressSnapshot",
    "IssuerBranchSnapshot", // สาขาผู้ออกเอกสาร — "สำนักงานใหญ่" / "สาขา 00001"
    "IssuerAddressSnapshot", // ที่อยู่สาขาผู้ออกเอกสาร
    "Status", // draft | sent | accepted | rejected | void | converted
    "EventID", // optional — link to internal Event/project
    "ProjectName",
    "Subtotal",
    "DiscountAmount",
    "VATAmount",
    "VATIncluded", // TRUE = ราคารวม VAT แล้ว
    "GrandTotal",
    "Notes",
    "Terms",
    "PreparedBy",
    "PreparedByUserId",
    "CreatedAt",
    "UpdatedAt",
    "PdfUrl", // ไฟล์ PDF ใน Drive (บันทึกอัตโนมัติ — /api/documents/save-sales-pdf)
    "IsVAT", // FALSE = ไม่มี VAT (ธุรกิจไม่จด VAT) — ว่าง/TRUE = มี VAT 7% (legacy rows)
    "PdfFor", // UpdatedAt ของข้อมูลที่ใช้สร้าง PdfUrl — ไม่ตรง = เอกสารถูกแก้ ต้องบันทึกใหม่
    "PdfContentFor", // CTRL-10: ลายนิ้วมือเนื้อหาที่พิมพ์ (sales-doc-fingerprint) — ตรง = ไม่ต้องมีไฟล์เวอร์ชันใหม่
    "CustomerBranchSnapshot", // BRANCH-NAME: สาขาลูกค้า (00000 = สำนักงานใหญ่)
    "CustomerBranchNameSnapshot", // BRANCH-NAME: ชื่อสาขาลูกค้า (ไม่บังคับ) — พิมพ์ "(สาขาที่ 00001 ชื่อสาขา)" ต่อท้ายชื่อ · ต่อท้าย ไม่ขยับคอลัมน์เดิม
  ],
  [SHEET_TABS.QUOTATION_LINES]: [
    "LineID",
    "QuotationID", // FK
    "LineNumber",
    "Description",
    "Quantity",
    "UnitPrice",
    "DiscountPercent",
    "LineTotal",
    "Notes",
    "Unit", // UNIT-01: หน่วยของจำนวน (ไม่บังคับ) — ต่อท้าย ไม่ขยับคอลัมน์เดิม
  ],
  // ===== S24: Billings =====
  [SHEET_TABS.BILLINGS]: [
    "BillingID",
    "DocNumber", // BIL-2026-0001 (per-org prefix configurable)
    "DocDate",
    "DueDate",
    "CustomerID",
    "CustomerNameSnapshot",
    "CustomerTaxIdSnapshot",
    "CustomerAddressSnapshot",
    "IssuerBranchSnapshot", // สาขาผู้ออกเอกสาร — "สำนักงานใหญ่" / "สาขา 00001"
    "IssuerAddressSnapshot", // ที่อยู่สาขาผู้ออกเอกสาร
    "SourceQuotationID", // optional — if converted from Quotation
    "EventID",
    "ProjectName",
    "Status", // draft | sent | partial | paid | void
    "Subtotal",
    "DiscountAmount",
    "VATAmount",
    "VATIncluded",
    "WHTPercent", // ลูกค้าหัก ณ ที่จ่ายเรา
    "WHTAmount", // = Subtotal × WHTPercent / 100
    "GrandTotal", // Subtotal + VAT
    "AmountReceivable", // GrandTotal - WHTAmount
    "PaidAmount", // running — อัปเดตเมื่อรับเงิน
    "PaidDate", // วันรับเงินครั้งล่าสุด
    "PaymentMethod", // transfer | cash | cheque | creditCard | other
    "BankAccountID", // ref → CompanyBanks (ถ้าโอน)
    "Notes",
    "Terms",
    "PreparedBy",
    "PreparedByUserId",
    "CreatedAt",
    "UpdatedAt",
    "PdfUrl",
    "WHTCertUrl", // ใบหัก ณ ที่จ่าย (50ทวิ) ที่ผู้จ่ายออกให้ — ใช้ใน flow รายรับบุคคลธรรมดา
    "IncomeType", // ประเภทเงินได้ (บุคคล): salary | service | rent | transport | other — ใช้แยกประเภทใน ภงด./50ทวิ
    "IsVAT", // FALSE = ไม่มี VAT (ธุรกิจไม่จด VAT) — ว่าง/TRUE = มี VAT 7% (legacy rows)
    "ReceiptNumber", // ใบเสร็จรับเงิน RC-2026-0001 — ออกได้เมื่อรับเงินครบ (1 ใบต่อ 1 ใบวางบิล)
    "ReceiptDate", // วันที่ใบเสร็จรับเงิน
    "DocKind", // "receipt" = ใบเสร็จรับเงินที่ออกโดยตรง (ไม่มีใบวางบิล, DocNumber = เลข RC) — ว่าง = ใบวางบิลปกติ
    "PaymentNote", // รายละเอียดการรับเงิน (รับจริง/หัก ณ ที่จ่าย/ปรับลด/หมายเหตุ) — ต่อท้ายทีละครั้งที่รับเงิน
    "PaymentEvidenceUrl", // หลักฐานการโอน/รับเงิน (ลิงก์ Drive) — รับหลายครั้ง = หลายบรรทัด
    "PdfFor", // UpdatedAt ของข้อมูลที่ใช้สร้าง PdfUrl (ใบวางบิล)
    "ReceiptPdfUrl", // ใบเสร็จรับเงิน PDF ใน Drive (บันทึกอัตโนมัติ)
    "ReceiptPdfFor", // UpdatedAt ของข้อมูลที่ใช้สร้าง ReceiptPdfUrl
    "VoidReason", // SALE-01b: เหตุผลการยกเลิกใบเสร็จ (บังคับเมื่อเป็นใบเสร็จ/ใบกำกับ หรือมีใบกำกับคู่)
    "TaxDocMode", // SALE-01: ใบเสร็จออกตรงที่มี VAT — "combined" = ใบเสร็จ/ใบกำกับ · "separate" = มีใบกำกับคู่ (snapshot ตอนออก)
    "PdfContentFor", // CTRL-10: ลายนิ้วมือเนื้อหาที่พิมพ์บนใบวางบิล — ตรง = ไม่ต้องมีไฟล์เวอร์ชันใหม่
    "CustomerBranchSnapshot", // SALE-22: สาขาผู้ซื้อ (00000 = สำนักงานใหญ่) — พิมพ์บนใบเสร็จรับเงิน/ใบกำกับภาษี
    "ReceiptPdfContentFor", // CTRL-10: ลายนิ้วมือเนื้อหาที่พิมพ์บนใบเสร็จ
    "CustomerBranchNameSnapshot", // BRANCH-NAME: ชื่อสาขาลูกค้า (ไม่บังคับ) — พิมพ์ "(สาขาที่ 00001 ชื่อสาขา)" ต่อท้ายชื่อ · ต่อท้าย ไม่ขยับคอลัมน์เดิม
  ],
  [SHEET_TABS.BILLING_LINES]: [
    "LineID",
    "BillingID",
    "LineNumber",
    "Description",
    "Quantity",
    "UnitPrice",
    "DiscountPercent",
    "LineTotal",
    "Notes",
    "Unit", // UNIT-01: หน่วยของจำนวน (ไม่บังคับ) — ต่อท้าย ไม่ขยับคอลัมน์เดิม
  ],
  // ===== S25B: Tax Invoices =====
  [SHEET_TABS.TAX_INVOICES]: [
    "TaxInvoiceID",
    "DocNumber", // TI-2026-0001 (sequential, gap-detected, RD-compliance critical)
    "DocDate", // วันที่ส่งมอบ/วันที่ให้บริการเสร็จสิ้น
    "CustomerID",
    "CustomerNameSnapshot",
    "CustomerTaxIdSnapshot",
    "CustomerBranchSnapshot", // "00000" / "00001" — RD layout requires
    "CustomerAddressSnapshot",
    "IssuerBranchSnapshot", // สาขาผู้ออกเอกสาร — "สำนักงานใหญ่" / "สาขา 00001"
    "IssuerAddressSnapshot", // ที่อยู่สาขาผู้ออกเอกสาร
    "SourceBillingID", // optional
    "SourceQuotationID", // optional (direct quotation→TI)
    "EventID",
    "ProjectName",
    "Status", // draft | issued | void
    "Subtotal", // ฐานภาษี (pre-VAT)
    "DiscountAmount",
    "VATAmount", // ภาษีขาย (output VAT)
    "VATIncluded", // TRUE = ราคารวม VAT แล้ว
    "GrandTotal",
    "Notes",
    "PreparedBy",
    "PreparedByUserId",
    "IssuedAt", // ISO timestamp ของการ issue (lock state)
    "VoidedAt",
    "VoidReason",
    "CreditNoteID", // (Phase 2) link to credit note ที่ทดแทน
    "CreatedAt",
    "UpdatedAt",
    "PdfUrl",
    // ===== S25B Phase 2: payment tracking (recordPayment) =====
    "PaidAmount", // running total of net received
    "PaidDate", // วันที่รับชำระ (latest)
    "PaymentMethod", // "cash" | "transfer" | "cheque"
    "PaymentWHTPercent", // % WHT ที่ลูกค้าหัก ณ จ่าย (0 if ไม่มี)
    "PaymentWHTAmount", // baht — ยอดหัก ณ จ่ายจริง
    "PaymentAdjustmentAmount", // baht — รายการปรับลด (negative) / เพิ่ม (positive)
    "PaymentAdjustmentNote",
    "PaymentEvidenceUrl", // หลักฐานการโอนเงิน (Drive)
    "WHTCertUrl", // ใบหัก ณ ที่จ่าย (Drive, optional — แนบทีหลังได้)
    "PaymentRecordedAt", // ISO timestamp
    "PdfFor", // UpdatedAt ของข้อมูลที่ใช้สร้าง PdfUrl — ไม่ตรง = ต้องบันทึกใหม่
    "PdfContentFor", // CTRL-10: ลายนิ้วมือเนื้อหาที่พิมพ์ — ตรง = ไม่ต้องมีไฟล์เวอร์ชันใหม่
    // TI-WHT (22/12/2569): ลูกค้าหัก ณ ที่จ่ายเรา — พิมพ์ใต้ยอดรวม + ยอดชำระ (เหมือนใบวางบิล)
    "WHTPercent",
    "WHTAmount", // = Subtotal × WHTPercent / 100
    "CustomerBranchNameSnapshot", // BRANCH-NAME: ชื่อสาขาลูกค้า (ไม่บังคับ) — พิมพ์ "(สาขาที่ 00001 ชื่อสาขา)" ต่อท้ายชื่อ · ต่อท้าย ไม่ขยับคอลัมน์เดิม
  ],
  [SHEET_TABS.TAX_INVOICE_LINES]: [
    "LineID",
    "TaxInvoiceID",
    "LineNumber",
    "Description",
    "ExpenseNature", // "goods" | "service" — สำหรับ ภพ.30 (Output VAT แยกประเภท)
    "Quantity",
    "UnitPrice",
    "DiscountPercent",
    "LineTotal",
    "Notes",
    "Unit", // UNIT-01: หน่วยของจำนวน (ไม่บังคับ) — ต่อท้าย ไม่ขยับคอลัมน์เดิม
  ],
  [SHEET_TABS.CREDIT_NOTES]: [
    "NoteID",
    "Kind", // credit = ใบลดหนี้ · debit = ใบเพิ่มหนี้
    "DocNumber", // CN-YYYY-MM-### / DN-YYYY-MM-### (เลขรันต่อเดือน ยกเลิกแล้วเลขไม่กลับมาใช้)
    "DocDate", // วันที่ออก = งวดภาษีที่ลด/เพิ่มภาษีขาย (ม.82/9-10)
    "SourceType", // tax_invoice | receipt (ใบเสร็จรับเงิน/ใบกำกับภาษี โหมดรวม)
    "SourceID",
    "SourceDocNumber", // เลขที่ใบกำกับเดิม
    "SourceDocDate", // วันที่ใบกำกับเดิม
    "OriginalSubtotal", // มูลค่าตามใบกำกับเดิม (ก่อน VAT)
    "PriorAdjustment", // ปรับไปแล้วโดยใบลด/เพิ่มหนี้ก่อนหน้า (+/−)
    "CorrectSubtotal", // มูลค่าที่ถูกต้อง (ก่อน VAT)
    "DiffAmount", // ผลต่าง (บวกเสมอ — ทิศทางตาม Kind)
    "VATAmount", // ภาษีของผลต่าง
    "GrandTotal", // ผลต่าง + ภาษี
    "ReasonCode", // lib/credit-note.ts
    "Reason", // คำอธิบายเหตุ (บังคับ)
    "Description", // รายการที่ลด/เพิ่ม
    "CustomerID",
    "CustomerNameSnapshot",
    "CustomerTaxIdSnapshot",
    "CustomerBranchSnapshot",
    "CustomerAddressSnapshot",
    "IssuerBranchSnapshot",
    "IssuerAddressSnapshot",
    "EventID",
    "ProjectName",
    "Status", // issued | void
    "VoidedAt",
    "VoidReason",
    "PreparedBy",
    "PreparedByUserId",
    "CreatedAt",
    "UpdatedAt",
    "PdfUrl",
    "PdfFor",
    "PdfContentFor",
    "CustomerBranchNameSnapshot", // BRANCH-NAME: ชื่อสาขาลูกค้า (ไม่บังคับ) — พิมพ์ "(สาขาที่ 00001 ชื่อสาขา)" ต่อท้ายชื่อ · ต่อท้าย ไม่ขยับคอลัมน์เดิม
  ],
  [SHEET_TABS.PURCHASE_NOTES]: [
    "NoteID",
    "Kind", // credit = ใบลดหนี้ · debit = ใบเพิ่มหนี้
    "PaymentID", // รายการจ่ายเดิม
    "PayeeID",
    "VendorNameSnapshot",
    "VendorTaxIdSnapshot",
    "VendorDocNumber", // เลขที่ใบลด/เพิ่มหนี้ของผู้ขาย
    "VendorDocDate", // วันที่บนใบ
    "ReceivedDate", // วันที่ได้รับ = งวดภาษีซื้อที่ปรับ (ม.82/10)
    "RefInvoiceNumber", // เลขที่ใบกำกับเดิม (snapshot)
    "BaseAmount", // มูลค่าที่ลด/เพิ่ม ก่อน VAT (บวกเสมอ — ทิศทางตาม Kind)
    "VATAmount", // ภาษีของผลต่าง (บวกเสมอ)
    "Reason",
    "FileURL",
    "EventID",
    "Status", // active | void
    "VoidedAt",
    "VoidReason",
    "CreatedBy",
    "CreatedByUserId",
    "CreatedAt",
    "UpdatedAt",
  ],
  [SHEET_TABS.BANK_STATEMENTS]: [
    "StatementID",
    "Month", // YYYY-MM (เดือนของ statement)
    "CompanyBankID", // ref → CompanyBanks (ว่าง = บัญชีอื่น/ไม่ระบุ)
    "BankLabel", // snapshot "ธนาคาร · เลขบัญชี" ตอนอัปโหลด
    "FileName",
    "FileUrl", // ลิงก์ Drive
    "FileId",
    "MonthFolderId", // โฟลเดอร์ Reports/{YYYY}/{MM} — ใช้เปิด/แชร์ให้สำนักงานบัญชี
    "Notes",
    "UploadedBy",
    "UploadedByUserId",
    "UploadedAt",
  ],
};

// ===== Default Thai Banks (Master List Seed) =====
export const DEFAULT_BANKS = [
  { bankId: "BANK001", bankName: "ธนาคารกรุงเทพ" },
  { bankId: "BANK002", bankName: "ธนาคารกสิกรไทย" },
  { bankId: "BANK003", bankName: "ธนาคารไทยพาณิชย์" },
  { bankId: "BANK004", bankName: "ธนาคารกรุงไทย" },
  { bankId: "BANK005", bankName: "ธนาคารกรุงศรีอยุธยา" },
  { bankId: "BANK006", bankName: "ธนาคารทหารไทยธนชาต" },
  { bankId: "BANK007", bankName: "ธนาคารออมสิน" },
  { bankId: "BANK008", bankName: "ธนาคารเพื่อการเกษตรและสหกรณ์การเกษตร (ธ.ก.ส.)" },
  { bankId: "BANK009", bankName: "ธนาคารยูโอบี" },
  { bankId: "BANK010", bankName: "ธนาคารซีไอเอ็มบีไทย" },
  { bankId: "BANK011", bankName: "ธนาคารแลนด์ แอนด์ เฮ้าส์" },
  { bankId: "BANK012", bankName: "ธนาคารเกียรตินาคินภัทร" },
  { bankId: "BANK013", bankName: "ธนาคารไอซีบีซี (ไทย)" },
  { bankId: "BANK014", bankName: "ธนาคารทิสโก้" },
];

/**
 * GoogleSheetsService
 * ทุก method ใช้ owner's OAuth token เพื่อ access Google Sheets
 */
/**
 * ค่าที่เก็บใน cache ต่อ 1 แท็บ = แถวดิบจาก Sheets (แถวแรกคือ header)
 * เดิมเก็บเป็น array ของ object → ชื่อคอลัมน์ซ้ำทุกแถว (Payments มี ~60 คอลัมน์)
 * ทำให้ payload ที่วิ่งไป-กลับ Redis ใหญ่กว่าที่จำเป็นหลายเท่า
 * (ยังอ่านรูปแบบเดิมได้ — ค่าที่ค้างใน cache ตอน deploy จะหมดอายุเอง)
 */
type CachedTab = string[][] | Record<string, string>[];

function rowsToRecords(cached: CachedTab): Record<string, string>[] {
  if (!cached || cached.length === 0) return [];
  if (!Array.isArray(cached[0])) return cached as Record<string, string>[]; // legacy shape
  const rows = cached as string[][];
  if (rows.length < 2) return [];
  const headers = rows[0];
  return rows.slice(1).map((row) => {
    const record: Record<string, string> = {};
    headers.forEach((header, i) => {
      record[header] = row[i] || "";
    });
    return record;
  });
}

function isQuotaError(err: unknown): boolean {
  const e = err as { code?: number; status?: number; message?: string } | null;
  if (e?.code === 429 || e?.status === 429) return true;
  return /Quota exceeded|rateLimitExceeded|RESOURCE_EXHAUSTED|Too Many Requests/i.test(
    e?.message || String(err),
  );
}

/**
 * อ่านซ้ำเมื่อชนโควตา "Read requests per minute" ของ Sheets API (รอ 1.2s แล้ว 4s)
 * แทนที่จะโยน error ให้ผู้ใช้ทันที — ใช้กับ read เท่านั้น (ปลอดภัยที่จะทำซ้ำ)
 */
async function withQuotaRetry<T>(fn: () => Promise<T>): Promise<T> {
  const delays = [1200, 4000];
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!isQuotaError(err)) throw err;
      if (attempt >= delays.length) {
        throw new Error(
          "Google Sheets รับคำขอถี่เกินไปชั่วคราว — รอสักครู่แล้วลองใหม่อีกครั้ง",
        );
      }
      await new Promise((r) => setTimeout(r, delays[attempt]));
    }
  }
}

export class GoogleSheetsService {
  private sheets: sheets_v4.Sheets;
  private spreadsheetId: string;

  constructor(accessToken: string, spreadsheetId: string) {
    const auth = new google.auth.OAuth2();
    auth.setCredentials({ access_token: accessToken });

    this.sheets = google.sheets({ version: "v4", auth });
    this.spreadsheetId = spreadsheetId;
  }

  /** id ของชีตองค์กร (อ่านอย่างเดียว) — ใช้ invalidate cache ของแท็บ */
  get sheetId(): string {
    return this.spreadsheetId;
  }

  // ===== MASTER SHEET CREATION =====

  /**
   * สร้าง Master Spreadsheet พร้อม tabs + headers ทั้งหมด
   * เรียกครั้งเดียวตอน setup org
   */
  static async createMasterSheet(
    accessToken: string,
    orgName: string
  ): Promise<{ spreadsheetId: string; spreadsheetUrl: string }> {
    const auth = new google.auth.OAuth2();
    auth.setCredentials({ access_token: accessToken });
    const sheets = google.sheets({ version: "v4", auth });

    // 1. Create spreadsheet with all tabs
    const spreadsheet = await sheets.spreadsheets.create({
      requestBody: {
        properties: {
          title: `Aim Expense — ${orgName}`,
        },
        sheets: Object.values(SHEET_TABS).map((tabName) => ({
          properties: { title: tabName },
        })),
      },
    });

    const spreadsheetId = spreadsheet.data.spreadsheetId!;
    const spreadsheetUrl = spreadsheet.data.spreadsheetUrl!;

    // 2. Write headers to each tab
    const headerRequests = Object.entries(SHEET_HEADERS).map(
      ([tabName, headers]) => ({
        range: `${tabName}!A1:${columnLetter(headers.length)}1`,
        values: [headers],
      })
    );

    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: {
        valueInputOption: "RAW",
        data: headerRequests,
      },
    });

    // 3. Format header row (bold, freeze)
    const sheetIds = spreadsheet.data.sheets!.map(
      (s) => s.properties!.sheetId!
    );

    await sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: {
        requests: sheetIds.flatMap((sheetId) => [
          {
            repeatCell: {
              range: {
                sheetId,
                startRowIndex: 0,
                endRowIndex: 1,
              },
              cell: {
                userEnteredFormat: {
                  textFormat: { bold: true },
                  backgroundColor: {
                    red: 0.93,
                    green: 0.96,
                    blue: 1,
                  },
                },
              },
              fields: "userEnteredFormat(textFormat,backgroundColor)",
            },
          },
          {
            updateSheetProperties: {
              properties: {
                sheetId,
                gridProperties: { frozenRowCount: 1 },
              },
              fields: "gridProperties.frozenRowCount",
            },
          },
        ]),
      },
    });

    return { spreadsheetId, spreadsheetUrl };
  }

  /**
   * Seed default banks (master list) ลง Banks tab
   * Use 6-column schema for backward compat (other fields empty)
   */
  async seedDefaultBanks(): Promise<number> {
    // idempotent: เติมเฉพาะธนาคารมาตรฐานที่ยังไม่มี (เรียกซ้ำได้ / org เก่าที่แท็บ Banks
    // ถูกสร้างทีหลังโดย ensureAllTabsExist แล้วว่างเปล่า → เติมให้ตอนเปิดใช้)
    const existing = await this.getAll(SHEET_TABS.BANKS);
    const have = new Set(existing.map((b) => b.BankID));
    const missing = DEFAULT_BANKS.filter((bank) => !have.has(bank.bankId));
    if (missing.length === 0) return 0;
    await this.appendRowsByHeaders(
      SHEET_TABS.BANKS,
      missing.map((bank) => ({
        BankID: bank.bankId,
        BankName: bank.bankName,
        AccountNumber: "",
        AccountName: "",
        Branch: "",
        IsDefault: "FALSE",
      }))
    );
    return missing.length;
  }

  /**
   * Ensure all required tabs exist in spreadsheet (auto-migration)
   * Add missing tabs + headers without affecting existing data
   */
  async ensureAllTabsExist(): Promise<{ added: string[]; columnsAdded: Record<string, string[]> }> {
    const meta = await this.sheets.spreadsheets.get({
      spreadsheetId: this.spreadsheetId,
      // เอาเฉพาะที่ใช้ — ไม่ดึง metadata ทั้งไฟล์
      fields: "sheets.properties(sheetId,title,gridProperties.columnCount)",
    });
    const existingTabs = new Set(
      (meta.data.sheets || []).map((s) => s.properties?.title).filter(Boolean) as string[]
    );
    const requiredTabs = Object.values(SHEET_TABS);
    const missing = requiredTabs.filter((t) => !existingTabs.has(t));

    // Auto-extend: เช็ค existing tabs ว่ามี column ครบตาม SHEET_HEADERS หรือไม่
    // ถ้าขาด → append column ใหม่ที่ปลาย row 1 (header)
    const columnsAdded: Record<string, string[]> = {};
    const existingRequired = requiredTabs.filter((t) => existingTabs.has(t));
    // อ่านแถว header ของทุกแท็บใน 1 request (batchGet) — เดิมอ่านทีละแท็บ (~20+ requests)
    // ซึ่งชนโควตา "Read requests per minute per user" (60/นาที) ของ Sheets API ได้ง่าย
    const headerRows: Record<string, string[]> = {};
    if (existingRequired.length > 0) {
      const batch = await this.sheets.spreadsheets.values.batchGet({
        spreadsheetId: this.spreadsheetId,
        ranges: existingRequired.map((t) => `${t}!1:1`),
      });
      const valueRanges = batch.data.valueRanges || [];
      existingRequired.forEach((t, i) => {
        headerRows[t] = (valueRanges[i]?.values?.[0] as string[] | undefined) || [];
      });
    }
    for (const tabName of existingRequired) {
      const expectedHeaders = SHEET_HEADERS[tabName];
      const actual = headerRows[tabName] || [];
      const missingCols = expectedHeaders.filter((h) => !actual.includes(h));
      if (missingCols.length > 0) {
        const startCol = actual.length + 1;
        const endCol = actual.length + missingCols.length;

        // R6 fix: ขยาย grid ก่อนถ้าจำนวนคอลัมน์ที่ต้องการเกิน grid ปัจจุบัน
        const sheetMeta = (meta.data.sheets || []).find(
          (s) => s.properties?.title === tabName
        );
        const currentGridCols = sheetMeta?.properties?.gridProperties?.columnCount || 26;
        if (endCol > currentGridCols) {
          const sheetId = sheetMeta?.properties?.sheetId;
          if (sheetId !== undefined && sheetId !== null) {
            await this.sheets.spreadsheets.batchUpdate({
              spreadsheetId: this.spreadsheetId,
              requestBody: {
                requests: [
                  {
                    appendDimension: {
                      sheetId,
                      dimension: "COLUMNS",
                      length: endCol - currentGridCols,
                    },
                  },
                ],
              },
            });
          }
        }

        await this.sheets.spreadsheets.values.update({
          spreadsheetId: this.spreadsheetId,
          range: `${tabName}!${columnLetter(startCol)}1:${columnLetter(endCol)}1`,
          valueInputOption: "RAW",
          requestBody: { values: [missingCols] },
        });
        columnsAdded[tabName] = missingCols;
      }
    }

    // If columns were added to existing tabs, drop the cache so next read
    // re-fetches with the new header set (existing cached rows are missing
    // the new keys until refresh).
    if (Object.keys(columnsAdded).length > 0) {
      await Promise.all(
        Object.keys(columnsAdded).map((t) => invalidateTab(this.spreadsheetId, t)),
      );
    }

    if (missing.length === 0) return { added: [], columnsAdded };

    // Create missing tabs
    await this.sheets.spreadsheets.batchUpdate({
      spreadsheetId: this.spreadsheetId,
      requestBody: {
        requests: missing.map((title) => ({
          addSheet: { properties: { title } },
        })),
      },
    });

    // Write headers for missing tabs
    const headerData = missing.map((tabName) => ({
      range: `${tabName}!A1:${columnLetter(SHEET_HEADERS[tabName].length)}1`,
      values: [SHEET_HEADERS[tabName]],
    }));
    await this.sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: this.spreadsheetId,
      requestBody: {
        valueInputOption: "RAW",
        data: headerData,
      },
    });

    // Format header rows + freeze
    const updatedMeta = await this.sheets.spreadsheets.get({
      spreadsheetId: this.spreadsheetId,
    });
    const newSheets = (updatedMeta.data.sheets || []).filter(
      (s) => missing.includes((s.properties?.title || "") as (typeof missing)[number])
    );

    await this.sheets.spreadsheets.batchUpdate({
      spreadsheetId: this.spreadsheetId,
      requestBody: {
        requests: newSheets.flatMap((sheet) => {
          const sheetId = sheet.properties!.sheetId!;
          return [
            {
              repeatCell: {
                range: { sheetId, startRowIndex: 0, endRowIndex: 1 },
                cell: {
                  userEnteredFormat: {
                    textFormat: { bold: true },
                    backgroundColor: { red: 0.93, green: 0.96, blue: 1 },
                  },
                },
                fields: "userEnteredFormat(textFormat,backgroundColor)",
              },
            },
            {
              updateSheetProperties: {
                properties: { sheetId, gridProperties: { frozenRowCount: 1 } },
                fields: "gridProperties.frozenRowCount",
              },
            },
          ];
        }),
      },
    });

    return { added: missing, columnsAdded };
  }

  // ===== GENERIC CRUD OPERATIONS =====

  /**
   * อ่านข้อมูลทั้ง tab (ยกเว้น header)
   *
   * Cached in Redis for {@link SHEETS_TTL_SEC}s — every write through
   * this service invalidates the tab key so the next read sees fresh
   * data within the same request. Cache miss falls through to Sheets
   * API; cache backend errors fail open.
   */
  async getAll(tabName: string): Promise<Record<string, string>[]> {
    const raw = await getOrFetch<CachedTab>(
      await sheetsTabKey(this.spreadsheetId, tabName),
      ttlForTab(tabName),
      () => this.getRowsUncached(tabName),
    );
    return rowsToRecords(raw);
  }

  /** อ่านทั้งแท็บจาก Google เป็นแถวดิบ (แถวแรก = header) */
  private async getRowsUncached(tabName: string): Promise<string[][]> {
    console.log(`[sheets-api] get tab=${tabName}`);
    const response = await withQuotaRetry(() =>
      this.sheets.spreadsheets.values.get({
        spreadsheetId: this.spreadsheetId,
        range: `${tabName}!A:ZZ`,
      }),
    );
    return (response.data.values as string[][] | undefined) || [];
  }

  /**
   * อ่านข้อมูลหลาย tabs ใน 1 HTTP call (Sheets values.batchGet)
   *
   * เร็วกว่าทำ Promise.all ของ getAll() เพราะ:
   * - 1 HTTPS handshake แทน N
   * - 1 connection establish แทน N
   * - Save ~50-100ms ต่อ request
   *
   * Returns: map of tabName → row records
   */
  async getAllBatch(
    tabNames: string[]
  ): Promise<Record<string, Record<string, string>[]>> {
    if (tabNames.length === 0) return {};

    // Try cache first — single Redis MGET round-trip
    const keys = await sheetsTabKeys(this.spreadsheetId, tabNames);
    const cached = await mgetCache<CachedTab>(keys);
    if (cached.every((v) => v !== null)) {
      const out: Record<string, Record<string, string>[]> = {};
      tabNames.forEach((t, i) => {
        out[t] = rowsToRecords(cached[i] as CachedTab);
      });
      return out;
    }

    // Partial miss → fetch ALL tabs in 1 Sheets batchGet (cheaper than
    // mixing per-tab calls), then warm the cache for next time
    console.log(`[sheets-api] batchGet tabs=${tabNames.join(",")}`);
    const ranges = tabNames.map((t) => `${t}!A:ZZ`);
    const response = await withQuotaRetry(() =>
      this.sheets.spreadsheets.values.batchGet({
        spreadsheetId: this.spreadsheetId,
        ranges,
      }),
    );

    const valueRanges = response.data.valueRanges || [];
    const result: Record<string, Record<string, string>[]> = {};
    const rawByTab: Record<string, string[][]> = {};
    for (let i = 0; i < tabNames.length; i++) {
      const rows = (valueRanges[i]?.values as string[][] | undefined) || [];
      rawByTab[tabNames[i]] = rows;
      result[tabNames[i]] = rowsToRecords(rows);
    }

    // Warm cache (แถวดิบ, TTL ต่อแท็บ) — await ให้ read ถัดไปใน request เดียวกันเห็นค่า
    // ใช้ key (epoch) ที่คำนวณก่อนอ่าน Google — ถ้ามี write ระหว่างนี้ epoch ขยับแล้ว ค่านี้จะไม่ถูกอ่านอีก
    await Promise.all(
      tabNames.map((t, i) => setCache(keys[i], rawByTab[t], ttlForTab(t))),
    );

    return result;
  }

  /**
   * อ่านข้อมูลโดย filter ตาม column
   */
  async getFiltered(
    tabName: string,
    filterColumn: string,
    filterValue: string
  ): Promise<Record<string, string>[]> {
    const all = await this.getAll(tabName);
    return all.filter((row) => row[filterColumn] === filterValue);
  }

  /**
   * หาข้อมูล 1 row โดย ID column
   */
  async getById(
    tabName: string,
    idColumn: string,
    idValue: string
  ): Promise<Record<string, string> | null> {
    const all = await this.getAll(tabName);
    return all.find((row) => row[idColumn] === idValue) || null;
  }

  /**
   * เพิ่มแถวใหม่ (append)
   *
   * Invalidates the tab cache so subsequent reads see the new row(s).
   * Also covers `appendRow()` and `appendRowByHeaders()` since they route here.
   */
  async appendRows(tabName: string, rows: (string | number)[][]): Promise<void> {
    await this.sheets.spreadsheets.values.append({
      spreadsheetId: this.spreadsheetId,
      range: `${tabName}!A:A`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: rows },
    });
    await invalidateTab(this.spreadsheetId, tabName);
  }

  /**
   * เพิ่ม 1 แถว
   */
  async appendRow(tabName: string, row: (string | number)[]): Promise<void> {
    await this.appendRows(tabName, [row]);
  }

  /**
   * เพิ่ม 1 แถว โดยแมปตาม "header name" ที่อยู่ใน Sheet จริง
   *
   * ปลอดภัยกว่า `appendRow(array)` เพราะ:
   * - ถ้า column order ใน Sheet จริง ต่างจาก SHEET_HEADERS ใน code → ค่าจะยังไปถูกช่อง
   * - ถ้า Sheet มี column ใหม่/หายไป → ยังเขียนถูกเท่าที่ Sheet มี
   *
   * ใช้กับข้อมูลสำคัญที่ column order อาจไม่ตรงกัน (เช่น Payments)
   */
  async appendRowByHeaders(
    tabName: string,
    data: Record<string, string | number | boolean>
  ): Promise<void> {
    // อ่าน header แถวแรกจาก Sheet จริง
    const headerResponse = await this.sheets.spreadsheets.values.get({
      spreadsheetId: this.spreadsheetId,
      range: `${tabName}!1:1`,
    });
    const sheetHeaders = headerResponse.data.values?.[0] as string[] | undefined;

    if (!sheetHeaders || sheetHeaders.length === 0) {
      throw new Error(
        `Sheet "${tabName}" ไม่มี header row — โปรดเรียก ensureAllTabsExist() ก่อน`
      );
    }

    // Map ข้อมูลเข้ากับ column order จริง
    const row: (string | number)[] = sheetHeaders.map((header) => {
      const value = data[header];
      if (value === undefined || value === null) return "";
      if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
      return preserveLeadingZeros(value);
    });

    await this.appendRow(tabName, row);
  }

  /**
   * เพิ่มหลายแถวในคำขอเดียว โดยแมปตาม header จริงของ Sheet
   * (อ่าน header 1 ครั้ง + append 1 ครั้ง — เดิม appendRowByHeaders ทีละแถว = 2 requests ต่อแถว)
   * ใช้กับรายการสินค้า/บริการของเอกสาร (lines)
   */
  async appendRowsByHeaders(
    tabName: string,
    rows: Record<string, string | number | boolean>[]
  ): Promise<void> {
    if (rows.length === 0) return;
    const headerResponse = await this.sheets.spreadsheets.values.get({
      spreadsheetId: this.spreadsheetId,
      range: `${tabName}!1:1`,
    });
    const sheetHeaders = headerResponse.data.values?.[0] as string[] | undefined;
    if (!sheetHeaders || sheetHeaders.length === 0) {
      throw new Error(
        `Sheet "${tabName}" ไม่มี header row — โปรดเรียก ensureAllTabsExist() ก่อน`
      );
    }
    const values = rows.map((data) =>
      sheetHeaders.map((header) => {
        const value = data[header];
        if (value === undefined || value === null) return "";
        if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
        return preserveLeadingZeros(value);
      })
    );
    await this.appendRows(tabName, values);
  }

  /**
   * CO-03: lock ต่อ spreadsheet+tab รอบ read-modify-write ที่อ้าง index แถว
   * (updateById / deleteById / deleteRowsWhere / setConfig) — กัน approve กับ delete
   * พร้อมกันแล้วแถวเลื่อน → เขียน/ลบผิดแถว  ไม่มี Redis = รันตรง ๆ (dev)
   */
  private withTabLock<T>(tabName: string, fn: () => Promise<T>): Promise<T> {
    // CO-24: หา index แถว (อ่าน 1-2 ครั้ง, ใต้ 429 retry ~5 วิ/ครั้ง) แล้วค่อยเขียน → ttl 20 วิ
    return withLock(`sheet:${this.spreadsheetId}:${tabName}`, fn, { ttlMs: 20000, waitMs: 20000 });
  }

  /**
   * อ่านแท็บสดจาก Google (ไม่ผ่าน Redis) แล้วหา index แถวที่ `column == value`
   * ต้องเรียกภายใน withTabLock เท่านั้น — index ที่ได้ใช้ได้เฉพาะระหว่างถือ lock
   * @returns `null` ถ้าแท็บว่าง/ไม่มีคอลัมน์ · `indexes` = index ใน `rows` (0 = header)
   */
  private async locateRowsUncached(
    tabName: string,
    column: string,
    value: string,
  ): Promise<{ headers: string[]; indexes: number[] } | null> {
    const rows = await this.getRowsUncached(tabName);
    if (rows.length < 2) return null;
    const headers = rows[0];
    const colIndex = headers.indexOf(column);
    if (colIndex === -1) return null;
    const indexes: number[] = [];
    rows.forEach((row, i) => {
      if (i > 0 && row[colIndex] === value) indexes.push(i);
    });
    return { headers, indexes };
  }

  /** sheetId (gid) ของแท็บ — ใช้กับ deleteDimension; `null` ถ้าไม่มีแท็บ (sheetId 0 = แท็บแรก ต้องไม่ใช้ falsy check) */
  private async getSheetGid(tabName: string): Promise<number | null> {
    const spreadsheet = await this.sheets.spreadsheets.get({
      spreadsheetId: this.spreadsheetId,
      fields: "sheets.properties(sheetId,title)",
    });
    const sheet = spreadsheet.data.sheets?.find(
      (sh) => sh.properties?.title === tabName
    );
    const sheetId = sheet?.properties?.sheetId;
    return sheetId === undefined || sheetId === null ? null : sheetId;
  }

  /** ลบแถวตาม index (0-based ใน rows, header = 0) จากล่างขึ้นบน — index ของแถวที่เหลือจะไม่เลื่อน */
  private async deleteRowIndexes(sheetId: number, indexes: number[]): Promise<void> {
    await this.sheets.spreadsheets.batchUpdate({
      spreadsheetId: this.spreadsheetId,
      requestBody: {
        requests: [...indexes]
          .sort((a, b) => b - a)
          .map((rowIndex) => ({
            deleteDimension: {
              range: {
                sheetId,
                dimension: "ROWS",
                startIndex: rowIndex,
                endIndex: rowIndex + 1,
              },
            },
          })),
      },
    });
  }

  /**
   * ลบทุกแถวที่ column == value ในคำขอเดียว (เช่น ลบ lines ทั้งหมดของเอกสารหนึ่งใบ)
   * อ่านแท็บ 1 ครั้ง + batchUpdate 1 ครั้ง — เดิม deleteById ทีละแถว = 3 requests ต่อแถว
   * @returns จำนวนแถวที่ลบ
   */
  async deleteRowsWhere(
    tabName: string,
    column: string,
    value: string
  ): Promise<number> {
    if (!value) return 0;
    return this.withTabLock(tabName, async () => {
      // อ่านสดใน lock — index ต้องเป็นของจริง ณ ตอนลบ
      const located = await this.locateRowsUncached(tabName, column, value);
      if (!located || located.indexes.length === 0) return 0;

      const sheetId = await this.getSheetGid(tabName);
      if (sheetId === null) return 0;

      await this.deleteRowIndexes(sheetId, located.indexes);
      await invalidateTab(this.spreadsheetId, tabName);
      return located.indexes.length;
    });
  }

  /**
   * อัปเดตข้อมูล โดยหา row จาก ID column
   *
   * CO-02: เขียนเฉพาะเซลล์ที่เปลี่ยน (values.batchUpdate รายเซลล์) — เดิมเขียนทับทั้งแถว
   * จากค่าที่อ่านกลับมาแบบ formatted ด้วย USER_ENTERED ทำให้เลขภาษี/เลขสาขาที่ขึ้นต้นด้วย 0
   * ในคอลัมน์ที่ "ไม่ได้แก้" ถูก Sheets ตีความเป็นตัวเลข (0105... → 105...)
   */
  async updateById(
    tabName: string,
    idColumn: string,
    idValue: string,
    updates: Record<string, string | number>
  ): Promise<boolean> {
    return this.withTabLock(tabName, async () => {
      // CO-03: อ่านสดใน lock (ไม่ผ่าน Redis) แล้วเขียนทันที — ไม่มีใครเลื่อนแถวระหว่างนี้ได้
      const located = await this.locateRowsUncached(tabName, idColumn, idValue);
      if (!located || located.indexes.length === 0) return false;
      const { headers, indexes } = located;
      const rowNumber = indexes[0] + 1; // A1 notation = 1-based

      const data: sheets_v4.Schema$ValueRange[] = [];
      for (const [key, value] of Object.entries(updates)) {
        const colIndex = headers.indexOf(key);
        if (colIndex === -1) continue;
        data.push({
          range: `${tabName}!${columnLetter(colIndex + 1)}${rowNumber}`,
          values: [[preserveLeadingZeros(value)]],
        });
      }

      // แถวมีอยู่แต่ไม่มีคอลัมน์ไหนตรง header → ถือว่าสำเร็จเหมือนเดิม (เดิมเขียนแถวเดิมกลับ)
      if (data.length > 0) {
        await this.sheets.spreadsheets.values.batchUpdate({
          spreadsheetId: this.spreadsheetId,
          requestBody: { valueInputOption: "USER_ENTERED", data },
        });
      }

      await invalidateTab(this.spreadsheetId, tabName);
      return true;
    });
  }

  /**
   * ลบแถว โดยหาจาก ID column
   */
  async deleteById(
    tabName: string,
    idColumn: string,
    idValue: string
  ): Promise<boolean> {
    return this.withTabLock(tabName, async () => {
      const located = await this.locateRowsUncached(tabName, idColumn, idValue);
      if (!located || located.indexes.length === 0) return false;

      const sheetId = await this.getSheetGid(tabName);
      if (sheetId === null) return false;

      // ลบเฉพาะแถวแรกที่ตรง ID (พฤติกรรมเดิม)
      await this.deleteRowIndexes(sheetId, [located.indexes[0]]);
      await invalidateTab(this.spreadsheetId, tabName);
      return true;
    });
  }

  // ===== DOMAIN-SPECIFIC METHODS =====

  /**
   * ดึง Events ทั้งหมด
   */
  async getEvents() {
    return this.getAll(SHEET_TABS.EVENTS);
  }

  /**
   * ดึง Event ตาม ID
   */
  async getEventById(eventId: string) {
    return this.getById(SHEET_TABS.EVENTS, "EventID", eventId);
  }

  /**
   * ดึง Payments ของ Event
   */
  async getPaymentsByEvent(eventId: string) {
    return this.getFiltered(SHEET_TABS.PAYMENTS, "EventID", eventId);
  }

  /**
   * ดึง Payments ทั้งหมด
   */
  async getPayments() {
    return this.getAll(SHEET_TABS.PAYMENTS);
  }

  /**
   * ดึง Pending Payments (รอ approve)
   */
  async getPendingPayments() {
    return this.getFiltered(SHEET_TABS.PAYMENTS, "Status", "pending");
  }

  /**
   * ดึง Payees ทั้งหมด
   */
  async getPayees() {
    return this.getAll(SHEET_TABS.PAYEES);
  }

  /**
   * ดึง Payee ตาม ID
   */
  async getPayeeById(payeeId: string) {
    return this.getById(SHEET_TABS.PAYEES, "PayeeID", payeeId);
  }

  /**
   * ดึง Banks ทั้งหมด
   */
  async getBanks() {
    return this.getAll(SHEET_TABS.BANKS);
  }

  /**
   * ดึง Event Assignments
   */
  async getEventAssignments(eventId: string) {
    return this.getFiltered(SHEET_TABS.EVENT_ASSIGNMENTS, "EventID", eventId);
  }

  /**
   * ดึง EventID ทั้งหมดที่ user คนนี้ได้รับ assigned
   * ใช้สำหรับ filter project picker ใน LINE OA
   *
   * Resilient match: tries to match any of the user's identifiers (id/email/
   * lineUserId/displayName) against the UserID column — recovers from cases
   * where assignments were entered in the sheet using a friendlier label
   * (email, LINE display name) instead of the canonical Prisma user.id.
   *
   * EventID is trimmed on read so trailing whitespace in the sheet doesn't
   * break Set membership downstream.
   */
  async getEventIdsAssignedToUser(
    user: string | { id: string; email?: string | null; lineUserId?: string | null; lineDisplayName?: string | null },
  ): Promise<string[]> {
    // Normalize to a list of candidate identifiers (lowercased + trimmed)
    const candidates = new Set<string>();
    const add = (v?: string | null) => {
      if (!v) return;
      const t = String(v).trim();
      if (t) candidates.add(t.toLowerCase());
    };
    if (typeof user === "string") {
      add(user);
    } else {
      add(user.id);
      add(user.email);
      add(user.lineUserId);
      add(user.lineDisplayName);
    }

    const all = await this.getAll(SHEET_TABS.EVENT_ASSIGNMENTS);
    const matched = all.filter((row) => {
      const cell = String(row.UserID || "").trim().toLowerCase();
      return cell.length > 0 && candidates.has(cell);
    });

    // Diagnostic log when we find nothing — helps surface UserID format mismatch
    if (matched.length === 0 && all.length > 0) {
      const sampleUserIds = [
        ...new Set(all.slice(0, 5).map((r) => String(r.UserID || ""))),
      ].map((v) => JSON.stringify(v));
      console.warn(
        `[Sheets] EventAssignments: 0 rows matched ${candidates.size} candidate identifier(s) ` +
          `(of ${all.length} total rows). Sample UserIDs in sheet: ${sampleUserIds.join(", ")}`,
      );
    }

    return matched.map((a) => String(a.EventID || "").trim()).filter(Boolean);
  }

  /**
   * ดึง Config tab ทั้งหมด (Key → Value map)
   * Config tab ใช้เก็บ org-level settings เช่น BUYER_NAME, BUYER_TAX_ID,
   * BUYER_BRANCH, BUYER_ADDRESS — สำหรับ auto-correct buyer info จาก OCR
   *
   * Robust against:
   *   - Missing tab (returns {})
   *   - User-created tab without proper "Key"/"Value" headers
   *   - Header row with case variations ("key"/"Key"/"KEY")
   *   - Data starting on row 1 instead of row 2
   */
  /**
   * Upsert key/value ลง Config tab
   * - ถ้ามี key อยู่แล้ว → update Value
   * - ถ้าไม่มี → append row ใหม่
   *
   * Resilient: ถ้า Config tab ไม่มี header ให้สร้างเอง (Key/Value)
   */
  async setConfig(key: string, value: string): Promise<void> {
    // CO-03: index แถวของ key ต้องไม่เลื่อนระหว่างอ่านกับเขียน
    return this.withTabLock(SHEET_TABS.CONFIG, async () => {
      // อ่านทั้ง tab เพื่อหา row index
      let rows: string[][] = [];
      try {
        const response = await this.sheets.spreadsheets.values.get({
          spreadsheetId: this.spreadsheetId,
          range: `${SHEET_TABS.CONFIG}!A:B`,
        });
        rows = (response.data.values as string[][] | undefined) || [];
      } catch (err) {
        // CO-08: 401/invalid_grant ไม่ใช่ "tab ไม่มี" — โยนต่อให้ sheets-context refresh/ปิดการเชื่อมต่อ
        if (isGoogleAuthError(err)) throw err;
        // แอปมองไม่เห็นชีตทั้งไฟล์ (ไม่ใช่แค่ tab หาย) → โยนต่อให้ sheets-context แปลงเป็นข้อความไทย
        if (isFileAccessError(err) && !/Unable to parse range/i.test(String((err as Error)?.message))) throw err;
        // tab ไม่มี — ปล่อยให้ ensureAllTabsExist() เรียกก่อน (caller responsibility)
        throw new Error(`Sheet "${SHEET_TABS.CONFIG}" not found`);
      }

      // Detect header row
      const firstA = String(rows[0]?.[0] ?? "").trim().toLowerCase();
      const hasHeader = firstA === "key" || firstA === "keys";
      const startIdx = hasHeader ? 1 : 0;

      // Find existing row
      let existingRow = -1;
      for (let i = startIdx; i < rows.length; i++) {
        if (String(rows[i]?.[0] ?? "").trim() === key) {
          existingRow = i;
          break;
        }
      }

      if (existingRow !== -1) {
        // Update Value column (B) only — preserve Key
        const range = `${SHEET_TABS.CONFIG}!B${existingRow + 1}`;
        await this.sheets.spreadsheets.values.update({
          spreadsheetId: this.spreadsheetId,
          range,
          valueInputOption: "USER_ENTERED",
          requestBody: { values: [[value]] },
        });
        await invalidateTab(this.spreadsheetId, SHEET_TABS.CONFIG);
        return;
      }

      // Append new row (Key, Value) — appendRow → appendRows already invalidates
      await this.appendRow(SHEET_TABS.CONFIG, [key, value]);
    });
  }

  async getConfigMap(): Promise<Record<string, string>> {
    return getOrFetch(
      sheetsConfigMapKey(this.spreadsheetId),
      SHEETS_TTL_SEC,
      () => this.getConfigMapUncached(),
    );
  }

  private async getConfigMapUncached(): Promise<Record<string, string>> {
    try {
      const response = await this.sheets.spreadsheets.values.get({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.CONFIG}!A:B`,
      });
      const rows = (response.data.values as string[][] | undefined) || [];
      if (rows.length === 0) return {};

      // Detect header row: if A1 looks like a header label, skip it.
      const firstA = String(rows[0]?.[0] ?? "").trim().toLowerCase();
      const startIdx = firstA === "key" || firstA === "keys" ? 1 : 0;

      const map: Record<string, string> = {};
      for (let i = startIdx; i < rows.length; i++) {
        const key = String(rows[i]?.[0] ?? "").trim();
        const value = String(rows[i]?.[1] ?? "").trim();
        if (key) map[key] = value;
      }
      return map;
    } catch (err) {
      // CO-08: token ถูกยกเลิกต้องไม่กลายเป็น config ว่าง ๆ เงียบ ๆ
      if (isGoogleAuthError(err)) throw err;
      // ชีตทั้งไฟล์เข้าไม่ได้ต้องไม่กลายเป็น config ว่าง ๆ เงียบ ๆ เช่นกัน
      if (isFileAccessError(err) && !/Unable to parse range/i.test(String((err as Error)?.message))) throw err;
      console.warn("[Sheets] getConfigMap failed (tab missing/no access):", err);
      return {};
    }
  }

  // ===== Revenue module (S23+) =====

  /**
   * ดึง Customers ทั้งหมด
   */
  async getCustomers() {
    return this.getAll(SHEET_TABS.CUSTOMERS);
  }

  /**
   * ดึง Customer ตาม ID
   */
  async getCustomerById(customerId: string) {
    return this.getById(SHEET_TABS.CUSTOMERS, "CustomerID", customerId);
  }

  /**
   * ดึง Quotations ทั้งหมด (header rows)
   */
  async getQuotations() {
    return this.getAll(SHEET_TABS.QUOTATIONS);
  }

  /**
   * ดึง Quotation ตาม ID
   */
  async getQuotationById(quotationId: string) {
    return this.getById(SHEET_TABS.QUOTATIONS, "QuotationID", quotationId);
  }

  /**
   * ดึง Quotation lines ของ quotation นั้น (FK = QuotationID)
   */
  async getQuotationLines(quotationId: string) {
    return this.getFiltered(
      SHEET_TABS.QUOTATION_LINES,
      "QuotationID",
      quotationId
    );
  }

  // ===== Billings (S24) =====

  async getBillings() {
    return this.getAll(SHEET_TABS.BILLINGS);
  }

  async getBillingById(billingId: string) {
    return this.getById(SHEET_TABS.BILLINGS, "BillingID", billingId);
  }

  async getBillingLines(billingId: string) {
    return this.getFiltered(SHEET_TABS.BILLING_LINES, "BillingID", billingId);
  }

  // ===== Tax Invoices (S25B) =====

  async getTaxInvoices() {
    return this.getAll(SHEET_TABS.TAX_INVOICES);
  }

  async getTaxInvoiceById(taxInvoiceId: string) {
    return this.getById(SHEET_TABS.TAX_INVOICES, "TaxInvoiceID", taxInvoiceId);
  }

  async getTaxInvoiceLines(taxInvoiceId: string) {
    return this.getFiltered(
      SHEET_TABS.TAX_INVOICE_LINES,
      "TaxInvoiceID",
      taxInvoiceId,
    );
  }

  // ===== ID GENERATION =====

  /**
   * สร้าง unique ID (prefix + timestamp + random)
   */
  static generateId(prefix: string): string {
    const timestamp = Date.now().toString(36);
    const random = Math.random().toString(36).substring(2, 6);
    return `${prefix}-${timestamp}-${random}`.toUpperCase();
  }
}

// ===== Helper =====

/**
 * Force text-mode for values that look like numbers but need to keep leading zeros
 * (e.g. taxId "0123456789012", branchNumber "00001", phone "0812345678")
 *
 * Sheets API USER_ENTERED parses pure-digit strings as numbers → drops leading 0.
 * Prefix with apostrophe (') tells Sheets "store as text" — apostrophe consumed,
 * value still reads back as the original string.
 */
/**
 * Force digit-only STRING values to be stored as text in Google Sheets.
 *
 * เลขบัตรประชาชน / เลขผู้เสียภาษี (13 หลัก) และเลขสาขา (00000) เป็น "ข้อความ"
 * ไม่ใช่ตัวเลข — ถ้าปล่อยให้ Sheets (USER_ENTERED) แปลงเป็น number จะ (ก) ตัด 0
 * นำหน้าทิ้ง และ (ข) เปลี่ยนเป็น scientific notation/เสียความแม่นยำ.
 *
 * เติม leading apostrophe → Sheets เก็บเป็น text (apostrophe ไม่ติดมากับค่าที่อ่านกลับ).
 * จำนวนเงิน/จำนวน ส่งมาเป็น `number` (typeof !== "string") → ผ่านไปตามเดิม ไม่กระทบ.
 */
function preserveLeadingZeros(value: string | number): string | number {
  if (typeof value !== "string") return value;
  if (/^\d+$/.test(value)) return `'${value}`;
  return value;
}

/**
 * Convert column number to letter (1 = A, 26 = Z, 27 = AA, etc.)
 */
function columnLetter(colNum: number): string {
  let letter = "";
  let num = colNum;
  while (num > 0) {
    const remainder = (num - 1) % 26;
    letter = String.fromCharCode(65 + remainder) + letter;
    num = Math.floor((num - 1) / 26);
  }
  return letter;
}
