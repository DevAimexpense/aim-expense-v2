"use client";

import { useRef, useState } from "react";
import { trpc } from "@/lib/trpc/client";
import { saveTiPayment, TiPaymentFields, useTiPayment, type TiPaymentInitial } from "../payment-fields";

const formatTHB = (n: number) =>
  n.toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

/** หน้าต่างบันทึกการชำระเงินของใบกำกับที่ออกแล้ว — ช่องกรอก/ลำดับบันทึกใช้ร่วมกับฟอร์มออกใบ (payment-fields.tsx) */
export function RecordTaxInvoicePaymentModal({
  taxInvoiceId,
  docNumber,
  subtotal,
  grandTotal,
  initial,
  docWhtPercent,
  onClose,
  onSuccess,
}: {
  taxInvoiceId: string;
  docNumber: string;
  subtotal: number;
  grandTotal: number;
  initial?: TiPaymentInitial;
  /** TI-WHT: % หัก ณ ที่จ่ายบนเอกสาร — ค่าตั้งต้นเมื่อยังไม่เคยบันทึกรับเงิน */
  docWhtPercent?: number;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const recordMut = trpc.taxInvoice.recordPayment.useMutation();
  const p = useTiPayment({ subtotal, grandTotal, initial, docWhtPercent });
  const [error, setError] = useState<string | null>(null);
  const submitLock = useRef(false); // กดซ้ำระหว่างตรวจงวด/อัปโหลด (ก่อน re-render) ต้องไม่อัปโหลดสลิปซ้ำ

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLock.current) return;
    setError(null);
    const v = p.validate();
    if (v) {
      setError(v);
      return;
    }
    submitLock.current = true;
    try {
      await saveTiPayment(p, taxInvoiceId, (input) => recordMut.mutateAsync(input));
      onSuccess();
    } catch (e) {
      setError(e instanceof Error ? e.message : "เกิดข้อผิดพลาด");
    } finally {
      submitLock.current = false;
    }
  };

  const isLoading = recordMut.isPending || p.uploading !== "" || p.checking;

  return (
    <div
      className="app-modal-backdrop"
      onClick={(e) => e.target === e.currentTarget && !isLoading && onClose()}
    >
      <div className="app-modal modal-lg" style={{ maxWidth: "640px" }}>
        <form onSubmit={handleSubmit}>
          <div className="app-modal-header">
            <h3 className="app-modal-title">💰 บันทึกการชำระเงิน</h3>
            <button
              type="button"
              onClick={onClose}
              disabled={isLoading}
              className="app-btn app-btn-ghost app-btn-icon"
              aria-label="ปิด"
            >
              ✕
            </button>
          </div>
          <div className="app-modal-body">
            {/* Header info — TI doc number + grand total */}
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                background: "#fef2f2",
                border: "1px solid #fecaca",
                borderRadius: "0.5rem",
                padding: "0.625rem 0.875rem",
                marginBottom: "1rem",
              }}
            >
              <div>
                <div style={{ fontSize: "0.75rem", color: "#7f1d1d" }}>
                  เลขใบกำกับภาษี
                </div>
                <div
                  className="mono"
                  style={{
                    fontSize: "1rem",
                    fontWeight: 700,
                    color: "#991b1b",
                  }}
                >
                  {docNumber}
                </div>
              </div>
              <div style={{ textAlign: "right" }}>
                <div style={{ fontSize: "0.75rem", color: "#7f1d1d" }}>
                  ยอดรวม (incl. VAT)
                </div>
                <div
                  style={{
                    fontSize: "1.125rem",
                    fontWeight: 700,
                    color: "#991b1b",
                  }}
                  className="num"
                >
                  {formatTHB(grandTotal)}
                </div>
              </div>
            </div>

            {error && <div className="app-error-msg">{error}</div>}

            <TiPaymentFields p={p} subtotal={subtotal} grandTotal={grandTotal} idPrefix="tipay-modal" />
          </div>
          <div className="app-modal-footer">
            <button
              type="button"
              onClick={onClose}
              disabled={isLoading}
              className="app-btn app-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={isLoading}
              className="app-btn app-btn-primary"
            >
              {isLoading ? (
                <>
                  <span className="app-spinner" />{" "}
                  {p.uploading
                    ? `กำลังอัปโหลด${p.uploading === "evidence" ? "หลักฐาน" : "ใบหัก ณ จ่าย"}...`
                    : "กำลังบันทึก..."}
                </>
              ) : (
                "💾 บันทึกการชำระเงิน"
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
