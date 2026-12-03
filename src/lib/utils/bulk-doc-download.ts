"use client";

// ===========================================
// BULK-01: ดาวน์โหลดเอกสารขายหลายใบในครั้งเดียว (ใบวางบิล/ใบแจ้งหนี้ · ใบเสร็จรับเงิน · ใบกำกับภาษี)
//   แต่ละใบ: เปิดหน้าเอกสารใน iframe ซ่อน (?bulk=1) → หน้านั้นสร้าง PDF ด้วยวิธีเดียวกับปุ่ม "ดาวน์โหลด PDF"
//   แล้วส่งไฟล์กลับ (ไม่บันทึก Drive) → รวมเป็น ZIP หรือรวมเป็น PDF ไฟล์เดียว → ดาวน์โหลดครั้งเดียว
//   ทำทีละใบ (กันเบราว์เซอร์อืด/หน่วยความจำ) · ใบที่ล้มข้ามไป และแจ้งรายชื่อ
// ===========================================

import { makeZip, uniqueFileNames } from "./zip-store";

export type BulkDocKind = "billing" | "receipt" | "tax-invoice";
export type BulkItem = { id: string; name: string };
export type BulkMode = "zip" | "merged";
export type BulkProgress = { done: number; total: number; current: string };

const MESSAGE = "doc-bulk-pdf"; // ตรงกับ BULK_PDF_MESSAGE ใน drive-save-status.tsx

/**
 * BULK-02: สูงสุดต่อครั้ง — PDF จาก html2canvas ใบละราว 0.4–1 MB ถูกเก็บในหน่วยความจำจนรวมไฟล์เสร็จ
 * หลายร้อยใบ = หลายร้อย MB → แท็บ (โดยเฉพาะมือถือ/Safari) ค้างหรือรีโหลดเอง
 */
export const MAX_BULK_DOCS = 50;

/** ข้อความเมื่อเลือกเกิน · null = ดาวน์โหลดได้ */
export function bulkLimitError(count: number): string | null {
  return count > MAX_BULK_DOCS
    ? `เลือกได้สูงสุด ${MAX_BULK_DOCS} ใบต่อครั้ง (เลือกอยู่ ${count} ใบ) — แบ่งดาวน์โหลดเป็นชุด เช่น กรองตามเดือนก่อน`
    : null;
}
const PER_DOC_TIMEOUT_MS = 60_000;

/** สร้าง PDF ของเอกสาร 1 ใบผ่าน iframe ซ่อน */
export function renderDocPdf(kind: BulkDocKind, id: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const iframe = document.createElement("iframe");
    iframe.style.cssText =
      "position:fixed;left:-10000px;top:0;width:900px;height:1400px;border:0;visibility:hidden;pointer-events:none;";
    iframe.setAttribute("aria-hidden", "true");
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      iframe.remove();
      fn();
    };
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin || ev.source !== iframe.contentWindow) return;
      const d = ev.data as { type?: string; id?: string; ok?: boolean; buffer?: ArrayBuffer; error?: string };
      if (!d || d.type !== MESSAGE) return;
      if (d.ok && d.buffer) finish(() => resolve(new Uint8Array(d.buffer as ArrayBuffer)));
      else finish(() => reject(new Error(d.error || "สร้าง PDF ไม่สำเร็จ")));
    };
    const timer = setTimeout(() => finish(() => reject(new Error("หมดเวลา (เปิดเอกสารไม่ได้)"))), PER_DOC_TIMEOUT_MS);
    window.addEventListener("message", onMessage);
    iframe.src = `/documents/${kind}/${encodeURIComponent(id)}?bulk=1`;
    document.body.appendChild(iframe);
  });
}

function triggerDownload(bytes: Uint8Array, filename: string, mime: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function bulkDownloadDocs(params: {
  kind: BulkDocKind;
  items: BulkItem[];
  mode: BulkMode;
  /** ชื่อไฟล์ที่ดาวน์โหลด (ไม่ต้องใส่นามสกุล) */
  fileLabel: string;
  onProgress?: (p: BulkProgress) => void;
  signal?: { cancelled: boolean };
}): Promise<{ downloaded: number; failed: { name: string; error: string }[]; cancelled: boolean }> {
  const { kind, items, mode, fileLabel, onProgress, signal } = params;
  const limitError = bulkLimitError(items.length);
  if (limitError) throw new Error(limitError);
  const names = uniqueFileNames(items.map((i) => i.name));
  const files: { name: string; data: Uint8Array }[] = [];
  const failed: { name: string; error: string }[] = [];
  for (let i = 0; i < items.length; i++) {
    if (signal?.cancelled) return { downloaded: 0, failed, cancelled: true };
    onProgress?.({ done: i, total: items.length, current: items[i].name });
    try {
      files.push({ name: names[i], data: await renderDocPdf(kind, items[i].id) });
    } catch (err) {
      failed.push({ name: items[i].name || items[i].id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  onProgress?.({ done: items.length, total: items.length, current: "" });
  if (signal?.cancelled) return { downloaded: 0, failed, cancelled: true };
  if (files.length === 0) return { downloaded: 0, failed, cancelled: false };

  if (mode === "zip") {
    triggerDownload(makeZip(files), `${fileLabel}.zip`, "application/zip");
  } else {
    const { PDFDocument } = await import("pdf-lib");
    const merged = await PDFDocument.create();
    for (const f of files) {
      const src = await PDFDocument.load(f.data);
      const pages = await merged.copyPages(src, src.getPageIndices());
      pages.forEach((pg) => merged.addPage(pg));
    }
    triggerDownload(await merged.save(), `${fileLabel}.pdf`, "application/pdf");
  }
  return { downloaded: files.length, failed, cancelled: false };
}
