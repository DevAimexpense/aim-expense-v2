// ===========================================
// NAME-03: ชื่อผู้จัดทำที่พิมพ์บนเอกสารขาย = ชื่อบนเอกสารล่าสุดในโปรไฟล์ของคนออก (PreparedByUserId)
// เอกสารเก่าเก็บชื่อ LINE ไว้ตอนออก — พี่ (3/12/2569) ให้เปลี่ยนเป็นชื่อที่ผู้ใช้ตั้งเอง
// ไม่มี PreparedByUserId / ไม่พบผู้ใช้ / ผู้ใช้ไม่ได้ตั้งชื่อเอง (NAME-04) → ใช้ชื่อที่บันทึกไว้ตอนออกเหมือนเดิม
// (ผู้มีอำนาจลงนามที่ตั้งในองค์กร ยังมาก่อนเสมอ — ที่หน้าเอกสาร)
// ===========================================

import { prisma } from "@/lib/prisma";
import { issuedDocPreparerName } from "@/lib/user-names";

export async function printedPreparerName(row: { PreparedBy?: string; PreparedByUserId?: string }): Promise<string> {
  const snapshot = row.PreparedBy || "";
  const userId = (row.PreparedByUserId || "").trim();
  if (!userId) return snapshot;
  try {
    const u = await prisma.user.findUnique({
      where: { id: userId },
      select: { displayName: true, documentName: true, lineDisplayName: true, fullName: true },
    });
    return issuedDocPreparerName(u, snapshot); // NAME-04: เฉพาะชื่อที่ผู้ใช้ตั้งเอง
  } catch (err) {
    console.error("[preparer-name] lookup failed — using snapshot", err);
    return snapshot;
  }
}
