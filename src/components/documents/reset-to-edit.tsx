"use client";

// ===========================================
// RESET-POPUP (Pim 22/12/2569): "รีเซ็ตเพื่อแก้ไข" = popup กรอกเหตุผลทุกหน้า แล้วไปหน้าแก้ไข
//   บันทึกในหน้าแก้ไข = ออกใหม่ด้วยเลขเดิมทันที (ไม่ผ่านร่าง — TI-RESET / RC-RESET)
//   เหตุผลส่งต่อไปหน้าแก้ไขทาง sessionStorage (ไม่ใส่ใน URL) · ใช้ได้ครั้งเดียว · หมดอายุ 10 นาที
//   เปิดหน้าแก้ไขตรง ๆ (ลิงก์ / รีโหลด) → หน้าแก้ไขถาม popup เดียวกันก่อน — ข้ามเหตุผลไม่ได้
// ===========================================

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { RESET_COMMON_NOTE } from "@/lib/doc-reset-text";
import { useRouter } from "next/navigation";
import { ReasonDialog } from "./doc-list-kit";

const KEY = (editHref: string) => `aim-reset-reason:${editHref}`;
const TTL_MS = 10 * 60 * 1000;
const PLACEHOLDER = "เช่น ชื่อลูกค้าผิด, ราคาต่อหน่วยผิด";

function saveResetReason(editHref: string, reason: string) {
  try {
    sessionStorage.setItem(KEY(editHref), JSON.stringify({ reason, at: Date.now() }));
  } catch {
    /* sessionStorage ใช้ไม่ได้ (โหมดส่วนตัวบางเบราว์เซอร์) → หน้าแก้ไขถามซ้ำเอง */
  }
}

function takeResetReason(editHref: string): string | null {
  try {
    const raw = sessionStorage.getItem(KEY(editHref));
    if (!raw) return null;
    sessionStorage.removeItem(KEY(editHref));
    const v = JSON.parse(raw) as { reason?: unknown; at?: unknown };
    if (typeof v.reason !== "string" || typeof v.at !== "number" || Date.now() - v.at > TTL_MS) return null;
    return v.reason.trim().length >= 3 ? v.reason.trim() : null;
  } catch {
    return null;
  }
}

export type ResetToEditTarget = {
  /** เช่น "ใบกำกับภาษี TI-2026-12-001" */
  docLabel: string;
  /** บรรทัดแรกของคำอธิบาย (เช่น taxInvoiceResetSummaryText / receiptResetSummaryText) */
  summary: string;
  editHref: string;
};

function describe(t: Pick<ResetToEditTarget, "summary">): ReactNode {
  return (
    <>
      {t.summary}
      <br />
      {RESET_COMMON_NOTE}
    </>
  );
}

/**
 * ปุ่ม/เมนู "รีเซ็ตเพื่อแก้ไข" ในหน้ารายการ/หน้ารายละเอียด: open(target) → popup เหตุผล → ไปหน้าแก้ไข
 * วาง {dialog} ไว้ใน JSX ของหน้า
 */
export function useResetToEdit() {
  const router = useRouter();
  const [target, setTarget] = useState<ResetToEditTarget | null>(null);
  const [going, setGoing] = useState(false);
  const dialog = target ? (
    <ReasonDialog
      title={`รีเซ็ต${target.docLabel} เพื่อแก้ไข`}
      description={describe(target)}
      placeholder={PLACEHOLDER}
      confirmLabel="ไปแก้ไข"
      busy={going}
      onConfirm={(reason) => {
        saveResetReason(target.editHref, reason);
        setGoing(true);
        router.push(target.editHref);
      }}
      onClose={() => setTarget(null)}
    />
  ) : null;
  const open = useCallback((t: ResetToEditTarget) => {
    setGoing(false);
    setTarget(t);
  }, []);
  return { open, dialog };
}

/**
 * หน้าแก้ไข: รับเหตุผลที่กรอกใน popup ก่อนหน้า · ready=false ระหว่างอ่าน (กัน popup กระพริบ)
 * reason=null หลัง ready → แสดง <ResetReasonGate> (popup เดียวกัน) ก่อนเข้าแก้ไข
 */
export function useResetReason(editHref: string) {
  const [ready, setReady] = useState(false);
  const [reason, setReason] = useState<string | null>(null);
  useEffect(() => {
    const r = takeResetReason(editHref);
    if (r) setReason(r); // StrictMode เรียกซ้ำได้ — ครั้งที่สองได้ null ไม่ทับค่าเดิม
    setReady(true);
  }, [editHref]);
  return { ready, reason, setReason };
}

/** หน้าแก้ไขที่เปิดตรง ๆ (ไม่ผ่าน popup) — popup เดียวกันบนหน้าว่าง · ยกเลิก = กลับ cancelHref */
export function ResetReasonGate({
  target,
  cancelHref,
  onConfirm,
}: {
  target: Omit<ResetToEditTarget, "editHref">;
  cancelHref: string;
  onConfirm: (reason: string) => void;
}) {
  const router = useRouter();
  return (
    <div className="app-page">
      <ReasonDialog
        title={`รีเซ็ต${target.docLabel} เพื่อแก้ไข`}
        description={describe(target)}
        placeholder={PLACEHOLDER}
        confirmLabel="ไปแก้ไข"
        onConfirm={onConfirm}
        onClose={() => router.push(cancelHref)}
      />
    </div>
  );
}
