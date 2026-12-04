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

/**
 * NAME-02: ชื่อที่ใช้ใน request นี้ — ชื่อจาก DB (สด) ก่อน · ไม่มี (เช่นยังไม่เลือก org) → ชื่อใน JWT
 * (JWT อยู่ได้ 7 วัน: ตั้งชื่อในคอมแล้ว มือถือที่ล็อกอินค้างต้องได้ชื่อใหม่ทันที)
 */
export function pickSessionNames(
  jwt: { displayName: string; documentName?: string },
  db: { displayName: string; documentName: string } | null | undefined,
): { displayName: string; documentName: string } {
  if (db && db.displayName) return { displayName: db.displayName, documentName: db.documentName || db.displayName };
  return { displayName: jwt.displayName, documentName: jwt.documentName || jwt.displayName };
}

/**
 * NAME-04: ชื่อผู้จัดทำที่พิมพ์บนเอกสารที่ออกไปแล้ว — ใช้ชื่อจากโปรไฟล์เฉพาะเมื่อผู้ใช้ "ตั้งเอง"
 * (documentName หรือ displayName) · ไม่ได้ตั้ง → ชื่อที่บันทึกตอนออก
 * (ชื่อ LINE อัปเดตทุกครั้งที่ล็อกอิน — เปลี่ยนชื่อเล่นใน LINE ต้องไม่ทำให้เอกสารเก่าเปลี่ยน)
 */
export function issuedDocPreparerName(u: NameFields | null | undefined, snapshot: string): string {
  if (!u || (!clean(u.documentName) && !clean(u.displayName))) return snapshot;
  return userDocumentName(u) || snapshot;
}
