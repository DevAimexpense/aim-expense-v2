// ===========================================
// เอกสารขายแต่ละชนิด: แท็บ · คอลัมน์ไฟล์ PDF ใน Drive · สิทธิ์ — ใช้ร่วมกัน
//   /api/documents/save-sales-pdf (บันทึก) และ /api/documents/sales-pdf (BULK-03 ดึงไฟล์จาก Drive)
// ===========================================

import { SHEET_TABS } from "@/server/services/google-sheets.service";
import type { FingerprintOpts, SalesDocKind } from "./sales-doc-fingerprint";
import { prisma } from "@/lib/prisma";
import { readReceiptMode } from "@/lib/org-settings";

export type { SalesDocKind };

export const SALES_DOC_KIND: Record<
  SalesDocKind,
  {
    tab: string;
    idCol: string;
    perm: "manageQuotations" | "manageBillings" | "manageTaxInvoices";
    urlCol: string;
    forCol: string;
    /** CTRL-10: คอลัมน์ลายนิ้วมือเนื้อหาที่พิมพ์ */
    fpCol: string;
    linesTab: string;
    label: string;
  }
> = {
  quotation: { tab: SHEET_TABS.QUOTATIONS, idCol: "QuotationID", perm: "manageQuotations", urlCol: "PdfUrl", forCol: "PdfFor", fpCol: "PdfContentFor", linesTab: SHEET_TABS.QUOTATION_LINES, label: "ใบเสนอราคา" },
  billing: { tab: SHEET_TABS.BILLINGS, idCol: "BillingID", perm: "manageBillings", urlCol: "PdfUrl", forCol: "PdfFor", fpCol: "PdfContentFor", linesTab: SHEET_TABS.BILLING_LINES, label: "ใบวางบิล" },
  "tax-invoice": { tab: SHEET_TABS.TAX_INVOICES, idCol: "TaxInvoiceID", perm: "manageTaxInvoices", urlCol: "PdfUrl", forCol: "PdfFor", fpCol: "PdfContentFor", linesTab: SHEET_TABS.TAX_INVOICE_LINES, label: "ใบกำกับภาษี" },
  receipt: { tab: SHEET_TABS.BILLINGS, idCol: "BillingID", perm: "manageBillings", urlCol: "ReceiptPdfUrl", forCol: "ReceiptPdfFor", fpCol: "ReceiptPdfContentFor", linesTab: SHEET_TABS.BILLING_LINES, label: "ใบเสร็จรับเงิน" },
  // SALE-02: ใบลด/เพิ่มหนี้ไม่มีแท็บรายการ (linesTab ว่าง = ลายนิ้วมือจากหัวเอกสารอย่างเดียว)
  "credit-note": { tab: SHEET_TABS.CREDIT_NOTES, idCol: "NoteID", perm: "manageTaxInvoices", urlCol: "PdfUrl", forCol: "PdfFor", fpCol: "PdfContentFor", linesTab: "", label: "ใบลด/เพิ่มหนี้" },
};

export const isSalesDocKind = (k: string | null | undefined): k is SalesDocKind => !!k && k in SALES_DOC_KIND;

/** PAY-BOX: ตัวเลือกลายนิ้วมือขององค์กร — ใบกำกับภาษีโหมดรวมพิมพ์กล่องรับเงิน (อ่าน DB เฉพาะใบกำกับ) */
export async function salesDocFingerprintOpts(orgId: string, kind: SalesDocKind): Promise<FingerprintOpts> {
  if (kind !== "tax-invoice") return {};
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
  return { paymentBox: readReceiptMode(org?.settings) === "combined" };
}
