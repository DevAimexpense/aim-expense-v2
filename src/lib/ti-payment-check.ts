/**
 * PAID-RESET (Pim 23/12/2569): ใบกำกับที่รับเงินแล้วรีเซ็ตแก้ยอดได้ — ข้อมูลรับเงินเดิมเก็บไว้
 * ถ้าแก้ยอดแล้วไม่ได้แก้การรับเงินด้วย ยอดรับจะไม่ตรงกับยอดเอกสาร → แสดงเตือนให้แก้
 * สูตรเดียวกับช่องรับชำระ: ยอดรับสุทธิ = ยอดรวม − หัก ณ ที่จ่าย ± ปรับปรุง
 */
export function tiPaymentMismatch(h: {
  isPaid: boolean;
  grandTotal: number;
  paidAmount: number;
  paymentWHTAmount: number;
  paymentAdjustmentAmount: number;
}): boolean {
  if (!h.isPaid) return false;
  const expected = h.grandTotal - h.paymentWHTAmount + h.paymentAdjustmentAmount;
  return Math.abs(h.paidAmount - expected) > 0.01;
}

export const TI_PAYMENT_MISMATCH_TEXT =
  "ยอดรับเงินที่บันทึกไว้ไม่ตรงกับยอดเอกสาร (ยอดรวม − หัก ณ ที่จ่าย ± ปรับปรุง) — กด \"แก้ไขข้อมูลการเก็บเงิน\" เพื่อแก้";

/** ข้อความเพิ่มใน popup ยกเลิกใบที่รับเงินแล้ว — การรับเงินเก็บไว้กับใบที่ยกเลิก (ไม่ย้ายไปใบใหม่ให้เอง) */
export function voidPaidNote(paidAmount: number): string {
  const amt = paidAmount.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `ใบนี้บันทึกรับเงินแล้ว ${amt} บาท — ข้อมูลรับเงิน (สลิป, หัก ณ ที่จ่าย) เก็บไว้กับใบที่ยกเลิก ถ้าออกใบใหม่แทน ให้บันทึกรับเงินที่ใบใหม่ด้วย`;
}
