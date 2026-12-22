"use client";


import { appConfirm } from "@/components/ui/app-dialog";
import { BulkDownloadBar } from "@/components/documents/bulk-download-bar";
import { roundMoney } from "@/lib/money";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { trpc } from "@/lib/trpc/client";
import DateInput from "@/components/shared/date-input";
import { formatDate, todayBangkok } from "@/lib/utils/date";
import {
  ListSearch,
  Pager,
  ReasonDialog,
  RowMoreMenu,
  StatusMenu,
  matchesSearch,
  usePaged,
  formatTHB,
  type MenuAction,
  type StatusTone,
} from "@/components/documents/doc-list-kit";
import { RecordBillingPaymentModal } from "./[id]/billing-payment-modal";

type Status = "draft" | "sent" | "partial" | "paid" | "void";

const STATUS_LABEL: Record<Status, string> = {
  draft: "ร่าง",
  sent: "ส่งแล้ว",
  partial: "รับบางส่วน",
  paid: "ชำระครบ",
  void: "ยกเลิก",
};

const STATUS_COLOR: Record<Status, { bg: string; fg: string }> = {
  draft: { bg: "#f1f5f9", fg: "#475569" },
  sent: { bg: "#dbeafe", fg: "#1e40af" },
  partial: { bg: "#fef3c7", fg: "#78350f" },
  paid: { bg: "#dcfce7", fg: "#166534" },
  void: { bg: "#1e293b", fg: "#e2e8f0" },
};

export function BillingStatusBadge({ status }: { status: Status }) {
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

function isOverdue(dueDate: string, status: Status, balance: number): boolean {
  if (status === "void" || status === "paid") return false;
  if (balance <= 0) return false;
  if (!dueDate) return false;
  return dueDate < todayBangkok();
}

type BillingRow = {
  billingId: string;
  docNumber: string;
  docDate: string;
  dueDate: string;
  customerId: string;
  customerNameSnapshot: string;
  customerTaxIdSnapshot: string;
  projectName: string;
  status: Status;
  isVat: boolean;
  subtotal: number;
  grandTotal: number;
  paidAmount: number;
  balance: number;
  whtPercent: number;
  whtCertUrl: string;
  pdfUrl: string;
  receiptNumber: string;
  docKind: "billing" | "receipt";
  editBlockReason: string | null;
  linkedTaxInvoiceId: string;
  linkedTaxInvoiceNo: string;
  linkedTaxInvoiceStatus: "" | "draft" | "issued";
};

function billingDisplayStatus(b: BillingRow): { label: string; tone: StatusTone } {
  switch (b.status) {
    case "draft":
      return { label: "ร่าง", tone: "neutral" };
    case "sent":
      return isOverdue(b.dueDate, b.status, b.balance) ? { label: "เกินกำหนด", tone: "danger" } : { label: "รอรับเงิน", tone: "info" };
    case "partial":
      return isOverdue(b.dueDate, b.status, b.balance) ? { label: "รับบางส่วน · เกินกำหนด", tone: "danger" } : { label: "รับบางส่วน", tone: "warn" };
    case "paid":
      return { label: "ชำระครบ", tone: "success" };
    default:
      return { label: "ยกเลิก", tone: "muted" };
  }
}

export function BillingsClient({ entityType = "company" }: { entityType?: string }) {
  const isPersonal = entityType === "personal";
  const utils = trpc.useUtils();
  const orgQuery = trpc.org.get.useQuery();
  const sendMut = trpc.billing.send.useMutation();
  const voidMut = trpc.billing.void.useMutation();
  const [q, setQ] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ kind: "void" | "pay"; row: BillingRow } | null>(null);
  const [statusFilter, setStatusFilter] = useState<Status | "all">("all");
  const [customerFilter, setCustomerFilter] = useState<string>("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showQuickIncome, setShowQuickIncome] = useState(false);

  const queryInput = statusFilter === "all" ? {} : { status: statusFilter };
  const listQuery = trpc.billing.list.useQuery({
    ...queryInput,
    kind: "billing", // ใบเสร็จที่ออกโดยตรงอยู่ที่เมนู "ใบเสร็จรับเงิน"
    customerId: customerFilter === "all" ? undefined : customerFilter,
    from: from || undefined,
    to: to || undefined,
  });
  const [shouldLoadCustomers, setShouldLoadCustomers] = useState(false);
  const customersQuery = trpc.customer.list.useQuery(undefined, {
    enabled: shouldLoadCustomers,
  });
  const customers = customersQuery.data || [];
  const allRows = useMemo(() => (listQuery.data || []) as BillingRow[], [listQuery.data]);
  const rows = useMemo(
    () =>
      allRows.filter((b) =>
        matchesSearch(q, b.docNumber, b.customerNameSnapshot, b.customerTaxIdSnapshot, b.projectName, b.receiptNumber, formatTHB(b.grandTotal)),
      ),
    [allRows, q],
  );
  const paged = usePaged(rows, `${statusFilter}|${customerFilter}|${from}|${to}|${q}`);

  // เอกสารรับเงินตามตั้งค่าองค์กร — กติกาเดียวกับหน้ารายละเอียดใบวางบิล
  const vatRegistered = orgQuery.data?.vatRegistered ?? true;
  const combined = orgQuery.data?.receiptMode === "combined";
  const canTaxInvoiceOf = (b: BillingRow) => vatRegistered && b.isVat;
  const canReceiptOf = (b: BillingRow) => !canTaxInvoiceOf(b) || !combined;

  const refresh = (id?: string) => {
    utils.billing.list.invalidate();
    if (id) utils.billing.getById.invalidate({ billingId: id });
  };

  const handleSend = async (b: BillingRow) => {
    if (!await appConfirm(`ส่งใบวางบิล ${b.docNumber}?`)) return;
    setError(null);
    setNotice(null);
    setBusyId(b.billingId);
    try {
      await sendMut.mutateAsync({ billingId: b.billingId });
      setNotice(`ส่งใบวางบิล ${b.docNumber} แล้ว`);
      refresh(b.billingId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "เกิดข้อผิดพลาด");
    } finally {
      setBusyId(null);
    }
  };

  const submitVoid = async (b: BillingRow, reason: string) => {
    setDialogError(null);
    try {
      await voidMut.mutateAsync({ billingId: b.billingId, reason: reason || undefined });
      setDialog(null);
      setNotice(`ยกเลิกใบวางบิล ${b.docNumber} แล้ว`);
      refresh(b.billingId);
    } catch (e) {
      setDialogError(e instanceof Error ? e.message : "เกิดข้อผิดพลาด");
    }
  };

  const openDialog = (kind: "void" | "pay", row: BillingRow) => {
    setDialogError(null);
    setDialog({ kind, row });
  };

  const statusActions = (b: BillingRow): MenuAction[] => {
    if (b.status === "void") return [];
    const items: MenuAction[] = [];
    const canTi = canTaxInvoiceOf(b);
    if (b.status === "draft") {
      items.push({ key: "send", icon: "✉️", label: "ส่งให้ลูกค้า", hint: "เปลี่ยนเป็นรอรับเงิน", onSelect: () => handleSend(b) });
    }
    if ((b.status === "sent" || b.status === "partial") && b.balance > 0) {
      if (!canTi) {
        items.push({
          key: "pay",
          icon: "💰",
          label: "เก็บเงิน",
          hint: `คงค้าง ${formatTHB(b.balance)}`,
          onSelect: () => openDialog("pay", b),
        });
      } else if (b.linkedTaxInvoiceStatus === "issued") {
        items.push({
          key: "pay",
          icon: "💰",
          label: "เก็บเงิน",
          hint: `บันทึกที่ใบกำกับภาษี ${b.linkedTaxInvoiceNo}`,
          href: `/tax-invoices/${b.linkedTaxInvoiceId}`,
        });
      } else {
        items.push({
          key: "pay",
          icon: "💰",
          label: combined ? "ออกใบเสร็จรับเงิน/ใบกำกับภาษี" : "ออกใบกำกับภาษีเพื่อเก็บเงิน",
          hint: b.linkedTaxInvoiceId ? `มีร่าง ${b.linkedTaxInvoiceNo || "ใบกำกับ"} อยู่แล้ว` : "ใบที่มี VAT บันทึกรับเงินที่ใบกำกับภาษี",
          href: b.linkedTaxInvoiceId ? `/tax-invoices/${b.linkedTaxInvoiceId}` : `/tax-invoices/new?fromBilling=${b.billingId}`,
        });
      }
    }
    if (b.status === "paid") {
      if (b.receiptNumber) {
        items.push({
          key: "receipt",
          icon: "🧾",
          label: `พิมพ์ใบเสร็จ ${b.receiptNumber}`,
          href: `/documents/receipt/${b.billingId}`,
          external: true,
        });
      } else if (canReceiptOf(b)) {
        items.push({ key: "receipt", icon: "🧾", label: "ออกใบเสร็จรับเงิน", hint: "ยืนยันวันที่ในหน้ารายละเอียด", href: `/billings/${b.billingId}` });
      }
    }
    if (canTi && b.status !== "draft" && !b.linkedTaxInvoiceId) {
      items.push({
        key: "ti",
        icon: "🧮",
        label: combined ? "ออกใบเสร็จรับเงิน/ใบกำกับภาษี" : "ออกใบกำกับภาษี",
        href: `/tax-invoices/new?fromBilling=${b.billingId}`,
      });
    }
    // แก้ไข (= รีเซ็ตของใบวางบิล) — กติกาเดียวกับ server (SALE-19/20)
    const editReason = !b.customerId ? "รายการนี้ไม่มีข้อมูลลูกค้า — แก้ไขไม่ได้" : b.editBlockReason;
    items.push({
      key: "edit",
      icon: "✏️",
      label: "แก้ไข",
      disabledReason: editReason || undefined,
      href: `/billings/${b.billingId}/edit`,
    });
    if (b.status !== "paid") {
      items.push(
        { key: "d", divider: true },
        { key: "void", icon: "⛔", label: "ยกเลิกใบวางบิล", danger: true, onSelect: () => openDialog("void", b) },
      );
    }
    return items;
  };

  const moreActions = (b: BillingRow): MenuAction[] => {
    const items: MenuAction[] = [
      { key: "view", icon: "👁", label: "ดูรายละเอียด", href: `/billings/${b.billingId}` },
      { key: "print", icon: "🖨", label: "พิมพ์ / ดาวน์โหลด PDF", href: `/documents/billing/${b.billingId}`, external: true },
    ];
    if (b.pdfUrl) items.push({ key: "drive", icon: "📁", label: "เปิดไฟล์ใน Google Drive", href: b.pdfUrl, external: true });
    if (b.linkedTaxInvoiceId) {
      items.push({
        key: "ti",
        icon: "🧮",
        label: `ใบกำกับภาษี ${b.linkedTaxInvoiceNo || "(ร่าง)"}`,
        href: `/tax-invoices/${b.linkedTaxInvoiceId}`,
      });
    }
    if (b.receiptNumber) {
      items.push({ key: "rc", icon: "🧾", label: `ใบเสร็จ ${b.receiptNumber}`, href: `/documents/receipt/${b.billingId}`, external: true });
    }
    return items;
  };

  useEffect(() => {
    if (!listQuery.isLoading && !shouldLoadCustomers) {
      const t = setTimeout(() => setShouldLoadCustomers(true), 100);
      return () => clearTimeout(t);
    }
  }, [listQuery.isLoading, shouldLoadCustomers]);

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const allChecked = rows.length > 0 && rows.every((b) => selected.has(b.billingId));
  const someChecked = selected.size > 0 && !allChecked;
  const toggleSelectAll = () => {
    if (allChecked) setSelected(new Set());
    else setSelected(new Set(rows.map((b) => b.billingId)));
  };
  const outstanding = rows
    .filter((b) => b.status === "sent" || b.status === "partial")
    .reduce((sum, b) => sum + b.balance, 0);

  return (
    <div className="app-page">
      <div className="app-page-header">
        <div>
          <h1 className="app-page-title">
            {isPersonal ? "💰 รายรับ" : "🧾 ใบวางบิล"}
          </h1>
          <p className="app-page-subtitle">
            {isPersonal
              ? "บันทึกรายรับ + ใบหัก ณ ที่จ่าย (50ทวิ)"
              : "ออกใบวางบิล / ใบแจ้งหนี้ + บันทึกรับเงิน"}
          </p>
        </div>
        {isPersonal ? (
          <button
            onClick={() => setShowQuickIncome(true)}
            className="app-btn app-btn-primary"
          >
            + บันทึกรายรับ
          </button>
        ) : (
          <Link href="/billings/new" className="app-btn app-btn-primary">
            + สร้างใบวางบิล
          </Link>
        )}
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

      <div className="doc-list-toolbar">
        <ListSearch
          value={q}
          onChange={setQ}
          placeholder={isPersonal ? "ค้นหาเลขที่ ผู้จ่าย โครงการ" : "ค้นหาเลขที่ ลูกค้า โครงการ เลขใบเสร็จ"}
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as Status | "all")}
          className="app-select"
          style={{ minWidth: "140px" }}
          aria-label="กรองสถานะ"
        >
          <option value="all">สถานะ: ทั้งหมด</option>
          <option value="draft">{STATUS_LABEL.draft}</option>
          <option value="sent">รอรับเงิน</option>
          <option value="partial">{STATUS_LABEL.partial}</option>
          <option value="paid">{STATUS_LABEL.paid}</option>
          <option value="void">{STATUS_LABEL.void}</option>
        </select>
        <select
          value={customerFilter}
          onChange={(e) => setCustomerFilter(e.target.value)}
          onMouseDown={() => setShouldLoadCustomers(true)}
          onFocus={() => setShouldLoadCustomers(true)}
          className="app-select"
          style={{ minWidth: "200px" }}
          aria-label={isPersonal ? "กรองผู้จ่าย" : "กรองลูกค้า"}
        >
          <option value="all">{isPersonal ? "ผู้จ่าย" : "ลูกค้า"}: ทั้งหมด</option>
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
            {rows.length.toLocaleString("th-TH")} ใบ · ค้างรับ <strong>{formatTHB(outstanding)}</strong> บาท
          </span>
        )}
      </div>

      {/* BULK-01: ดาวน์โหลดหลายใบ — ZIP หรือรวม PDF เดียว (สร้างในหน้าเดียว ไม่เปิด popup) */}
      <BulkDownloadBar
        kind="billing"
        label="ใบวางบิล-ใบแจ้งหนี้"
        items={allRows
          .filter((r) => selected.has(r.billingId))
          .map((r) => ({ id: r.billingId, name: r.docNumber || r.billingId }))}
        onClear={() => setSelected(new Set())}
      />

      {listQuery.isLoading ? (
        <LoadingSkeleton />
      ) : allRows.length === 0 ? (
        <div className="app-card">
          <div className="app-empty">
            <div className="app-empty-icon">{isPersonal ? "💰" : "🧾"}</div>
            <p className="app-empty-title">
              {isPersonal ? "ยังไม่มีรายรับ" : "ยังไม่มีใบวางบิล"}
            </p>
            <p className="app-empty-desc">
              {isPersonal
                ? "เริ่มบันทึกรายรับพร้อมแนบใบหัก ณ ที่จ่าย (50ทวิ)"
                : "สร้างใบใหม่หรือแปลงจากใบเสนอราคาที่ accepted แล้ว"}
            </p>
            {isPersonal ? (
              <button
                onClick={() => setShowQuickIncome(true)}
                className="app-btn app-btn-primary"
              >
                + บันทึกรายรับ
              </button>
            ) : (
              <Link href="/billings/new" className="app-btn app-btn-primary">
                + สร้างใบแรก
              </Link>
            )}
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
                      aria-label="เลือกทั้งหมด"
                    />
                  </th>
                  <th>วันที่</th>
                  <th>เลขที่</th>
                  <th>{isPersonal ? "ผู้จ่าย" : "ลูกค้า"}</th>
                  <th className="text-right">ยอดรวม</th>
                  <th>สถานะ</th>
                  <th style={{ width: "48px" }} aria-label="เมนู"></th>
                </tr>
              </thead>
              <tbody>
                {paged.pageRows.map((b) => {
                  const st = billingDisplayStatus(b);
                  const isChecked = selected.has(b.billingId);
                  return (
                    <tr
                      key={b.billingId}
                      className={b.status === "void" ? "doc-row-void" : undefined}
                      style={isChecked ? { background: "#eff6ff" } : undefined}
                    >
                      <td className="text-center">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSelect(b.billingId)}
                          aria-label={`เลือก ${b.docNumber}`}
                        />
                      </td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        {formatDate(b.docDate)}
                        {b.dueDate && b.status !== "void" && b.status !== "paid" && (
                          <span className="doc-sub">ครบ {formatDate(b.dueDate)}</span>
                        )}
                      </td>
                      <td>
                        <Link href={`/billings/${b.billingId}`} className="doc-no">
                          {b.docNumber}
                        </Link>
                        {b.projectName && <span className="doc-sub">{b.projectName}</span>}
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{b.customerNameSnapshot}</div>
                        {b.customerTaxIdSnapshot && (
                          <span className="doc-sub doc-sub-mono">{b.customerTaxIdSnapshot}</span>
                        )}
                      </td>
                      <td className="text-right">
                        <span className="doc-amount">{formatTHB(b.grandTotal)}</span>
                        {b.status === "partial" && (
                          <span className="doc-sub">คงค้าง {formatTHB(b.balance)}</span>
                        )}
                      </td>
                      <td>
                        <StatusMenu
                          label={st.label}
                          tone={st.tone}
                          busy={busyId === b.billingId}
                          ariaLabel={`สถานะ ${b.docNumber}: ${st.label} — เปลี่ยนสถานะ`}
                          items={statusActions(b)}
                        />
                        {b.receiptNumber && (
                          <span className="doc-sub">ใบเสร็จ {b.receiptNumber}</span>
                        )}
                        {!b.receiptNumber && b.linkedTaxInvoiceNo && (
                          <span className="doc-sub">
                            ใบกำกับ {b.linkedTaxInvoiceNo}
                            {b.linkedTaxInvoiceStatus === "draft" ? " (กำลังแก้ไข)" : ""}
                          </span>
                        )}
                      </td>
                      <td className="text-right">
                        <RowMoreMenu ariaLabel={`เมนูเพิ่มเติม ${b.docNumber}`} items={moreActions(b)} />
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

      {dialog?.kind === "void" && (
        <ReasonDialog
          title={`ยกเลิกใบวางบิล ${dialog.row.docNumber}`}
          description={
            dialog.row.status === "partial"
              ? `ใบนี้รับเงินแล้ว ${formatTHB(dialog.row.paidAmount)} บาท — ระบุเหตุผลและการจัดการเงินที่รับไว้ (เช่น คืนลูกค้าแล้ว / โอนไปใบวางบิลใหม่)`
              : "เลขที่ยกเลิกจะคงอยู่ในลำดับ ไม่นำกลับมาใช้"
          }
          placeholder={dialog.row.status === "partial" ? "เช่น คืนเงินลูกค้าแล้ว" : "เช่น ลูกค้ายกเลิกงาน"}
          confirmLabel="ยืนยันยกเลิก"
          danger
          optional={dialog.row.status !== "partial"}
          busy={voidMut.isPending}
          error={dialogError}
          onConfirm={(reason) => submitVoid(dialog.row, reason)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "pay" && (
        <RecordBillingPaymentModal
          billingId={dialog.row.billingId}
          docNumber={dialog.row.docNumber}
          customerName={dialog.row.customerNameSnapshot}
          subtotal={dialog.row.subtotal}
          balance={dialog.row.balance}
          paidAmount={dialog.row.paidAmount}
          whtPercent={dialog.row.whtPercent}
          existingWhtCertUrl={dialog.row.whtCertUrl}
          onClose={() => setDialog(null)}
          onSuccess={() => {
            const row = dialog.row;
            setDialog(null);
            setNotice(`บันทึกรับเงินใบ ${row.docNumber} แล้ว`);
            refresh(row.billingId);
          }}
        />
      )}

      {showQuickIncome && (
        <QuickIncomeModal
          payers={Array.from(
            new Map(
              allRows
                .filter((r) => (r.customerNameSnapshot || "").trim())
                .map((r) => [
                  r.customerNameSnapshot.trim(),
                  {
                    name: r.customerNameSnapshot.trim(),
                    taxId: (r.customerTaxIdSnapshot || "").trim(),
                  },
                ]),
            ).values(),
          )}
          onClose={() => setShowQuickIncome(false)}
          onSuccess={() => {
            setShowQuickIncome(false);
            listQuery.refetch();
          }}
        />
      )}
    </div>
  );
}

// Income types for individuals (มาตรา 40) with the default WHT rate each one
// usually carries. Salary (40(1)) is stepped, so it's entered as a baht amount
// rather than a percent.
const INCOME_TYPES: {
  value: string;
  label: string;
  pct: string;
  salary?: boolean;
}[] = [
  { value: "service", label: "🛠 รับจ้าง / บริการ / วิชาชีพ (ม.40(2)(6))", pct: "3" },
  { value: "salary", label: "💼 เงินเดือน / ค่าจ้าง (ม.40(1))", pct: "0", salary: true },
  { value: "rent", label: "🏠 ค่าเช่า (ม.40(5))", pct: "5" },
  { value: "transport", label: "🚚 ค่าขนส่ง", pct: "1" },
  { value: "other", label: "✏️ อื่นๆ", pct: "0" },
];

function QuickIncomeModal({
  payers,
  onClose,
  onSuccess,
}: {
  payers: { name: string; taxId: string }[];
  onClose: () => void;
  onSuccess: () => void;
}) {
  const quickMut = trpc.billing.quickIncome.useMutation();
  // รายรับฝั่งบุคคลต้องผูกโปรเจกต์ (ก้อนเงิน) → ดึงรายการโปรเจกต์มาให้เลือก
  const eventsQuery = trpc.event.list.useQuery();
  const activeEvents = (eventsQuery.data || []).filter(
    (e) => (e.status || "active") !== "completed" && (e.status || "active") !== "cancelled",
  );
  const [form, setForm] = useState({
    eventId: "",
    payerName: "",
    payerTaxId: "",
    docDate: todayBangkok(),
    amount: "",
    incomeType: "service",
    whtPercent: "3",
    whtBaht: "", // ยอดภาษีหัก (บาท) — ใช้กับเงินเดือน (หักขั้นบันได)
    notes: "",
  });

  const isSalary =
    INCOME_TYPES.find((t) => t.value === form.incomeType)?.salary === true;

  // Switching income type pre-fills the typical WHT rate for that category.
  const onIncomeTypeChange = (value: string) => {
    const t = INCOME_TYPES.find((x) => x.value === value);
    setForm((f) => ({ ...f, incomeType: value, whtPercent: t?.pct ?? "0" }));
  };

  // Picking a known payer name auto-fills their tax ID (repeat clients →
  // no re-typing the 13-digit number).
  const onPayerNameChange = (name: string) => {
    const match = payers.find((p) => p.name === name.trim());
    setForm((f) => ({
      ...f,
      payerName: name,
      payerTaxId: match && match.taxId ? match.taxId : f.payerTaxId,
    }));
  };
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const amountNum = parseFloat(form.amount) || 0;
  const whtNum = parseFloat(form.whtPercent) || 0;
  const whtAmount = isSalary
    ? roundMoney((parseFloat(form.whtBaht) || 0))
    : roundMoney(((amountNum * whtNum) / 100));
  const net = roundMoney((amountNum - whtAmount));

  const fmt = (n: number) =>
    n.toLocaleString("th-TH", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!form.eventId) {
      setError("กรุณาเลือกโปรเจกต์ (ก้อนเงินที่จะเบิกใช้)");
      return;
    }
    if (!form.payerName.trim()) {
      setError("กรุณากรอกชื่อผู้จ่าย");
      return;
    }
    if (amountNum <= 0) {
      setError("จำนวนเงินต้องมากกว่า 0");
      return;
    }
    setBusy(true);
    try {
      const res = await quickMut.mutateAsync({
        eventId: form.eventId,
        eventName:
          activeEvents.find((e) => e.eventId === form.eventId)?.eventName ||
          undefined,
        payerName: form.payerName.trim(),
        payerTaxId: form.payerTaxId.trim() || undefined,
        docDate: form.docDate,
        amount: amountNum,
        whtPercent: isSalary ? 0 : whtNum,
        whtAmount: isSalary ? whtAmount : undefined,
        incomeType: form.incomeType,
        notes: form.notes.trim() || undefined,
      });
      // Attach the WHT cert (50ทวิ) if provided — best-effort, after the row exists.
      if (file && res.billingId) {
        const fd = new FormData();
        fd.append("file", file);
        fd.append("billingId", res.billingId);
        const up = await fetch("/api/billings/upload", {
          method: "POST",
          body: fd,
        });
        if (!up.ok) {
          const data = await up.json().catch(() => ({}));
          setError(
            `บันทึกรายรับแล้ว แต่แนบไฟล์ไม่สำเร็จ: ${data.error || "ลองใหม่ที่หน้ารายละเอียด"}`,
          );
          setBusy(false);
          return;
        }
      }
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : "เกิดข้อผิดพลาด");
      setBusy(false);
    }
  };

  return (
    <div
      className="app-modal-backdrop"
      onClick={(e) => e.target === e.currentTarget && !busy && onClose()}
    >
      <div className="app-modal modal-lg">
        <form onSubmit={handleSubmit}>
          <div className="app-modal-header">
            <h3 className="app-modal-title">💰 บันทึกรายรับ</h3>
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="app-btn app-btn-ghost app-btn-icon"
            >
              ✕
            </button>
          </div>

          <div className="app-modal-body">
            {error && <div className="app-error-msg">{error}</div>}

            {/* โปรเจกต์ = ก้อนเงินที่รายรับนี้เข้า แล้วจะเบิกใช้ทีหลัง */}
            <div className="app-form-group">
              <label className="app-label app-label-required">
                เข้าโปรเจกต์ (ก้อนเงิน)
              </label>
              {eventsQuery.isLoading ? (
                <p className="app-hint">กำลังโหลดโปรเจกต์...</p>
              ) : activeEvents.length === 0 ? (
                <div className="app-hint">
                  ยังไม่มีโปรเจกต์ — สร้างก่อนเพื่อบันทึกรายรับ:{" "}
                  <a href="/events" style={{ color: "#2563eb" }}>
                    + สร้างโปรเจกต์
                  </a>
                </div>
              ) : (
                <select
                  value={form.eventId}
                  onChange={(e) => setForm({ ...form, eventId: e.target.value })}
                  className="app-input"
                >
                  <option value="">— เลือกโปรเจกต์ —</option>
                  {activeEvents.map((ev) => (
                    <option key={ev.eventId} value={ev.eventId}>
                      {ev.eventName}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="app-form-grid cols-2">
              <div className="app-form-group">
                <label className="app-label app-label-required">ผู้จ่าย</label>
                <input
                  type="text"
                  value={form.payerName}
                  onChange={(e) => onPayerNameChange(e.target.value)}
                  placeholder="ชื่อผู้จ่ายเงิน / บริษัทผู้ว่าจ้าง"
                  className="app-input"
                  maxLength={200}
                  list="quick-income-payers"
                  autoFocus
                  autoComplete="off"
                />
                {payers.length > 0 && (
                  <datalist id="quick-income-payers">
                    {payers.map((p) => (
                      <option key={p.name} value={p.name} />
                    ))}
                  </datalist>
                )}
              </div>
              <div className="app-form-group">
                <label className="app-label">เลขผู้เสียภาษีผู้จ่าย</label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={form.payerTaxId}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      payerTaxId: e.target.value.replace(/\D/g, "").slice(0, 13),
                    })
                  }
                  placeholder="(ไม่บังคับ)"
                  className="app-input mono"
                  maxLength={13}
                />
              </div>
            </div>

            <div className="app-form-grid cols-2">
              <div className="app-form-group">
                <label className="app-label app-label-required">วันที่รับเงิน</label>
                <DateInput
                  value={form.docDate}
                  onChange={(v) => setForm({ ...form, docDate: v })}
                  className="app-input"
                />
              </div>
              <div className="app-form-group">
                <label className="app-label app-label-required">
                  จำนวนเงิน (ก่อนหัก)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: e.target.value })}
                  placeholder="0.00"
                  className="app-input num"
                />
              </div>
            </div>

            <div className="app-form-grid cols-2">
              <div className="app-form-group">
                <label className="app-label">ประเภทเงินได้</label>
                <select
                  value={form.incomeType}
                  onChange={(e) => onIncomeTypeChange(e.target.value)}
                  className="app-input"
                >
                  {INCOME_TYPES.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="app-form-group">
                {isSalary ? (
                  <>
                    <label className="app-label">ภาษีหัก ณ ที่จ่าย (บาท)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={form.whtBaht}
                      onChange={(e) => setForm({ ...form, whtBaht: e.target.value })}
                      placeholder="กรอกจากสลิปเงินเดือน"
                      className="app-input num"
                    />
                  </>
                ) : (
                  <>
                    <label className="app-label">หัก ณ ที่จ่าย (%)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      max="15"
                      value={form.whtPercent}
                      onChange={(e) => setForm({ ...form, whtPercent: e.target.value })}
                      className="app-input num"
                    />
                  </>
                )}
              </div>
            </div>

            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                gap: "1rem",
                padding: "0.75rem 1rem",
                background: "#f8fafc",
                borderRadius: "0.5rem",
                fontSize: "0.875rem",
                marginBottom: "0.75rem",
              }}
            >
              <span>หัก ณ ที่จ่าย: ฿{fmt(whtAmount)}</span>
              <span style={{ fontWeight: 700 }}>รับสุทธิ: ฿{fmt(net)}</span>
            </div>

            <div className="app-form-group">
              <label className="app-label">รายละเอียด</label>
              <input
                type="text"
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                placeholder="เช่น ค่าออกแบบเว็บไซต์ เดือน พ.ค."
                className="app-input"
                maxLength={500}
              />
            </div>

            <div className="app-form-group">
              <label className="app-label">ใบหัก ณ ที่จ่าย (50ทวิ)</label>
              <p className="app-hint">แนบไฟล์ภาพหรือ PDF ที่ผู้จ่ายออกให้ (ไม่บังคับ)</p>
              <input
                type="file"
                accept="image/*,application/pdf"
                onChange={(e) => setFile(e.target.files?.[0] || null)}
                className="app-input"
              />
            </div>
          </div>

          <div className="app-modal-footer">
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="app-btn app-btn-secondary"
            >
              ยกเลิก
            </button>
            <button type="submit" disabled={busy} className="app-btn app-btn-primary">
              {busy ? (
                <>
                  <span className="app-spinner" /> กำลังบันทึก...
                </>
              ) : (
                "บันทึกรายรับ"
              )}
            </button>
          </div>
        </form>
      </div>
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
