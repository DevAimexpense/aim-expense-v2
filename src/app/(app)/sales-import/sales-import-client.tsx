"use client";

// ===========================================
// BULK-IMPORT (Pim 23/12/2569): สร้างใบเสร็จรับเงิน / ใบกำกับภาษีหลายใบจากไฟล์ template
// ① เลือกชนิด + ดาวน์โหลด template → ② อัปโหลด .xlsx/.csv (อ่านในเบราว์เซอร์ ไม่เก็บไฟล์)
// → ③ หน้าตรวจ (ยอดสูตรเดียวกับ server · ลูกค้าใหม่ · ข้อผิดพลาดรายแถว) → ④ สร้างทีละใบ + บันทึก PDF ลง Drive
// อัปโหลดไฟล์เดิมซ้ำ = ได้ใบเดิม (importKey) ไม่ออกเลขใหม่
// ===========================================

import { useCallback, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { trpc } from "@/lib/trpc/client";
import { appConfirm } from "@/components/ui/app-dialog";
import { formatDate, todayBangkok } from "@/lib/utils/date";
import { ensureSalesDocSaved, isDriveAccessProblem } from "@/lib/utils/auto-gen-doc";
import { usePeriodCheck } from "@/lib/hooks/use-period-check";
import {
  IMPORT_KIND_LABEL,
  IMPORT_MAX_DOCS,
  IMPORT_MAX_ROWS,
  columnsFor,
  importKeyOf,
  readImportFile,
  receiptPayload,
  rowsToDocs,
  taxInvoicePayload,
  templateHeader,
  uniqueCustomers,
  type ImportDoc,
  type ImportIssue,
  type ImportKind,
} from "@/lib/sales-import";

const formatTHB = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const PERIOD_WHAT = "ออกเอกสาร";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isTransient = (m: string) => /429|quota|rate limit|ชั่วคราว|timeout|timed out|fetch failed|network/i.test(m);

type CustMatch = { status: "matched" | "new" | "created"; customerId: string | null; customerName: string };
type DocResult = {
  state: "wait" | "run" | "ok" | "dup" | "fail";
  id?: string;
  docNumber?: string;
  taxInvoiceId?: string;
  taxInvoiceNumber?: string;
  warning?: string;
  error?: string;
};

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

function savePdf(kind: "receipt" | "tax-invoice", id: string): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    ensureSalesDocSaved({
      kind,
      id,
      version: `import-${Date.now()}`,
      savedFor: "",
      savedUrl: "",
      onDone: () => resolve({ ok: true }),
      onFail: (error) => resolve({ ok: false, error }),
    });
  });
}

export function SalesImportClient() {
  const params = useSearchParams();
  const orgQuery = trpc.org.get.useQuery();
  const vatRegistered = orgQuery.data?.vatRegistered ?? true;
  const combined = orgQuery.data?.receiptMode === "combined";
  const [kind, setKind] = useState<ImportKind>(params.get("type") === "tax_invoice" ? "tax_invoice" : "receipt");

  const [file, setFile] = useState<{ name: string; hash: string } | null>(null);
  const [parsed, setParsed] = useState<{ docs: ImportDoc[]; errors: ImportIssue[] } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const resolveMut = trpc.salesImport.resolveCustomers.useMutation();
  const createMut = trpc.salesImport.createOne.useMutation();
  const utils = trpc.useUtils();
  const [match, setMatch] = useState<Map<string, CustMatch>>(new Map());
  const [matchError, setMatchError] = useState<string | null>(null);

  const [phase, setPhase] = useState<"idle" | "running" | "done">("idle");
  const [results, setResults] = useState<Record<string, DocResult>>({});
  const [runError, setRunError] = useState<string | null>(null);
  const [pdf, setPdf] = useState<{ done: number; total: number; failed: number; stopped?: string } | null>(null);
  const runLock = useRef(false);
  const period = usePeriodCheck();

  const receiptLabel = combined ? "ใบเสร็จรับเงิน/ใบกำกับภาษี" : vatRegistered ? "ใบเสร็จรับเงิน (+ ใบกำกับภาษีคู่ เมื่อมี VAT)" : "ใบเสร็จรับเงิน";

  const reset = () => {
    setFile(null);
    setParsed(null);
    setFileError(null);
    setMatch(new Map());
    setMatchError(null);
    setPhase("idle");
    setResults({});
    setRunError(null);
    setPdf(null);
    if (inputRef.current) inputRef.current.value = "";
  };

  // ---------- template ----------
  const downloadTemplate = async (format: "xlsx" | "csv") => {
    const cols = columnsFor(kind);
    const header = cols.map(templateHeader);
    const name = `template_${kind === "receipt" ? "ใบเสร็จรับเงิน" : "ใบกำกับภาษี"}`;
    if (format === "csv") {
      const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
      const blob = new Blob(["\uFEFF" + header.map(esc).join(",") + "\r\n"], { type: "text/csv;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${name}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      return;
    }
    const XLSX = await import("xlsx"); // เขียนไฟล์อย่างเดียว (การอ่านไฟล์ผู้ใช้ใช้ตัวอ่านของเราเอง)
    const wb = XLSX.utils.book_new();
    // แผ่น "ข้อมูล": หัวตาราง + ช่องข้อความสำหรับเลขที่ขึ้นต้นด้วย 0 (เลขผู้เสียภาษี / สาขา / เลขอ้างอิง)
    const data = XLSX.utils.aoa_to_sheet([header]);
    const textCols = cols.map((c, i) => (["ref", "taxId", "branch", "date"].includes(c.key) ? i : -1)).filter((i) => i >= 0);
    for (let r = 1; r <= IMPORT_MAX_ROWS; r++) {
      for (const c of textCols) data[XLSX.utils.encode_cell({ r, c })] = { t: "s", v: "", z: "@" };
    }
    data["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: IMPORT_MAX_ROWS, c: cols.length - 1 } });
    data["!cols"] = cols.map((c) => ({ wch: Math.max(12, c.header.length + 4) }));
    XLSX.utils.book_append_sheet(wb, data, "ข้อมูล");
    const ex = XLSX.utils.aoa_to_sheet([header, cols.map((c) => c.example[0]), cols.map((c) => c.example[1])]);
    ex["!cols"] = data["!cols"];
    XLSX.utils.book_append_sheet(wb, ex, "ตัวอย่าง");
    const help = XLSX.utils.aoa_to_sheet([
      ["คอลัมน์", "ต้องกรอก", "คำอธิบาย"],
      ...cols.map((c) => [c.header, c.required ? "ต้องกรอก" : "", c.help]),
      [],
      ["กรอกในแผ่น \"ข้อมูล\" เท่านั้น — แผ่น \"ตัวอย่าง\" ระบบไม่อ่าน"],
      ["1 แถว = 1 รายการ · หลายรายการในใบเดียว ใช้เลขอ้างอิงเดียวกัน (ค่าระดับเอกสารกรอกแค่แถวแรกของใบ)"],
      [`ครั้งละไม่เกิน ${IMPORT_MAX_DOCS} ใบ / ${IMPORT_MAX_ROWS} แถว · ระบบออกเลขเอกสารให้ตามลำดับวันที่`],
    ]);
    help["!cols"] = [{ wch: 22 }, { wch: 10 }, { wch: 90 }];
    XLSX.utils.book_append_sheet(wb, help, "คำอธิบาย");
    XLSX.writeFile(wb, `${name}.xlsx`);
  };

  // ---------- อ่านไฟล์ ----------
  const loadFile = useCallback(
    async (f: File) => {
      reset();
      setReading(true);
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const table = readImportFile(f.name, bytes);
        const hash = await sha256Hex(bytes);
        const res = rowsToDocs(table, kind, { vatRegistered, today: todayBangkok() });
        setFile({ name: f.name, hash });
        setParsed(res);
        if (res.docs.length && !res.errors.length) {
          try {
            const m = await resolveMut.mutateAsync({ dryRun: true, customers: uniqueCustomers(res.docs) });
            setMatch(new Map(m.map((x) => [x.key, x])));
          } catch (e) {
            setMatchError(e instanceof Error ? e.message : "ตรวจลูกค้าไม่สำเร็จ");
          }
        }
      } catch (e) {
        setFileError(e instanceof Error ? e.message : "อ่านไฟล์ไม่สำเร็จ");
      } finally {
        setReading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [kind, vatRegistered],
  );

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (phase === "running") return;
    const f = e.dataTransfer.files?.[0];
    if (f) void loadFile(f);
  };

  // งวดปิด (ค่าที่โหลดไว้ — server ตรวจซ้ำตอนสร้าง)
  const periodIssues = useMemo(
    () =>
      (parsed?.docs || [])
        .map((d) => ({ d, m: period.warn(d.docDate, PERIOD_WHAT) }))
        .filter((x) => x.m)
        .map((x) => ({ row: x.d.rows[0], message: `${x.d.ref}: ${x.m}` })),
    [parsed, period],
  );
  const issues = [...(parsed?.errors || []), ...periodIssues];
  const docs = parsed?.docs || [];
  const newCustomers = [...match.values()].filter((m) => m.status === "new").length;
  const addedCustomers = [...match.values()].filter((m) => m.status === "created").length;
  const pdfBusy = !!pdf && pdf.done < pdf.total && !pdf.stopped;
  const sum = docs.reduce((a, d) => a + d.totals.grandTotal, 0);
  const canRun = phase === "idle" && docs.length > 0 && issues.length === 0 && !matchError && match.size > 0 && !!file;

  // ---------- สร้าง ----------
  const run = async (only?: Set<string>) => {
    if (runLock.current || !file) return;
    const list = docs.filter((d) => !only || only.has(d.ref));
    const ok = await appConfirm(
      `สร้าง${IMPORT_KIND_LABEL[kind]} ${list.length} ใบ${newCustomers && !only ? ` · เพิ่มลูกค้าใหม่ ${newCustomers} ราย` : ""}\n\n` +
        "บันทึกแล้วออกเลขเอกสารทันที (ยกเลิกได้ภายหลัง แต่เลขที่ยกเลิกยังคงอยู่ในลำดับ)\nระหว่างสร้าง กรุณาอย่าปิดหน้านี้",
      { confirmLabel: `สร้าง ${list.length} ใบ` },
    );
    if (!ok) return;
    runLock.current = true;
    setPhase("running");
    setRunError(null);
    setResults((r) => {
      const next = { ...r };
      for (const d of list) next[d.ref] = { state: "wait" };
      return next;
    });
    const created: { kind: "receipt" | "tax-invoice"; id: string }[] = [];
    try {
      // ① ลูกค้า (สร้างรายที่ยังไม่มี ครั้งเดียว)
      const resolved = await resolveMut.mutateAsync({ dryRun: false, customers: uniqueCustomers(list) });
      const ids = new Map(resolved.map((x) => [x.key, x.customerId]));
      setMatch((m) => {
        const next = new Map(m);
        for (const x of resolved) next.set(x.key, x);
        return next;
      });
      // ② เอกสารทีละใบ (เลขเรียงตามวันที่)
      for (const d of list) {
        const customerId = ids.get(d.customer.key);
        if (!customerId) {
          setResults((r) => ({ ...r, [d.ref]: { state: "fail", error: "หาลูกค้าไม่พบ" } }));
          continue;
        }
        setResults((r) => ({ ...r, [d.ref]: { state: "run" } }));
        const payload = kind === "receipt" ? receiptPayload(d, customerId) : taxInvoicePayload(d, customerId);
        let attempt = 0;
        for (;;) {
          try {
            const res = await createMut.mutateAsync({ kind, importKey: importKeyOf(kind, file.hash, d.ref), payload });
            setResults((r) => ({
              ...r,
              [d.ref]: {
                state: res.duplicate ? "dup" : "ok",
                id: res.id,
                docNumber: res.docNumber,
                taxInvoiceId: res.taxInvoiceId,
                taxInvoiceNumber: res.taxInvoiceNumber,
                warning: res.warning,
              },
            }));
            if (!res.duplicate) {
              created.push({ kind: kind === "receipt" ? "receipt" : "tax-invoice", id: res.id });
              if (res.taxInvoiceId) created.push({ kind: "tax-invoice", id: res.taxInvoiceId });
            }
            break;
          } catch (e) {
            const msg = e instanceof Error ? e.message : "เกิดข้อผิดพลาด";
            // Google จำกัดจำนวนครั้งต่อนาที → พักแล้วลองใบเดิมซ้ำ (importKey เดิม = ไม่ออกเลขซ้ำ)
            if (isTransient(msg) && attempt < 3) {
              attempt++;
              await sleep(15000 * attempt);
              continue;
            }
            setResults((r) => ({ ...r, [d.ref]: { state: "fail", error: msg } }));
            break;
          }
        }
        await sleep(400);
      }
    } catch (e) {
      setRunError(e instanceof Error ? e.message : "เกิดข้อผิดพลาด");
      setResults((r) => {
        const next = { ...r };
        for (const d of list) if (next[d.ref]?.state === "wait") next[d.ref] = { state: "fail", error: "ยังไม่ได้สร้าง" };
        return next;
      });
    } finally {
      setPhase("done");
      void utils.billing.list.invalidate();
      void utils.taxInvoice.list.invalidate();
      void utils.customer.list.invalidate();
    }
    // ③ PDF ลง Drive ทีละใบ (ใบเสร็จออกตรงไม่มีหน้ารายละเอียด · รวมใบกำกับคู่ของใบเสร็จโหมดแยก)
    if (created.length) {
      setPdf({ done: 0, total: created.length, failed: 0 });
      for (const c of created) {
        const r = await savePdf(c.kind, c.id);
        if (!r.ok && isDriveAccessProblem(r.error)) {
          setPdf((p) => (p ? { ...p, stopped: r.error || "เข้า Google Drive ไม่ได้" } : p));
          break;
        }
        setPdf((p) => (p ? { ...p, done: p.done + 1, failed: p.failed + (r.ok ? 0 : 1) } : p));
      }
    }
    runLock.current = false; // ปล่อยหลังบันทึก PDF เสร็จ — "ลองใหม่" ไม่ทำงานซ้อนกับคิว PDF
  };

  const failedRefs = Object.entries(results)
    .filter(([, r]) => r.state === "fail")
    .map(([ref]) => ref);
  const okCount = Object.values(results).filter((r) => r.state === "ok" || r.state === "dup").length;

  const docHref = (r: DocResult) =>
    r.id ? (kind === "receipt" ? `/documents/receipt/${r.id}` : `/tax-invoices/${r.id}`) : undefined;

  return (
    <div className="app-page">
      <div className="app-page-header">
        <div>
          <h1 className="app-page-title">📥 นำเข้าเอกสารจากไฟล์</h1>
          <p className="app-page-subtitle">สร้างใบเสร็จรับเงิน / ใบกำกับภาษีหลายใบพร้อมกัน จากไฟล์ Excel หรือ CSV</p>
        </div>
        <Link href={kind === "receipt" ? "/receipts" : "/tax-invoices"} className="app-btn app-btn-secondary">
          ← กลับ
        </Link>
      </div>

      {/* ① ชนิด + template */}
      <section className="app-card" style={{ marginBottom: "1rem" }} aria-labelledby="imp-step1">
        <h2 id="imp-step1" className="app-card-title" style={{ marginBottom: "0.75rem" }}>
          1. เลือกชนิดเอกสาร แล้วดาวน์โหลด template
        </h2>
        <div role="radiogroup" aria-label="ชนิดเอกสาร" style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginBottom: "0.75rem" }}>
          {(["receipt", "tax_invoice"] as const).map((k) => {
            const disabled = phase === "running" || (k === "tax_invoice" && !vatRegistered);
            return (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={kind === k}
                disabled={disabled}
                title={k === "tax_invoice" && !vatRegistered ? "บริษัทไม่ได้จด VAT — ออกใบกำกับภาษีไม่ได้" : undefined}
                onClick={() => {
                  if (kind !== k) {
                    setKind(k);
                    reset();
                  }
                }}
                className={`app-btn ${kind === k ? "app-btn-primary" : "app-btn-secondary"}`}
              >
                {k === "receipt" ? `🧾 ${receiptLabel}` : "🧮 ใบกำกับภาษี (ยังไม่รับเงิน)"}
              </button>
            );
          })}
        </div>
        <p style={{ fontSize: "0.875rem", color: "#334155", lineHeight: 1.6, margin: "0 0 0.75rem" }}>
          {kind === "receipt"
            ? "ใบเสร็จ = รับเงินแล้ว (วันที่รับเงิน = วันที่เอกสาร) · ออกตามวิธีที่ตั้งค่าบริษัทไว้"
            : "ใบกำกับภาษีที่ยังไม่รับเงิน — บันทึกรับเงินทีหลังที่เมนูของแต่ละใบ · ลูกค้าต้องมีเลขผู้เสียภาษี + สาขา"}
          <br />1 แถว = 1 รายการ · หลายรายการในใบเดียวใช้ &ldquo;เลขอ้างอิง&rdquo; เดียวกัน · ครั้งละไม่เกิน {IMPORT_MAX_DOCS} ใบ
        </p>
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          <button type="button" className="app-btn app-btn-secondary" onClick={() => void downloadTemplate("xlsx")}>
            ⬇️ template Excel (.xlsx)
          </button>
          <button type="button" className="app-btn app-btn-ghost" onClick={() => void downloadTemplate("csv")}>
            ⬇️ template CSV
          </button>
        </div>
      </section>

      {/* ② อัปโหลด */}
      <section className="app-card" style={{ marginBottom: "1rem" }} aria-labelledby="imp-step2">
        <h2 id="imp-step2" className="app-card-title" style={{ marginBottom: "0.75rem" }}>
          2. อัปโหลดไฟล์ที่กรอกแล้ว
        </h2>
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (phase !== "running") setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={onDrop}
          onClick={() => phase !== "running" && inputRef.current?.click()}
          onKeyDown={(e) => {
            if ((e.key === "Enter" || e.key === " ") && phase !== "running") {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          role="button"
          tabIndex={0}
          aria-label="ลากไฟล์มาวาง หรือกดเพื่อเลือกไฟล์ .xlsx / .csv"
          style={{
            border: `2px dashed ${dragOver ? "#2563eb" : "#cbd5e1"}`,
            background: dragOver ? "#eff6ff" : "#f8fafc",
            borderRadius: "0.75rem",
            padding: "1.5rem",
            textAlign: "center",
            cursor: phase === "running" ? "not-allowed" : "pointer",
            color: "#334155",
            fontSize: "0.9375rem",
          }}
        >
          {reading ? "กำลังอ่านไฟล์…" : file ? `📄 ${file.name} — กดหรือลากไฟล์ใหม่มาวางเพื่อเปลี่ยน` : "ลากไฟล์มาวางที่นี่ หรือกดเพื่อเลือกไฟล์"}
          <div style={{ fontSize: "0.8125rem", color: "#475569", marginTop: "0.25rem" }}>
            รับเฉพาะ .xlsx / .csv จาก template · ไม่เกิน 2 MB · ไฟล์อ่านในเครื่องนี้ ไม่ถูกส่งหรือเก็บไว้ที่ไหน
          </div>
          <input
            ref={inputRef}
            type="file"
            accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void loadFile(f);
            }}
          />
        </div>
        {fileError && <div className="app-error-msg" style={{ marginTop: "0.75rem" }}>{fileError}</div>}
      </section>

      {/* ③ ตรวจ / ④ ผล */}
      {parsed && (
        <section className="app-card" aria-labelledby="imp-step3">
          <h2 id="imp-step3" className="app-card-title" style={{ marginBottom: "0.5rem" }}>
            3. ตรวจข้อมูล{phase !== "idle" ? " และผลการสร้าง" : ""}
          </h2>
          <p style={{ fontSize: "0.9375rem", color: "#0f172a", margin: "0 0 0.75rem" }}>
            {docs.length} ใบ · {docs.reduce((a, d) => a + d.lines.length, 0)} รายการ · ยอดรวม {formatTHB(sum)} บาท
            {match.size > 0 &&
              ` · ลูกค้ามีในระบบ ${[...match.values()].filter((m) => m.status === "matched").length} ราย · ${
                addedCustomers ? `เพิ่มลูกค้าใหม่แล้ว ${addedCustomers} ราย` : `ลูกค้าใหม่ ${newCustomers} ราย`
              }${addedCustomers && newCustomers ? ` · ยังไม่เพิ่ม ${newCustomers} ราย` : ""}`}
          </p>

          {issues.length > 0 && (
            <div className="app-error-msg" role="alert" style={{ marginBottom: "0.75rem" }}>
              <strong>แก้ในไฟล์ก่อน แล้วอัปโหลดใหม่ ({issues.length} จุด)</strong>
              <ul style={{ margin: "0.375rem 0 0", paddingLeft: "1.25rem", lineHeight: 1.6 }}>
                {issues.slice(0, 50).map((x, i) => (
                  <li key={i}>
                    {x.row ? `แถว ${x.row}: ` : ""}
                    {x.message}
                  </li>
                ))}
                {issues.length > 50 && <li>…และอีก {issues.length - 50} จุด</li>}
              </ul>
            </div>
          )}
          {matchError && <div className="app-error-msg" style={{ marginBottom: "0.75rem" }}>{matchError}</div>}
          {runError && <div className="app-error-msg" style={{ marginBottom: "0.75rem" }}>{runError}</div>}

          {docs.length > 0 && (
            <div style={{ overflowX: "auto" }}>
              <table className="app-table" style={{ width: "100%" }}>
                <thead>
                  <tr>
                    <th>เลขอ้างอิง</th>
                    <th>วันที่</th>
                    <th>ลูกค้า</th>
                    <th style={{ textAlign: "right" }}>รายการ</th>
                    <th style={{ textAlign: "right" }}>ก่อน VAT</th>
                    <th style={{ textAlign: "right" }}>VAT</th>
                    <th style={{ textAlign: "right" }}>ยอดรวม</th>
                    <th>{phase === "idle" ? "" : "ผล"}</th>
                  </tr>
                </thead>
                <tbody>
                  {docs.map((d) => {
                    const m = match.get(d.customer.key);
                    const r = results[d.ref];
                    const href = r ? docHref(r) : undefined;
                    return (
                      <tr key={d.ref}>
                        <td>
                          {d.ref}
                          <div style={{ fontSize: "0.75rem", color: "#64748b" }}>แถว {d.rows.join(", ")}</div>
                        </td>
                        <td style={{ whiteSpace: "nowrap" }}>{d.docDate ? formatDate(d.docDate) : "—"}</td>
                        <td>
                          {m?.customerName || d.customer.customerName}
                          {d.customer.taxId && (
                            <div style={{ fontSize: "0.75rem", color: "#64748b" }}>
                              {d.customer.taxId} · {d.customer.branchType === "HQ" ? "สำนักงานใหญ่" : `สาขา ${d.customer.branchNumber}`}
                            </div>
                          )}
                          {m && m.status !== "matched" && (
                            <span className="app-badge app-badge-info" style={{ marginTop: "0.25rem" }}>
                              {m.status === "created" ? "เพิ่มลูกค้าแล้ว" : "ลูกค้าใหม่"}
                            </span>
                          )}
                        </td>
                        <td style={{ textAlign: "right" }}>{d.lines.length}</td>
                        <td style={{ textAlign: "right" }}>{formatTHB(d.totals.subtotal)}</td>
                        <td style={{ textAlign: "right" }}>{formatTHB(d.totals.vatAmount)}</td>
                        <td style={{ textAlign: "right", fontWeight: 600 }}>
                          {formatTHB(d.totals.grandTotal)}
                          {d.whtPercent > 0 && (
                            <div style={{ fontSize: "0.75rem", color: "#64748b", fontWeight: 400 }}>
                              หัก ณ ที่จ่าย {d.whtPercent}% {formatTHB(d.totals.whtAmount)}
                            </div>
                          )}
                        </td>
                        <td style={{ fontSize: "0.8125rem", minWidth: 160 }}>
                          {!r ? null : r.state === "wait" ? (
                            <span style={{ color: "#64748b" }}>รอ</span>
                          ) : r.state === "run" ? (
                            <span>กำลังสร้าง…</span>
                          ) : r.state === "fail" ? (
                            <span style={{ color: "#b91c1c" }}>❌ {r.error}</span>
                          ) : (
                            <span>
                              {r.state === "dup" ? "↩️ สร้างไว้แล้ว " : "✅ "}
                              {href ? (
                                <a href={href} target="_blank" rel="noopener noreferrer">
                                  {r.docNumber}
                                </a>
                              ) : (
                                r.docNumber
                              )}
                              {r.taxInvoiceNumber && ` + ${r.taxInvoiceNumber}`}
                              {r.warning && <div style={{ color: "#92400e" }}>⚠️ {r.warning}</div>}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center", marginTop: "1rem" }}>
            {phase === "idle" && (
              <button type="button" className="app-btn app-btn-primary" disabled={!canRun || resolveMut.isPending} onClick={() => void run()}>
                สร้าง {docs.length} ใบ
              </button>
            )}
            {phase === "running" && <span>กำลังสร้าง… {okCount}/{Object.keys(results).length} ใบ — อย่าปิดหน้านี้</span>}
            {phase === "done" && (
              <>
                <span>
                  สร้างสำเร็จ {okCount} ใบ{failedRefs.length ? ` · ไม่สำเร็จ ${failedRefs.length} ใบ` : ""}
                </span>
                {failedRefs.length > 0 && (
                  <button
                    type="button"
                    className="app-btn app-btn-secondary"
                    disabled={pdfBusy}
                    title={pdfBusy ? "รอบันทึก PDF ให้เสร็จก่อน" : undefined}
                    onClick={() => void run(new Set(failedRefs))}
                  >
                    ลองใหม่เฉพาะที่ไม่สำเร็จ
                  </button>
                )}
                <Link href={kind === "receipt" ? "/receipts" : "/tax-invoices"} className="app-btn app-btn-secondary">
                  ไปหน้ารายการ
                </Link>
                <button type="button" className="app-btn app-btn-ghost" disabled={pdfBusy} onClick={reset}>
                  นำเข้าไฟล์อื่น
                </button>
              </>
            )}
          </div>
          {pdf && (
            <p style={{ fontSize: "0.8125rem", color: pdf.stopped ? "#b91c1c" : "#475569", margin: "0.75rem 0 0" }}>
              {pdf.stopped
                ? `หยุดบันทึก PDF ลง Google Drive: ${pdf.stopped}`
                : pdf.done < pdf.total
                  ? `กำลังบันทึก PDF ลง Google Drive ${pdf.done}/${pdf.total} — อย่าปิดหน้านี้`
                  : pdf.failed
                    ? `บันทึก PDF ลง Google Drive ได้ ${pdf.total - pdf.failed}/${pdf.total} ใบ — ใบที่เหลือระบบบันทึกให้เมื่อเปิดดูเอกสารนั้น`
                    : `บันทึก PDF ลง Google Drive ครบ ${pdf.total} ใบแล้ว`}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
