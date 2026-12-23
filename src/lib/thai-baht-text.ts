// ===========================================
// จำนวนเงินเป็นตัวอักษรภาษาไทย เช่น 13,910.00 → "หนึ่งหมื่นสามพันเก้าร้อยสิบบาทถ้วน"
// ใช้บนเอกสารขาย (DOC-LOOK) · ค่าติดลบใช้ค่าสัมบูรณ์
// ===========================================

const DIGITS = ["", "หนึ่ง", "สอง", "สาม", "สี่", "ห้า", "หก", "เจ็ด", "แปด", "เก้า"];
const POSITIONS = ["", "สิบ", "ร้อย", "พัน", "หมื่น", "แสน"];

/** 0–999,999 · tail = เป็นหลักหน่วยท้ายของจำนวนที่ใหญ่กว่า (1 → "เอ็ด") */
function belowMillion(n: number, tail: boolean): string {
  const s = String(n);
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const d = parseInt(s[i], 10);
    const pos = s.length - i - 1;
    if (d === 0) continue;
    if (pos === 1 && d === 1) out += POSITIONS[1];
    else if (pos === 1 && d === 2) out += "ยี่" + POSITIONS[1];
    else if (pos === 0 && d === 1 && (s.length > 1 || tail)) out += "เอ็ด";
    else out += DIGITS[d] + POSITIONS[pos];
  }
  return out;
}

function numberText(n: number, tail = false): string {
  if (n === 0) return "";
  if (n >= 1_000_000) {
    const rest = n % 1_000_000;
    return numberText(Math.floor(n / 1_000_000)) + "ล้าน" + (rest ? belowMillion(rest, true) : "");
  }
  return belowMillion(n, tail);
}

export function thaiBahtText(amount: number): string {
  const cents = Math.round(Math.abs(amount || 0) * 100);
  if (cents === 0) return "ศูนย์บาทถ้วน";
  const baht = Math.floor(cents / 100);
  const satang = cents % 100;
  const bahtPart = baht > 0 ? `${numberText(baht)}บาท` : "";
  return satang === 0 ? `${bahtPart}ถ้วน` : `${bahtPart}${numberText(satang)}สตางค์`;
}
