"use client";


import { compareDocNumberDesc } from "@/lib/doc-number-order";
import { appPrompt } from "@/components/ui/app-dialog";
import { isSavedFor } from "@/lib/pdf-version";
import { BulkDownloadBar } from "@/components/documents/bulk-download-bar";
import { useEffect, useMemo, useRef, useState } from "react";
import { useResetToEdit } from "@/components/documents/reset-to-edit";
import { ReceiptPaymentDialog, type ReceiptPaymentTarget } from "@/components/documents/receipt-payment-dialog";
import { receiptResetSummaryText } from "@/lib/doc-reset-text";
import Link from "next/link";
import { trpc } from "@/lib/trpc/client";
import { ensureSalesDocSaved, isDriveAccessProblem } from "@/lib/utils/auto-gen-doc";
import { formatDate } from "@/lib/utils/date";
import {
  ListSearch,
  Pager,
  RowMoreMenu,
  StatusMenu,
  formatTHB,
  matchesSearch,
  usePaged,
  type MenuAction,
  type StatusTone,
} from "@/components/documents/doc-list-kit";

export function ReceiptsClient() {
  const utils = trpc.useUtils();
  const list = trpc.billing.list.useQuery();
  const orgQuery = trpc.org.get.useQuery();
  const issueMut = trpc.billing.issueReceipt.useMutation();
  const voidMut = trpc.billing.voidReceipt.useMutation();
  const issueTiMut = trpc.billing.issueReceiptTaxInvoice.useMutation();
  const voidBillingReceiptMut = trpc.billing.voidBillingReceipt.useMutation();
  // SALE-14: ใบเสร็จโหมดแยกที่ยังไม่มีใบกำกับคู่ที่ออกเลขแล้ว → แสดงปุ่มออกใบกำกับภาษีคู่
  const tiList = trpc.taxInvoice.list.useQuery(undefined, { staleTime: 30_000 });
  const issuedTiBySource = new Map(
    (tiList.data || [])
      .filter((t) => t.status === "issued" && t.sourceBillingId)
      .map((t) => [t.sourceBillingId, t.docNumber] as const),
  );
  const [error, setError] = useState<string | null>(null);
  const resetToEdit = useResetToEdit(); // RESET-POPUP
  const [payTarget, setPayTarget] = useState<ReceiptPaymentTarget | null>(null); // PAID-RESET
  // BULK-01: เลือกใบเสร็จที่ออกแล้วเพื่อดาวน์โหลดหลายใบ
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [issuingId, setIssuingId] = useState<string | null>(null);
  const [issuingTiId, setIssuingTiId] = useState<string | null>(null);
  const [q, setQ] = useState("");
  // ปุ่มที่กำลังทำงาน (ออกใบกำกับคู่ / ยกเลิก) — แสดงที่ปุ่มสถานะของแถวนั้น
  const busyId = issuingTiId;

  // จด VAT + "รวมเป็นใบเดียว" → ใบวางบิลที่มี VAT ใช้ใบเสร็จรับเงิน/ใบกำกับภาษีแทน
  const vatRegistered = orgQuery.data?.vatRegistered ?? true;
  const combined = orgQuery.data?.receiptMode === "combined";

  const all = useMemo(() => list.data || [], [list.data]);
  const issued = useMemo(
    () => all.filter((b) => !!b.receiptNumber).sort((a, b) => compareDocNumberDesc(a.receiptNumber, b.receiptNumber) || b.docDate.localeCompare(a.docDate)),
    [all],
  );
  // DOC-LIST: ค้นหา + แบ่งหน้าเฉพาะตารางใบที่ออกแล้ว
  const shown = useMemo(
    () =>
      issued.filter((b) =>
        matchesSearch(q, b.receiptNumber, b.docNumber, b.customerNameSnapshot, b.customerTaxIdSnapshot, formatTHB(b.grandTotal)),
      ),
    [issued, q],
  );
  const paged = usePaged(shown, q);
  // BULK-01: "เลือกทั้งหมด" = ใบที่ยังใช้อยู่ตามคำค้น (ใบที่ยกเลิกเลือกทีละใบได้)
  const activeShown = shown.filter((b) => b.status !== "void");
  // DOC-02: ใบเสร็จที่ PDF ยังไม่เข้า Drive (หรือเก่ากว่าข้อมูล) → บันทึกเบื้องหลังทีละ 3 ใบ
  // (ใบเสร็จที่ออกตรงไม่มีหน้ารายละเอียด และแท็บเอกสารอาจถูก Safari บล็อก)
  // DOC-04: ใบที่ล้มในรอบนี้ → ข้ามไปหยิบใบถัดไป (ไม่ขวางคิว) · ล้มเพราะเข้า Drive ไม่ได้ → หยุดทั้งคิว
  const failedRef = useRef<Set<string>>(new Set());
  const [queueTick, setQueueTick] = useState(0);
  const [queueStopped, setQueueStopped] = useState(false);
  const pendingPdf = issued.filter(
    (b) =>
      b.status !== "draft" &&
      b.status !== "void" && // ใบที่ยกเลิก/แถวกันเลขซ้ำ (SALE-11) ไม่ต้องสร้าง PDF ใหม่
      (!b.receiptPdfUrl || !isSavedFor(b.receiptPdfFor, b.updatedAt)) && // NAME-03
      !failedRef.current.has(`${b.billingId}:${b.updatedAt}`),
  );
  const batch = queueStopped ? [] : pendingPdf.slice(0, 3);
  const pendingKey = `${batch.map((b) => `${b.billingId}:${b.updatedAt}`).join("|")}#${queueTick}`;
  useEffect(() => {
    for (const b of batch) {
      ensureSalesDocSaved({
        kind: "receipt",
        id: b.billingId,
        version: b.updatedAt,
        savedFor: b.receiptPdfFor,
        savedUrl: b.receiptPdfUrl,
        onDone: () => utils.billing.list.invalidate(),
        onFail: (error) => {
          failedRef.current.add(`${b.billingId}:${b.updatedAt}`);
          if (isDriveAccessProblem(error)) setQueueStopped(true);
          else setQueueTick((t) => t + 1);
        },
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingKey]);

  const ready = all.filter(
    (b) =>
      b.status === "paid" &&
      !b.receiptNumber &&
      !(vatRegistered && combined && b.isVat),
  );
  const waiting = all.filter(
    (b) => b.status === "sent" || b.status === "partial",
  ).length;

  const handleIssue = async (billingId: string) => {
    setError(null);
    setIssuingId(billingId);
    // เปิดแท็บก่อน await — browser (Safari/iPad, Chrome เมื่อบันทึกนาน) บล็อก window.open หลัง async แบบเงียบ
    const win = window.open("about:blank", "_blank");
    try {
      await issueMut.mutateAsync({ billingId });
      utils.billing.list.invalidate();
      utils.billing.getById.invalidate({ billingId });
      if (win) win.location.href = `/documents/receipt/${billingId}`;
      else window.open(`/documents/receipt/${billingId}`, "_blank", "noopener");
    } catch (e) {
      win?.close();
      setError(e instanceof Error ? e.message : "เกิดข้อผิดพลาด");
    } finally {
      setIssuingId(null);
    }
  };

  const handleIssueTi = async (billingId: string) => {
    setError(null);
    setNotice(null);
    setIssuingTiId(billingId);
    try {
      const res = await issueTiMut.mutateAsync({ billingId });
      utils.taxInvoice.list.invalidate();
      if (res.taxInvoiceId) {
        ensureSalesDocSaved({ kind: "tax-invoice", id: String(res.taxInvoiceId), version: `saved-${Date.now()}`, savedFor: "", savedUrl: "" });
      }
      setNotice(
        `ออกใบกำกับภาษี ${res.taxInvoiceNumber} คู่กับใบเสร็จแล้ว${"warning" in res && res.warning ? ` — ⚠️ ${res.warning}` : ""}`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "เกิดข้อผิดพลาด");
    } finally {
      setIssuingTiId(null);
    }
  };

  // SALE-19: ใบเสร็จที่ออกจากใบวางบิล — ยกเลิกเพื่อแก้ใบวางบิลแล้วออกใบเสร็จใหม่ (การรับเงินยังอยู่)
  const handleVoidBillingReceipt = async (billingId: string, receiptNumber: string, billingNo: string) => {
    const reason = await appPrompt(
      `ยกเลิกใบเสร็จรับเงิน ${receiptNumber} (ของใบวางบิล ${billingNo})\n` +
        `เลขที่นี้จะถูกเก็บเป็น "ยกเลิก" ไม่นำกลับมาใช้ · การรับเงินยังอยู่ — แก้ใบวางบิลแล้วออกใบเสร็จใหม่ได้\n\nเหตุผลการยกเลิก (จำเป็น):`,
      "",
    );
    if (reason === null) return;
    if (reason.trim().length < 3) {
      setError("กรุณาระบุเหตุผลการยกเลิก (อย่างน้อย 3 ตัวอักษร)");
      return;
    }
    setError(null);
    setNotice(null);
    try {
      await voidBillingReceiptMut.mutateAsync({ billingId, reason: reason.trim() });
      utils.billing.list.invalidate();
      utils.billing.getById.invalidate({ billingId });
      setNotice(`ยกเลิกใบเสร็จ ${receiptNumber} แล้ว — ใบวางบิล ${billingNo} กลับไปอยู่ในรายการรอออกใบเสร็จ (แก้ไขได้)`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "เกิดข้อผิดพลาด");
    }
  };

  const handleVoid = async (billingId: string, receiptNumber: string, hasVat: boolean) => {
    // SALE-01b: ใบที่มี VAT (ใบเสร็จ/ใบกำกับ หรือมีใบกำกับคู่) ต้องระบุเหตุผล — ใบกำกับคู่ถูกยกเลิกพร้อมกัน
    const reason = await appPrompt(
      hasVat
        ? `ยกเลิกใบเสร็จรับเงิน ${receiptNumber}\nถ้ามีใบกำกับภาษีคู่ จะถูกยกเลิกพร้อมกัน · เลขที่จะไม่ถูกนำกลับมาใช้\n\nเหตุผลการยกเลิก (จำเป็น):`
        : `ยกเลิกใบเสร็จรับเงิน ${receiptNumber}? (เลขที่นี้จะไม่ถูกนำกลับมาใช้)\n\nเหตุผลการยกเลิก:`,
      "",
    );
    if (reason === null) return;
    if (hasVat && reason.trim().length < 3) {
      setError("กรุณาระบุเหตุผลการยกเลิก (อย่างน้อย 3 ตัวอักษร)");
      return;
    }
    setError(null);
    try {
      await voidMut.mutateAsync({ billingId, reason: reason.trim() || undefined });
      utils.billing.list.invalidate();
      utils.taxInvoice.list.invalidate();
    } catch (e) {
      setError(e instanceof Error ? e.message : "เกิดข้อผิดพลาด");
    }
  };

  type ReceiptRow = (typeof issued)[number];

  const receiptStatus = (b: ReceiptRow): { label: string; tone: StatusTone } => {
    if (b.status === "void") return { label: "ยกเลิก", tone: "muted" };
    // SALE-14: โหมดแยกที่ยังไม่มีใบกำกับคู่ที่ออกเลขแล้ว
    if (b.docKind === "receipt" && b.taxDocMode === "separate" && b.vatAmount > 0 && tiList.isSuccess && !issuedTiBySource.has(b.billingId)) {
      return { label: "รอออกใบกำกับคู่", tone: "warn" };
    }
    return { label: "ออกแล้ว", tone: "success" };
  };

  // เมนูสถานะ — กติกาเดิมของแต่ละแบบ (SALE-02/13/14/17b/19) ย้ายจากปุ่มท้ายแถวมาไว้ที่นี่
  const receiptActions = (b: ReceiptRow): MenuAction[] => {
    const items: MenuAction[] = [];
    const isVoid = b.status === "void";
    if (
      b.docKind === "receipt" &&
      !isVoid &&
      b.taxDocMode === "separate" &&
      b.vatAmount > 0 &&
      tiList.isSuccess &&
      !issuedTiBySource.has(b.billingId)
    ) {
      items.push({
        key: "ti",
        icon: "🧮",
        label: "ออกใบกำกับภาษีคู่",
        hint: "ลงวันที่เดียวกับใบเสร็จ",
        onSelect: () => handleIssueTi(b.billingId),
      });
    }
    // RC-RESET (Pim 22/12/2569): เป็นเอกสารภาษีแล้ว (โหมดรวม / มีใบกำกับคู่ออกเลขแล้ว) → รีเซ็ตเพื่อแก้ไข ใช้เลขเดิม
    const taxLocked = b.taxDocMode === "combined" || issuedTiBySource.has(b.billingId);
    if (b.docKind === "receipt" && !isVoid && !taxLocked) {
      items.push({ key: "edit", icon: "✏️", label: "แก้ไข", href: `/receipts/${b.billingId}/edit` });
    }
    if (b.docKind === "receipt" && !isVoid && taxLocked) {
      items.push({
        key: "edit",
        icon: "🔄",
        label: "รีเซ็ตเพื่อแก้ไข",
        hint: "แก้แล้วออกใหม่ ใช้เลขเดิม",
        // RESET-POPUP: กรอกเหตุผลใน popup ก่อน แล้วไปหน้าแก้ไข
        onSelect: () => {
          const no = b.receiptNumber || b.docNumber;
          resetToEdit.open({
            docLabel: `${b.taxDocMode === "combined" ? "ใบเสร็จรับเงิน/ใบกำกับภาษี" : "ใบเสร็จรับเงิน"} ${no}`,
            summary: receiptResetSummaryText(no, issuedTiBySource.get(b.billingId) || null),
            editHref: `/receipts/${b.billingId}/edit`,
          });
        },
      });
    }
    // PAID-RESET (Pim 23/12/2569): แก้ไขข้อมูลการเก็บเงิน (วิธีรับเงิน) ได้โดยไม่ออกใบใหม่
    if (b.docKind === "receipt" && !isVoid) {
      items.push({
        key: "pay",
        icon: "💰",
        label: "แก้ไขข้อมูลการเก็บเงิน",
        hint: "วิธีรับเงิน",
        onSelect: () =>
          setPayTarget({
            billingId: b.billingId,
            receiptNumber: b.receiptNumber || b.docNumber,
            grandTotal: b.grandTotal,
            paidDate: b.paidDate,
            paymentMethod: b.paymentMethod,
          }),
      });
    }
    if (b.docKind === "receipt" && !isVoid && b.taxDocMode === "combined") {
      items.push({
        key: "cn",
        icon: "↩️",
        label: "ออกใบลดหนี้/เพิ่มหนี้",
        href: `/credit-notes/new?kind=credit&sourceType=receipt&sourceId=${encodeURIComponent(b.billingId)}`,
      });
    }
    if (b.docKind !== "receipt" && !isVoid) {
      items.push({
        key: "edit",
        icon: "✏️",
        label: "แก้ไข",
        disabledReason: `ยกเลิกใบเสร็จก่อน แล้วแก้ที่ใบวางบิล ${b.docNumber}`,
      });
    }
    if (b.docKind === "receipt" && isVoid && b.grandTotal > 0) {
      items.push({
        key: "replace",
        icon: "🔁",
        label: "ออกใบใหม่แทน",
        hint: b.voidReason ? `ยกเลิกเพราะ: ${b.voidReason}` : "อ้างเลขเดิม",
        href: `/receipts/new?replaces=${encodeURIComponent(b.billingId)}`,
      });
    }
    if (!isVoid) {
      items.push({ key: "d", divider: true });
      if (b.docKind !== "receipt") {
        items.push({
          key: "void",
          icon: "⛔",
          label: "ยกเลิกใบเสร็จ",
          danger: true,
          hint: "เพื่อแก้ใบวางบิลแล้วออกใหม่ · การรับเงินยังอยู่",
          onSelect: () => handleVoidBillingReceipt(b.billingId, b.receiptNumber, b.docNumber),
        });
      } else {
        items.push({
          key: "void",
          icon: "⛔",
          label: "ยกเลิกใบเสร็จ",
          danger: true,
          onSelect: () => handleVoid(b.billingId, b.receiptNumber, vatRegistered && b.isVat && b.vatAmount > 0),
        });
      }
    }
    return items;
  };

  const receiptMore = (b: ReceiptRow): MenuAction[] => {
    const items: MenuAction[] = [
      { key: "print", icon: "🖨", label: "พิมพ์ / ดาวน์โหลด PDF", href: `/documents/receipt/${b.billingId}`, external: true },
    ];
    if (b.receiptPdfUrl) items.push({ key: "drive", icon: "📁", label: "เปิดไฟล์ใน Google Drive", href: b.receiptPdfUrl, external: true });
    if (b.docKind !== "receipt") items.push({ key: "bil", icon: "🧾", label: `ดูใบวางบิล ${b.docNumber}`, href: `/billings/${b.billingId}` });
    return items;
  };

  return (
    <div className="app-page">
      <div className="app-page-header">
        <div>
          <h1 className="app-page-title">🧾 ใบเสร็จรับเงิน</h1>
          <p className="app-page-subtitle">
            รับเงินแล้วสร้างใบเสร็จได้เลย หรือออกจากใบวางบิลที่รับเงินครบแล้ว
          </p>
        </div>
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          {/* BULK-IMPORT: สร้างหลายใบจากไฟล์ template */}
          <Link href="/sales-import?type=receipt" className="app-btn app-btn-secondary">
            📥 นำเข้าจากไฟล์
          </Link>
          <Link href="/receipts/new" className="app-btn app-btn-primary">
            + สร้างใบเสร็จรับเงิน
          </Link>
        </div>
      </div>

      {error && <div className="app-error-msg">{error}</div>}
      {notice && (
        <div className="app-card" style={{ marginBottom: "1rem", background: "#f0fdf4", color: "#166534", fontSize: "0.875rem" }}>
          {notice}
        </div>
      )}

      {/* วิธีออกใบเสร็จ */}
      <div
        className="app-card"
        style={{ marginBottom: "1rem", background: "#f8fafc", fontSize: "0.875rem", color: "#334155" }}
      >
        <strong>ออกได้ 2 แบบ:</strong> ① กด &ldquo;+ สร้างใบเสร็จรับเงิน&rdquo;
        กรอกลูกค้า + รายการ แล้วออกได้ทันที · ② ถ้ามีใบวางบิลอยู่แล้ว
        เมื่อบันทึกรับเงินครบ ใบนั้นจะมาอยู่ในรายการ &ldquo;รอออกใบเสร็จ&rdquo;
        ด้านล่าง
        {waiting > 0 && (
          <>
            {" "}
            · ตอนนี้มีใบวางบิลรอรับเงิน {waiting} ใบ —{" "}
            <Link href="/billings" style={{ color: "#2563eb" }}>
              ไปบันทึกรับเงิน
            </Link>
          </>
        )}
      </div>

      {/* พร้อมออกใบเสร็จ */}
      <div className="app-card" style={{ marginBottom: "1rem", padding: 0, overflowX: "auto" }}>
        <div className="app-card-header" style={{ padding: "1rem 1rem 0" }}>
          <h2 className="app-card-title">ใบวางบิลที่รับเงินครบแล้ว — รอออกใบเสร็จ ({ready.length})</h2>
        </div>
        <table className="app-table" style={{ width: "100%" }}>
          <thead>
            <tr>
              <th>ใบวางบิล</th>
              <th>ลูกค้า</th>
              <th>วันที่รับเงิน</th>
              <th className="num" style={{ textAlign: "right" }}>ยอดรวม</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {list.isLoading && (
              <tr>
                <td colSpan={5} style={{ textAlign: "center", padding: "1.5rem", color: "#64748b" }}>
                  กำลังโหลด…
                </td>
              </tr>
            )}
            {!list.isLoading && ready.length === 0 && (
              <tr>
                <td colSpan={5} style={{ textAlign: "center", padding: "1.5rem", color: "#64748b" }}>
                  ไม่มีใบวางบิลที่รอออกใบเสร็จ
                </td>
              </tr>
            )}
            {ready.map((b) => (
              <tr key={b.billingId} data-row-href={`/billings/${b.billingId}`}>
                <td>
                  <Link href={`/billings/${b.billingId}`} style={{ color: "#2563eb", fontFamily: "ui-monospace" }}>
                    {b.docNumber}
                  </Link>
                </td>
                <td>{b.customerNameSnapshot || "—"}</td>
                <td>{b.paidDate ? formatDate(b.paidDate) : "—"}</td>
                <td className="num" style={{ textAlign: "right" }}>{formatTHB(b.grandTotal)}</td>
                <td style={{ textAlign: "right" }}>
                  <button
                    type="button"
                    className="app-btn app-btn-primary app-btn-sm"
                    disabled={issueMut.isPending}
                    onClick={() => handleIssue(b.billingId)}
                  >
                    {issuingId === b.billingId ? "กำลังออก…" : "ออกใบเสร็จรับเงิน"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* ออกแล้ว */}
      <div className="app-card" style={{ padding: 0 }}>
        <div className="app-card-header" style={{ padding: "1rem 1rem 0", display: "flex", gap: "0.75rem", alignItems: "center", flexWrap: "wrap" }}>
          <h2 className="app-card-title">ใบเสร็จที่ออกแล้ว ({issued.length})</h2>
          <div style={{ marginLeft: "auto", display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            <ListSearch value={q} onChange={setQ} placeholder="ค้นหาเลขใบเสร็จ ลูกค้า เลขใบวางบิล" />
          </div>
        </div>
        <div style={{ padding: selected.size > 0 ? "0.75rem 1rem 0" : 0 }}>
          <BulkDownloadBar
            kind="receipt"
            label="ใบเสร็จรับเงิน"
            items={issued
              .filter((b) => selected.has(b.billingId))
              .map((b) => ({ id: b.billingId, name: b.receiptNumber || b.billingId }))}
            onClear={() => setSelected(new Set())}
          />
        </div>
        <div style={{ overflowX: "auto", marginTop: "0.75rem" }}>
          <table className="app-table" style={{ width: "100%" }}>
            <thead>
              <tr>
                <th style={{ width: "32px" }} className="text-center">
                  <input
                    type="checkbox"
                    aria-label="เลือกใบเสร็จที่ยังใช้อยู่ทั้งหมด"
                    title="เลือก/ยกเลิกใบที่ยังใช้อยู่ทั้งหมด (ไม่รวมใบที่ยกเลิก)"
                    checked={activeShown.length > 0 && activeShown.every((b) => selected.has(b.billingId))}
                    ref={(el) => {
                      if (el) el.indeterminate = selected.size > 0 && !activeShown.every((b) => selected.has(b.billingId));
                    }}
                    onChange={(e) =>
                      setSelected(e.target.checked ? new Set(activeShown.map((b) => b.billingId)) : new Set())
                    }
                  />
                </th>
                <th>วันที่</th>
                <th>เลขที่ใบเสร็จ</th>
                <th>ลูกค้า</th>
                <th className="text-right">ยอดรวม</th>
                <th>สถานะ</th>
                <th style={{ width: "48px" }} aria-label="เมนู"></th>
              </tr>
            </thead>
            <tbody>
              {!list.isLoading && shown.length === 0 && (
                <tr>
                  <td colSpan={7} style={{ textAlign: "center", padding: "1.5rem", color: "#64748b" }}>
                    {q ? `ไม่พบใบเสร็จที่ตรงกับ “${q}”` : "ยังไม่มีใบเสร็จรับเงิน"}
                  </td>
                </tr>
              )}
              {paged.pageRows.map((b) => {
                const st = receiptStatus(b);
                return (
                  <tr
                    key={b.billingId}
                    data-row-href={`/documents/receipt/${b.billingId}`}
                    data-row-target="_blank"
                    className={b.status === "void" ? "doc-row-void" : undefined}
                    style={selected.has(b.billingId) ? { background: "#eff6ff" } : undefined}
                  >
                    <td className="text-center">
                      <input
                        type="checkbox"
                        aria-label={`เลือกใบเสร็จ ${b.receiptNumber}`}
                        checked={selected.has(b.billingId)}
                        onChange={(e) =>
                          setSelected((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(b.billingId);
                            else next.delete(b.billingId);
                            return next;
                          })
                        }
                      />
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>{b.receiptDate ? formatDate(b.receiptDate) : "—"}</td>
                    <td>
                      <a href={`/documents/receipt/${b.billingId}`} target="_blank" rel="noopener noreferrer" className="doc-no">
                        {b.receiptNumber}
                      </a>
                      <span className="doc-sub">
                        {b.docKind === "receipt" ? "ออกโดยตรง" : `จากใบวางบิล ${b.docNumber}`}
                        {b.taxDocMode === "combined" && b.status !== "void" ? " · ใบเสร็จ/ใบกำกับภาษี" : ""}
                      </span>
                    </td>
                    <td>{b.customerNameSnapshot || "—"}</td>
                    <td className="text-right">
                      <span className="doc-amount">{formatTHB(b.grandTotal)}</span>
                    </td>
                    <td>
                      <StatusMenu
                        label={st.label}
                        tone={st.tone}
                        busy={busyId === b.billingId}
                        ariaLabel={`สถานะใบเสร็จ ${b.receiptNumber}: ${st.label} — จัดการ`}
                        items={receiptActions(b)}
                      />
                      {b.status === "void" && b.voidReason && (
                        <span
                          className="doc-sub"
                          title={b.voidReason}
                          style={{ maxWidth: 180, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                        >
                          {b.voidReason}
                        </span>
                      )}
                    </td>
                    <td className="text-right">
                      <RowMoreMenu ariaLabel={`เมนูเพิ่มเติม ${b.receiptNumber}`} items={receiptMore(b)} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div style={{ padding: "0 1rem 1rem" }}>
          <Pager {...paged} />
        </div>
      </div>
      {resetToEdit.dialog}
      {payTarget && (
        <ReceiptPaymentDialog
          target={payTarget}
          onClose={() => setPayTarget(null)}
          onSaved={() => {
            setPayTarget(null);
            list.refetch();
          }}
        />
      )}
    </div>
  );
}
