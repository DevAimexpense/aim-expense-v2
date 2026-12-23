// ===========================================
// DOC-COLOR (Pim 23/12/2569): สีเอกสารขายที่องค์กรเลือกเอง (ตั้งค่า → ข้อมูลองค์กร → สีเอกสาร)
//   เก็บใน Organization.settings.docColor = "#rrggbb" · ไม่ตั้ง = สีเดิมของแต่ละประเภทเอกสาร
//   ใช้กับ ใบเสนอราคา / ใบวางบิล / ใบเสร็จ / ใบกำกับภาษี / ใบลด-เพิ่มหนี้
//   สีต้องเข้มพอให้อ่านบนกระดาษขาว (contrast ≥ 4.5:1) — หัวเอกสาร/ยอดสุทธิใช้สีนี้
// ===========================================

export const DOC_COLOR_PRESETS: { hex: string; label: string }[] = [
  { hex: "#c2410c", label: "ส้มอิฐ" },
  { hex: "#a16207", label: "ทอง" },
  { hex: "#15803d", label: "เขียว" },
  { hex: "#0f766e", label: "เขียวหัวเป็ด" },
  { hex: "#0369a1", label: "ฟ้า" },
  { hex: "#1e40af", label: "น้ำเงิน" },
  { hex: "#4338ca", label: "คราม" },
  { hex: "#7c3aed", label: "ม่วง" },
  { hex: "#334155", label: "เทาเข้ม" },
  { hex: "#0f172a", label: "ดำ" },
];

const HEX = /^#[0-9a-f]{6}$/i;

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** ค่า contrast ของสีนี้บนพื้นขาว (1–21) */
export function contrastOnWhite(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const L = 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
  return 1.05 / (L + 0.05);
}

/**
 * สีโทนแดง — สงวนไว้ให้ตรา "ยกเลิก" (Pim 23/12/2569) · ไม่มีในตัวเลือก · สีที่เลือกเองเป็นโทนแดง → เตือน
 */
export function isReddish(hex: string): boolean {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min || max !== r) return false;
  const sat = (max - min) / max;
  const hue = (60 * (g - b)) / (max - min); // ช่วง -60..60 เมื่อแดงเด่น
  return sat > 0.45 && hue > -20 && hue < 15;
}

export const DOC_COLOR_MIN_CONTRAST = 4.5;

/** ข้อความเตือน · null = ใช้ได้ */
export function docColorError(hex: string): string | null {
  if (!HEX.test(hex)) return "รูปแบบสีไม่ถูกต้อง (เช่น #1e40af)";
  if (contrastOnWhite(hex) < DOC_COLOR_MIN_CONTRAST) return "สีนี้อ่อนเกินไป ตัวหนังสือบนกระดาษขาวจะอ่านยาก — เลือกสีที่เข้มกว่านี้";
  return null;
}

/** สีที่องค์กรตั้งไว้ · ไม่ตั้ง/ไม่ถูกต้อง = null (ใช้สีเดิมของเอกสารแต่ละแบบ) */
export function readDocColor(settings: unknown): string | null {
  if (settings && typeof settings === "object" && !Array.isArray(settings)) {
    const v = (settings as Record<string, unknown>).docColor;
    if (typeof v === "string" && !docColorError(v)) return v.toLowerCase();
  }
  return null;
}

/** สีอ่อนของสีหลัก (พื้นหลังป้าย "ต้นฉบับ") — ผสมขาว · คำนวณเป็น hex เพราะ html2canvas อ่าน color-mix() ไม่ได้ */
export function docAccentSoft(hex: string, amount = 0.08): string {
  const n = parseInt(hex.slice(1), 16);
  const mix = (c: number) => Math.round(255 - (255 - c) * amount);
  const [r, g, b] = [mix((n >> 16) & 255), mix((n >> 8) & 255), mix(n & 255)];
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}
