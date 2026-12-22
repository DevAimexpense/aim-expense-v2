// ===========================================
// POST /api/payments/upload
// Upload payment file (invoice or receipt) to Google Drive
//
// โครงสร้าง folder: Receipts/{YYYY}/{MM}/
//   YYYY/MM คือปี/เดือนจาก receiptDate (วันที่ใบเสร็จ/ใบกำกับ)
//   ถ้าไม่ระบุ → fallback ไปที่ ReceiptDate ใน Sheets → DueDate → วันนี้
//
// ชื่อไฟล์: {YYYYMMDD}_{description}_{paymentId}.{ext}
//   paymentId เป็น unique key → ผูกไฟล์กับ payment record ได้
// ===========================================

import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { getOrgContext } from "@/lib/auth/middleware";
import { getSheetsService, getDriveService, ensureTabsCached } from "@/server/lib/sheets-context";
import { SHEET_TABS } from "@/server/services/google-sheets.service";
import { prisma } from "@/lib/prisma";
import { validateUploadedFile } from "@/lib/security/file-validation";
import { safeAuditLog } from "@/server/lib/audit";
import { todayBangkok } from "@/lib/utils/date";
import { assertPaymentPeriodOpen, getClosedThrough } from "@/server/lib/period-lock";
import { vatClaimMonthFor, lateClaimPatch } from "@/lib/period-close";

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const org = await getOrgContext(session.userId);
  if (!org) {
    return NextResponse.json({ error: "No organization" }, { status: 400 });
  }

  try {
    const formData = await req.formData();
    const file = formData.get("file");
    const paymentId = formData.get("paymentId") as string | null;
    const fileType = formData.get("fileType") as string | null;
    const invoiceNumber = (formData.get("invoiceNumber") as string) || "";
    // รับ overrides จาก client: receiptDate + description
    //   - receiptDate: วันที่ใบเสร็จ/ใบกำกับ (ISO YYYY-MM-DD) → ใช้จัด folder + prefix ชื่อไฟล์
    //   - description: รายละเอียดรายจ่าย → ใส่ในชื่อไฟล์ให้ค้นเจอง่าย
    const clientReceiptDate = (formData.get("receiptDate") as string) || "";
    const clientDescription = (formData.get("description") as string) || "";

    if (!(file instanceof File)) {
      return NextResponse.json({ error: "ไม่พบไฟล์" }, { status: 400 });
    }
    if (!paymentId) {
      return NextResponse.json({ error: "ต้องระบุ paymentId" }, { status: 400 });
    }
    // PUR-11: vendor_note = ไฟล์ใบลด/เพิ่มหนี้จากผู้ขาย — เก็บไฟล์อย่างเดียว ไม่แก้แถวรายการจ่าย
    if (fileType !== "invoice" && fileType !== "receipt" && fileType !== "vendor_note") {
      return NextResponse.json({ error: "fileType ต้องเป็น invoice, receipt หรือ vendor_note" }, { status: 400 });
    }

    console.log(`[upload] paymentId=${paymentId} fileType=${fileType} size=${file.size}`);

    // Get payment info (for project + payee + fallback dates)
    const sheets = await getSheetsService(org.orgId);
    await ensureTabsCached(sheets, org.orgId); // cached — ไม่อ่าน header ทุกแท็บทุกครั้ง
    const payment = await sheets.getById(SHEET_TABS.PAYMENTS, "PaymentID", paymentId);
    if (!payment) {
      console.error(`[upload] payment not found: ${paymentId}`);
      return NextResponse.json({ error: "ไม่พบรายการจ่าย" }, { status: 404 });
    }

    // Project managers may attach files to a payment inside their assigned
    // events that is either a team expense OR a row they created themselves
    // (mirrors the payment.router PM write guards).
    if (org.role === "project_manager") {
      const inScope = org.eventScope.includes((payment.EventID || "").trim());
      const isTeam = (payment.ExpenseType || "") === "team";
      const isOwner =
        !!payment.CreatedByUserId &&
        payment.CreatedByUserId === session.userId;
      if (!inScope || (!isTeam && !isOwner)) {
        return NextResponse.json(
          { error: "ไม่มีสิทธิ์แนบไฟล์ให้รายการนี้" },
          { status: 403 }
        );
      }
    }

    // CTRL-14: route นี้เขียน ReceiptDate ตรง → ต้องผ่านด่านเดียวกับ payment.recordReceipt
    //   CTRL-05: เปลี่ยนวันที่ใบเสร็จที่บันทึกไว้แล้วของรายการที่จ่ายแล้ว = ต้องมีสิทธิ์แก้หลังอนุมัติ
    //   CTRL-01: งวดเดิมและงวดใหม่ต้องยังไม่ปิด
    // PUR-08: ใบกำกับลงวันที่ในเดือนที่ปิดงวดแล้ว (มาถึงช้า) ของรายการที่จ่ายแล้ว → ใช้สิทธิ์เดือนแรกที่ยังเปิด
    let claimPatch: Record<string, string> = {};
    if (
      fileType === "receipt" &&
      clientReceiptDate &&
      clientReceiptDate.slice(0, 10) !== (payment.ReceiptDate || "").slice(0, 10)
    ) {
      const settled = payment.Status === "paid" || payment.Status === "cleared";
      if (settled) {
        const settleDate = payment.PaymentDate || (payment.PaidAt || "").slice(0, 10) || todayBangkok();
        const claim = vatClaimMonthFor(clientReceiptDate, settleDate, await getClosedThrough(org.orgId));
        claimPatch = { VatClaimMonth: claim.claimMonth, ...lateClaimPatch(payment, claim.lateClaim) };
      }
      if (settled && payment.ReceiptDate && org.role !== "admin" && !org.permissions.editPaymentAfterApproval) {
        return NextResponse.json(
          { error: "เปลี่ยนวันที่ใบเสร็จของรายการที่จ่ายแล้วได้เฉพาะผู้มีสิทธิ์แก้ไขหลังอนุมัติ (งวดภาษีจะเปลี่ยน)" },
          { status: 403 },
        );
      }
      try {
        await assertPaymentPeriodOpen(org.orgId, [payment, { ...payment, ReceiptDate: clientReceiptDate, ...claimPatch }], "แก้วันที่ใบเสร็จ");
      } catch (e) {
        return NextResponse.json({ error: e instanceof Error ? e.message : "งวดปิดแล้ว" }, { status: 403 });
      }
    } else if (fileType === "receipt") {
      // R2-04: แนบใบเสร็จ (วันที่เดิม) ให้รายการที่จ่ายแล้วในงวดที่ปิด — recordReceipt ปฏิเสธอยู่ดี
      //   ตรวจก่อนอัปโหลด ไม่ให้ไฟล์ขึ้น Drive แล้วค้างโดยไม่มีแถวอ้างถึง (รายการยังไม่จ่าย = ไม่มีวันลงรายงาน → ผ่าน)
      try {
        await assertPaymentPeriodOpen(org.orgId, [payment], "แนบใบเสร็จ");
      } catch (e) {
        return NextResponse.json({ error: e instanceof Error ? e.message : "งวดปิดแล้ว" }, { status: 403 });
      }
    }

    const event = await sheets.getEventById(payment.EventID);
    const payee = await sheets.getPayeeById(payment.PayeeID);

    // Resolve วันที่ใบเสร็จ/ใบกำกับ — priority:
    //   1. client-provided receiptDate (จาก form ตอน upload)
    //   2. payment.ReceiptDate ใน Sheets (ถ้า record receipt ไว้แล้ว)
    //   3. payment.DueDate
    //   4. วันนี้
    const receiptDate =
      clientReceiptDate ||
      payment.ReceiptDate ||
      payment.DueDate ||
      todayBangkok();

    // Description สำหรับชื่อไฟล์: client → payment.Description → payee name → "expense"
    const description =
      clientDescription ||
      payment.Description ||
      payee?.PayeeName ||
      "expense";

    // Get drive service
    const { drive, receiptsFolderId, orgName } = await getDriveService(org.orgId);

    // Upload
    const arrayBuffer = await file.arrayBuffer();
    const fileBuffer = Buffer.from(arrayBuffer);

    // Security: verify magic bytes + size + MIME
    let checked: { mime: string; ext: string }; // UPLOAD-01: ชนิดตามเนื้อไฟล์จริง
    try {
      checked = validateUploadedFile({ type: file.type, size: file.size, name: file.name }, fileBuffer);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "ไฟล์ไม่ถูกต้อง";
      return NextResponse.json({ error: msg }, { status: 400 });
    }

    const result = await drive.uploadPaymentFile({
      receiptsFolderId,
      orgName,
      receiptDate,
      paymentId,
      description,
      projectName: event?.EventName || "NoProject",
      payeeName: payee?.PayeeName || "NoPayee",
      invoiceNumber: invoiceNumber || undefined,
      fileType,
      fileName: `${file.name.replace(/\.[^.]*$/, "")}.${checked.ext}`,
      mimeType: checked.mime,
      fileBuffer,
    });

    // Update payment record with URL + sync ReceiptDate ถ้า client ส่งมา
    const updates: Record<string, string | number> = {
      UpdatedAt: new Date().toISOString(),
    };
    if (fileType === "vendor_note") {
      // PUR-11: URL ไปเก็บในแถวใบลด/เพิ่มหนี้ (purchaseNote.create) — รายการจ่ายเดิมไม่เปลี่ยน
    } else if (fileType === "invoice") {
      updates.InvoiceFileURL = result.webViewLink;
      if (invoiceNumber) updates.InvoiceNumber = invoiceNumber;
    } else {
      updates.ReceiptURL = result.webViewLink;
      if (clientReceiptDate) updates.ReceiptDate = clientReceiptDate;
      Object.assign(updates, claimPatch); // PUR-08
      if (invoiceNumber) updates.ReceiptNumber = invoiceNumber;
    }

    if (fileType !== "vendor_note") {
      await sheets.updateById(SHEET_TABS.PAYMENTS, "PaymentID", paymentId, updates);
    }

    await safeAuditLog({
      data: {
        orgId: org.orgId,
        userId: session.userId,
        action: "upload",
        entityType: "payment",
        entityRef: paymentId,
        summary: `อัปโหลด${fileType === "invoice" ? "ใบแจ้งหนี้" : fileType === "vendor_note" ? "ใบลด/เพิ่มหนี้จากผู้ขาย" : "ใบเสร็จ"} → ${result.folderPath}/${result.fileName}`,
      },
    });

    return NextResponse.json({
      success: true,
      fileUrl: result.webViewLink,
      fileName: result.fileName,
      folderPath: result.folderPath,
    });
  } catch (err) {
    console.error("[payment upload]", err);
    const message = err instanceof Error ? err.message : "เกิดข้อผิดพลาด";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
