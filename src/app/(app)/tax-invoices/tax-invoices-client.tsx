"use client";


import { appConfirm } from "@/components/ui/app-dialog";
import { BulkDownloadBar } from "@/components/documents/bulk-download-bar";
import { useEffect, useMemo, useState } from "react";
import { useResetToEdit } from "@/components/documents/reset-to-edit";
import { taxInvoiceResetSummaryText } from "@/lib/doc-reset-text";
import { tiPaymentMismatch, voidPaidNote } from "@/lib/ti-payment-check";
import Link from "next/link";
import { trpc } from "@/lib/trpc/client";
import DateInput from "@/components/shared/date-input";
import { formatDate } from "@/lib/utils/date";
import {
  ListSearch,
  Pager,
  ReasonDialog,
  RowMoreMenu,
  StatusMenu,
  formatTHB,
  matchesSearch,
  usePaged,
  type MenuAction,
  type StatusTone,
} from "@/components/documents/doc-list-kit";
import { RecordTaxInvoicePaymentModal } from "./[id]/payment-modal";

type Status = "draft" | "issued" | "void";

const STATUS_LABEL: Record<Status, string> = {
  draft: "ร่าง",
  issued: "ออกแล้ว",
  void: "ยกเลิก",
};

const STATUS_COLOR: Record<Status, { bg: string; fg: string }> = {
  draft: { bg: "#f1f5f9", fg: "#475569" },
  issued: { bg: "#dcfce7", fg: "#166534" },
  void: { bg: "#1e293b", fg: "#e2e8f0" },
};

export function TaxInvoiceStatusBadge({ status }: { status: Status }) {
  const c = STATUS_COLOR[status];
  return (
    <span
      style={{
        display: "inline-block",
        padding: "0.125rem 0.5rem",
        borderRadius: "0.375rem",
        fontSize: "0.75rem",
        fontWeight: 600,
        background: c.bg,
        color: c.fg,
      }}
    >
      {STATUS_LABEL[status]}
    </span>
  );
}

type Row = {
  taxInvoiceId: string;
  docNumber: string;
  docDate: string;
  status: Status;
  customerNameSnapshot: string;
  customerTaxIdSnapshot: string;
  customerBranchSnapshot: string;
  projectName: string;
  subtotal: number;
  vatAmount: number;
  grandTotal: number;
  /** TI-WHT: % หัก ณ ที่จ่ายบนเอกสาร */
  whtPercent?: number;
  isPaid: boolean;
  /** UX-02: เหตุผลที่รีเซ็ตไม่ได้ (จาก server — กติกาเดียวกับตอนกด) */
  resetBlockReason?: string | null;
  paidAmount: number;
  paidDate: string;
  paymentMethod: "" | "cash" | "transfer" | "cheque";
  paymentWHTPercent: number;
  paymentWHTAmount: number;
  paymentAdjustmentAmount: number;
  paymentAdjustmentNote: string;
  paymentEvidenceUrl: string;
  whtCertUrl: string;
  pdfUrl: string;
  voidReason: string;
};

/** TI-RESET: ร่างที่เคยออกเลขแล้ว (รีเซ็ตมาแก้ไข) — เลขยังเป็นของใบนี้ */
const isResetDraft = (r: Pick<Row, "status" | "docNumber">) => r.status === "draft" && !!r.docNumber;

/** สถานะที่ผู้ใช้เห็น (ละเอียดกว่าสถานะในชีต) */
function displayStatus(r: Row): { label: string; tone: StatusTone } {
  if (r.status === "void") return { label: "ยกเลิก", tone: "muted" };
  if (r.status === "draft") return isResetDraft(r) ? { label: "กำลังแก้ไข", tone: "edit" } : { label: "ร่าง", tone: "neutral" };
  if (r.isPaid && tiPaymentMismatch(r)) return { label: "รับเงินแล้ว · ยอดไม่ตรง", tone: "warn" }; // PAID-RESET
  return r.isPaid ? { label: "รับเงินแล้ว", tone: "success" } : { label: "รอรับเงิน", tone: "info" };
}

type Dialog =
  | { kind: "void"; row: Row }
  | { kind: "pay"; row: Row }
  | null;

export function TaxInvoicesClient() {
  const utils = trpc.useUtils();
  const [statusFilter, setStatusFilter] = useState<Status | "all">("all");
  const [customerFilter, setCustomerFilter] = useState<string>("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<Dialog>(null);
  const resetToEdit = useResetToEdit();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const issueMut = trpc.taxInvoice.issue.useMutation();
  const voidMut = trpc.taxInvoice.void.useMutation();
  const deleteMut = trpc.taxInvoice.delete.useMutation();

  const queryInput = statusFilter === "all" ? {} : { status: statusFilter };
  const listQuery = trpc.taxInvoice.list.useQuery({
    ...queryInput,
    customerId: customerFilter === "all" ? undefined : customerFilter,
    from: from || undefined,
    to: to || undefined,
  });
  const [shouldLoadCustomers, setShouldLoadCustomers] = useState(false);
  const customersQuery = trpc.customer.list.useQuery(undefined, {
    enabled: shouldLoadCustomers,
  });
  const customers = customersQuery.data || [];
  const allRows = useMemo(() => (listQuery.data || []) as Row[], [listQuery.data]);
  const rows = useMemo(
    () =>
      allRows.filter((r) =>
        matchesSearch(q, r.docNumber, r.customerNameSnapshot, r.customerTaxIdSnapshot, r.projectName, formatTHB(r.grandTotal)),
      ),
    [allRows, q],
  );
  const paged = usePaged(rows, `${statusFilter}|${customerFilter}|${from}|${to}|${q}`);

  useEffect(() => {
    if (!listQuery.isLoading && !shouldLoadCustomers) {
      const t = setTimeout(() => setShouldLoadCustomers(true), 100);
      return () => clearTimeout(t);
    }
  }, [listQuery.isLoading, shouldLoadCustomers]);

  const refresh = (id?: string) => {
    utils.taxInvoice.list.invalidate();
    if (id) utils.taxInvoice.getById.invalidate({ taxInvoiceId: id });
  };

  const run = async (id: string, fn: () => Promise<string | void>) => {
    setError(null);
    setNotice(null);
    setBusyId(id);
    try {
      const msg = await fn();
      if (msg) setNotice(msg);
      refresh(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "เกิดข้อผิดพลาด");
    } finally {
      setBusyId(null);
    }
  };

  const handleIssue = async (r: Row) => {
    const again = isResetDraft(r);
    const ok = await appConfirm(
      again
        ? `ออกใบกำกับภาษี ${r.docNumber} อีกครั้ง (ใช้เลขเดิม)?\nเอกสารจะถูก lock และกลับไปนับในรายงานภาษีขาย`
        : "ออกเลขใบกำกับภาษี? เลขจะเรียงต่อเนื่อง และเอกสารจะถูก lock (แก้ได้ภายหลังด้วยการรีเซ็ต)",
    );
    if (!ok) return;
    run(r.taxInvoiceId, async () => {
      const res = await issueMut.mutateAsync({ taxInvoiceId: r.taxInvoiceId });
      return `ออกใบกำกับภาษี ${res.docNumber} แล้ว${res.warning ? ` — ⚠️ ${res.warning}` : ""}`;
    });
  };

  const handleDelete = async (r: Row) => {
    if (!await appConfirm("ลบร่างใบกำกับภาษีนี้?")) return;
    run(r.taxInvoiceId, async () => {
      await deleteMut.mutateAsync({ taxInvoiceId: r.taxInvoiceId });
      return "ลบร่างแล้ว";
    });
  };

  const submitVoid = async (r: Row, reason: string) => {
    setDialogError(null);
    try {
      await voidMut.mutateAsync({ taxInvoiceId: r.taxInvoiceId, reason });
      setDialog(null);
      setNotice(`ยกเลิกใบกำกับภาษี ${r.docNumber} แล้ว`);
      refresh(r.taxInvoiceId);
    } catch (e) {
      setDialogError(e instanceof Error ? e.message : "เกิดข้อผิดพลาด");
    }
  };

  const openDialog = (d: Dialog) => {
    setDialogError(null);
    setDialog(d);
  };

  const statusActions = (r: Row): MenuAction[] => {
    const canIssue = !!r.customerTaxIdSnapshot && !!r.customerBranchSnapshot;
    const issueBlocked = canIssue ? undefined : "ลูกค้าขาดเลขผู้เสียภาษี/ข้อมูลสาขา";
    if (r.status === "void") return [];
    if (r.status === "draft") {
      const again = isResetDraft(r);
      return [
        {
          key: "issue",
          icon: "✅",
          label: again ? `ออกใบอีกครั้ง (${r.docNumber})` : "ออกเลขใบกำกับภาษี",
          hint: again ? "ใช้เลขเดิม · กลับไปนับในรายงานภาษีขาย" : undefined,
          disabledReason: issueBlocked,
          onSelect: () => handleIssue(r),
        },
        { key: "edit", icon: "✏️", label: again ? "แก้ไขต่อ" : "แก้ไข", hint: "บันทึกแล้วออกเลขทันที", href: `/tax-invoices/${r.taxInvoiceId}/edit` },
        { key: "d", divider: true },
        again
          ? {
              key: "void",
              icon: "⛔",
              label: "ยกเลิกใบนี้",
              danger: true,
              hint: "เลขเดิมเก็บไว้เป็น \"ยกเลิก\"",
              onSelect: () => openDialog({ kind: "void", row: r }),
            }
          : { key: "delete", icon: "🗑️", label: "ลบร่าง", danger: true, onSelect: () => handleDelete(r) },
      ];
    }
    // issued
    return [
      {
        key: "pay",
        icon: "💰",
        label: r.isPaid ? "แก้ไขข้อมูลการเก็บเงิน" : "เก็บเงิน",
        hint: r.isPaid
          ? tiPaymentMismatch(r)
            ? `⚠️ ยอดรับ ${formatTHB(r.paidAmount)} ไม่ตรงกับยอดเอกสาร — กดเพื่อแก้`
            : `รับแล้ว ${formatTHB(r.paidAmount)}${r.paidDate ? ` · ${formatDate(r.paidDate)}` : ""}`
          : "บันทึกรับเงิน / หัก ณ ที่จ่าย",
        onSelect: () => openDialog({ kind: "pay", row: r }),
      },
      {
        key: "reset",
        icon: "🔄",
        label: "รีเซ็ตเพื่อแก้ไข",
        hint: "แก้แล้วบันทึก = ออกใหม่ด้วยเลขเดิม",
        disabledReason: r.resetBlockReason || undefined, // PAID-RESET: รับเงินแล้วก็รีเซ็ตได้ (ข้อมูลรับเงินเก็บไว้)
        // RESET-POPUP: กรอกเหตุผลใน popup ก่อน แล้วไปหน้าแก้ไข
        onSelect: () =>
          resetToEdit.open({
            docLabel: `ใบกำกับภาษี ${r.docNumber}`,
            summary: taxInvoiceResetSummaryText(r.docNumber, r.isPaid),
            editHref: `/tax-invoices/${r.taxInvoiceId}/edit`,
          }),
      },
      { key: "d", divider: true },
      { key: "void", icon: "⛔", label: "ยกเลิกใบกำกับภาษี", danger: true, onSelect: () => openDialog({ kind: "void", row: r }) },
    ];
  };

  const moreActions = (r: Row): MenuAction[] => {
    const items: MenuAction[] = [
      { key: "view", icon: "👁", label: "ดูรายละเอียด", href: `/tax-invoices/${r.taxInvoiceId}` },
      {
        key: "print",
        icon: "🖨",
        label: r.status === "draft" ? "ดูตัวอย่างเอกสาร" : "พิมพ์ / ดาวน์โหลด PDF",
        href: `/documents/tax-invoice/${r.taxInvoiceId}`,
        external: true,
      },
    ];
    if (r.pdfUrl && r.status !== "draft") {
      items.push({ key: "drive", icon: "📁", label: "เปิดไฟล์ใน Google Drive", href: r.pdfUrl, external: true });
    }
    if (r.status === "issued") {
      items.push(
        { key: "d", divider: true },
        {
          key: "cn",
          icon: "↩️",
          label: "ออกใบลดหนี้",
          href: `/credit-notes/new?kind=credit&sourceType=tax_invoice&sourceId=${r.taxInvoiceId}`,
        },
        {
          key: "dn",
          icon: "↪️",
          label: "ออกใบเพิ่มหนี้",
          href: `/credit-notes/new?kind=debit&sourceType=tax_invoice&sourceId=${r.taxInvoiceId}`,
        },
      );
    }
    return items;
  };

  // BULK-01: เลือกได้เฉพาะใบที่ออกแล้ว (ตามตัวกรอง/คำค้นปัจจุบัน)
  const issuedRows = rows.filter((r) => r.status === "issued");
  const allChecked = issuedRows.length > 0 && issuedRows.every((r) => selected.has(r.taxInvoiceId));
  const someChecked = selected.size > 0 && !allChecked;
  const toggleSelect = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleSelectAll = () => {
    if (allChecked) setSelected(new Set());
    else setSelected(new Set(issuedRows.map((r) => r.taxInvoiceId)));
  };

  const totalActive = issuedRows.reduce((s, r) => s + r.grandTotal, 0);
  const editing = allRows.filter(isResetDraft);

  return (
    <div className="app-page">
      <div className="app-page-header">
        <div>
          <h1 className="app-page-title">🧮 ใบกำกับภาษี</h1>
          <p className="app-page-subtitle">
            กดที่สถานะในแถวเพื่อเก็บเงิน รีเซ็ตเพื่อแก้ไข หรือยกเลิก — เลขเรียงต่อเนื่องตามประมวลรัษฎากร
          </p>
        </div>
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          {/* BULK-IMPORT: สร้างหลายใบจากไฟล์ template */}
          <Link href="/sales-import?type=tax_invoice" className="app-btn app-btn-secondary">
            📥 นำเข้าจากไฟล์
          </Link>
          <Link href="/tax-invoices/new" className="app-btn app-btn-primary">
            + สร้างใบกำกับภาษี
          </Link>
        </div>
      </div>

      {error && <div className="app-error-msg">{error}</div>}
      {notice && (
        <div
          className="app-card"
          style={{ marginBottom: "1rem", background: "#f0fdf4", color: "#166534", fontSize: "0.875rem", padding: "0.75rem 1rem" }}
        >
          {notice}
        </div>
      )}
      {editing.length > 0 && (
        <div
          className="app-card"
          style={{
            marginBottom: "1rem",
            background: "#faf5ff",
            borderColor: "#e9d5ff",
            color: "#581c87",
            fontSize: "0.875rem",
            padding: "0.75rem 1rem",
          }}
        >
          มีใบที่รีเซ็ตเป็นร่างค้างไว้ {editing.length} ใบ ({editing.map((r) => r.docNumber).join(", ")}) — ระหว่างนี้ยังไม่ถูกนับในรายงานภาษีขาย
          แก้เสร็จแล้วกด <strong>สถานะ → ออกใบอีกครั้ง</strong> (ใช้เลขเดิม)
        </div>
      )}

      <div className="doc-list-toolbar">
        <ListSearch value={q} onChange={setQ} placeholder="ค้นหาเลขที่ ลูกค้า เลขผู้เสียภาษี โครงการ" />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as Status | "all")}
          className="app-select"
          style={{ minWidth: "140px" }}
          aria-label="กรองสถานะ"
        >
          <option value="all">สถานะ: ทั้งหมด</option>
          <option value="draft">ร่าง / กำลังแก้ไข</option>
          <option value="issued">ออกแล้ว</option>
          <option value="void">ยกเลิก</option>
        </select>
        <select
          value={customerFilter}
          onChange={(e) => setCustomerFilter(e.target.value)}
          onMouseDown={() => setShouldLoadCustomers(true)}
          onFocus={() => setShouldLoadCustomers(true)}
          className="app-select"
          style={{ minWidth: "200px" }}
          aria-label="กรองลูกค้า"
        >
          <option value="all">ลูกค้า: ทั้งหมด</option>
          {customersQuery.isLoading && shouldLoadCustomers && <option disabled>กำลังโหลด...</option>}
          {customers.map((c) => (
            <option key={c.customerId} value={c.customerId}>
              {c.customerName}
            </option>
          ))}
        </select>
        <DateInput value={from} onChange={(v) => setFrom(v)} className="app-input" style={{ maxWidth: "170px" }} />
        <span style={{ color: "#94a3b8" }}>–</span>
        <DateInput value={to} onChange={(v) => setTo(v)} className="app-input" style={{ maxWidth: "170px" }} />
        {rows.length > 0 && (
          <span className="doc-list-summary">
            {rows.length.toLocaleString("th-TH")} ใบ · ออกแล้วรวม <strong>{formatTHB(totalActive)}</strong> บาท
          </span>
        )}
      </div>

      {/* BULK-01: ดาวน์โหลดหลายใบ — ZIP หรือรวม PDF เดียว (สร้างในหน้าเดียว ไม่เปิด popup) */}
      <BulkDownloadBar
        kind="tax-invoice"
        label="ใบกำกับภาษี"
        items={allRows
          .filter((r) => selected.has(r.taxInvoiceId))
          .map((r) => ({ id: r.taxInvoiceId, name: r.docNumber || r.taxInvoiceId }))}
        onClear={() => setSelected(new Set())}
      />

      {listQuery.isLoading ? (
        <LoadingSkeleton />
      ) : allRows.length === 0 ? (
        <div className="app-card">
          <div className="app-empty">
            <div className="app-empty-icon">🧮</div>
            <p className="app-empty-title">ยังไม่มีใบกำกับภาษี</p>
            <p className="app-empty-desc">สร้างใบใหม่ — หรือออกจากใบเสนอราคา/ใบวางบิลที่มีอยู่</p>
            <Link href="/tax-invoices/new" className="app-btn app-btn-primary">
              + สร้างใบแรก
            </Link>
          </div>
        </div>
      ) : rows.length === 0 ? (
        <div className="app-card">
          <div className="app-empty">
            <p className="app-empty-title">ไม่พบใบที่ตรงกับ “{q}”</p>
            <button type="button" className="app-btn app-btn-secondary" onClick={() => setQ("")}>
              ล้างคำค้นหา
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="app-table-wrap">
            <table className="app-table">
              <thead>
                <tr>
                  <th style={{ width: "32px" }} className="text-center">
                    <input
                      type="checkbox"
                      checked={allChecked}
                      ref={(el) => {
                        if (el) el.indeterminate = someChecked;
                      }}
                      onChange={toggleSelectAll}
                      aria-label="เลือกใบที่ออกแล้วทั้งหมด"
                      title="เลือก/ยกเลิกเฉพาะที่ออกแล้ว"
                    />
                  </th>
                  <th>วันที่</th>
                  <th>เลขที่</th>
                  <th>ลูกค้า</th>
                  <th className="text-right">ยอดรวม</th>
                  <th>สถานะ</th>
                  <th style={{ width: "48px" }} aria-label="เมนู"></th>
                </tr>
              </thead>
              <tbody>
                {paged.pageRows.map((r) => {
                  const isIssued = r.status === "issued";
                  const st = displayStatus(r);
                  return (
                    <tr
                      key={r.taxInvoiceId}
                      data-row-href={`/tax-invoices/${r.taxInvoiceId}`}
                      className={r.status === "void" ? "doc-row-void" : undefined}
                      style={selected.has(r.taxInvoiceId) ? { background: "#eff6ff" } : undefined}
                    >
                      <td className="text-center">
                        <input
                          type="checkbox"
                          checked={selected.has(r.taxInvoiceId)}
                          disabled={!isIssued}
                          onChange={() => isIssued && toggleSelect(r.taxInvoiceId)}
                          aria-label={`เลือก ${r.docNumber || "ร่าง"}`}
                          title={isIssued ? "เลือกเพื่อดาวน์โหลด PDF" : "ดาวน์โหลดได้เฉพาะใบที่ออกแล้ว"}
                        />
                      </td>
                      <td style={{ whiteSpace: "nowrap" }}>{r.docDate ? formatDate(r.docDate) : "—"}</td>
                      <td>
                        <Link href={`/tax-invoices/${r.taxInvoiceId}`} className="doc-no">
                          {r.docNumber || (
                            <span style={{ color: "#94a3b8", fontWeight: 400, fontFamily: "inherit" }}>(ยังไม่ออกเลข)</span>
                          )}
                        </Link>
                        {r.projectName && <span className="doc-sub">{r.projectName}</span>}
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{r.customerNameSnapshot}</div>
                        {(r.customerTaxIdSnapshot || r.customerBranchSnapshot) && (
                          <span className="doc-sub">
                            <span className="doc-sub-mono">{r.customerTaxIdSnapshot}</span>
                            {r.customerTaxIdSnapshot && r.customerBranchSnapshot ? " · " : ""}
                            {r.customerBranchSnapshot}
                          </span>
                        )}
                      </td>
                      <td className="text-right">
                        <span className="doc-amount">{formatTHB(r.grandTotal)}</span>
                        <span className="doc-sub">VAT {formatTHB(r.vatAmount)}</span>
                      </td>
                      <td>
                        <StatusMenu
                          label={st.label}
                          tone={st.tone}
                          busy={busyId === r.taxInvoiceId}
                          ariaLabel={`สถานะ ${r.docNumber || "ร่าง"}: ${st.label} — เปลี่ยนสถานะ`}
                          items={statusActions(r)}
                        />
                        {r.status === "void" && r.voidReason && (
                          <span
                            className="doc-sub"
                            title={r.voidReason}
                            style={{ maxWidth: 180, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                          >
                            {r.voidReason}
                          </span>
                        )}
                      </td>
                      <td className="text-right">
                        <RowMoreMenu ariaLabel={`เมนูเพิ่มเติม ${r.docNumber || "ร่าง"}`} items={moreActions(r)} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pager {...paged} />
        </>
      )}

      {resetToEdit.dialog}
      {dialog?.kind === "void" && (
        <ReasonDialog
          title={`ยกเลิกใบกำกับภาษี ${dialog.row.docNumber}`}
          description={
            <>
              เลขที่ยกเลิกจะคงอยู่ในลำดับ ห้ามนำกลับมาใช้ (ตามประมวลรัษฎากร)
              {dialog.row.isPaid && (
                <>
                  <br />
                  {voidPaidNote(dialog.row.paidAmount)}
                </>
              )}
            </>
          }
          placeholder="เช่น ลูกค้ายกเลิกการสั่งซื้อ"
          confirmLabel="ยืนยันยกเลิก"
          danger
          busy={voidMut.isPending}
          error={dialogError}
          onConfirm={(reason) => submitVoid(dialog.row, reason)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "pay" && (
        <RecordTaxInvoicePaymentModal
          taxInvoiceId={dialog.row.taxInvoiceId}
          docNumber={dialog.row.docNumber}
          subtotal={dialog.row.subtotal}
          grandTotal={dialog.row.grandTotal}
          initial={
            dialog.row.isPaid
              ? {
                  paidDate: dialog.row.paidDate,
                  paymentMethod: dialog.row.paymentMethod,
                  paidAmount: dialog.row.paidAmount,
                  whtPercent: dialog.row.paymentWHTPercent,
                  whtAmount: dialog.row.paymentWHTAmount,
                  adjustmentAmount: dialog.row.paymentAdjustmentAmount,
                  adjustmentNote: dialog.row.paymentAdjustmentNote,
                  paymentEvidenceUrl: dialog.row.paymentEvidenceUrl,
                  whtCertUrl: dialog.row.whtCertUrl,
                }
              : undefined
          }
          docWhtPercent={dialog.row.whtPercent}
          onClose={() => setDialog(null)}
          onSuccess={() => {
            const row = dialog.row;
            setDialog(null);
            setNotice(`บันทึกรับเงินใบ ${row.docNumber} แล้ว`);
            refresh(row.taxInvoiceId);
          }}
        />
      )}
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <div className="app-card">
      <div style={{ display: "grid", gap: "0.75rem" }}>
        {[1, 2, 3].map((i) => (
          <div key={i} className="app-skeleton" style={{ height: "50px" }} />
        ))}
      </div>
    </div>
  );
}
