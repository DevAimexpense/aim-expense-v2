// ===========================================
// ใบสำคัญรับเงิน (Receipt Voucher)
// สำหรับรายจ่ายที่แนบสำเนาบัตรประชาชน + ไม่มีการหัก ณ ที่จ่าย
// ===========================================

import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { getOrgContext } from "@/lib/auth/middleware";
import { getSheetsService } from "@/server/lib/sheets-context";
import { SHEET_TABS } from "@/server/services/google-sheets.service";
import { prisma } from "@/lib/prisma";
import { currentDocumentName } from "@/server/lib/preparer-name";
import { todayBangkok } from "@/lib/utils/date";
import { ReceiptVoucherDocument } from "./document";
import { AutoFailMessenger } from "@/lib/utils/auto-fail-messenger";

async function getPaymentWithRetry(
  sheets: Awaited<ReturnType<typeof getSheetsService>>,
  paymentId: string
) {
  for (const delay of [0, 500, 1500]) {
    if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    const p = await sheets.getById(SHEET_TABS.PAYMENTS, "PaymentID", paymentId);
    if (p) return p;
  }
  return null;
}

export default async function ReceiptVoucherPage({
  params,
}: {
  params: Promise<{ paymentId: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  const orgCtx = await getOrgContext(session.userId);
  if (!orgCtx) redirect("/");

  const { paymentId } = await params;
  console.log(`[receipt-voucher/page] render paymentId=${paymentId}`);
  const sheets = await getSheetsService(orgCtx.orgId);
  const payment = await getPaymentWithRetry(sheets, paymentId);
  if (!payment) {
    console.error(`[receipt-voucher/page] payment ${paymentId} NOT FOUND`);
    return (
      <div style={{ padding: "2rem" }}>
        <AutoFailMessenger paymentId={paymentId} reason="payment-not-found" />
        <h1>ไม่พบรายการ</h1>
        <a href="/payments">← กลับไปหน้าตั้งเบิก</a>
      </div>
    );
  }

  const event = await sheets.getEventById(payment.EventID);
  const payee = await sheets.getPayeeById(payment.PayeeID);
  const org = await prisma.organization.findUnique({ where: { id: orgCtx.orgId } });
  // NAME-05: ผู้เบิก = ชื่อบนเอกสารปัจจุบันของคนที่บันทึกรายการ (เปลี่ยนชื่อแล้วเอกสารเก่าก็เปลี่ยนตาม)
  // รายการจาก LINE ที่ไม่มีผู้บันทึก ("LINE OA") ไม่ใช่ชื่อคน → ใช้ชื่อผู้เปิดเอกสาร
  const createdBySnapshot = payment.CreatedBy && payment.CreatedBy !== "LINE OA" ? payment.CreatedBy : "";
  const requesterName =
    (await currentDocumentName(payment.CreatedByUserId, createdBySnapshot)) ||
    orgCtx.userNames.documentName ||
    session.displayName;
  if (!org) redirect("/");

  return (
    <ReceiptVoucherDocument
      company={{
        name: org.name,
        taxId: org.taxId,
        address: org.address,
        logoUrl: org.logoUrl,
        signatureUrl: org.signatureUrl,
        signatoryName: org.signatoryName,
      }}
      requester={{ name: requesterName }}
      payee={{
        name: payee?.PayeeName || "",
        taxId: payee?.TaxID || "",
        address: payee?.Address || "",
      }}
      payment={{
        paymentId: payment.PaymentID,
        description: payment.Description || "",
        date: payment.PaymentDate || payment.ApprovedAt?.slice(0, 10) || todayBangkok(),
        amount: parseFloat(payment.GTTLAmount) || 0,
        eventName: event?.EventName || "",
        notes: payment.Notes || "",
      }}
    />
  );
}
