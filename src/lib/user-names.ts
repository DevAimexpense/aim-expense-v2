// ===========================================
// ชื่อผู้ใช้ที่แสดง — ผู้ใช้ตั้งเองได้ (ไม่ผูกกับชื่อ LINE ที่อาจเป็นชื่อเล่น/อีโมจิ)
//   ชื่อในระบบ  = User.displayName → ชื่อ LINE → fullName
//   ชื่อบนเอกสาร = User.documentName → ชื่อในระบบ (ผู้จัดทำใบเสนอราคา/ใบวางบิล/ใบกำกับ, ผู้ขอเบิก, ผู้อนุมัติ)
// เอกสารเก็บชื่อตอนออก (snapshot) — เปลี่ยนชื่อทีหลังไม่แก้เอกสารที่ออกไปแล้ว
// ===========================================

type NameFields = {
  displayName?: string | null;
  documentName?: string | null;
  lineDisplayName?: string | null;
  fullName?: string | null;
};

const clean = (s: string | null | undefined) => (s || "").trim();

export function userDisplayName(u: NameFields | null | undefined): string {
  if (!u) return "";
  return clean(u.displayName) || clean(u.lineDisplayName) || clean(u.fullName);
}

export function userDocumentName(u: NameFields | null | undefined): string {
  if (!u) return "";
  return clean(u.documentName) || userDisplayName(u);
}

/** ชื่อทั้งสองแบบสำหรับ session (ใส่ใน setSessionCookie) */
export function sessionNames(u: NameFields): { displayName: string; documentName: string } {
  return { displayName: userDisplayName(u), documentName: userDocumentName(u) };
}

/** ตรวจค่าที่ผู้ใช้กรอก: ตัดช่องว่าง · ว่าง = ใช้ค่าเริ่มต้น (null) */
export function normalizeNameInput(s: string | null | undefined): string | null {
  const v = (s || "").replace(/\s+/g, " ").trim();
  return v ? v : null;
}
