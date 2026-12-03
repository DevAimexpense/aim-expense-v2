"use client";

// ===========================================
// สถานะ "บันทึก PDF ลง Drive" บนแถบเครื่องมือของหน้าเอกสาร (ไม่พิมพ์ออก)
// บันทึกเองเมื่อเปิดหน้า ถ้าไฟล์ใน Drive ยังไม่มีหรือเก่ากว่าข้อมูล — ดู useSalesDocAutoSave
// ===========================================

import { useEffect } from "react";
import { buildDocPagesPdf, useSalesDocAutoSave, type SalesDocKind } from "@/lib/utils/sales-doc-autosave";

/** BULK-01: หน้าเอกสารที่เปิดใน iframe ซ่อนจากหน้ารายการ (?bulk=1) → สร้าง PDF แล้วส่งไฟล์กลับ ไม่บันทึก Drive */
export const BULK_PDF_MESSAGE = "doc-bulk-pdf";

export interface DriveSaveProps {
  kind: SalesDocKind;
  id: string;
  version: string;
  savedFor: string;
  savedUrl: string;
  /** CTRL-12: ลายนิ้วมือเนื้อหาของไฟล์ปัจจุบัน (ว่าง = เอกสารเก่า ยังไม่เคยจด) */
  savedContentFor?: string;
  enabled: boolean;
}

export function DriveSaveStatus(props: DriveSaveProps) {
  // ?download=1 = แท็บดาวน์โหลดที่ปิดตัวเองทันที — ไม่บันทึกซ้อน (หน้ารายละเอียดสั่งบันทึกให้อยู่แล้ว)
  const search = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
  const downloadOnly = search?.get("download") === "1";
  // BULK-01: ดาวน์โหลดหลายใบ — สร้าง PDF ส่งกลับหน้ารายการ (ไม่บันทึก Drive / ไม่สร้างเวอร์ชันใหม่)
  const bulk = search?.get("bulk") === "1";
  const { state, fileUrl, error } = useSalesDocAutoSave({ ...props, enabled: props.enabled && !downloadOnly && !bulk });

  useEffect(() => {
    if (!bulk || window.parent === window) return;
    let cancelled = false;
    (async () => {
      try {
        const blob = await buildDocPagesPdf();
        const buffer = await blob.arrayBuffer();
        if (cancelled) return;
        window.parent.postMessage({ type: BULK_PDF_MESSAGE, id: props.id, ok: true, buffer }, window.location.origin, [buffer]);
      } catch (err) {
        if (cancelled) return;
        window.parent.postMessage(
          { type: BULK_PDF_MESSAGE, id: props.id, ok: false, error: err instanceof Error ? err.message : String(err) },
          window.location.origin,
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bulk, props.id]);

  if (!props.enabled || downloadOnly || bulk || state === "idle" || state === "skipped") return null;
  const chip: React.CSSProperties = {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.375rem",
    padding: "0 0.75rem",
    borderRadius: "0.5rem",
    fontSize: "0.8125rem",
    whiteSpace: "nowrap",
  };
  if (state === "saving") {
    return <span style={{ ...chip, background: "#f1f5f9", color: "#475569" }}>⏳ กำลังบันทึกลง Drive…</span>;
  }
  if (state === "saved" && fileUrl) {
    return (
      <a
        href={fileUrl}
        target="_blank"
        rel="noopener noreferrer"
        style={{ ...chip, background: "#dcfce7", color: "#166534", textDecoration: "none" }}
      >
        ☁️ บันทึกลง Drive แล้ว
      </a>
    );
  }
  return (
    <span title={error} style={{ ...chip, background: "#fef2f2", color: "#b91c1c" }}>
      ⚠️ บันทึกลง Drive ไม่สำเร็จ — เปิดหน้านี้ใหม่เพื่อลองอีกครั้ง
    </span>
  );
}
