"use client";

import Link from "next/link";
import { ResetReasonGate, useResetReason } from "@/components/documents/reset-to-edit";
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
  const reasonGate = useResetReason(`/receipts/${billingId}/edit`);
  const { reason: resetReason, setReason: setResetReason } = reasonGate;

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
  // RESET-POPUP: เหตุผลมาจาก popup ที่กด "รีเซ็ตเพื่อแก้ไข" · เปิดหน้านี้ตรง ๆ → ถาม popup เดียวกันก่อน
  if (reset?.locked && !reasonGate.ready) {
    return <div className="app-page">กำลังโหลด...</div>;
  }
  if (reset?.locked && resetReason === null) {
    return (
      <ResetReasonGate
        target={{
          docLabel: `${header.taxDocMode === "combined" ? "ใบเสร็จรับเงิน/ใบกำกับภาษี" : "ใบเสร็จรับเงิน"} ${header.receiptNumber || header.docNumber}`,
          summary: reset.summary,
        }}
        cancelHref="/receipts"
        onConfirm={setResetReason}
      />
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
      unit: l.unit || "",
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
