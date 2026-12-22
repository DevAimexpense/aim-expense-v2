"use client";

import { appAlert } from "@/components/ui/app-dialog";

import { roundMoney } from "@/lib/money";
import { useEffect, useMemo, useRef, useState } from "react";
import { todayBangkok } from "@/lib/utils/date";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { trpc } from "@/lib/trpc/client";
import DateInput from "@/components/shared/date-input";
import {
  blockEnterSubmit,
  DocCustomerBlock,
  DocFootGrid,
  DocFormBottomBar,
  DocFormSheet,
  DocFormTopBar,
  DocHeadGrid,
  DocMetaRow,
  DocOption,
  DocOptionsRow,
  DocPriceTypeSelect,
  DocSectionTitle,
  DocSummary,
  DocTotalHero,
} from "@/components/documents/doc-form-layout";

const round2 = roundMoney; // RPT-09

function computeTotalsClient(
  lines: { quantity: number; unitPrice: number; discountPercent: number }[],
  vatIncluded: boolean,
  discountAmount: number,
) {
  const lineTotals = lines.map((l) =>
    round2(l.quantity * l.unitPrice * (1 - l.discountPercent / 100)),
  );
  const sumLines = lineTotals.reduce((a, b) => a + b, 0);

  let subtotal: number;
  let vatAmount: number;
  let grandTotal: number;
  if (vatIncluded) {
    grandTotal = round2(sumLines - discountAmount);
    vatAmount = round2((grandTotal * 7) / 107);
    subtotal = round2(grandTotal - vatAmount);
  } else {
    subtotal = round2(sumLines - discountAmount);
    vatAmount = round2(subtotal * 0.07);
    grandTotal = round2(subtotal + vatAmount);
  }
  return { lineTotals, subtotal, vatAmount, grandTotal };
}

const formatTHB = (n: number) =>
  n.toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const emptyLine = () => ({
  description: "",
  expenseNature: "service" as "goods" | "service",
  quantity: 1,
  unitPrice: 0,
  discountPercent: 0,
  notes: "",
});

function todayISO() {
  return todayBangkok();
}

interface LineState {
  id: string;
  description: string;
  expenseNature: "goods" | "service";
  quantity: number;
  unitPrice: number;
  discountPercent: number;
  notes: string;
}

const newLineId = () => Math.random().toString(36).slice(2, 9);

export interface InitialTaxInvoiceData {
  taxInvoiceId: string;
  /** เลขที่เอกสาร (ร่างที่มีเลข / ใบที่ออกแล้ว) */
  docNumber?: string;
  customerId: string;
  docDate: string;
  projectName: string;
  eventId: string;
  vatIncluded: boolean;
  discountAmount: number;
  notes: string;
  lines: {
    description: string;
    expenseNature: "goods" | "service";
    quantity: number;
    unitPrice: number;
    discountPercent: number;
    notes: string;
  }[];
}

interface Props {
  mode: "create" | "edit";
  initial?: InitialTaxInvoiceData;
  fromBilling?: string | null;
  fromQuotation?: string | null;
  /** TI-RESET: เหตุผลที่แก้ใบที่ออกแล้ว — บันทึก = ออกใหม่ด้วยเลขเดิมทันที */
  resetReason?: string;
  /** TI-RESET: เลขเดิมของใบที่ออกแล้ว (แสดงบนหน้า/ปุ่ม) */
  reissueNumber?: string;
}

type FormState = {
  customerId: string;
  branchId: string;
  docDate: string;
  projectName: string;
  eventId: string;
  vatIncluded: boolean;
  discountAmount: number;
  notes: string;
  lines: LineState[];
};

function toForm(d?: Omit<InitialTaxInvoiceData, "taxInvoiceId" | "docNumber" | "docDate"> & { docDate?: string }): FormState {
  return {
    customerId: d?.customerId || "",
    branchId: "",
    docDate: d?.docDate || todayISO(),
    projectName: d?.projectName || "",
    eventId: d?.eventId || "",
    vatIncluded: d?.vatIncluded ?? false,
    discountAmount: d?.discountAmount || 0,
    notes: d?.notes || "",
    lines: (d?.lines?.length ? d.lines : [emptyLine()]).map((l) => ({ id: newLineId(), ...l })),
  };
}

export function NewTaxInvoiceClient({
  mode,
  initial,
  fromBilling,
  fromQuotation,
  resetReason,
  reissueNumber,
}: Props) {
  const router = useRouter();
  const utils = trpc.useUtils();
  const customersQuery = trpc.customer.list.useQuery();
  const eventsQuery = trpc.event.list.useQuery();
  const branchesQuery = trpc.branch.list.useQuery();
  const profileQuery = trpc.user.myProfile.useQuery(undefined, { enabled: mode === "create" });
  const customers = customersQuery.data || [];
  const events = eventsQuery.data || [];
  const branches = branchesQuery.data || [];

  const createMut = trpc.taxInvoice.create.useMutation();
  const updateMut = trpc.taxInvoice.update.useMutation();

  // สร้างจากใบวางบิล/ใบเสนอราคา: เติมข้อมูลในฟอร์มให้ตรวจก่อน แล้วกด "บันทึกเอกสาร" = ออกเลข (ไม่สร้างร่างล่วงหน้า)
  const fromSource = !!(fromBilling || fromQuotation);
  const prefill = trpc.taxInvoice.prefill.useQuery(
    { billingId: fromBilling || undefined, quotationId: fromQuotation || undefined },
    { enabled: fromSource, retry: false, refetchOnWindowFocus: false },
  );
  const [form, setForm] = useState<FormState>(() => toForm(initial));
  const prefilledRef = useRef(false);
  useEffect(() => {
    const d = prefill.data;
    if (!d || prefilledRef.current) return;
    if (d.existingTaxInvoiceId) {
      router.replace(`/tax-invoices/${d.existingTaxInvoiceId}`); // SALE-05: ต้นทางนี้มีใบกำกับแล้ว → เปิดใบเดิม
      return;
    }
    if (d.data) {
      prefilledRef.current = true;
      setForm(toForm(d.data));
    }
  }, [prefill.data, router]);

  const [error, setError] = useState<string | null>(null);

  const selectedCustomer = customers.find((c) => c.customerId === form.customerId);

  const totals = useMemo(
    () => computeTotalsClient(form.lines, form.vatIncluded, form.discountAmount),
    [form.lines, form.vatIncluded, form.discountAmount],
  );
  const sumLines = round2(totals.lineTotals.reduce((a, b) => a + b, 0));

  const updateLine = (id: string, patch: Partial<LineState>) => {
    setForm((f) => ({
      ...f,
      lines: f.lines.map((l) => (l.id === id ? { ...l, ...patch } : l)),
    }));
  };
  const addLine = () => {
    setForm((f) => ({ ...f, lines: [...f.lines, { id: newLineId(), ...emptyLine() }] }));
  };
  const removeLine = (id: string) => {
    setForm((f) =>
      f.lines.length > 1
        ? { ...f, lines: f.lines.filter((l) => l.id !== id) }
        : f,
    );
  };

  const validate = (): string | null => {
    if (!form.customerId) return "กรุณาเลือกลูกค้า";
    if (!form.docDate) return "กรุณาระบุวันที่ออก";
    if (form.docDate > todayISO()) return "ไม่สามารถออกล่วงหน้า (วันที่ในอนาคต)";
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
    if (selectedCustomer && !selectedCustomer.taxId)
      return "ลูกค้านี้ไม่มีเลขประจำตัวผู้เสียภาษี — เพิ่มที่หน้าลูกค้าก่อน จึงจะออกใบกำกับภาษีได้";
    return null;
  };

  const submitLock = useRef(false);
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const v = validate();
    if (v) {
      setError(v);
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const payload = {
      docDate: form.docDate,
      customerId: form.customerId,
      branchId: form.branchId || undefined,
      eventId: form.eventId || undefined,
      projectName: form.projectName.trim() || undefined,
      vatIncluded: form.vatIncluded,
      discountAmount: form.discountAmount,
      notes: form.notes.trim() || undefined,
      lines: form.lines.map((l) => ({
        description: l.description.trim(),
        expenseNature: l.expenseNature,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discountPercent: l.discountPercent,
        notes: l.notes.trim() || undefined,
      })),
    };
    // NODRAFT-01: กันกดซ้ำก่อน re-render (บันทึก = ได้เลขเอกสาร) — ปล่อยเมื่อ error เท่านั้น (สำเร็จ = เปลี่ยนหน้า)
    if (submitLock.current) return;
    submitLock.current = true;
    try {
      let id: string;
      let r: { docNumber: string; warning?: string };
      if (mode === "edit" && initial) {
        // ใบที่ออกแล้ว (รีเซ็ต) = เขียนทับเลขเดิม · ร่างค้าง = แก้แล้วออกเลขทันที
        r = await updateMut.mutateAsync({
          taxInvoiceId: initial.taxInvoiceId,
          resetReason,
          issue: !resetReason,
          ...payload,
        });
        id = initial.taxInvoiceId;
      } else {
        // บันทึกเอกสาร = ออกเลขทันที (Pim 22/12/2569 — ไม่มีร่าง)
        const res = await createMut.mutateAsync({
          ...payload,
          sourceBillingId: fromBilling || undefined,
          sourceQuotationId: fromQuotation || undefined,
          issue: true,
        });
        r = res;
        id = res.taxInvoiceId;
      }
      utils.taxInvoice.list.invalidate();
      utils.taxInvoice.getById.invalidate({ taxInvoiceId: id });
      if (fromBilling) utils.billing.invalidate();
      // CTRL-13: งวด ภ.พ.30 ที่ยื่นไปแล้ว → เตือน (เด้งเฉพาะมีคำเตือน — DLG-01)
      if (r.warning) void appAlert(`บันทึกใบกำกับภาษี ${r.docNumber} แล้ว\n\n⚠️ ${r.warning}`);
      router.push(`/tax-invoices/${id}`);
    } catch (e) {
      submitLock.current = false;
      setError(e instanceof Error ? e.message : "เกิดข้อผิดพลาด");
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const isLoading = createMut.isPending || updateMut.isPending;

  if (fromSource && !prefilledRef.current) {
    const label = fromBilling ? "ใบวางบิล" : "ใบเสนอราคา";
    return (
      <div className="app-page">
        <div className="app-card">
          <p style={{ fontSize: "0.875rem", color: prefill.error ? "#b91c1c" : "#64748b", margin: 0 }}>
            {prefill.error
              ? `สร้างใบกำกับภาษีจาก${label}ไม่ได้: ${prefill.error.message}`
              : `กำลังดึงข้อมูลจาก${label}…`}
          </p>
          {prefill.error && (
            <Link href="/tax-invoices" className="app-btn app-btn-secondary" style={{ marginTop: "0.75rem" }}>
              ← กลับ
            </Link>
          )}
        </div>
      </div>
    );
  }

  const customerWarning =
    selectedCustomer && !selectedCustomer.taxId
      ? "ลูกค้านี้ไม่มีเลขประจำตัวผู้เสียภาษี — ใบกำกับภาษีต้องมี เพิ่มที่หน้าลูกค้าก่อน"
      : null;
  const docNumber = reissueNumber || initial?.docNumber || "";
  const saveLabel = reissueNumber ? `บันทึกเอกสาร (เลขเดิม)` : "บันทึกเอกสาร";
  const closeHref = initial ? `/tax-invoices/${initial.taxInvoiceId}` : "/tax-invoices";
  const sourceLabel = fromBilling
    ? `ใบวางบิล ${prefill.data?.data?.sourceDocNumber || ""}`
    : fromQuotation
      ? `ใบเสนอราคา ${prefill.data?.data?.sourceDocNumber || ""}`
      : "";

  return (
    <div className="app-page">
      <form onSubmit={handleSubmit} onKeyDown={blockEnterSubmit}>
        <DocFormTopBar
          icon="🧮"
          title={reissueNumber ? "รีเซ็ตเพื่อแก้ไขใบกำกับภาษี" : mode === "edit" ? "แก้ไขใบกำกับภาษี" : "สร้างใบกำกับภาษี"}
          docNumber={docNumber}
          numberHint="ระบบออกเลขใบกำกับภาษีให้อัตโนมัติเมื่อกดบันทึก (เรียงต่อเนื่องรายเดือน)"
          closeHref={closeHref}
          saveLabel={saveLabel}
          saving={isLoading}
          saveDisabled={!!customerWarning}
          saveTitle={customerWarning || undefined}
        />

        {reissueNumber && (
          <div className="docf-warn" style={{ marginBottom: "1rem", background: "#eff6ff", borderColor: "#bfdbfe", color: "#1e3a8a" }}>
            🔄 บันทึกแล้วออกใบใหม่ด้วยเลขเดิม {reissueNumber} ทันที · วันที่ต้องอยู่ในเดือนเดิม · เหตุผล: {resetReason || "—"}
          </div>
        )}
        {error && <div className="app-error-msg">{error}</div>}

        <DocFormSheet>
          <DocHeadGrid
            left={
              <DocCustomerBlock
                customers={customers}
                value={form.customerId}
                onChange={(id) => setForm({ ...form, customerId: id })}
                addressOf={(c) => c.address || c.billingAddress || ""}
                warning={customerWarning}
              />
            }
            right={
              <>
                <DocTotalHero amount={totals.grandTotal} />
                <DocMetaRow
                  label="วันที่"
                  required
                  hint="วันส่งมอบสินค้า/ให้บริการเสร็จ · ห้ามเป็นวันในอนาคต"
                >
                  <DateInput
                    value={form.docDate}
                    onChange={(v) => setForm({ ...form, docDate: v })}
                    max={todayISO()}
                    className="app-input"
                  />
                </DocMetaRow>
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
                {sourceLabel && (
                  <DocMetaRow label="อ้างอิง">
                    <div className="docf-meta-static mono">{sourceLabel}</div>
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
            <DocOption label="ราคาสินค้า">
              <DocPriceTypeSelect
                value={form.vatIncluded ? "inclusive" : "exclusive"}
                onChange={(v) => setForm({ ...form, vatIncluded: v === "inclusive" })}
              />
            </DocOption>
          </DocOptionsRow>

          <DocSectionTitle>รายการสินค้า / บริการ</DocSectionTitle>
          <div className="docf-lines">
            <div style={{ overflowX: "auto" }}>
              <table className="app-table" style={{ minWidth: "820px" }}>
                <thead>
                  <tr>
                    <th style={{ width: "40px" }}>#</th>
                    <th>รายละเอียด</th>
                    <th style={{ width: "110px" }}>ประเภท</th>
                    <th style={{ width: "90px" }}>จำนวน</th>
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
                        <select
                          value={line.expenseNature}
                          onChange={(e) =>
                            updateLine(line.id, {
                              expenseNature: e.target.value as "goods" | "service",
                            })
                          }
                          className="app-select"
                          aria-label={`ประเภทรายการที่ ${idx + 1}`}
                        >
                          <option value="service">บริการ</option>
                          <option value="goods">สินค้า</option>
                        </select>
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
                  { key: "base", label: "มูลค่าที่คำนวณภาษี", value: totals.subtotal, tone: "muted" },
                  { key: "vat", label: "ภาษีมูลค่าเพิ่ม 7%", value: totals.vatAmount },
                ]}
                grand={totals.grandTotal}
              />
            }
          />
        </DocFormSheet>

        <DocFormBottomBar
          closeHref={closeHref}
          saveLabel={saveLabel}
          saving={isLoading}
          saveDisabled={!!customerWarning}
        />
      </form>
    </div>
  );
}
