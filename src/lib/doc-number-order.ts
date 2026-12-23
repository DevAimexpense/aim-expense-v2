// ===========================================
// SORT-01 (Pim 23/12/2569): หน้ารายการเอกสารขายทุกหน้าเรียงตาม "เลขที่เอกสาร" (ใหม่ → เก่า)
// ไม่ใช่ตามเวลาที่เพิ่มแถวในชีต — ใบที่เพิ่มแถวก่อนแต่ได้เลขทีหลัง ต้องอยู่ตามเลขของมัน
// เลขรูปแบบ PREFIX-YYYY-MM-NNN (เลขรันรายเดือน) → เทียบปี · เดือน · ลำดับ เป็นตัวเลข (NNN เกิน 999 ก็ถูก)
// ===========================================

const NUM_RE = /^(.*?)-?(\d{4})-(\d{2})-(\d+)$/;

function parts(docNumber: string): [number, number, number, string] | null {
  const m = NUM_RE.exec((docNumber || "").trim());
  if (!m) return null;
  return [parseInt(m[2], 10), parseInt(m[3], 10), parseInt(m[4], 10), m[1]];
}

/**
 * เรียงเลขที่จากใหม่ไปเก่า · ใบที่ยังไม่มีเลข (ร่างเก่า) อยู่ท้าย
 * คืน 0 เมื่อเลขเท่ากัน/ไม่มีเลขทั้งคู่ — ให้ผู้เรียกเทียบต่อด้วยวันที่/เวลาสร้าง
 */
export function compareDocNumberDesc(a: string, b: string): number {
  const pa = parts(a);
  const pb = parts(b);
  if (pa && pb) {
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return (pb[i] as number) - (pa[i] as number);
    return pb[3].localeCompare(pa[3]);
  }
  if (a && !b) return -1;
  if (!a && b) return 1;
  if (!pa && !pb) return (b || "").localeCompare(a || "");
  return pa ? -1 : 1; // เลขตามรูปแบบมาก่อนเลขรูปแบบอื่น
}

/** ตัวเรียงแถวชีต: เลขที่ (ใหม่ → เก่า) → วันที่เอกสาร → เวลาสร้าง */
export function byDocNumberDesc<T extends Record<string, string>>(numberKey: keyof T & string = "DocNumber") {
  return (a: T, b: T) =>
    compareDocNumberDesc(a[numberKey] || "", b[numberKey] || "") ||
    (b.DocDate || "").localeCompare(a.DocDate || "") ||
    (b.CreatedAt || "").localeCompare(a.CreatedAt || "");
}

/** เรียงเลขที่จากน้อยไปมาก (ลำดับพิมพ์/กองกระดาษ) · ไม่มีเลข/เลขรูปแบบอื่น อยู่ท้ายเหมือนเดิม */
export function compareDocNumberAsc(a: string, b: string): number {
  const pa = parts(a);
  const pb = parts(b);
  if (pa && pb) return -compareDocNumberDesc(a, b);
  return compareDocNumberDesc(a, b);
}
