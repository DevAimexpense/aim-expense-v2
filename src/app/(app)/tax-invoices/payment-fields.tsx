"use client";

// ===========================================
// TI-PAY: ช่องบันทึกการรับชำระเงินของใบกำกับภาษี — ใช้ร่วมกัน 2 ที่
//   1) หน้าต่าง "บันทึกการชำระเงิน" (หน้ารายการ / หน้ารายละเอียด)
//   2) ฟอร์มออกใบกำกับภาษี — รับเงินพร้อมออกใบได้เลย (Pim 22/12/2569)
// ลำดับบันทึก: ใบกำกับต้องออกเลขแล้ว → อัปโหลดไฟล์แนบ → taxInvoice.recordPayment (ชุดเดียวกับหน้าต่างเดิม)
// ===========================================

import { roundMoney } from "@/lib/money";
import { useEffect, useMemo, useState } from "react";
import { todayBangkok } from "@/lib/utils/date";
import DateInput from "@/components/shared/date-input";
import { WHT_RATES } from "@/components/documents/doc-form-layout";
import { usePeriodCheck } from "@/lib/hooks/use-period-check";
import { FileDropZone } from "@/components/shared/file-drop-zone";

const round2 = roundMoney; // RPT-09

/** ข้อความงวดปิด — ตรงกับ taxInvoice.recordPayment (assertPaymentDateOk) */
const PERIOD_WHAT = "บันทึกการรับชำระ";

const formatTHB = (n: number) =>
  n.toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

export const PAYMENT_METHODS: { value: "cash" | "transfer" | "cheque"; label: string }[] = [
  { value: "cash", label: "เงินสด" },
  { value: "transfer", label: "เงินโอน" },
  { value: "cheque", label: "เช็ค" },
];

export type TiPaymentInitial = {
  paidDate: string;
  paymentMethod: "cash" | "transfer" | "cheque" | "";
  paidAmount: number;
  whtPercent: number;
  whtAmount: number;
  adjustmentAmount: number;
  adjustmentNote: string;
  paymentEvidenceUrl: string;
  whtCertUrl: string;
};

/** ข้อมูลรับเงินที่บันทึกไว้ของใบกำกับ (getById header) → ค่าตั้งต้นของช่องรับชำระ · ยังไม่รับเงิน = undefined */
export function tiPaymentInitialFromHeader(h: {
  isPaid: boolean;
  paidDate: string;
  paymentMethod: TiPaymentInitial["paymentMethod"];
  paidAmount: number;
  paymentWHTPercent: number;
  paymentWHTAmount: number;
  paymentAdjustmentAmount: number;
  paymentAdjustmentNote: string;
  paymentEvidenceUrl: string;
  whtCertUrl: string;
}): TiPaymentInitial | undefined {
  if (!h.isPaid) return undefined;
  return {
    paidDate: h.paidDate,
    paymentMethod: h.paymentMethod,
    paidAmount: h.paidAmount,
    whtPercent: h.paymentWHTPercent,
    whtAmount: h.paymentWHTAmount,
    adjustmentAmount: h.paymentAdjustmentAmount,
    adjustmentNote: h.paymentAdjustmentNote,
    paymentEvidenceUrl: h.paymentEvidenceUrl,
    whtCertUrl: h.whtCertUrl,
  };
}

/**
 * สถานะช่องรับชำระ · subtotal/grandTotal เปลี่ยนได้ (ฟอร์มออกใบ: แก้รายการแล้วยอดรับตามให้เอง จนกว่าจะพิมพ์ยอดเอง)
 * defaultDate: วันที่รับชำระตั้งต้น (ฟอร์มออกใบ = วันที่เอกสาร และตามวันที่เอกสารจนกว่าจะแก้เอง) · ไม่ส่ง = วันนี้
 */
export function useTiPayment({
  subtotal,
  grandTotal,
  initial,
  defaultDate,
  docWhtPercent,
  lockWht,
}: {
  subtotal: number;
  grandTotal: number;
  initial?: TiPaymentInitial;
  defaultDate?: string;
  /** TI-WHT: % หัก ณ ที่จ่ายที่ระบุบนเอกสาร — ใช้เป็นค่าตั้งต้น */
  docWhtPercent?: number;
  /** ฟอร์มออกใบ: หัก ณ ที่จ่ายกำหนดที่สรุปยอดของเอกสาร (ช่องรับชำระแสดงอย่างเดียว) */
  lockWht?: boolean;
}) {
  const [paidDateRaw, setPaidDate] = useState<string | null>(initial?.paidDate || null);
  const paidDate = paidDateRaw ?? (defaultDate || todayBangkok());
  // R2-03: วันรับเงิน (ใหม่ + ที่บันทึกไว้เดิม — server ตรวจทั้งคู่) ต้องไม่อยู่ในงวดที่ปิดแล้ว
  const period = usePeriodCheck();
  const periodDates = [initial?.paidDate, paidDate];
  // เตือนบนหน้าจอเท่านั้น (ค่าที่จำไว้อาจเก่า — เช่นเพิ่งเปิดงวดคืน) · ตัดสินจริงที่ checkPeriod (ตรวจสด) + server
  const periodWarning = period.warn(periodDates, PERIOD_WHAT);
  const [checking, setChecking] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<"cash" | "transfer" | "cheque">(
    initial?.paymentMethod ? initial.paymentMethod : "transfer",
  );

  // WHT
  const docWht = docWhtPercent ?? 0;
  const [hasWHTState, setHasWHT] = useState(initial ? initial.whtPercent > 0 : docWht > 0);
  const [whtPercentState, setWhtPercent] = useState<number>(initial?.whtPercent || docWht || 3);
  const hasWHT = lockWht ? docWht > 0 : hasWHTState;
  const whtPercent = lockWht ? docWht : whtPercentState;

  // Adjustment
  const [hasAdjustment, setHasAdjustment] = useState((initial?.adjustmentAmount ?? 0) !== 0);
  const [adjustmentSign, setAdjustmentSign] = useState<"+" | "-">(
    (initial?.adjustmentAmount ?? 0) >= 0 ? "+" : "-",
  );
  const [adjustmentAmount, setAdjustmentAmount] = useState<number>(Math.abs(initial?.adjustmentAmount || 0));
  const [adjustmentNote, setAdjustmentNote] = useState(initial?.adjustmentNote || "");

  // Computed values
  const whtAmount = useMemo(
    () => (hasWHT ? round2((subtotal * whtPercent) / 100) : 0),
    [hasWHT, subtotal, whtPercent],
  );
  const adjustmentSigned = useMemo(
    () => (hasAdjustment ? (adjustmentSign === "+" ? 1 : -1) * (adjustmentAmount || 0) : 0),
    [hasAdjustment, adjustmentSign, adjustmentAmount],
  );
  const computedNet = useMemo(
    () => round2(grandTotal - whtAmount + adjustmentSigned),
    [grandTotal, whtAmount, adjustmentSigned],
  );

  // Net (user-editable). Initial = previously-saved paid amount or formula default.
  const [netReceived, setNetReceived] = useState<number>(initial?.paidAmount || computedNet);
  const [netDirty, setNetDirty] = useState(false);

  // Auto-update net when computed changes (unless user has manually edited).
  // Effect, not render-side write, so React doesn't re-render in a loop.
  useEffect(() => {
    if (!netDirty) setNetReceived(computedNet);
  }, [computedNet, netDirty]);

  // Files (uploaded URLs after successful upload)
  const [evidenceUrl, setEvidenceUrl] = useState(initial?.paymentEvidenceUrl || "");
  const [whtCertUrl, setWhtCertUrl] = useState(initial?.whtCertUrl || "");
  const [evidenceFile, setEvidenceFile] = useState<File | null>(null);
  const [whtFile, setWhtFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState<"" | "evidence" | "whtCert">("");

  /** ตรวจก่อนบันทึก — คืนข้อความผิดพลาด หรือ null */
  const validate = (opts?: { requirePositive?: boolean }): string | null => {
    if (!paidDate) return "กรุณาเลือกวันที่รับชำระ";
    if (paidDate > todayBangkok()) return "วันที่รับชำระต้องไม่เป็นวันในอนาคต";
    if (netReceived < 0) return "ยอดรับสุทธิต้องไม่ติดลบ";
    if (opts?.requirePositive && !(netReceived > 0)) return "ยอดรับสุทธิต้องมากกว่า 0";
    return null;
  };

  return {
    paidDate,
    setPaidDate,
    paymentMethod,
    setPaymentMethod,
    hasWHT,
    setHasWHT,
    whtPercent,
    setWhtPercent,
    lockWht: !!lockWht,
    /** % หัก ณ ที่จ่ายที่พิมพ์บนใบกำกับ (0 = ไม่ได้ระบุ / ใบเก่า) */
    docWhtPercent: docWht,
    hasAdjustment,
    setHasAdjustment,
    adjustmentSign,
    setAdjustmentSign,
    adjustmentAmount,
    setAdjustmentAmount,
    adjustmentNote,
    setAdjustmentNote,
    whtAmount,
    adjustmentSigned,
    computedNet,
    netReceived,
    setNetReceived,
    netDirty,
    setNetDirty,
    evidenceUrl,
    setEvidenceUrl,
    whtCertUrl,
    setWhtCertUrl,
    evidenceFile,
    setEvidenceFile,
    whtFile,
    setWhtFile,
    uploading,
    setUploading,
    validate,
    periodWarning,
    /** ตรวจงวดปิดแบบสดก่อนอัปโหลดไฟล์ (R2-03) */
    checkPeriod: async () => {
      setChecking(true);
      try {
        return await period.check(periodDates, PERIOD_WHAT);
      } finally {
        setChecking(false);
      }
    },
    /** กำลังตรวจงวดก่อนอัปโหลด — นับเป็น "กำลังบันทึก" (ปุ่มกดซ้ำไม่ได้) */
    checking,
    /** ค่าที่ผู้ใช้กรอก (สำหรับเตือนก่อนออกจากหน้า) */
    snapshot: {
      paidDate: paidDateRaw,
      paymentMethod,
      hasWHT: lockWht ? null : hasWHT,
      whtPercent: lockWht ? null : whtPercent,
      hasAdjustment,
      adjustmentSign,
      adjustmentAmount,
      adjustmentNote,
      net: netDirty ? netReceived : null,
      evidenceUrl,
      whtCertUrl,
      evidenceFile: evidenceFile ? `${evidenceFile.name}:${evidenceFile.size}` : "",
      whtFile: whtFile ? `${whtFile.name}:${whtFile.size}` : "",
    },
  };
}

export type TiPaymentState = ReturnType<typeof useTiPayment>;

export type RecordTiPaymentInput = {
  taxInvoiceId: string;
  paidDate: string;
  paymentMethod: "cash" | "transfer" | "cheque";
  netReceived: number;
  whtPercent: number;
  whtAmount: number;
  adjustmentAmount: number;
  adjustmentNote?: string;
  paymentEvidenceUrl?: string;
  whtCertUrl?: string;
};

async function uploadOne(
  p: TiPaymentState,
  taxInvoiceId: string,
  file: File,
  fileType: "evidence" | "whtCert",
): Promise<string> {
  p.setUploading(fileType);
  try {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("taxInvoiceId", taxInvoiceId);
    fd.append("fileType", fileType);
    fd.append("paidDate", p.paidDate);
    const res = await fetch("/api/tax-invoices/upload", { method: "POST", body: fd });
    const json = (await res.json()) as { success: true; fileUrl: string } | { error: string };
    if (!res.ok || !("success" in json)) {
      throw new Error(("error" in json && json.error) || "อัปโหลดไม่สำเร็จ");
    }
    return json.fileUrl;
  } catch (e) {
    throw new Error(
      `อัปโหลด${fileType === "evidence" ? "หลักฐานการโอน" : "ใบหัก ณ ที่จ่าย"}ไม่สำเร็จ: ${e instanceof Error ? e.message : ""}`,
    );
  } finally {
    p.setUploading("");
  }
}

/**
 * บันทึกการรับชำระของใบกำกับที่ออกเลขแล้ว — อัปโหลดไฟล์ที่เลือกไว้ก่อน แล้วบันทึกยอด
 * โยน Error (ข้อความภาษาไทย) เมื่อไม่สำเร็จ
 */
export async function saveTiPayment(
  p: TiPaymentState,
  taxInvoiceId: string,
  record: (input: RecordTiPaymentInput) => Promise<unknown>,
): Promise<void> {
  // R2-03: ตรวจงวดปิดก่อนอัปโหลด — ไม่ให้สลิปเข้าเอกสารแล้วค่อยถูกปฏิเสธ
  const closed = await p.checkPeriod();
  if (closed) throw new Error(closed);
  // Upload pending files first (before recordPayment writes URLs)
  let finalEvidenceUrl = p.evidenceUrl;
  let finalWhtUrl = p.whtCertUrl;
  if (p.evidenceFile) {
    finalEvidenceUrl = await uploadOne(p, taxInvoiceId, p.evidenceFile, "evidence");
    p.setEvidenceUrl(finalEvidenceUrl);
    p.setEvidenceFile(null);
  }
  if (p.hasWHT && p.whtFile) {
    finalWhtUrl = await uploadOne(p, taxInvoiceId, p.whtFile, "whtCert");
    p.setWhtCertUrl(finalWhtUrl);
    p.setWhtFile(null);
  }
  await record({
    taxInvoiceId,
    paidDate: p.paidDate,
    paymentMethod: p.paymentMethod,
    netReceived: round2(p.netReceived),
    whtPercent: p.hasWHT ? p.whtPercent : 0,
    whtAmount: p.hasWHT ? p.whtAmount : 0,
    adjustmentAmount: p.hasAdjustment ? p.adjustmentSigned : 0,
    adjustmentNote: p.hasAdjustment ? p.adjustmentNote.trim() || undefined : undefined,
    paymentEvidenceUrl: finalEvidenceUrl || undefined,
    whtCertUrl: finalWhtUrl || undefined,
  });
}

/** ช่องกรอก: วันที่ · วิธีชำระ · หัก ณ ที่จ่าย · ปรับลด/เพิ่ม · ยอดรับสุทธิ · ไฟล์แนบ */
export function TiPaymentFields({
  p,
  subtotal,
  grandTotal,
  idPrefix = "tipay",
}: {
  p: TiPaymentState;
  subtotal: number;
  grandTotal: number;
  idPrefix?: string;
}) {
  const id = (s: string) => `${idPrefix}-${s}`;

  return (
    <>
      {/* 1. Date */}
      <div className="app-form-grid cols-2">
        <div className="app-form-group">
          <label className="app-label app-label-required" htmlFor={id("date")}>
            วันที่รับชำระ
          </label>
          <DateInput id={id("date")} value={p.paidDate} onChange={(v) => p.setPaidDate(v)} max={todayBangkok()} className="app-input" />
          {p.periodWarning && (
            <p className="app-hint" role="alert" style={{ color: "#b91c1c" }}>
              {p.periodWarning}
            </p>
          )}
        </div>
        {/* 5. Payment method */}
        <div className="app-form-group">
          <label className="app-label app-label-required" htmlFor={id("method")}>
            วิธีชำระเงิน
          </label>
          <select
            id={id("method")}
            value={p.paymentMethod}
            onChange={(e) => p.setPaymentMethod(e.target.value as typeof p.paymentMethod)}
            className="app-select"
          >
            {PAYMENT_METHODS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* 2. WHT — ฟอร์มออกใบ: ตามที่ระบุในสรุปยอดของเอกสาร */}
      {p.lockWht ? (
        p.hasWHT && (
          <div
            style={{
              marginTop: "0.75rem",
              padding: "0.625rem 0.75rem",
              border: "1px solid #e2e8f0",
              borderRadius: "0.5rem",
              display: "flex",
              justifyContent: "space-between",
              gap: "0.75rem",
              fontSize: "0.875rem",
            }}
          >
            <span>
              ลูกค้าหัก ณ ที่จ่าย {p.whtPercent}%{" "}
              <span style={{ color: "#64748b", fontSize: "0.75rem" }}>(ตามที่ระบุในสรุปยอดด้านบน)</span>
            </span>
            <span className="num" style={{ color: "#b91c1c", fontWeight: 600 }}>
              −{formatTHB(p.whtAmount)}
            </span>
          </div>
        )
      ) : (
      <div style={{ marginTop: "0.75rem", padding: "0.75rem", border: "1px solid #e2e8f0", borderRadius: "0.5rem" }}>
        <label style={{ display: "flex", alignItems: "center", gap: "0.5rem", cursor: "pointer", fontWeight: 600 }}>
          <input
            type="checkbox"
            checked={p.hasWHT}
            onChange={(e) => {
              p.setHasWHT(e.target.checked);
              p.setNetDirty(false);
            }}
          />
          หักภาษี ณ ที่จ่าย (Withholding tax)
        </label>
        {p.hasWHT && (
          <div className="app-form-grid cols-2" style={{ marginTop: "0.625rem" }}>
            <div className="app-form-group" style={{ marginBottom: 0 }}>
              <label className="app-label" htmlFor={id("whtpct")}>
                % หัก ณ ที่จ่าย
              </label>
              <select
                id={id("whtpct")}
                value={p.whtPercent}
                onChange={(e) => {
                  p.setWhtPercent(parseFloat(e.target.value));
                  p.setNetDirty(false);
                }}
                className="app-select"
              >
                {Array.from(new Set([...WHT_RATES, p.whtPercent])).sort((a, b) => a - b).map((x) => (
                  <option key={x} value={x}>
                    {x}%
                  </option>
                ))}
              </select>
            </div>
            <div className="app-form-group" style={{ marginBottom: 0 }}>
              <label className="app-label">ยอดหัก ณ ที่จ่าย (คำนวณ)</label>
              <input
                type="text"
                value={formatTHB(p.whtAmount)}
                readOnly
                className="app-input num"
                style={{ background: "#f8fafc", fontWeight: 600 }}
              />
              <p className="app-hint">
                = ฐานภาษี ({formatTHB(subtotal)}) × {p.whtPercent}%
              </p>
            </div>
          </div>
        )}
        {/* TI-WHT-02: ไม่ล็อก (ลูกค้าอาจหักไม่ตรงจริง) แต่บอกให้รู้ว่าต่างจากที่พิมพ์บนใบกำกับ */}
        {p.docWhtPercent > 0 && (p.hasWHT ? p.whtPercent : 0) !== p.docWhtPercent && (
          <p className="app-hint" role="status" style={{ marginTop: "0.5rem", color: "#b45309" }}>
            ⚠️ ใบกำกับภาษีระบุหัก ณ ที่จ่าย {p.docWhtPercent}% (พิมพ์ &quot;ยอดชำระ&quot; ตามนั้น) — ที่บันทึกนี้
            {p.hasWHT ? ` ${p.whtPercent}%` : "ไม่หัก"} ไม่ตรงกับเอกสาร · ถ้าลูกค้าหักจริงตามนี้ ควรรีเซ็ตแก้ใบกำกับก่อนบันทึกรับเงิน (รับเงินแล้วรีเซ็ตไม่ได้)
          </p>
        )}
      </div>

      )}

      {/* 3. Adjustment */}
      <div style={{ marginTop: "0.75rem", padding: "0.75rem", border: "1px solid #e2e8f0", borderRadius: "0.5rem" }}>
        <label style={{ display: "flex", alignItems: "center", gap: "0.5rem", cursor: "pointer", fontWeight: 600 }}>
          <input
            type="checkbox"
            checked={p.hasAdjustment}
            onChange={(e) => {
              p.setHasAdjustment(e.target.checked);
              p.setNetDirty(false);
            }}
          />
          รายการปรับลด / เพิ่ม
        </label>
        {p.hasAdjustment && (
          <div style={{ marginTop: "0.625rem" }}>
            <div className="app-form-grid cols-2" style={{ alignItems: "end" }}>
              <div className="app-form-group" style={{ marginBottom: 0 }}>
                <label className="app-label">ประเภท + จำนวนเงิน (บาท)</label>
                <div style={{ display: "flex", gap: "0.375rem" }}>
                  <select
                    value={p.adjustmentSign}
                    onChange={(e) => {
                      p.setAdjustmentSign(e.target.value as "+" | "-");
                      p.setNetDirty(false);
                    }}
                    className="app-select"
                    style={{ width: "100px" }}
                    aria-label="ปรับลดหรือเพิ่ม"
                  >
                    <option value="-">ลด (−)</option>
                    <option value="+">เพิ่ม (+)</option>
                  </select>
                  <input
                    type="number"
                    value={p.adjustmentAmount}
                    onChange={(e) => {
                      p.setAdjustmentAmount(parseFloat(e.target.value) || 0);
                      p.setNetDirty(false);
                    }}
                    min={0}
                    step={0.01}
                    className="app-input num"
                    style={{ flex: 1 }}
                    aria-label="จำนวนเงินที่ปรับ (บาท)"
                  />
                </div>
              </div>
              <div className="app-form-group" style={{ marginBottom: 0 }}>
                <label className="app-label" htmlFor={id("adjnote")}>
                  หมายเหตุ (optional)
                </label>
                <input
                  id={id("adjnote")}
                  type="text"
                  value={p.adjustmentNote}
                  onChange={(e) => p.setAdjustmentNote(e.target.value)}
                  maxLength={200}
                  className="app-input"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 4. Net received */}
      <div
        style={{
          marginTop: "0.75rem",
          padding: "0.75rem 0.875rem",
          background: "#f0fdf4",
          border: "1px solid #bbf7d0",
          borderRadius: "0.5rem",
        }}
      >
        <div className="app-form-grid cols-2" style={{ alignItems: "end" }}>
          <div className="app-form-group" style={{ marginBottom: 0 }}>
            <label className="app-label app-label-required" htmlFor={id("net")}>
              ยอดรับสุทธิ (บาท)
            </label>
            <input
              id={id("net")}
              type="number"
              value={p.netReceived}
              onChange={(e) => {
                p.setNetReceived(parseFloat(e.target.value) || 0);
                p.setNetDirty(true);
              }}
              min={0}
              step={0.01}
              className="app-input num"
              style={{ fontWeight: 700, fontSize: "1.0625rem" }}
            />
          </div>
          <div style={{ fontSize: "0.75rem", color: "#166534" }}>
            <div style={{ fontWeight: 600, marginBottom: "0.25rem" }}>คำนวณ default:</div>
            <div>ยอดรวม: {formatTHB(grandTotal)}</div>
            {p.hasWHT && <div>− WHT: {formatTHB(p.whtAmount)}</div>}
            {p.hasAdjustment && p.adjustmentAmount > 0 && (
              <div>
                {p.adjustmentSign === "+" ? "+" : "−"} ปรับ: {formatTHB(p.adjustmentAmount)}
              </div>
            )}
            <div style={{ fontWeight: 600, marginTop: "0.125rem" }}>= {formatTHB(p.computedNet)}</div>
            {p.netDirty && Math.abs(p.netReceived - p.computedNet) > 0.01 && (
              <button
                type="button"
                onClick={() => {
                  p.setNetReceived(p.computedNet);
                  p.setNetDirty(false);
                }}
                style={{
                  marginTop: "0.25rem",
                  fontSize: "0.6875rem",
                  background: "transparent",
                  border: "none",
                  color: "#2563eb",
                  textDecoration: "underline",
                  cursor: "pointer",
                  padding: 0,
                }}
              >
                ↻ รีเซ็ตเป็นค่า default
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 6. Payment evidence file */}
      <div className="app-form-group" style={{ marginTop: "0.75rem" }}>
        <label className="app-label">หลักฐานการโอน / รับเงิน (optional)</label>
        <FileSlot
          file={p.evidenceFile}
          onChange={p.setEvidenceFile}
          existingUrl={p.evidenceUrl}
          onClearExisting={() => p.setEvidenceUrl("")}
          label="ไฟล์หลักฐานการโอน / รับเงิน"
        />
      </div>

      {/* 7. WHT cert (only if WHT) */}
      {p.hasWHT && (
        <div className="app-form-group">
          <label className="app-label">ใบหัก ณ ที่จ่าย (optional — เพิ่มทีหลังได้)</label>
          <FileSlot
            file={p.whtFile}
            onChange={p.setWhtFile}
            existingUrl={p.whtCertUrl}
            onClearExisting={() => p.setWhtCertUrl("")}
            label="ไฟล์ใบหัก ณ ที่จ่าย"
          />
        </div>
      )}
    </>
  );
}

function FileSlot({
  file,
  onChange,
  existingUrl,
  onClearExisting,
  label,
}: {
  file: File | null;
  onChange: (f: File | null) => void;
  existingUrl: string;
  onClearExisting: () => void;
  label: string;
}) {
  if (existingUrl) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "0.5rem",
          padding: "0.5rem 0.625rem",
          background: "#f0f9ff",
          border: "1px solid #bae6fd",
          borderRadius: "0.375rem",
          fontSize: "0.8125rem",
        }}
      >
        <span>📎</span>
        <a href={existingUrl} target="_blank" rel="noopener noreferrer" style={{ color: "#0369a1", flex: 1 }}>
          ดูไฟล์ที่อัปโหลด →
        </a>
        <button type="button" onClick={onClearExisting} className="app-btn app-btn-ghost app-btn-sm" style={{ color: "#dc2626" }}>
          แทนที่
        </button>
      </div>
    );
  }
  return <FileDropZone file={file} onChange={onChange} compact ariaLabel={label} />;
}
