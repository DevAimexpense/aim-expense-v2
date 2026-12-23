"use client";

import Link from "next/link";
import { ResetReasonGate, useResetReason } from "@/components/documents/reset-to-edit";
import { taxInvoiceResetSummaryText } from "@/lib/doc-reset-text";
import { tiPaymentInitialFromHeader } from "../../payment-fields";
import { trpc } from "@/lib/trpc/client";
import {
  NewTaxInvoiceClient,
  type InitialTaxInvoiceData,
} from "../../new/new-tax-invoice-client";

function Blocked({ taxInvoiceId, title, desc }: { taxInvoiceId: string; title: string; desc: string }) {
  return (
    <div className="app-page">
      <div className="app-card">
        <div className="app-empty">
          <div className="app-empty-icon">🔒</div>
          <p className="app-empty-title">{title}</p>
          <p className="app-empty-desc">{desc}</p>
          <Link href={`/tax-invoices/${taxInvoiceId}`} className="app-btn app-btn-primary">
            ดูรายละเอียด →
          </Link>
        </div>
      </div>
    </div>
  );
}

export function EditTaxInvoiceClient({
  taxInvoiceId,
}: {
  taxInvoiceId: string;
}) {
  const detail = trpc.taxInvoice.getById.useQuery({ taxInvoiceId });
  // TI-PAY-01: ร่างค้างที่มาจากใบวางบิล — ใบวางบิลรับเงินไปแล้ว (ข้อมูลเก่า) ห้ามเปิดช่องรับชำระซ้ำ
  const srcBillingId = detail.data?.header.status === "draft" ? detail.data.header.sourceBillingId : "";
  const srcBilling = trpc.billing.getById.useQuery({ billingId: srcBillingId }, { enabled: !!srcBillingId });
  const reasonGate = useResetReason(`/tax-invoices/${taxInvoiceId}/edit`);
  const { reason: resetReason, setReason: setResetReason } = reasonGate;

  if (detail.isLoading) {
    return <div className="app-page">กำลังโหลด...</div>;
  }
  if (!detail.data) {
    return (
      <div className="app-page">
        <div className="app-card">
          <div className="app-empty">
            <div className="app-empty-icon">❓</div>
            <p className="app-empty-title">ไม่พบใบกำกับภาษี</p>
            <Link href="/tax-invoices" className="app-btn app-btn-primary">
              ← กลับ
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const { header, lines } = detail.data;
  if (header.status === "void") {
    return <Blocked taxInvoiceId={taxInvoiceId} title="แก้ไขไม่ได้" desc="ใบนี้ถูกยกเลิกแล้ว — แก้ไขไม่ได้" />;
  }
  // TI-RESET (Pim 22/12/2569): ใบที่ออกแล้ว → ระบุเหตุผล แก้ แล้วบันทึก = ออกใหม่ด้วยเลขเดิมทันที (ไม่ผ่านร่าง)
  const issued = header.status === "issued";
  if (issued && (header.resetBlockReason || header.isPaid)) {
    return (
      <Blocked
        taxInvoiceId={taxInvoiceId}
        title="รีเซ็ตเพื่อแก้ไขไม่ได้"
        desc={header.resetBlockReason || "รับเงินแล้ว — แก้ยอดไม่ได้ ให้ออกใบลดหนี้/เพิ่มหนี้แทน"}
      />
    );
  }
  // RESET-POPUP: เหตุผลมาจาก popup ที่กด "รีเซ็ตเพื่อแก้ไข" · เปิดหน้านี้ตรง ๆ → ถาม popup เดียวกันก่อน
  if (issued && !reasonGate.ready) {
    return <div className="app-page">กำลังโหลด...</div>;
  }
  if (issued && resetReason === null) {
    return (
      <ResetReasonGate
        target={{ docLabel: `ใบกำกับภาษี ${header.docNumber}`, summary: taxInvoiceResetSummaryText(header.docNumber, header.isPaid) }}
        cancelHref={`/tax-invoices/${taxInvoiceId}`}
        onConfirm={setResetReason}
      />
    );
  }

  const initial: InitialTaxInvoiceData = {
    taxInvoiceId: header.taxInvoiceId,
    docNumber: header.docNumber,
    customerId: header.customerId,
    docDate: header.docDate,
    projectName: header.projectName,
    eventId: header.eventId,
    vatIncluded: header.vatIncluded,
    discountAmount: header.discountAmount,
    whtPercent: header.whtPercent,
    notes: header.notes,
    lines: lines.map((l) => ({
      description: l.description,
      expenseNature: l.expenseNature,
      quantity: l.quantity,
      unit: l.unit || "",
      unitPrice: l.unitPrice,
      discountPercent: l.discountPercent,
      notes: l.notes,
    })),
  };

  if (srcBillingId && srcBilling.isLoading) {
    return (
      <div className="app-page">
        <div className="app-card">กำลังโหลด...</div>
      </div>
    );
  }

  return (
    <NewTaxInvoiceClient
      mode="edit"
      initial={initial}
      sourcePaidAmount={srcBilling.data?.header.paidAmount || 0}
      resetReason={issued ? resetReason || undefined : undefined}
      reissueNumber={issued ? header.docNumber : undefined}
      // PAID-RESET: ใบที่รับเงินแล้ว → ช่องรับชำระเปิดพร้อมค่าเดิม บันทึกครั้งเดียวได้ทั้งเอกสารและการรับเงิน
      paymentInitial={issued ? tiPaymentInitialFromHeader(header) : undefined}
    />
  );
}
