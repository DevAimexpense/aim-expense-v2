"use client";

// ===========================================
// BULK-01: แถบ "เลือก N รายการ" + ดาวน์โหลดหลายใบ (ZIP แยกไฟล์ / รวมเป็น PDF เดียว)
// ใช้ในหน้า ใบวางบิล/ใบแจ้งหนี้ · ใบเสร็จรับเงิน · ใบกำกับภาษี
// ===========================================

import { useRef, useState } from "react";
import { bulkDownloadDocs, bulkLimitError, type BulkDocKind, type BulkItem, type BulkMode, type BulkProgress } from "@/lib/utils/bulk-doc-download";
import { todayBangkok } from "@/lib/utils/date";

export function BulkDownloadBar({
  kind,
  label,
  items,
  onClear,
}: {
  kind: BulkDocKind;
  /** ชื่อชนิดเอกสาร (ใช้ตั้งชื่อไฟล์) เช่น "ใบวางบิล" */
  label: string;
  /** รายการที่เลือก ตามลำดับที่แสดง */
  items: BulkItem[];
  onClear: () => void;
}) {
  const [progress, setProgress] = useState<BulkProgress | null>(null);
  const [result, setResult] = useState<{ ok: number; failed: { name: string; error: string }[] } | null>(null);
  const cancelRef = useRef<{ cancelled: boolean } | null>(null);
  const running = progress !== null;
  const limitError = bulkLimitError(items.length); // BULK-02

  if (items.length === 0 && !running && !result) return null;

  const run = async (mode: BulkMode) => {
    setResult(null);
    const signal = { cancelled: false };
    cancelRef.current = signal;
    setProgress({ done: 0, total: items.length, current: "" });
    try {
      const r = await bulkDownloadDocs({
        kind,
        items,
        mode,
        fileLabel: `${label}_${todayBangkok()}_${items.length}ใบ`,
        onProgress: setProgress,
        signal,
      });
      if (!r.cancelled) setResult({ ok: r.downloaded, failed: r.failed });
    } catch (err) {
      setResult({ ok: 0, failed: [{ name: "ทั้งหมด", error: err instanceof Error ? err.message : String(err) }] });
    } finally {
      setProgress(null);
      cancelRef.current = null;
    }
  };

  return (
    <div
      style={{
        display: "grid",
        gap: "0.5rem",
        padding: "0.625rem 1rem",
        background: "#eff6ff",
        border: "1px solid #bfdbfe",
        borderRadius: "0.5rem",
        marginBottom: "0.75rem",
        position: "sticky",
        top: "0.5rem",
        zIndex: 5,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
        <span style={{ fontSize: "0.875rem", fontWeight: 600, color: "#1e40af" }}>เลือก {items.length} รายการ</span>
        <div style={{ flex: 1 }} />
        {running ? (
          <>
            <span style={{ fontSize: "0.8125rem", color: "#1e3a8a" }} aria-live="polite">
              กำลังสร้าง PDF {Math.min(progress.done + 1, progress.total)}/{progress.total}
              {progress.current ? ` · ${progress.current}` : ""}
            </span>
            <button
              type="button"
              className="app-btn app-btn-ghost app-btn-sm"
              onClick={() => {
                if (cancelRef.current) cancelRef.current.cancelled = true;
              }}
            >
              หยุด
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="app-btn app-btn-primary app-btn-sm"
              disabled={items.length === 0 || !!limitError}
              onClick={() => run("zip")}
              title="ไฟล์ ZIP — PDF แยกใบ ตั้งชื่อตามเลขที่เอกสาร"
            >
              📦 ดาวน์โหลด ZIP ({items.length})
            </button>
            <button
              type="button"
              className="app-btn app-btn-secondary app-btn-sm"
              disabled={items.length === 0 || !!limitError}
              onClick={() => run("merged")}
              title="รวมทุกใบเป็น PDF ไฟล์เดียว (เหมาะกับสั่งพิมพ์ทีเดียว)"
            >
              📄 รวมเป็น PDF เดียว
            </button>
            <button
              type="button"
              className="app-btn app-btn-ghost app-btn-sm"
              onClick={() => {
                setResult(null);
                onClear();
              }}
            >
              ✕ ยกเลิก
            </button>
          </>
        )}
      </div>
      {limitError && !running && (
        <div style={{ fontSize: "0.8125rem", color: "#92400e" }} role="status">
          ⚠️ {limitError}
        </div>
      )}
      {running && (
        <div style={{ height: 4, background: "#dbeafe", borderRadius: 2, overflow: "hidden" }} aria-hidden>
          <div
            style={{
              height: "100%",
              width: `${(progress.done / Math.max(progress.total, 1)) * 100}%`,
              background: "#2563eb",
              transition: "width 200ms ease-out",
            }}
          />
        </div>
      )}
      {result && (
        <div style={{ fontSize: "0.8125rem", color: result.failed.length ? "#92400e" : "#166534" }} role="status">
          {result.ok > 0 ? `✅ ดาวน์โหลด ${result.ok} ใบแล้ว` : "ไม่ได้ดาวน์โหลด"}
          {result.failed.length > 0 && (
            <>
              {" "}· สร้างไม่ได้ {result.failed.length} ใบ:{" "}
              {result.failed
                .slice(0, 5)
                .map((f) => f.name)
                .join(", ")}
              {result.failed.length > 5 ? " …" : ""} — ลองเปิดเอกสารนั้นดูทีละใบ
            </>
          )}
        </div>
      )}
    </div>
  );
}
