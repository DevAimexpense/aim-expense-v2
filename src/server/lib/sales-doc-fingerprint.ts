// ===========================================
// CTRL-10: ลายนิ้วมือ "สิ่งที่พิมพ์บนเอกสารขาย" — ใช้ตัดสินว่าต้องบันทึก PDF เวอร์ชันใหม่ลง Drive ไหม
//
// เดิมผูกกับ UpdatedAt → แนบสลิป/ออกใบเสร็จจากใบวางบิล/บันทึก PDF ฯลฯ ทำให้เกิด _v2, _v3
// ที่หน้าตาเหมือนเดิม · ตอนนี้: เทียบข้อมูลหัวเอกสาร (ตัดคอลัมน์ที่ไม่ได้พิมพ์) + รายการสินค้า
// (ตัด LineID ที่สร้างใหม่ทุกครั้งที่แก้) — เหมือนเดิม = ใช้ไฟล์เดิม · ต่าง = เวอร์ชันใหม่ (CTRL-09)
// ===========================================

import { createHash } from "crypto";

export type SalesDocKind = "quotation" | "billing" | "tax-invoice" | "receipt" | "credit-note";

type Row = Record<string, string | undefined>;

/** คอลัมน์ที่ไม่ได้พิมพ์บนเอกสาร (เปลี่ยนแล้วไม่ต้องมีไฟล์ใหม่) */
const COMMON_SKIP = new Set([
  "UpdatedAt",
  "CreatedAt",
  "PdfUrl",
  "PdfFor",
  "PdfContentFor",
  "ReceiptPdfUrl",
  "ReceiptPdfFor",
  "ReceiptPdfContentFor",
  "PaymentEvidenceUrl",
  "WHTCertUrl",
  "PreparedByUserId",
  "IssuedAt",
  "VoidedAt",
  "PaymentRecordedAt",
  "FileUrl",
  "UploadedFileUrl",
]);

/** ใบวางบิล: เลข/วันที่ใบเสร็จ (ออกทีหลังที่แถวเดียวกัน) ไม่ได้พิมพ์บนใบวางบิล */
const BILLING_SKIP = new Set(["ReceiptNumber", "ReceiptDate", "VoidReason", "TaxDocMode"]);

/**
 * CTRL-11: ใบกำกับภาษี — หน้าเอกสารไม่พิมพ์การรับชำระ (taxInvoice.recordPayment)
 * (ตรวจ documents/tax-invoice/[id]/document.tsx แล้ว) · สถานะยังนับ (ยกเลิก = มีตราประทับ)
 */
const TAX_INVOICE_SKIP = new Set([
  "PaidAmount",
  "PaidDate",
  "PaymentMethod",
  "PaymentWHTPercent",
  "PaymentWHTAmount",
  "PaymentAdjustmentAmount",
  "PaymentAdjustmentNote",
]);

/** PAY-BOX: ใบกำกับภาษีโหมดรวม — กล่องรับเงินพิมพ์ PaidAmount / PaidDate / PaymentMethod ส่วนที่เหลือยังไม่พิมพ์ */
const TAX_INVOICE_PAYBOX_SKIP = new Set(
  [...TAX_INVOICE_SKIP].filter((k) => !["PaidAmount", "PaidDate", "PaymentMethod"].includes(k)),
);

/** CTRL-11: ใบเสนอราคา — หน้าเอกสารไม่พิมพ์สถานะ (sent/accepted/converted …) */
const QUOTATION_SKIP = new Set(["Status"]);

const KIND_SKIP: Record<SalesDocKind, Set<string> | undefined> = {
  billing: BILLING_SKIP,
  "tax-invoice": TAX_INVOICE_SKIP,
  quotation: QUOTATION_SKIP,
  receipt: undefined,
  "credit-note": undefined,
};

/** คอลัมน์ของรายการสินค้าที่ไม่ได้พิมพ์ */
const LINE_SKIP = new Set(["LineID", "BillingID", "QuotationID", "TaxInvoiceID"]);

function stable(row: Row, skip: Set<string>, extraSkip?: Set<string>): [string, string][] {
  return Object.keys(row)
    .filter((k) => !skip.has(k) && !extraSkip?.has(k))
    .map((k) => [k, String(row[k] ?? "").trim()] as [string, string])
    // คอลัมน์ว่าง (รวมคอลัมน์ใหม่ที่ ensureTabs เพิ่มทีหลัง) ไม่นับ — เพิ่มคอลัมน์ไม่ทำให้เกิดเวอร์ชันใหม่
    .filter(([, v]) => v !== "")
    .sort(([a], [b]) => a.localeCompare(b));
}

/**
 * PAY-BOX (Pim 23/12/2569): ใบเสร็จรับเงิน/ใบกำกับภาษี (โหมดรวม) พิมพ์กล่องรับเงินแล้ว → ข้อมูลรับเงินนับเป็นสิ่งที่พิมพ์
 * เฉพาะการรับเงินที่บันทึกตั้งแต่เวลานี้ — ใบที่รับเงินไว้ก่อนหน้า คงไฟล์ใน Drive เดิม (Pim เลือก "ก." ไม่สร้างไฟล์ใหม่ย้อนหลัง)
 */
export const PAYMENT_BOX_SINCE = "2026-12-23T04:43:00.000Z";

export type FingerprintOpts = {
  /** หน้าเอกสารนี้พิมพ์กล่องรับเงิน (ใบกำกับภาษีขององค์กรโหมดรวม) */
  paymentBox?: boolean;
};

function kindSkip(kind: SalesDocKind, header: Row, opts?: FingerprintOpts): Set<string> | undefined {
  if (kind === "tax-invoice" && opts?.paymentBox && (header.PaymentRecordedAt || "") >= PAYMENT_BOX_SINCE) {
    // นับเฉพาะที่พิมพ์ในกล่องรับเงิน (วิธี · วันที่ · จำนวนเงิน) — หัก ณ ที่จ่าย/ปรับยอด/หมายเหตุการรับเงิน
    // ไม่ได้พิมพ์ → แก้แค่นั้นไม่ต้องมีไฟล์ใหม่ที่หน้าตาเหมือนเดิม (CTRL-10)
    return TAX_INVOICE_PAYBOX_SKIP;
  }
  return KIND_SKIP[kind];
}

export function salesDocFingerprint(kind: SalesDocKind, header: Row, lines: Row[], opts?: FingerprintOpts): string {
  const head = stable(header, COMMON_SKIP, kindSkip(kind, header, opts));
  const body = [...lines]
    .sort((a, b) => (parseInt(a.LineNumber || "0", 10) || 0) - (parseInt(b.LineNumber || "0", 10) || 0))
    .map((l) => stable(l, LINE_SKIP));
  return createHash("sha1").update(JSON.stringify([kind, head, body])).digest("hex").slice(0, 20);
}
