"use client";

// ===========================================
// DOC-LIST: ชุดส่วนประกอบหน้ารายการเอกสารขาย (ใบกำกับภาษี / ใบวางบิล / ใบเสร็จ)
// - ปุ่มสถานะแบบ dropdown ในแถว (กดแล้วทำงานต่อได้เลย เช่น เก็บเงิน / รีเซ็ตเพื่อแก้ไข)
// - เมนู "•••" ท้ายแถว
// - กล่องกรอกเหตุผล (ยกเลิก / รีเซ็ต)
// - ค้นหา + แบ่งหน้าฝั่ง client
// เมนูใช้ position: fixed (คำนวณจากตำแหน่งปุ่ม) — ไม่ถูกตัดโดย overflow ของตาราง
// (ไม่มี ancestor ที่ใช้ transform ในหน้าแอป · โปรเจกต์ไม่มี @types/react-dom จึงไม่ใช้ portal)
// ===========================================

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

// ---------- โทนสถานะ ----------

export type StatusTone = "neutral" | "info" | "warn" | "success" | "danger" | "muted" | "edit";

// ---------- ActionMenu ----------

export type MenuAction =
  | {
      key: string;
      label: string;
      icon?: string;
      /** ลิงก์ภายในแอป */
      href?: string;
      /** เปิดแท็บใหม่ (เอกสารพิมพ์ / Drive) */
      external?: boolean;
      onSelect?: () => void;
      danger?: boolean;
      /** ปิดไว้ + เหตุผลที่ทำไม่ได้ (แสดงใต้ชื่อเมนู) */
      disabledReason?: string;
      hint?: string;
    }
  | { key: string; divider: true }
  | { key: string; heading: string };

type MenuPos = { top: number; left: number; minWidth: number; maxHeight: number };

export function ActionMenu({
  trigger,
  triggerClassName,
  ariaLabel,
  items,
  align = "left",
  disabled,
}: {
  trigger: ReactNode;
  triggerClassName: string;
  ariaLabel: string;
  items: MenuAction[];
  align?: "left" | "right";
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<MenuPos | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const close = useCallback((focusTrigger = false) => {
    setOpen(false);
    if (focusTrigger) btnRef.current?.focus();
  }, []);

  const place = useCallback(() => {
    const b = btnRef.current?.getBoundingClientRect();
    if (!b) return;
    const menuH = menuRef.current?.offsetHeight ?? 0;
    const menuW = Math.max(menuRef.current?.offsetWidth ?? 0, 220);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const below = vh - b.bottom - 8;
    const above = b.top - 8;
    const flipUp = menuH > below && above > below;
    const maxHeight = Math.max(160, (flipUp ? above : below) - 4);
    let left = align === "right" ? b.right - menuW : b.left;
    left = Math.min(Math.max(8, left), vw - menuW - 8);
    const top = flipUp ? Math.max(8, b.top - 4 - Math.min(menuH, maxHeight)) : b.bottom + 4;
    setPos({ top, left, minWidth: Math.max(b.width, 220), maxHeight });
  }, [align]);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    // โฟกัสเมนูแรกที่กดได้
    const first = menuRef.current?.querySelector<HTMLElement>("[role=menuitem]:not([aria-disabled=true])");
    first?.focus();
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close(true);
      }
    };
    // UI-01: เลื่อนภายในเมนูเอง (เมนูยาวบนจอเตี้ย) ไม่ต้องปิด — ปิดเฉพาะเมื่อหน้า/ตารางเลื่อน
    const onMove = (e?: Event) => {
      const t = e?.target;
      if (t instanceof Node && menuRef.current?.contains(t)) return;
      close();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open, close]);

  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const els = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>("[role=menuitem]:not([aria-disabled=true])") ?? [],
    );
    if (els.length === 0) return;
    const i = els.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? els.length - 1 : e.key === "ArrowDown" ? (i + 1) % els.length : (i - 1 + els.length) % els.length;
    els[next].focus();
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={triggerClassName}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={ariaLabel}
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        {trigger}
      </button>
      {open && (
          <div
            ref={menuRef}
            role="menu"
            aria-label={ariaLabel}
            className="doc-menu"
            onKeyDown={onMenuKey}
            style={{
              top: pos?.top ?? -9999,
              left: pos?.left ?? -9999,
              minWidth: pos?.minWidth,
              maxHeight: pos?.maxHeight,
              visibility: pos ? "visible" : "hidden",
            }}
          >
            {items.map((it) => {
              if ("divider" in it) return <div key={it.key} className="doc-menu-divider" role="separator" />;
              if ("heading" in it) {
                return (
                  <div key={it.key} className="doc-menu-heading">
                    {it.heading}
                  </div>
                );
              }
              const isDisabled = !!it.disabledReason;
              const body = (
                <>
                  <span className="doc-menu-icon" aria-hidden>
                    {it.icon || ""}
                  </span>
                  <span className="doc-menu-text">
                    <span className="doc-menu-label">{it.label}</span>
                    {(it.disabledReason || it.hint) && (
                      <span className="doc-menu-hint">{it.disabledReason || it.hint}</span>
                    )}
                  </span>
                </>
              );
              const cls = `doc-menu-item${it.danger ? " is-danger" : ""}`;
              if (isDisabled) {
                return (
                  <div key={it.key} role="menuitem" aria-disabled="true" tabIndex={-1} className={cls}>
                    {body}
                  </div>
                );
              }
              if (it.href) {
                return it.external ? (
                  <a
                    key={it.key}
                    role="menuitem"
                    tabIndex={-1}
                    className={cls}
                    href={it.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => close()}
                  >
                    {body}
                  </a>
                ) : (
                  <Link key={it.key} role="menuitem" tabIndex={-1} className={cls} href={it.href} onClick={() => close()}>
                    {body}
                  </Link>
                );
              }
              return (
                <button
                  key={it.key}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className={cls}
                  onClick={() => {
                    close();
                    it.onSelect?.();
                  }}
                >
                  {body}
                </button>
              );
            })}
          </div>
      )}
    </>
  );
}

/** ปุ่มสถานะในแถว: จุดสี + ชื่อสถานะ + ลูกศร (มีเมนู) */
export function StatusMenu({
  label,
  tone,
  items,
  ariaLabel,
  busy,
}: {
  label: string;
  tone: StatusTone;
  items: MenuAction[];
  ariaLabel: string;
  busy?: boolean;
}) {
  const live = items.some((i) => !("divider" in i) && !("heading" in i));
  if (!live) return <StatusPill label={label} tone={tone} />;
  return (
    <ActionMenu
      triggerClassName={`doc-status doc-status-${tone} is-interactive`}
      ariaLabel={ariaLabel}
      items={items}
      disabled={busy}
      trigger={
        <>
          <span className="doc-status-dot" aria-hidden />
          <span>{busy ? "กำลังทำ…" : label}</span>
          <svg className="doc-status-caret" width="10" height="10" viewBox="0 0 10 10" aria-hidden>
            <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </>
      }
    />
  );
}

/** สถานะแบบอ่านอย่างเดียว */
export function StatusPill({ label, tone, title }: { label: string; tone: StatusTone; title?: string }) {
  return (
    <span className={`doc-status doc-status-${tone}`} title={title}>
      <span className="doc-status-dot" aria-hidden />
      <span>{label}</span>
    </span>
  );
}

/** ปุ่ม "•••" ท้ายแถว */
export function RowMoreMenu({ items, ariaLabel }: { items: MenuAction[]; ariaLabel: string }) {
  return (
    <ActionMenu
      triggerClassName="doc-more"
      ariaLabel={ariaLabel}
      items={items}
      align="right"
      trigger={
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
          <circle cx="3" cy="8" r="1.5" fill="currentColor" />
          <circle cx="8" cy="8" r="1.5" fill="currentColor" />
          <circle cx="13" cy="8" r="1.5" fill="currentColor" />
        </svg>
      }
    />
  );
}

// ---------- ReasonDialog ----------

export function ReasonDialog({
  title,
  description,
  placeholder,
  confirmLabel,
  danger,
  minLength = 3,
  optional,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  title: string;
  description?: ReactNode;
  placeholder?: string;
  confirmLabel: string;
  danger?: boolean;
  minLength?: number;
  /** ไม่บังคับกรอก */
  optional?: boolean;
  busy?: boolean;
  error?: string | null;
  onConfirm: (reason: string) => void;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const ok = optional ? true : reason.trim().length >= minLength;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, onClose]);
  return (
    <div className="app-modal-backdrop" onClick={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="app-modal" role="dialog" aria-modal="true" aria-labelledby="reason-dialog-title" style={{ maxWidth: 460 }}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (ok && !busy) onConfirm(reason.trim());
          }}
        >
          <div className="app-modal-header">
            <h3 id="reason-dialog-title" className="app-modal-title">
              {title}
            </h3>
          </div>
          <div className="app-modal-body" style={{ display: "grid", gap: "0.75rem" }}>
            {description && <div style={{ fontSize: "0.875rem", color: "#334155", lineHeight: 1.6 }}>{description}</div>}
            <label style={{ display: "grid", gap: "0.375rem", fontSize: "0.8125rem", color: "#475569", fontWeight: 600 }}>
              เหตุผล{optional ? " (ไม่บังคับ)" : ""}
              <textarea
                autoFocus
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={3}
                maxLength={500}
                placeholder={placeholder}
                className="app-textarea"
                style={{ fontWeight: 400 }}
              />
            </label>
            {error && <div className="app-error-msg" style={{ margin: 0 }}>{error}</div>}
          </div>
          <div className="app-modal-footer">
            <button type="button" className="app-btn app-btn-secondary" onClick={onClose} disabled={busy}>
              ปิด
            </button>
            <button type="submit" className={`app-btn ${danger ? "app-btn-danger" : "app-btn-primary"}`} disabled={!ok || busy}>
              {busy ? "กำลังทำ…" : confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ---------- ค้นหา + แบ่งหน้า ----------

/** ค้นหาแบบไม่สนตัวพิมพ์ — คำว่างผ่านทั้งหมด */
export function matchesSearch(q: string, ...fields: (string | number | null | undefined)[]): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return fields.some((f) => f != null && String(f).toLowerCase().includes(s));
}

export function ListSearch({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}) {
  return (
    <div className="doc-search">
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden className="doc-search-icon">
        <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <path d="m11 11 3.5 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="app-input"
      />
    </div>
  );
}

const PAGE_SIZES = [25, 50, 100];

export function usePaged<T>(rows: T[], resetKey: string) {
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(0);
  // ตัวกรอง/คำค้นเปลี่ยน → กลับหน้าแรก
  useEffect(() => setPage(0), [resetKey, pageSize]);
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const safePage = Math.min(page, pageCount - 1);
  const pageRows = useMemo(
    () => rows.slice(safePage * pageSize, safePage * pageSize + pageSize),
    [rows, safePage, pageSize],
  );
  return { pageRows, page: safePage, setPage, pageSize, setPageSize, pageCount, total: rows.length };
}

export function Pager({
  page,
  setPage,
  pageSize,
  setPageSize,
  pageCount,
  total,
}: {
  page: number;
  setPage: (p: number) => void;
  pageSize: number;
  setPageSize: (n: number) => void;
  pageCount: number;
  total: number;
}) {
  if (total <= PAGE_SIZES[0]) return null;
  const start = page * pageSize + 1;
  const end = Math.min((page + 1) * pageSize, total);
  return (
    <div className="app-table-pagination" style={{ padding: "0.75rem 0.25rem 0" }}>
      <div className="app-table-pagination-info">
        แสดง <strong>{start.toLocaleString("th-TH")}</strong>–<strong>{end.toLocaleString("th-TH")}</strong> จาก{" "}
        <strong>{total.toLocaleString("th-TH")}</strong> รายการ
      </div>
      <div className="app-table-pagination-controls">
        <label className="app-table-pagination-pagesize">
          แถวต่อหน้า
          <select className="app-select app-select-sm" value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))}>
            {PAGE_SIZES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <div className="app-table-pagination-buttons">
          <button type="button" className="app-btn app-btn-secondary app-btn-sm" onClick={() => setPage(page - 1)} disabled={page === 0}>
            ‹ ก่อนหน้า
          </button>
          <span className="app-table-pagination-page">
            {page + 1} / {pageCount}
          </span>
          <button
            type="button"
            className="app-btn app-btn-secondary app-btn-sm"
            onClick={() => setPage(page + 1)}
            disabled={page >= pageCount - 1}
          >
            ถัดไป ›
          </button>
        </div>
      </div>
    </div>
  );
}

export const formatTHB = (n: number) =>
  n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
