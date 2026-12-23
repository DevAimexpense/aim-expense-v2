"use client";

// ===========================================
// BULK-01: ดาวน์โหลดเอกสารขายหลายใบในครั้งเดียว (ใบวางบิล/ใบแจ้งหนี้ · ใบเสร็จรับเงิน · ใบกำกับภาษี)
// BULK-03 (Pim 23/12/2569): แต่ละใบ ① ไฟล์ใน Drive ที่ตรงกับข้อมูลปัจจุบัน (เร็ว + ไฟล์เดียวกับที่ส่งลูกค้า)
//   ② ไม่มี/ไฟล์เก่า → เปิดหน้าเอกสารใน iframe ซ่อน (?bulk=1) สร้าง PDF วิธีเดียวกับปุ่ม "ดาวน์โหลด PDF"
//   ใบที่สร้างไม่สำเร็จ ลองใหม่อีกรอบท้ายคิว · แจ้งเหตุผลรายใบ
//   รวมเป็น ZIP / PDF ไฟล์เดียว / สั่งพิมพ์ทั้งชุดครั้งเดียว — เรียงตามเลขที่ จากน้อยไปมาก (ลำดับกองกระดาษ)
// ===========================================

import { makeZip, uniqueFileNames } from "./zip-store";
import { compareDocNumberAsc } from "@/lib/doc-number-order";
import { printPdfBytes } from "./print-pdf";

export type BulkDocKind = "billing" | "receipt" | "tax-invoice";
export type BulkItem = { id: string; name: string };
export type BulkMode = "zip" | "merged" | "print";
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
const PER_DOC_TIMEOUT_MS = 90_000;

/** ① ไฟล์ใน Drive ที่ตรงกับข้อมูลปัจจุบัน · null = ไม่มี/เก่า/อ่านไม่ได้ (ไปสร้างใหม่) */
async function fetchDrivePdf(kind: BulkDocKind, id: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch(`/api/documents/sales-pdf?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`, {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok || !(res.headers.get("content-type") || "").includes("application/pdf")) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    // ต้องขึ้นต้นด้วย %PDF
    return bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 ? bytes : null;
  } catch {
    return null;
  }
}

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
}): Promise<{
  downloaded: number;
  failed: { name: string; error: string }[];
  cancelled: boolean;
  /** โหมดพิมพ์: ลิงก์ไฟล์ที่รวมแล้ว (เผื่อหน้าต่างพิมพ์ไม่ขึ้น) · fromDrive = จำนวนใบที่ใช้ไฟล์จาก Drive */
  printUrl?: string;
  printed?: boolean;
  fromDrive: number;
}> {
  const { kind, mode, fileLabel, onProgress, signal } = params;
  const limitError = bulkLimitError(params.items.length);
  if (limitError) throw new Error(limitError);
  // เรียงตามเลขที่ น้อย → มาก (พิมพ์ออกมาเรียงตามลำดับ) · ไม่มีเลข = ท้าย
  const items = [...params.items].sort((a, b) => compareDocNumberAsc(a.name, b.name));
  const names = uniqueFileNames(items.map((i) => i.name));
  const data: (Uint8Array | null)[] = items.map(() => null);
  const errors: string[] = items.map(() => "");
  const cancelled = () => ({ downloaded: 0, failed: [], cancelled: true, fromDrive: 0 });
  let fromDrive = 0;
  let step = 0;
  const total = items.length;
  // รอบแรก: Drive ก่อน แล้วค่อยสร้าง · รอบสอง: ลองสร้างใหม่เฉพาะใบที่พลาด (หน้าเอกสารโหลดช้า/ชีตติดโควตาชั่วคราว)
  for (let i = 0; i < items.length; i++) {
    if (signal?.cancelled) return cancelled();
    onProgress?.({ done: step, total, current: items[i].name });
    const drive = await fetchDrivePdf(kind, items[i].id);
    if (drive) {
      data[i] = drive;
      fromDrive++;
    } else {
      try {
        data[i] = await renderDocPdf(kind, items[i].id);
      } catch (err) {
        errors[i] = err instanceof Error ? err.message : String(err);
      }
    }
    step++;
  }
  for (let i = 0; i < items.length; i++) {
    if (data[i]) continue;
    if (signal?.cancelled) return cancelled();
    onProgress?.({ done: step, total, current: `ลองใหม่ ${items[i].name}` });
    try {
      data[i] = await renderDocPdf(kind, items[i].id);
      errors[i] = "";
    } catch (err) {
      errors[i] = err instanceof Error ? err.message : String(err);
    }
  }
  onProgress?.({ done: total, total, current: "" });
  if (signal?.cancelled) return cancelled();
  const files = items.flatMap((_, i) => (data[i] ? [{ name: names[i], data: data[i] as Uint8Array }] : []));
  const failed = items.flatMap((it, i) => (data[i] ? [] : [{ name: it.name || it.id, error: errors[i] || "สร้าง PDF ไม่สำเร็จ" }]));
  if (files.length === 0) return { downloaded: 0, failed, cancelled: false, fromDrive };

  if (mode === "zip") {
    triggerDownload(makeZip(files), `${fileLabel}.zip`, "application/zip");
    return { downloaded: files.length, failed, cancelled: false, fromDrive };
  }
  const { PDFDocument } = await import("pdf-lib");
  const merged = await PDFDocument.create();
  for (const f of files) {
    const src = await PDFDocument.load(f.data);
    const pages = await merged.copyPages(src, src.getPageIndices());
    pages.forEach((pg) => merged.addPage(pg));
  }
  const bytes = await merged.save();
  if (mode === "print") {
    const r = await printPdfBytes(bytes);
    return { downloaded: files.length, failed, cancelled: false, fromDrive, printUrl: r.url, printed: r.ok };
  }
  triggerDownload(bytes, `${fileLabel}.pdf`, "application/pdf");
  return { downloaded: files.length, failed, cancelled: false, fromDrive };
}
