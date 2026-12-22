"use client";

import Link from "next/link";
import { useState } from "react";
import { trpc } from "@/lib/trpc/client";
import {
  NewBillingClient,
  type InitialBillingData,
} from "../../../billings/new/new-billing-client";

function Blocked({ icon, title, desc }: { icon: string; title: string; desc?: string }) {
  return (
    <div className="app-page">
      <div className="app-card">
        <div className="app-empty">
          <div className="app-empty-icon">{icon}</div>
          <p className="app-empty-title">{title}</p>
          {desc && <p className="app-empty-desc">{desc}</p>}
          <Link href="/receipts" className="app-btn app-btn-primary">
            ← กลับไปที่ใบเสร็จรับเงิน
          </Link>
        </div>
      </div>
    </div>
  );
}

export function EditReceiptClient({ billingId }: { billingId: string }) {
  const detail = trpc.billing.getById.useQuery({ billingId });
  // RC-RESET: ใบที่เป็นเอกสารภาษีแล้ว ต้องระบุเหตุผลก่อนเข้าแก้ไข (บันทึก = ออกใหม่ด้วยเลขเดิม)
  const [reasonDraft, setReasonDraft] = useState("");
  const [resetReason, setResetReason] = useState<string | null>(null);

  if (detail.isLoading) {
    return <div className="app-page">กำลังโหลด...</div>;
  }
  if (!detail.data) {
    return <Blocked icon="❓" title="ไม่พบใบเสร็จรับเงิน" />;
  }

  const { header, lines } = detail.data;
  if (header.docKind !== "receipt") {
    return (
      <div className="app-page">
        <div className="app-card">
          <div className="app-empty">
            <div className="app-empty-icon">🧾</div>
            <p className="app-empty-title">ใบเสร็จนี้ออกจากใบวางบิล {header.docNumber}</p>
            <p className="app-empty-desc">
              {/* SALE-19: ใบเสร็จที่ส่งลูกค้าแล้วต้องไม่เปลี่ยน */}
              ใบเสร็จที่ออกแล้วแก้ไม่ได้ — กด &ldquo;ยกเลิกใบเสร็จ&rdquo; ที่หน้ารายการใบเสร็จ (ระบุเหตุผล) แล้วแก้ใบวางบิลและออกใบเสร็จใหม่
            </p>
            <Link href="/receipts" className="app-btn app-btn-primary">
              ← ไปที่รายการใบเสร็จ
            </Link>
          </div>
        </div>
      </div>
    );
  }
  if (header.status === "void") {
    return <Blocked icon="🔒" title="ใบเสร็จรับเงินนี้ถูกยกเลิกแล้ว" />;
  }
  // RC-RESET (Pim 22/12/2569): ใบเสร็จ/ใบกำกับ (โหมดรวม) หรือมีใบกำกับคู่ที่ออกเลขแล้ว → รีเซ็ตเพื่อแก้ไข ใช้เลขเดิม
  const reset = detail.data.receiptReset;
  if (reset?.locked && reset.blockReason) {
    return <Blocked icon="🔒" title="รีเซ็ตเพื่อแก้ไขไม่ได้" desc={reset.blockReason} />;
  }
  if (reset?.locked && resetReason === null) {
    const ok = reasonDraft.trim().length >= 3;
    return (
      <div className="app-page">
        <div className="app-card" style={{ maxWidth: 560 }}>
          <h1 className="app-page-title" style={{ marginBottom: "0.5rem" }}>
            🔄 รีเซ็ตเพื่อแก้ไข {header.receiptNumber || header.docNumber}
          </h1>
          <p style={{ fontSize: "0.875rem", color: "#475569", marginBottom: "0.75rem" }}>
            {header.taxDocMode === "combined" ? "ใบนี้เป็นใบเสร็จรับเงิน/ใบกำกับภาษีที่ออกแล้ว" : `ใบนี้มีใบกำกับภาษีคู่ ${reset.pairedTiNumber} ที่ออกแล้ว`}{" "}
            — {reset.summary} วันที่ต้องอยู่ในเดือนเดิม ถ้าออกจากหน้าแก้ไขโดยไม่บันทึก เอกสารเดิมจะไม่เปลี่ยน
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
            placeholder="เช่น ชื่อลูกค้าผิด / ราคาผิด"
            autoFocus
          />
          <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.75rem", justifyContent: "flex-end" }}>
            <Link href="/receipts" className="app-btn app-btn-secondary">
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

  const initial: InitialBillingData = {
    billingId: header.billingId,
    docNumber: header.receiptNumber || header.docNumber,
    customerId: header.customerId,
    docDate: header.docDate,
    dueDate: header.docDate,
    projectName: header.projectName,
    eventId: header.eventId,
    vatIncluded: header.vatIncluded,
    isVat: header.isVat,
    discountAmount: header.discountAmount,
    whtPercent: header.whtPercent,
    notes: header.notes,
    terms: "",
    paymentMethod: header.paymentMethod,
    lines: lines.map((l) => ({
      description: l.description,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      discountPercent: l.discountPercent,
      notes: l.notes,
    })),
  };

  return (
    <NewBillingClient
      mode="edit"
      kind="receipt"
      initial={initial}
      resetReason={resetReason || undefined}
      notice={reset?.locked && resetReason ? `🔄 รีเซ็ตเพื่อแก้ไข — ${reset.summary} · เหตุผล: ${resetReason}` : undefined}
    />
  );
}
