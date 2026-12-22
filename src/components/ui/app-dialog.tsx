"use client";

// ===========================================
// DLG-01: หน้าต่างยืนยัน/แจ้งเตือน/ถามข้อความของระบบเอง — แทน confirm()/alert()/prompt() ของเบราว์เซอร์
//
// เบราว์เซอร์มีช่อง "ไม่ต้องแสดงอีก" (ป้องกันหน้านี้สร้างกล่องโต้ตอบเพิ่ม) — ผู้ใช้ติ๊กแล้ว confirm() คืน false
// ทันทีโดยไม่แสดงอะไร → ปุ่มออกใบกำกับ/ลบ/ยกเลิก กดแล้วเงียบ (Pim 22/12/2569) · alert() เตือนสำคัญก็หายไปด้วย
// ใช้: if (!(await appConfirm("ออกใบ?"))) return; · const r = await appPrompt("เหตุผล"); · appAlert("บันทึกแล้ว")
// <AppDialogHost /> วางไว้ที่ root layout ครั้งเดียว (อยู่ต่อแม้เปลี่ยนหน้า)
// ===========================================

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

type Req =
  | { id: number; kind: "confirm"; message: string; confirmLabel?: string; danger?: boolean; resolve: (v: boolean) => void }
  | { id: number; kind: "prompt"; message: string; defaultValue: string; resolve: (v: string | null) => void }
  | { id: number; kind: "alert"; message: string; resolve: () => void };

let queue: Req[] = [];
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const push = (r: Req) => {
  queue = [...queue, r];
  emit();
};
const pop = (id: number) => {
  queue = queue.filter((r) => r.id !== id);
  emit();
};

/** แทน confirm() — คืน true เมื่อกดยืนยัน */
export function appConfirm(message: string, opts?: { confirmLabel?: string; danger?: boolean }): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  return new Promise((resolve) => push({ id: ++seq, kind: "confirm", message, ...opts, resolve }));
}

/** แทน prompt() — คืนข้อความ หรือ null เมื่อกดปิด */
export function appPrompt(message: string, defaultValue = ""): Promise<string | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => push({ id: ++seq, kind: "prompt", message, defaultValue, resolve }));
}

/** แทน alert() — ไม่ต้อง await ก็ได้ (ไม่บล็อกโค้ดต่อจากนี้) */
export function appAlert(message: string): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  return new Promise((resolve) => push({ id: ++seq, kind: "alert", message, resolve }));
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const snapshot = () => queue;
// ต้องคืนค่าเดิมทุกครั้ง (React เตือน "getServerSnapshot should be cached" ถ้าสร้าง array ใหม่ทุกรอบ)
const EMPTY: Req[] = [];
const serverSnapshot = (): Req[] => EMPTY;

export function AppDialogHost() {
  const items = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  const current = items[0];
  if (!current) return null;
  return <DialogView key={current.id} req={current} />;
}

function DialogView({ req }: { req: Req }) {
  const [text, setText] = useState(req.kind === "prompt" ? req.defaultValue : "");
  const okRef = useRef<HTMLButtonElement>(null);

  const finish = (ok: boolean) => {
    pop(req.id);
    if (req.kind === "confirm") req.resolve(ok);
    else if (req.kind === "prompt") req.resolve(ok ? text : null);
    else req.resolve();
  };

  useEffect(() => {
    if (req.kind !== "prompt") okRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finish(req.kind === "alert");
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const title = req.kind === "alert" ? "แจ้งเตือน" : req.kind === "prompt" ? "กรุณาระบุ" : "ยืนยัน";
  const okLabel = req.kind === "confirm" ? req.confirmLabel || "ยืนยัน" : "ตกลง";
  const danger = req.kind === "confirm" && req.danger;

  return (
    <div
      className="app-modal-backdrop"
      style={{ zIndex: 70 }}
      onClick={(e) => e.target === e.currentTarget && req.kind === "alert" && finish(true)}
    >
      <div className="app-modal" role={req.kind === "alert" ? "alertdialog" : "dialog"} aria-modal="true" aria-labelledby="app-dialog-title" style={{ maxWidth: 460 }}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            finish(true);
          }}
        >
          <div className="app-modal-header">
            <h3 id="app-dialog-title" className="app-modal-title">
              {title}
            </h3>
          </div>
          <div className="app-modal-body" style={{ display: "grid", gap: "0.75rem" }}>
            <div style={{ fontSize: "0.9375rem", color: "#334155", lineHeight: 1.6, whiteSpace: "pre-wrap" }}>{req.message}</div>
            {req.kind === "prompt" && (
              <textarea
                autoFocus
                value={text}
                onChange={(e) => setText(e.target.value)}
                // DLG-03: Enter = ตกลง (เหมือน prompt() เดิม) · Shift+Enter = ขึ้นบรรทัดใหม่
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    finish(true);
                  }
                }}
                rows={3}
                maxLength={500}
                className="app-textarea"
              />
            )}
            {req.kind === "prompt" && (
              <div style={{ fontSize: "0.75rem", color: "#64748b" }}>Enter = ตกลง · Shift+Enter = ขึ้นบรรทัดใหม่</div>
            )}
          </div>
          <div className="app-modal-footer">
            {req.kind !== "alert" && (
              <button type="button" className="app-btn app-btn-secondary" onClick={() => finish(false)}>
                ยกเลิก
              </button>
            )}
            <button ref={okRef} type="submit" className={`app-btn ${danger ? "app-btn-danger" : "app-btn-primary"}`}>
              {okLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
