"use client";


import { appAlert } from "@/components/ui/app-dialog";
import { roundMoney } from "@/lib/money";
import { useEffect, useMemo, useRef, useState } from "react";
import { todayBangkok } from "@/lib/utils/date";
import Link from "next/link";
import { trpc } from "@/lib/trpc/client";
import { useLeaveGuard } from "@/lib/hooks/use-leave-guard";
import { ensureSalesDocSaved } from "@/lib/utils/auto-gen-doc";
import DateInput from "@/components/shared/date-input";
import { vatModeOf, vatFlagsOf, type VatMode } from "@/components/shared/vat-mode-picker";
import {
  blockEnterSubmit,
  DocCustomerBlock,
  DocFootGrid,
  DocFormBottomBar,
  DocFormSheet,
  DocFormTopBar,
  docWhtRows,
  DocHeadGrid,
  DocMetaRow,
  DocOption,
  DocOptionsRow,
  DocPriceTypeSelect,
  DocSectionTitle,
  DocSummary,
  DocTotalHero,
  type PriceType,
} from "@/components/documents/doc-form-layout";

// ราคาสินค้า (layout ใหม่) ⇔ โหมด VAT เดิม (none / exclusive / included)
const priceTypeOf = (m: VatMode): PriceType => (m === "included" ? "inclusive" : m);
const vatModeOfPriceType = (p: PriceType): VatMode => (p === "inclusive" ? "included" : p);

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
  /** UNIT-01: หน่วย (ไม่บังคับ) */
  unit?: string;
  unitPrice: number;
  discountPercent: number;
  notes: string;
}

const newLineId = () => Math.random().toString(36).slice(2, 9);

export interface InitialBillingData {
  billingId: string;
  /** เลขที่เอกสาร (แก้ไข) — ใบเสร็จ = เลขใบเสร็จ */
  docNumber?: string;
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
    /** UNIT-01: หน่วย (ไม่บังคับ) */
    unit?: string;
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
  const utils = trpc.useUtils();
  const customersQuery = trpc.customer.list.useQuery();
  const eventsQuery = trpc.event.list.useQuery();
  const branchesQuery = trpc.branch.list.useQuery();
  const profileQuery = trpc.user.myProfile.useQuery(undefined, { enabled: mode === "create" });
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
        unit: (l.unit || "").trim(),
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

  // LEAVE-01: ออกจากหน้าโดยยังไม่บันทึก → ถามก่อน
  const formRef = useRef<HTMLFormElement>(null);
  const guard = useLeaveGuard({
    formRef,
    value: { form, paymentMethod },
    note: resetReason
      ? "บันทึก = ออกเอกสารใหม่ด้วยเลขเดิม"
      : mode === "edit"
        ? undefined
        : `บันทึก = ออกเลข${isReceipt ? "ใบเสร็จรับเงิน" : "ใบวางบิล"}ทันที`,
    // LEAVE-04: สร้างใหม่ — รอค่า VAT ขององค์กร (ระบบเติมให้) ก่อนเริ่มนับว่าแก้ไข
    ready: mode !== "create" || !orgQuery.isLoading,
    backFallback: isReceipt ? "/receipts" : "/billings",
  });

  const submitLock = useRef(false);
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const leaveTo = guard.takeLeaveTarget(); // มาจากปุ่ม "บันทึกแล้วออก" (ต้องอ่านก่อน await)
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
        unit: (l.unit || "").trim(),
        unitPrice: l.unitPrice,
        discountPercent: l.discountPercent,
        notes: l.notes.trim() || undefined,
      })),
    };
    // NODRAFT-01: กันกดซ้ำก่อน re-render (บันทึก = ได้เลขเอกสาร) — ปล่อยเมื่อ error เท่านั้น (สำเร็จ = เปลี่ยนหน้า)
    if (submitLock.current) return;
    submitLock.current = true;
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
        guard.finish("/receipts", leaveTo);
        return;
      }
      if (mode === "edit" && initial) {
        const res = await updateMut.mutateAsync({ billingId: initial.billingId, ...payload });
        utils.billing.list.invalidate();
        utils.billing.getById.invalidate({ billingId: initial.billingId });
        // DOC-25: ย้ายวันที่ข้ามเดือนหลังมีเลขแล้ว → แจ้งว่าเลขยังเป็นของเดือนเดิม
        if (res.warning) void appAlert(res.warning);
        guard.finish(`/billings/${initial.billingId}`, leaveTo);
      } else {
        const result = await createMut.mutateAsync(payload);
        utils.billing.list.invalidate();
        guard.finish(`/billings/${result.billingId}`, leaveTo);
      }
    } catch (e) {
      submitLock.current = false;
      win?.close();
      setError(e instanceof Error ? e.message : "เกิดข้อผิดพลาด");
    }
  };

  const isLoading =
    createMut.isPending ||
    updateMut.isPending ||
    receiptMut.isPending ||
    receiptUpdateMut.isPending;

  const title = isReceipt
    ? resetReason
      ? "รีเซ็ตเพื่อแก้ไขใบเสร็จรับเงิน"
      : mode === "edit"
        ? "แก้ไขใบเสร็จรับเงิน"
        : "สร้างใบเสร็จรับเงิน"
    : mode === "edit"
      ? "แก้ไขใบวางบิล"
      : "สร้างใบวางบิล";
  // RC-RESET: บันทึก = ออกใหม่ด้วยเลขเดิม
  const saveLabel = resetReason ? "บันทึกเอกสาร (เลขเดิม)" : "บันทึกเอกสาร";
  const closeHref =
    mode === "edit" && initial && !isReceipt ? `/billings/${initial.billingId}` : backHref;
  const sumLines = round2(totals.lineTotals.reduce((a, b) => a + b, 0));

  return (
    <div className="app-page">
      <form ref={formRef} onSubmit={handleSubmit} onKeyDown={blockEnterSubmit}>
        <DocFormTopBar
          icon={isReceipt ? "🧾" : "📄"}
          title={title}
          docNumber={mode === "edit" ? initial?.docNumber : undefined}
          numberHint={
            mode === "edit"
              ? "เลขที่เอกสารคงเดิม"
              : "ระบบออกเลขให้อัตโนมัติเมื่อกดบันทึก"
          }
          closeHref={closeHref}
          saveLabel={saveLabel}
          saving={isLoading}
        />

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

        <DocFormSheet>
          <DocHeadGrid
            left={
              <DocCustomerBlock
                customers={customers}
                value={form.customerId}
                onChange={handleCustomerChange}
                addressOf={(c) => c.billingAddress || c.address || ""}
                extra={
                  selectedCustomer && !isReceipt && selectedCustomer.paymentTerms ? (
                    <div className="docf-meta-hint" style={{ marginTop: "0.5rem" }}>
                      เครดิต: {selectedCustomer.paymentTerms}
                    </div>
                  ) : undefined
                }
              />
            }
            right={
              <>
                <DocTotalHero amount={totals.grandTotal} />
                <DocMetaRow label={isReceipt ? "วันที่รับเงิน" : "วันที่"} required>
                  <DateInput
                    value={form.docDate}
                    onChange={(v) => setForm({ ...form, docDate: v })}
                    className="app-input"
                  />
                </DocMetaRow>
                {isReceipt ? (
                  <DocMetaRow label="รับเงินโดย" required htmlFor="docf-payment-method">
                    <select
                      id="docf-payment-method"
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
                  </DocMetaRow>
                ) : (
                  <DocMetaRow label="ครบกำหนด" required>
                    <DateInput
                      value={form.dueDate}
                      onChange={(v) => setForm({ ...form, dueDate: v })}
                      className="app-input"
                    />
                  </DocMetaRow>
                )}
                {mode === "create" && branches.length > 0 && (
                  <DocMetaRow label="สาขาที่ออก" htmlFor="docf-branch">
                    <select
                      id="docf-branch"
                      value={form.branchId}
                      onChange={(e) => setForm({ ...form, branchId: e.target.value })}
                      className="app-select"
                    >
                      <option value="">สำนักงานใหญ่</option>
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>
                          สาขา {b.branchNumber} — {b.name}
                        </option>
                      ))}
                    </select>
                  </DocMetaRow>
                )}
                {mode === "create" && (
                  <DocMetaRow
                    label="ผู้จัดทำ"
                    hint={
                      <Link href="/account/profile" target="_blank" className="docf-link">
                        เปลี่ยนชื่อบนเอกสาร ↗
                      </Link>
                    }
                  >
                    <div className="docf-meta-static">{profileQuery.data?.effectiveDocumentName || "—"}</div>
                  </DocMetaRow>
                )}
              </>
            }
          />

          <DocOptionsRow>
            <DocOption label="โปรเจกต์" htmlFor="docf-event">
              <select
                id="docf-event"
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
            </DocOption>
            <DocOption label="ชื่องาน" htmlFor="docf-project">
              <input
                id="docf-project"
                type="text"
                value={form.projectName}
                onChange={(e) => setForm({ ...form, projectName: e.target.value })}
                className="app-input"
                maxLength={200}
                placeholder="ชื่อโครงการ / งาน"
              />
            </DocOption>
            <DocOption label="ราคาสินค้า" htmlFor="docf-price-type">
              <DocPriceTypeSelect
                allowNone
                value={priceTypeOf(vatModeOf(form.isVat, form.vatIncluded))}
                onChange={(p) => {
                  setVatTouched(true);
                  setForm({ ...form, ...vatFlagsOf(vatModeOfPriceType(p)) });
                }}
              />
            </DocOption>
          </DocOptionsRow>

          <DocSectionTitle>รายการสินค้า / บริการ</DocSectionTitle>
          <div className="docf-lines">
            <div style={{ overflowX: "auto" }}>
              <table className="app-table" style={{ minWidth: "720px" }}>
                <thead>
                  <tr>
                    <th style={{ width: "40px" }}>#</th>
                    <th>รายละเอียด</th>
                    <th style={{ width: "90px" }}>จำนวน</th>
                    <th style={{ width: "90px" }}>หน่วย</th>
                    <th style={{ width: "130px" }}>ราคา/หน่วย</th>
                    <th style={{ width: "90px" }}>ส่วนลด %</th>
                    <th style={{ width: "130px" }} className="text-right">
                      มูลค่า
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
                          onChange={(e) => updateLine(line.id, { description: e.target.value })}
                          className="app-input"
                          maxLength={500}
                          aria-label={`รายละเอียดรายการที่ ${idx + 1}`}
                        />
                      </td>
                      <td>
                        <input
                          type="number"
                          value={line.quantity}
                          onChange={(e) => updateLine(line.id, { quantity: parseFloat(e.target.value) || 0 })}
                          min={0}
                          step={0.01}
                          className="app-input num"
                          aria-label={`จำนวนรายการที่ ${idx + 1}`}
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          value={line.unit || ""}
                          onChange={(e) => updateLine(line.id, { unit: e.target.value })}
                          className="app-input"
                          placeholder="เช่น ชิ้น, งาน"
                          maxLength={20}
                          aria-label={`หน่วยรายการที่ ${idx + 1} (ไม่บังคับ)`}
                        />
                      </td>
                      <td>
                        <input
                          type="number"
                          value={line.unitPrice}
                          onChange={(e) => updateLine(line.id, { unitPrice: parseFloat(e.target.value) || 0 })}
                          min={0}
                          step={0.01}
                          className="app-input num"
                          aria-label={`ราคาต่อหน่วยรายการที่ ${idx + 1}`}
                        />
                      </td>
                      <td>
                        <input
                          type="number"
                          value={line.discountPercent}
                          onChange={(e) => updateLine(line.id, { discountPercent: parseFloat(e.target.value) || 0 })}
                          min={0}
                          max={100}
                          step={0.5}
                          className="app-input num"
                          aria-label={`ส่วนลดรายการที่ ${idx + 1}`}
                        />
                      </td>
                      <td className="text-right num">{formatTHB(totals.lineTotals[idx] || 0)}</td>
                      <td className="text-center">
                        <button
                          type="button"
                          onClick={() => removeLine(line.id)}
                          disabled={form.lines.length <= 1}
                          className="app-btn app-btn-ghost app-btn-icon app-btn-sm"
                          aria-label={`ลบรายการที่ ${idx + 1}`}
                          style={{ color: form.lines.length <= 1 ? "#cbd5e1" : "#dc2626" }}
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button type="button" onClick={addLine} className="app-btn app-btn-secondary app-btn-sm" style={{ marginTop: "0.75rem" }}>
              + เพิ่มรายการ
            </button>
          </div>

          <DocFootGrid
            left={
              <>
                <label className="docf-label" htmlFor="docf-notes">
                  หมายเหตุ
                </label>
                <textarea
                  id="docf-notes"
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  rows={4}
                  className="app-textarea"
                  maxLength={1000}
                />
                {!isReceipt && (
                  <>
                    <label className="docf-label" htmlFor="docf-terms" style={{ marginTop: "0.75rem" }}>
                      เงื่อนไขการชำระ
                    </label>
                    <textarea
                      id="docf-terms"
                      value={form.terms}
                      onChange={(e) => setForm({ ...form, terms: e.target.value })}
                      rows={3}
                      className="app-textarea"
                      maxLength={1000}
                    />
                  </>
                )}
              </>
            }
            right={
              <DocSummary
                rows={[
                  { key: "sum", label: "รวมเป็นเงิน", value: sumLines },
                  {
                    key: "disc",
                    label: "ส่วนลดท้ายบิล",
                    control: (
                      <input
                        type="number"
                        value={form.discountAmount}
                        onChange={(e) => setForm({ ...form, discountAmount: parseFloat(e.target.value) || 0 })}
                        min={0}
                        step={0.01}
                        className="app-input num"
                        aria-label="ส่วนลดท้ายบิล (บาท)"
                      />
                    ),
                  },
                  ...(form.isVat
                    ? [
                        { key: "base", label: "มูลค่าที่คำนวณภาษี", value: totals.subtotal, tone: "muted" as const },
                        { key: "vat", label: "ภาษีมูลค่าเพิ่ม 7%", value: totals.vatAmount },
                      ]
                    : []),
                ]}
                grand={totals.grandTotal}
                after={docWhtRows({
                  percent: form.whtPercent,
                  onChange: (v) => setForm((f) => ({ ...f, whtPercent: v })),
                  amount: totals.whtAmount,
                  net: totals.amountReceivable,
                })}
              />
            }
          />
        </DocFormSheet>

        <DocFormBottomBar closeHref={closeHref} saveLabel={saveLabel} saving={isLoading} />
      </form>
    </div>
  );
}
