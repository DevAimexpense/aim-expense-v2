// ===========================================
// NAME-03: เวอร์ชันของ PDF เอกสารขายที่บันทึกใน Drive (PdfFor / ReceiptPdfFor)
//
// เดิม PdfFor = UpdatedAt ของข้อมูลที่ใช้สร้าง · ชื่อผู้จัดทำบนเอกสารตอนนี้มาจากโปรไฟล์ล่าสุดของคนออก
// (ไม่ใช่ชื่อ LINE ที่บันทึกตอนออก) → ชื่อเปลี่ยนได้โดย UpdatedAt ไม่เปลี่ยน
// หน้าเอกสารจึงส่งเวอร์ชัน "UpdatedAt~<รหัสชื่อ>" เมื่อชื่อที่พิมพ์ ≠ ชื่อที่บันทึกตอนออก → Drive ได้ไฟล์ใหม่ 1 ครั้ง
// หน้าอื่น (รายการ/รายละเอียด) ยังส่งแค่ UpdatedAt → นับว่าไฟล์ "UpdatedAt~…" เป็นของข้อมูลชุดเดียวกัน (ไม่บันทึกวน)
// ===========================================

/** รหัสสั้นของชื่อ (ไม่ต้องเข้ารหัสลับ — แค่บอกว่าชื่อเปลี่ยน) */
export function nameTag(name: string): string {
  let h = 5381;
  for (let i = 0; i < name.length; i++) h = ((h << 5) + h + name.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** เวอร์ชันที่หน้าเอกสารใช้: ชื่อที่พิมพ์เหมือนตอนออก = UpdatedAt เดิม (ไฟล์เดิมใช้ต่อ) */
export function printedVersion(updatedAt: string, printedName: string, snapshotName: string): string {
  if (!updatedAt) return "";
  return (printedName || "") === (snapshotName || "") ? updatedAt : `${updatedAt}~${nameTag(printedName)}`;
}

/** ไฟล์ที่บันทึกไว้ (savedFor) ตรงกับเวอร์ชันที่ต้องการไหม */
export function isSavedFor(savedFor: string | undefined, version: string): boolean {
  if (!savedFor || !version) return false;
  if (savedFor === version) return true;
  // ผู้เรียกที่ไม่รู้ชื่อ (ส่งแค่ UpdatedAt) → ไฟล์ของข้อมูลชุดเดียวกันที่ต่างแค่ชื่อ = ยังใช้ได้
  return !version.includes("~") && savedFor.startsWith(`${version}~`);
}
