"use client";

// ===========================================
// PRINT-01 (Pim 23/12/2569): ปุ่ม "🖨️ พิมพ์" ของหน้าเอกสารขาย = พิมพ์จาก PDF ชุดเดียวกับที่บันทึกลง Drive / ดาวน์โหลด
// (สร้างจากหน้านี้ด้วย buildDocPagesPdf ตัวเดียวกับที่บันทึก Drive) — หน้าตากระดาษตรงกับไฟล์ทุกครั้ง
// ===========================================

import { useEffect, useRef, useState } from "react";
import { buildDocPagesPdf } from "@/lib/utils/sales-doc-autosave";
import { printPdfBytes } from "@/lib/utils/print-pdf";

export function PrintPdfButton({ className = "app-btn app-btn-secondary" }: { className?: string }) {
  const [state, setState] = useState<"idle" | "working" | "fallback" | "error">("idle");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");

  const onPrint = async () => {
    setState("working");
    setError("");
    try {
      const r = await printPdfBytes(await buildDocPagesPdf());
      setUrl(r.url);
      setState(r.ok ? "idle" : "fallback");
    } catch (e) {
      setError(e instanceof Error ? e.message : "เตรียมไฟล์พิมพ์ไม่สำเร็จ");
      setState("error");
    }
  };

  // PRINT-02: กด Ctrl+P / ⌘P บนหน้าเอกสาร → พิมพ์จาก PDF ชุดเดียวกับปุ่มพิมพ์/ดาวน์โหลด
  // (ไม่ใช้ระบบพิมพ์ของเบราว์เซอร์ที่วาดหน้าเว็บเอง ซึ่งระยะ/สีไม่ตรงกับไฟล์)
  const printRef = useRef(onPrint);
  printRef.current = onPrint;
  const busyRef = useRef(false);
  busyRef.current = state === "working";
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "p") return;
      if (e.defaultPrevented) return; // มีปุ่มพิมพ์หลายอันในหน้า (เช่นพิมพ์หลายใบ) → สั่งครั้งเดียว
      e.preventDefault();
      if (!busyRef.current) void printRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <button type="button" onClick={onPrint} disabled={state === "working"} className={className}>
        {state === "working" ? (
          <>
            <span className="app-spinner" /> กำลังเตรียมพิมพ์...
          </>
        ) : (
          "🖨️ พิมพ์"
        )}
      </button>
      {state === "fallback" && url && (
        <a href={url} target="_blank" rel="noopener noreferrer" style={{ fontSize: "0.8125rem", alignSelf: "center" }}>
          หน้าต่างพิมพ์ไม่ขึ้น? กดเปิดไฟล์เพื่อพิมพ์
        </a>
      )}
      {state === "error" && (
        <span role="alert" style={{ fontSize: "0.8125rem", color: "#b91c1c", alignSelf: "center" }}>
          ⚠️ {error}
        </span>
      )}
    </>
  );
}
