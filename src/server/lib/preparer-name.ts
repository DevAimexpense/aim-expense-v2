// ===========================================
// NAME-03: ชื่อผู้จัดทำที่พิมพ์บนเอกสารขาย = ชื่อบนเอกสารล่าสุดในโปรไฟล์ของคนออก (PreparedByUserId)
// เอกสารเก่าเก็บชื่อ LINE ไว้ตอนออก — พี่ (3/12/2569) ให้เปลี่ยนเป็นชื่อที่ผู้ใช้ตั้งเอง
// NAME-05: ใช้ชื่อปัจจุบันของผู้ใช้เสมอ (เลิกกติกา NAME-04 "เฉพาะชื่อที่ตั้งเอง")
// ไม่มี PreparedByUserId / ไม่พบผู้ใช้ → ใช้ชื่อที่บันทึกไว้ตอนออกเหมือนเดิม
// (ผู้มีอำนาจลงนามที่ตั้งในองค์กร ยังมาก่อนเสมอ — ที่หน้าเอกสาร)
// ===========================================

import { prisma } from "@/lib/prisma";
import { issuedDocPreparerName } from "@/lib/user-names";

export async function printedPreparerName(row: { PreparedBy?: string; PreparedByUserId?: string }): Promise<string> {
  return currentDocumentName(row.PreparedByUserId, row.PreparedBy || "");
}

/**
 * NAME-05: ชื่อบนเอกสารปัจจุบันของผู้ใช้ (ตาม userId) · ไม่มี userId / ไม่พบ / DB สะดุด → snapshot
 * ใช้กับผู้จัดทำเอกสารขาย และผู้เบิกบนเอกสารฝั่งรายจ่าย (CreatedByUserId)
 */
export async function currentDocumentName(userIdRaw: string | undefined | null, snapshot: string): Promise<string> {
  const userId = (userIdRaw || "").trim();
  if (!userId) return snapshot;
  try {
    const u = await prisma.user.findUnique({
      where: { id: userId },
      select: { displayName: true, documentName: true, lineDisplayName: true, fullName: true },
    });
    return issuedDocPreparerName(u, snapshot); // NAME-05
  } catch (err) {
    console.error("[preparer-name] lookup failed — using snapshot", err);
    return snapshot;
  }
}

/**
 * NAME-06: ผู้เบิกบนเอกสารฝั่งรายจ่าย (ใบรับรองแทนใบเสร็จ / ใบสำคัญจ่าย) = ชื่อบนเอกสารปัจจุบันของผู้ส่งจริง
 * - รายการจาก LINE: CreatedByUserId = แอดมินที่ผูกกลุ่ม ไม่ใช่คนส่ง → ใช้ผู้ใช้ที่ผูกกับ LineSenderId ก่อน
 *   (คนส่งยังไม่ได้สมัครในระบบ → ใช้แอดมินที่ผูกกลุ่ม ผู้รับผิดชอบกลุ่มนั้น)
 * - "LINE OA" ไม่ใช่ชื่อคน ไม่ใช้เป็น snapshot
 */
export async function paymentRequesterName(p: {
  CreatedBy?: string;
  CreatedByUserId?: string;
  LineSenderId?: string;
}): Promise<string> {
  const snapshot = p.CreatedBy && p.CreatedBy !== "LINE OA" ? p.CreatedBy : "";
  const lineSender = (p.LineSenderId || "").trim();
  if (lineSender) {
    try {
      const sender = await prisma.user.findUnique({
        where: { lineUserId: lineSender },
        select: { displayName: true, documentName: true, lineDisplayName: true, fullName: true },
      });
      const name = sender ? issuedDocPreparerName(sender, "") : "";
      if (name) return name;
    } catch (err) {
      console.error("[preparer-name] LINE sender lookup failed — using creator", err);
    }
  }
  return currentDocumentName(p.CreatedByUserId, snapshot);
}
