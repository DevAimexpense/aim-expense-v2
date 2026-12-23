"use client";

// PAID-RESET (Pim 23/12/2569): "แก้ไขข้อมูลการเก็บเงิน" ของใบเสร็จออกตรง — เปลี่ยนวิธีรับเงินโดยไม่ออกใบใหม่
// ยอด/วันที่รับเงินเป็นของใบเสร็จเอง → แก้ผ่าน "แก้ไข" / "รีเซ็ตเพื่อแก้ไข"

import { useEffect, useState } from "react";
import { trpc } from "@/lib/trpc/client";
import { formatDate } from "@/lib/utils/date";

export const RECEIPT_PAYMENT_METHODS = [
  { value: "transfer", label: "โอนเงิน" },
  { value: "cash", label: "เงินสด" },
  { value: "cheque", label: "เช็ค" },
  { value: "creditCard", label: "บัตรเครดิต" },
  { value: "other", label: "อื่น ๆ" },
] as const;
type Method = (typeof RECEIPT_PAYMENT_METHODS)[number]["value"];

export type ReceiptPaymentTarget = {
  billingId: string;
  receiptNumber: string;
  grandTotal: number;
  paidDate: string;
  paymentMethod: string;
};

const formatTHB = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function ReceiptPaymentDialog({
  target,
  onClose,
  onSaved,
}: {
  target: ReceiptPaymentTarget;
  onClose: () => void;
  onSaved: () => void;
}) {
  const mut = trpc.billing.updateReceiptPayment.useMutation();
  const initial = (RECEIPT_PAYMENT_METHODS.find((m) => m.value === target.paymentMethod)?.value ?? "transfer") as Method;
  const [method, setMethod] = useState<Method>(initial);
  const [error, setError] = useState<string | null>(null);
  const busy = mut.isPending;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    try {
      await mut.mutateAsync({ billingId: target.billingId, paymentMethod: method });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "เกิดข้อผิดพลาด");
    }
  };

  return (
    <div className="app-modal-backdrop" onClick={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="app-modal" role="dialog" aria-modal="true" aria-labelledby="rc-pay-title" style={{ maxWidth: 440 }}>
        <form onSubmit={submit}>
          <div className="app-modal-header">
            <h3 id="rc-pay-title" className="app-modal-title">
              แก้ไขข้อมูลการเก็บเงิน · {target.receiptNumber}
            </h3>
          </div>
          <div className="app-modal-body" style={{ display: "grid", gap: "0.75rem" }}>
            <div style={{ fontSize: "0.875rem", color: "#334155", lineHeight: 1.6 }}>
              รับเงิน {formatTHB(target.grandTotal)} บาท{target.paidDate ? ` · วันที่ ${formatDate(target.paidDate)}` : ""}
              <br />
              ยอดหรือวันที่ไม่ถูกต้อง → ใช้ &quot;แก้ไข&quot; / &quot;รีเซ็ตเพื่อแก้ไข&quot; ของใบเสร็จ
            </div>
            <label style={{ display: "grid", gap: "0.375rem", fontSize: "0.8125rem", color: "#475569", fontWeight: 600 }}>
              วิธีรับเงิน
              <select
                autoFocus
                className="app-select"
                value={method}
                onChange={(e) => setMethod(e.target.value as Method)}
                style={{ fontWeight: 400 }}
              >
                {RECEIPT_PAYMENT_METHODS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            {error && <div className="app-error-msg" style={{ margin: 0 }}>{error}</div>}
          </div>
          <div className="app-modal-footer">
            <button type="button" className="app-btn app-btn-secondary" onClick={onClose} disabled={busy}>
              ปิด
            </button>
            <button type="submit" className="app-btn app-btn-primary" disabled={busy || method === initial}>
              {busy ? "กำลังบันทึก…" : "บันทึก"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
