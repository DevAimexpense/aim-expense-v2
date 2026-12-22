"use client";


import { appAlert } from "@/components/ui/app-dialog";
import { roundMoney } from "@/lib/money";
import { useEffect, useMemo, useState } from "react";
import { todayBangkok } from "@/lib/utils/date";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { trpc } from "@/lib/trpc/client";
import { ensureSalesDocSaved } from "@/lib/utils/auto-gen-doc";
import DateInput from "@/components/shared/date-input";
import {
  VatModePicker,
  vatModeOf,
  vatFlagsOf,
} from "@/components/shared/vat-mode-picker";

const round2 = roundMoney; // RPT-09

function computeTotalsClient(
  lines: { quantity: number; unitPrice: number; discountPercent: number }[],
  vatIncluded: boolean,
  discountAmount: number,
  whtPercent: number,
  isVat: boolean = true
) {
  const lineTotals = lines.map((l) =>
    round2(l.quantity * l.unitPrice * (1 - l.discountPercent / 100))
  );
  const sumLines = lineTotals.reduce((a, b) => a + b, 0);

  let subtotal: number;
  let vatAmount: number;
  let grandTotal: number;
  if (!isVat) {
    // ไม่มี VAT → ไม่มีบรรทัด VAT, ยอดรวม = ยอดก่อน VAT
    subtotal = round2(sumLines - discountAmount);
    vatAmount = 0;
    grandTotal = subtotal;
  } else if (vatIncluded) {
    grandTotal = round2(sumLines - discountAmount);
    vatAmount = round2((grandTotal * 7) / 107);
    subtotal = round2(grandTotal - vatAmount);
  } else {
    subtotal = round2(sumLines - discountAmount);
    vatAmount = round2(subtotal * 0.07);
    grandTotal = round2(subtotal + vatAmount);
  }
  const whtAmount = round2((subtotal * whtPercent) / 100);
  const amountReceivable = round2(grandTotal - whtAmount);
  return {
    lineTotals,
    subtotal,
    vatAmount,
    grandTotal,
    whtAmount,
    amountReceivable,
  };
}

const formatTHB = (n: number) =>
  n.toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

function todayISO() {
  return todayBangkok();
}
function plus30DaysISO() {
  const d = new Date();
  d.setDate(d.getDate() + 30);
  return todayBangkok(d);
}

interface LineState {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number;
  discountPercent: number;
  notes: string;
}

const newLineId = () => Math.random().toString(36).slice(2, 9);

export interface InitialBillingData {
  billingId: string;
  customerId: string;
  docDate: string;
  dueDate: string;
  projectName: string;
  eventId: string;
  vatIncluded: boolean;
  isVat: boolean;
  discountAmount: number;
  whtPercent: number;
  notes: string;
  terms: string;
  /** ใช้เฉพาะโหมดใบเสร็จรับเงิน */
  paymentMethod?: string;
  lines: {
    description: string;
    quantity: number;
    unitPrice: number;
    discountPercent: number;
    notes: string;
  }[];
}

interface Props {
  mode: "create" | "edit";
  initial?: InitialBillingData;
  /** "receipt" = ออกใบเสร็จรับเงินโดยตรง (ไม่มีใบวางบิล) — ใช้จาก /receipts/new */
  kind?: "billing" | "receipt";
  /** ข้อความเตือนใต้หัวหน้า (เช่น แก้ไขเอกสารที่รับเงินแล้ว) */
  notice?: string;
  /** SALE-17b: สร้างใบเสร็จออกแทนใบเสร็จออกตรงที่ยกเลิก (BillingID ใบเดิม) */
  replacesBillingId?: string;
  /** RC-RESET: เหตุผลที่รีเซ็ตแก้ใบเสร็จที่เป็นเอกสารภาษีแล้ว (ส่งไปกับ updateReceipt) */
  resetReason?: string;
}

const PAYMENT_METHODS = [
  { value: "transfer", label: "โอนเงิน" },
  { value: "cash", label: "เงินสด" },
  { value: "cheque", label: "เช็ค" },
  { value: "creditCard", label: "บัตรเครดิต" },
  { value: "other", label: "อื่น ๆ" },
] as const;

export function NewBillingClient({
  mode,
  initial,
  kind = "billing",
  notice,
  replacesBillingId,
  resetReason,
}: Props) {
  const isReceipt = kind === "receipt";
  const backHref = isReceipt ? "/receipts" : "/billings";
  const [paymentMethod, setPaymentMethod] =
    useState<(typeof PAYMENT_METHODS)[number]["value"]>(
      PAYMENT_METHODS.find((m) => m.value === initial?.paymentMethod)?.value ??
        "transfer"
    );
  const router = useRouter();
  const utils = trpc.useUtils();
  const customersQuery = trpc.customer.list.useQuery();
  const eventsQuery = trpc.event.list.useQuery();
  const branchesQuery = trpc.branch.list.useQuery();
  const customers = customersQuery.data || [];
  const events = eventsQuery.data || [];
  const branches = branchesQuery.data || [];

  const createMut = trpc.billing.create.useMutation();
  const updateMut = trpc.billing.update.useMutation();
  const receiptMut = trpc.billing.createReceipt.useMutation();
  const receiptUpdateMut = trpc.billing.updateReceipt.useMutation();

  const [form, setForm] = useState(() => ({
    customerId: initial?.customerId || "",
    branchId: "",
    docDate: initial?.docDate || todayISO(),
    dueDate: initial?.dueDate || plus30DaysISO(),
    projectName: initial?.projectName || "",
    eventId: initial?.eventId || "",
    vatIncluded: initial?.vatIncluded ?? false,
    isVat: initial?.isVat ?? true,
    discountAmount: initial?.discountAmount || 0,
    whtPercent: initial?.whtPercent ?? 0,
    notes: initial?.notes || "",
    terms: initial?.terms || "",
    lines: (initial?.lines || [
      { description: "", quantity: 1, unitPrice: 0, discountPercent: 0, notes: "" },
    ]).map(
      (l): LineState => ({
        id: newLineId(),
        description: l.description,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discountPercent: l.discountPercent,
        notes: l.notes,
      })
    ),
  }));
  const [error, setError] = useState<string | null>(null);

  const selectedCustomer = customers.find(
    (c) => c.customerId === form.customerId
  );

  // Auto-fill WHT% from customer when picked (only on create + first selection)
  const handleCustomerChange = (customerId: string) => {
    const c = customers.find((c) => c.customerId === customerId);
    setForm((f) => ({
      ...f,
      customerId,
      whtPercent:
        mode === "create" && c ? c.defaultWHTPercent : f.whtPercent,
    }));
  };

  const totals = useMemo(
    () =>
      computeTotalsClient(
        form.lines,
        form.vatIncluded,
        form.discountAmount,
        form.whtPercent,
        form.isVat
      ),
    [
      form.lines,
      form.vatIncluded,
      form.discountAmount,
      form.whtPercent,
      form.isVat,
    ]
  );

  // default โหมด VAT จากตั้งค่าองค์กร (ธุรกิจไม่จด VAT → เริ่มที่ "ไม่มี VAT")
  // เฉพาะตอนสร้างใหม่ และก่อนที่ user จะแตะตัวเลือกเอง
  const orgQuery = trpc.org.get.useQuery();
  const [vatTouched, setVatTouched] = useState(false);
  useEffect(() => {
    if (mode !== "create" || vatTouched || !orgQuery.data) return;
    if (orgQuery.data.vatRegistered === false) {
      setForm((f) => ({ ...f, isVat: false, vatIncluded: false }));
    }
  }, [mode, vatTouched, orgQuery.data]);


  const updateLine = (id: string, patch: Partial<LineState>) => {
    setForm((f) => ({
      ...f,
      lines: f.lines.map((l) => (l.id === id ? { ...l, ...patch } : l)),
    }));
  };
  const addLine = () => {
    setForm((f) => ({
      ...f,
      lines: [
        ...f.lines,
        {
          id: newLineId(),
          description: "",
          quantity: 1,
          unitPrice: 0,
          discountPercent: 0,
          notes: "",
        },
      ],
    }));
  };
  const removeLine = (id: string) => {
    setForm((f) =>
      f.lines.length > 1
        ? { ...f, lines: f.lines.filter((l) => l.id !== id) }
        : f
    );
  };

  const validate = (): string | null => {
    if (!form.customerId) return "กรุณาเลือกลูกค้า";
    if (!form.docDate) return "กรุณาระบุวันที่ออก";
    if (!isReceipt) {
      if (!form.dueDate) return "กรุณาระบุวันครบกำหนด";
      if (form.dueDate < form.docDate)
        return "วันครบกำหนดต้องไม่น้อยกว่าวันที่ออก";
    }
    if (form.lines.length === 0) return "ต้องมีอย่างน้อย 1 รายการ";
    for (const [idx, l] of form.lines.entries()) {
      if (!l.description.trim())
        return `รายการที่ ${idx + 1}: กรุณากรอกรายละเอียด`;
      if (l.quantity <= 0) return `รายการที่ ${idx + 1}: จำนวนต้องมากกว่า 0`;
      if (l.unitPrice < 0)
        return `รายการที่ ${idx + 1}: ราคาต่อหน่วยต้องไม่ติดลบ`;
      if (l.discountPercent < 0 || l.discountPercent > 100)
        return `รายการที่ ${idx + 1}: ส่วนลด % ต้องอยู่ระหว่าง 0-100`;
    }
    if (form.discountAmount < 0) return "ส่วนลดท้ายบิลต้องไม่ติดลบ";
    if (form.whtPercent < 0 || form.whtPercent > 15)
      return "WHT% ต้องอยู่ระหว่าง 0-15";
    return null;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const v = validate();
    if (v) {
      setError(v);
      return;
    }
    const payload = {
      docDate: form.docDate,
      dueDate: form.dueDate,
      customerId: form.customerId,
      branchId: form.branchId || undefined,
      eventId: form.eventId || undefined,
      projectName: form.projectName.trim() || undefined,
      vatIncluded: form.vatIncluded,
      isVat: form.isVat,
      discountAmount: form.discountAmount,
      whtPercent: form.whtPercent,
      notes: form.notes.trim() || undefined,
      terms: form.terms.trim() || undefined,
      lines: form.lines.map((l) => ({
        description: l.description.trim(),
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discountPercent: l.discountPercent,
        notes: l.notes.trim() || undefined,
      })),
    };
    // ใบเสร็จใหม่: เปิดแท็บเอกสารก่อน await — browser บล็อก window.open หลัง async แบบเงียบ
    // DLG-02: แก้ไข/รีเซ็ต ไม่เปิดล่วงหน้า (server ปฏิเสธบ่อยกว่า เช่น ย้ายเดือน → แท็บเปล่าโผล่แล้วปิด) · PDF บันทึกลง Drive เบื้องหลังอยู่แล้ว
    const win = isReceipt && mode !== "edit" ? window.open("about:blank", "_blank") : null;
    try {
      if (isReceipt) {
        // ใบเสร็จไม่มี dueDate/terms — ตัดออกจาก payload (ตัวแปรที่ไม่ใช้ตั้งใจทิ้ง)
        const { dueDate: _dueDate, terms: _terms, ...receiptPayload } = payload;
        const result =
          mode === "edit" && initial
            ? await receiptUpdateMut.mutateAsync({
                billingId: initial.billingId,
                ...receiptPayload,
                paymentMethod,
                resetReason,
              })
            : await receiptMut.mutateAsync({ ...receiptPayload, paymentMethod, replacesBillingId });
        utils.billing.list.invalidate();
        utils.billing.getById.invalidate({ billingId: result.billingId });
        utils.taxInvoice.list.invalidate(); // SALE-14: ร่างเก่าถูกลบ / ใบกำกับคู่ใหม่
        // DOC-25: ย้ายวันที่ข้ามเดือนหลังมีเลขแล้ว → แจ้งว่าเลขยังเป็นของเดือนเดิม
        if ("warning" in result && result.warning) void appAlert(result.warning);
        // DOC-02: บันทึก PDF ลง Drive เบื้องหลังทันที — ไม่พึ่งแท็บเอกสาร (Safari/iPad บล็อก popup หลัง await)
        // iframe อยู่ใน document.body จึงทำงานต่อได้แม้เปลี่ยนหน้าไป /receipts
        ensureSalesDocSaved({ kind: "receipt", id: result.billingId, version: `saved-${Date.now()}`, savedFor: "", savedUrl: "" });
        // SALE-01: โหมดออกแยก → ใบกำกับภาษีคู่ออกเลขแล้ว บันทึก PDF ลง Drive ด้วย
        if ("taxInvoiceId" in result && "taxInvoiceNumber" in result && result.taxInvoiceId && result.taxInvoiceNumber) {
          ensureSalesDocSaved({ kind: "tax-invoice", id: String(result.taxInvoiceId), version: `saved-${Date.now()}`, savedFor: "", savedUrl: "" });
        }
        if (win) win.location.href = `/documents/receipt/${result.billingId}`;
        else window.open(`/documents/receipt/${result.billingId}`, "_blank", "noopener");
        router.push("/receipts");
        return;
      }
      if (mode === "edit" && initial) {
        const res = await updateMut.mutateAsync({ billingId: initial.billingId, ...payload });
        utils.billing.list.invalidate();
        utils.billing.getById.invalidate({ billingId: initial.billingId });
        // DOC-25: ย้ายวันที่ข้ามเดือนหลังมีเลขแล้ว → แจ้งว่าเลขยังเป็นของเดือนเดิม
        if (res.warning) void appAlert(res.warning);
        router.push(`/billings/${initial.billingId}`);
      } else {
        const result = await createMut.mutateAsync(payload);
        utils.billing.list.invalidate();
        router.push(`/billings/${result.billingId}`);
      }
    } catch (e) {
      win?.close();
      setError(e instanceof Error ? e.message : "เกิดข้อผิดพลาด");
    }
  };

  const isLoading =
    createMut.isPending ||
    updateMut.isPending ||
    receiptMut.isPending ||
    receiptUpdateMut.isPending;

  return (
    <div className="app-page">
      <div className="app-page-header">
        <div>
          <h1 className="app-page-title">
            {isReceipt
              ? mode === "edit"
                ? "✏️ แก้ไขใบเสร็จรับเงิน"
                : "💵 สร้างใบเสร็จรับเงิน"
              : mode === "edit"
                ? "✏️ แก้ไขใบวางบิล"
                : "🧾 สร้างใบวางบิล"}
          </h1>
          <p className="app-page-subtitle">
            {isReceipt
              ? mode === "edit"
                ? "แก้ไขข้อมูลแล้วบันทึก — เลขที่ใบเสร็จคงเดิม"
                : "รับเงินแล้วออกใบเสร็จได้เลย — ไม่ต้องสร้างใบวางบิลก่อน"
              : mode === "edit"
                ? "แก้ไขข้อมูลแล้วบันทึก — เลขที่เอกสารคงเดิม"
                : "กรอกข้อมูลลูกค้า + รายการ + WHT แล้วบันทึกเป็น draft"}
          </p>
        </div>
        <Link href={backHref} className="app-btn app-btn-secondary">
          ← กลับ
        </Link>
      </div>

      {notice && (
        <div
          style={{
            background: "#fef3c7",
            border: "1px solid #fcd34d",
            color: "#78350f",
            padding: "0.75rem 1rem",
            borderRadius: "0.5rem",
            fontSize: "0.875rem",
            marginBottom: "1rem",
          }}
        >
          ⚠️ {notice}
        </div>
      )}
      {error && <div className="app-error-msg">{error}</div>}

      <form onSubmit={handleSubmit}>
        {/* Section 1: Customer */}
        <div className="app-card" style={{ marginBottom: "1rem" }}>
          <div className="app-card-header">
            <h2 className="app-card-title">1. ลูกค้า</h2>
          </div>
          <div className="app-form-group">
            <label className="app-label app-label-required">เลือกลูกค้า</label>
            <select
              value={form.customerId}
              onChange={(e) => handleCustomerChange(e.target.value)}
              className="app-select"
            >
              <option value="">— เลือกลูกค้า —</option>
              {customers.map((c) => (
                <option key={c.customerId} value={c.customerId}>
                  {c.customerName}
                  {c.taxId ? ` (${c.taxId})` : ""}
                </option>
              ))}
            </select>
            <p className="app-hint">
              ไม่มีในรายการ?{" "}
              <Link href="/customers" target="_blank" style={{ color: "#2563eb" }}>
                เพิ่มลูกค้าที่ /customers
              </Link>
            </p>
          </div>

          {mode === "create" && branches.length > 0 && (
            <div className="app-form-group">
              <label className="app-label">สาขาที่ออกเอกสาร</label>
              <select
                value={form.branchId}
                onChange={(e) =>
                  setForm({ ...form, branchId: e.target.value })
                }
                className="app-select"
              >
                <option value="">สำนักงานใหญ่</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    สาขา {b.branchNumber} — {b.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {selectedCustomer && (
            <div
              style={{
                padding: "0.75rem",
                background: "#f8fafc",
                borderRadius: "0.5rem",
                fontSize: "0.8125rem",
              }}
            >
              <div>
                <strong>เลขผู้เสียภาษี:</strong>{" "}
                {selectedCustomer.taxId || "-"}{" "}
                {selectedCustomer.branchType === "Branch"
                  ? `(สาขา ${selectedCustomer.branchNumber})`
                  : "(สำนักงานใหญ่)"}
              </div>
              {(selectedCustomer.billingAddress || selectedCustomer.address) && (
                <div>
                  <strong>ที่อยู่จัดส่ง:</strong>{" "}
                  {selectedCustomer.billingAddress || selectedCustomer.address}
                </div>
              )}
              <div>
                <strong>เครดิต:</strong> {selectedCustomer.paymentTerms}
              </div>
            </div>
          )}
        </div>

        {/* Section 2: Document info */}
        <div className="app-card" style={{ marginBottom: "1rem" }}>
          <div className="app-card-header">
            <h2 className="app-card-title">2. ข้อมูลเอกสาร</h2>
          </div>
          <div className="app-form-grid cols-2">
            <div className="app-form-group">
              <label className="app-label app-label-required">
                {isReceipt ? "วันที่รับเงิน" : "วันที่ออก"}
              </label>
              <DateInput
                value={form.docDate}
                onChange={(v) => setForm({ ...form, docDate: v })}
                className="app-input"
              />
            </div>
            {isReceipt ? (
              <div className="app-form-group">
                <label className="app-label app-label-required">
                  ช่องทางรับเงิน
                </label>
                <select
                  value={paymentMethod}
                  onChange={(e) =>
                    setPaymentMethod(
                      e.target.value as (typeof PAYMENT_METHODS)[number]["value"]
                    )
                  }
                  className="app-select"
                >
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="app-form-group">
                <label className="app-label app-label-required">
                  วันครบกำหนดชำระ
                </label>
                <DateInput
                  value={form.dueDate}
                  onChange={(v) => setForm({ ...form, dueDate: v })}
                  className="app-input"
                />
              </div>
            )}
          </div>
          <div className="app-form-grid cols-2">
            <div className="app-form-group">
              <label className="app-label">ชื่อโครงการ / งาน</label>
              <input
                type="text"
                value={form.projectName}
                onChange={(e) =>
                  setForm({ ...form, projectName: e.target.value })
                }
                className="app-input"
                maxLength={200}
              />
            </div>
            <div className="app-form-group">
              <label className="app-label">โปรเจกต์ภายใน (optional)</label>
              <select
                value={form.eventId}
                onChange={(e) => setForm({ ...form, eventId: e.target.value })}
                className="app-select"
              >
                <option value="">— ไม่ผูกโปรเจกต์ —</option>
                {events.map((ev) => (
                  <option key={ev.eventId} value={ev.eventId}>
                    {ev.eventName}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Section 3: Lines */}
        <div className="app-card" style={{ marginBottom: "1rem" }}>
          <div className="app-card-header">
            <h2 className="app-card-title">3. รายการ</h2>
          </div>
          <div style={{ overflowX: "auto" }}>
            <table className="app-table" style={{ minWidth: "720px" }}>
              <thead>
                <tr>
                  <th style={{ width: "40px" }}>#</th>
                  <th>รายละเอียด</th>
                  <th style={{ width: "90px" }}>จำนวน</th>
                  <th style={{ width: "120px" }}>ราคา/หน่วย</th>
                  <th style={{ width: "80px" }}>ส่วนลด %</th>
                  <th style={{ width: "120px" }} className="text-right">
                    ยอดรวม
                  </th>
                  <th style={{ width: "40px" }}></th>
                </tr>
              </thead>
              <tbody>
                {form.lines.map((line, idx) => (
                  <tr key={line.id}>
                    <td className="text-center">{idx + 1}</td>
                    <td>
                      <input
                        type="text"
                        value={line.description}
                        onChange={(e) =>
                          updateLine(line.id, { description: e.target.value })
                        }
                        className="app-input"
                        maxLength={500}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        value={line.quantity}
                        onChange={(e) =>
                          updateLine(line.id, {
                            quantity: parseFloat(e.target.value) || 0,
                          })
                        }
                        min={0}
                        step={0.01}
                        className="app-input num"
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        value={line.unitPrice}
                        onChange={(e) =>
                          updateLine(line.id, {
                            unitPrice: parseFloat(e.target.value) || 0,
                          })
                        }
                        min={0}
                        step={0.01}
                        className="app-input num"
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        value={line.discountPercent}
                        onChange={(e) =>
                          updateLine(line.id, {
                            discountPercent: parseFloat(e.target.value) || 0,
                          })
                        }
                        min={0}
                        max={100}
                        step={0.5}
                        className="app-input num"
                      />
                    </td>
                    <td className="text-right num">
                      {formatTHB(totals.lineTotals[idx] || 0)}
                    </td>
                    <td className="text-center">
                      <button
                        type="button"
                        onClick={() => removeLine(line.id)}
                        disabled={form.lines.length <= 1}
                        className="app-btn app-btn-ghost app-btn-icon app-btn-sm"
                        style={{
                          color:
                            form.lines.length <= 1 ? "#cbd5e1" : "#dc2626",
                        }}
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button
            type="button"
            onClick={addLine}
            className="app-btn app-btn-secondary app-btn-sm"
            style={{ marginTop: "0.75rem" }}
          >
            + เพิ่มรายการ
          </button>
        </div>

        {/* Section 4: Totals + VAT + WHT */}
        <div className="app-card" style={{ marginBottom: "1rem" }}>
          <div className="app-card-header">
            <h2 className="app-card-title">4. ยอดรวม + WHT</h2>
          </div>
          <div className="app-form-grid cols-2">
            <div>
              <VatModePicker
                value={vatModeOf(form.isVat, form.vatIncluded)}
                onChange={(m) => {
                  setVatTouched(true);
                  setForm({ ...form, ...vatFlagsOf(m) });
                }}
              />
              <div className="app-form-group">
                <label className="app-label">ส่วนลดท้ายบิล (บาท)</label>
                <input
                  type="number"
                  value={form.discountAmount}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      discountAmount: parseFloat(e.target.value) || 0,
                    })
                  }
                  min={0}
                  step={0.01}
                  className="app-input num"
                />
              </div>
              <div className="app-form-group">
                <label className="app-label">
                  WHT% (ลูกค้าหัก ณ ที่จ่ายเรา)
                </label>
                <input
                  type="number"
                  value={form.whtPercent}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      whtPercent: parseFloat(e.target.value) || 0,
                    })
                  }
                  min={0}
                  max={15}
                  step={0.5}
                  className="app-input num"
                />
                <p className="app-hint">
                  default จาก customer.DefaultWHTPercent — แก้ไขได้
                </p>
              </div>
            </div>

            <div
              style={{
                background: "#f8fafc",
                padding: "1rem",
                borderRadius: "0.5rem",
                fontSize: "0.875rem",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  marginBottom: "0.5rem",
                }}
              >
                <span>{form.isVat ? "ราคา (ก่อน VAT):" : "ยอดรวม:"}</span>
                <span className="num">{formatTHB(totals.subtotal)}</span>
              </div>
              {form.isVat && (
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    marginBottom: "0.5rem",
                  }}
                >
                  <span>VAT 7%:</span>
                  <span className="num">{formatTHB(totals.vatAmount)}</span>
                </div>
              )}
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  marginBottom: "0.5rem",
                  borderTop: "1px solid #cbd5e1",
                  paddingTop: "0.5rem",
                  fontWeight: 600,
                }}
              >
                <span>ยอดรวมสุทธิ:</span>
                <span className="num">{formatTHB(totals.grandTotal)}</span>
              </div>
              {form.whtPercent > 0 && (
                <>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginBottom: "0.5rem",
                      color: "#dc2626",
                    }}
                  >
                    <span>หัก WHT {form.whtPercent}%:</span>
                    <span className="num">−{formatTHB(totals.whtAmount)}</span>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      borderTop: "1px solid #cbd5e1",
                      paddingTop: "0.5rem",
                      fontWeight: 700,
                      fontSize: "1rem",
                      color: "#166534",
                    }}
                  >
                    <span>ยอดที่ลูกค้าจ่ายจริง:</span>
                    <span className="num">
                      {formatTHB(totals.amountReceivable)}
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Section 5: Notes + Terms */}
        <div className="app-card" style={{ marginBottom: "1rem" }}>
          <div className="app-card-header">
            <h2 className="app-card-title">
              {isReceipt ? "5. หมายเหตุ" : "5. หมายเหตุ + เงื่อนไข"}
            </h2>
          </div>
          <div className="app-form-grid cols-2">
            <div className="app-form-group">
              <label className="app-label">หมายเหตุ</label>
              <textarea
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                rows={4}
                className="app-textarea"
                maxLength={1000}
              />
            </div>
            {!isReceipt && (
              <div className="app-form-group">
                <label className="app-label">เงื่อนไขการชำระ</label>
                <textarea
                  value={form.terms}
                  onChange={(e) => setForm({ ...form, terms: e.target.value })}
                  rows={4}
                  className="app-textarea"
                  maxLength={1000}
                />
              </div>
            )}
          </div>
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            gap: "0.5rem",
          }}
        >
          <Link href={backHref} className="app-btn app-btn-secondary">
            ยกเลิก
          </Link>
          <button
            type="submit"
            disabled={isLoading}
            className="app-btn app-btn-primary"
          >
            {isLoading ? (
              <>
                <span className="app-spinner" /> กำลังบันทึก...
              </>
            ) : isReceipt ? (
              mode === "edit" ? "💾 บันทึกการแก้ไข" : "💵 ออกใบเสร็จรับเงิน"
            ) : mode === "edit" ? (
              "💾 บันทึกการแก้ไข"
            ) : (
              "💾 บันทึก draft"
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
