// ===========================================
// TI-RESET: รีเซ็ตใบกำกับภาษีที่ออกเลขแล้วกลับเป็นร่างเพื่อแก้ไข — คงเลขเดิม (Pim ตัดสิน 2026-12-22)
//
// สถานะหลังรีเซ็ต = "draft" แต่ DocNumber ยังอยู่ ("ร่างที่มีเลข") → เลขถูกจองไว้ ห้ามใช้ซ้ำ/ห้ามลบทิ้ง
// กดออกใบอีกครั้ง = ใช้เลขเดิม (ไม่ออกเลขใหม่) · ระหว่างเป็นร่าง ใบนี้ไม่ถูกนับในรายงานภาษีขาย
// ===========================================

type Row = Record<string, string | undefined>;

/** ร่างที่เคยออกเลขแล้ว (ถูกรีเซ็ต) — เลขยังเป็นของใบนี้ */
export function isResetDraft(row: Row): boolean {
  return (row.Status || "draft") === "draft" && !!(row.DocNumber || "").trim();
}

/** เดือนของเลขเอกสาร `{PREFIX}-{YYYY}-{MM}-{NNN}` → "YYYY-MM" · รูปแบบเก่า/อ่านไม่ได้ → "" */
export function docNumberPeriod(docNumber: string): string {
  const m = /-(\d{4})-(\d{2})-\d+$/.exec((docNumber || "").trim());
  return m ? `${m[1]}-${m[2]}` : "";
}

/**
 * ร่างที่มีเลข: วันที่ใหม่ต้องอยู่เดือนเดียวกับเลข (เลขรันรายเดือน — ย้ายเดือนแล้วเลขจะผิดลำดับของเดือนใหม่)
 * คืนข้อความเมื่อห้าม · null = ได้
 */
export function resetDraftDateBlockReason(docNumber: string, newDocDate: string): string | null {
  const period = docNumberPeriod(docNumber);
  if (!period || !newDocDate) return null;
  if (newDocDate.slice(0, 7) === period) return null;
  const [y, m] = period.split("-");
  return `ใบ ${docNumber} ใช้เลขของเดือน ${m}/${Number(y) + 543} — วันที่เอกสารต้องอยู่ในเดือนเดียวกัน (ถ้าต้องย้ายเดือน ให้ยกเลิกใบนี้แล้วออกใบใหม่)`;
}

/**
 * เหตุที่รีเซ็ตไม่ได้ (ไม่รวมงวดปิด — ตรวจแยกด้วย assertPeriodOpen) · null = รีเซ็ตได้
 * - ต้องเป็นใบที่ออกเลขแล้ว
 * - รับเงินแล้ว → แก้ยอดไม่ได้ (ยอดรับ/หัก ณ ที่จ่ายผูกกับยอดเดิม) ใช้ใบลด/เพิ่มหนี้
 * - มีใบลด/เพิ่มหนี้อ้างอยู่ → แก้แล้วฐานของใบลด/เพิ่มหนี้ผิด
 * - ใบกำกับคู่ของใบเสร็จออกตรง → ระบบสร้าง/ลบตามใบเสร็จ ต้องแก้ที่ใบเสร็จ
 */
export function tiResetBlockReason(
  ti: Row,
  ctx: { activeNotes: string[]; pairedReceiptNo?: string | null },
): string | null {
  const status = ti.Status || "draft";
  if (status === "void") return "ใบกำกับภาษีนี้ถูกยกเลิกแล้ว — รีเซ็ตไม่ได้";
  if (status !== "issued") return "รีเซ็ตได้เฉพาะใบที่ออกเลขแล้ว (ใบร่างกดแก้ไขได้เลย)";
  if ((parseFloat(ti.PaidAmount || "") || 0) > 0) {
    return `ใบ ${ti.DocNumber} บันทึกรับเงินแล้ว — แก้ยอดไม่ได้ ให้ออกใบลดหนี้/เพิ่มหนี้แทน`;
  }
  if (ctx.activeNotes.length > 0) {
    return `ใบ ${ti.DocNumber} มีใบลด/เพิ่มหนี้ ${ctx.activeNotes.join(", ")} อ้างอยู่ — ยกเลิกใบเหล่านั้นก่อน`;
  }
  if (ctx.pairedReceiptNo) {
    return `ใบ ${ti.DocNumber} เป็นใบกำกับคู่ของใบเสร็จ ${ctx.pairedReceiptNo} — แก้ที่เมนูใบเสร็จรับเงิน`;
  }
  return null;
}
