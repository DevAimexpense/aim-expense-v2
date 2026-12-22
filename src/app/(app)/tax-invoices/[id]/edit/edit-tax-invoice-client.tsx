"use client";

import Link from "next/link";
import { useState } from "react";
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
  const [reasonDraft, setReasonDraft] = useState("");
  const [resetReason, setResetReason] = useState<string | null>(null);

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
  if (issued && resetReason === null) {
    const ok = reasonDraft.trim().length >= 3;
    return (
      <div className="app-page">
        <div className="app-card" style={{ maxWidth: 560 }}>
          <h1 className="app-page-title" style={{ marginBottom: "0.5rem" }}>
            🔄 รีเซ็ตเพื่อแก้ไข {header.docNumber}
          </h1>
          <p style={{ fontSize: "0.875rem", color: "#475569", marginBottom: "0.75rem" }}>
            แก้แล้วกดบันทึก = ออกใบใหม่ด้วยเลขเดิม {header.docNumber} ทันที วันที่ต้องอยู่ในเดือนเดิม ·
            ถ้าออกจากหน้าแก้ไขโดยไม่บันทึก เอกสารเดิมจะไม่เปลี่ยน · ถ้าส่งใบเดิมให้ลูกค้าไปแล้ว อย่าลืมส่งฉบับที่แก้ให้ลูกค้าด้วย
          </p>
          <label className="app-label" htmlFor="reset-reason">
            เหตุผลที่แก้ไข <span style={{ color: "#dc2626" }}>*</span>
          </label>
          <textarea
            id="reset-reason"
            className="app-textarea"
            rows={3}
            maxLength={500}
            value={reasonDraft}
            onChange={(e) => setReasonDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && ok) {
                e.preventDefault();
                setResetReason(reasonDraft.trim());
              }
            }}
            placeholder="เช่น ชื่อลูกค้าผิด / ราคาผิด"
            autoFocus
          />
          <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.75rem", justifyContent: "flex-end" }}>
            <Link href={`/tax-invoices/${taxInvoiceId}`} className="app-btn app-btn-secondary">
              ยกเลิก
            </Link>
            <button
              type="button"
              className="app-btn app-btn-primary"
              disabled={!ok}
              onClick={() => setResetReason(reasonDraft.trim())}
            >
              ไปแก้ไข
            </button>
          </div>
        </div>
      </div>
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
    />
  );
}
