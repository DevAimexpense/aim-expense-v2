"use client";

// ===========================================
// ฟอร์มเอกสารขาย — layout แบบ FlowAccount (Pim 22/12/2569)
// แถบหัว: ชื่อเอกสาร + เลขที่ · ปิดหน้าต่าง / บันทึกเอกสาร
// ส่วนหัวในการ์ด: ลูกค้าซ้าย · ยอดรวม + วันที่/ผู้จัดทำขวา · แถวตัวเลือก (โปรเจกต์ / โครงการ / ราคาสินค้า)
// ตาราง → หมายเหตุซ้าย + สรุปยอดขวา
// ใช้ร่วมกัน: ใบเสนอราคา · ใบวางบิล · ใบเสร็จรับเงิน · ใบกำกับภาษี
// ===========================================

import Link from "next/link";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { formatTHB } from "@/components/documents/doc-list-kit";

/**
 * NODRAFT-01: กด Enter ในช่องกรอกต้องไม่ส่งฟอร์ม — "บันทึกเอกสาร" = ออกเลขทันที (ลบเลขไม่ได้)
 * ต้องกดปุ่มบันทึกเท่านั้น · ใช้ที่ `<form onKeyDown={blockEnterSubmit}>` (textarea ขึ้นบรรทัดใหม่ได้ตามปกติ)
 */
export function blockEnterSubmit(e: KeyboardEvent<HTMLFormElement>) {
  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
  const t = e.target;
  if (t instanceof HTMLInputElement && t.type !== "submit" && t.type !== "button") e.preventDefault();
}

export function DocFormTopBar({
  icon,
  title,
  docNumber,
  numberHint,
  closeHref,
  saveLabel,
  saving,
  saveDisabled,
  saveTitle,
}: {
  icon: string;
  title: string;
  /** เลขที่เอกสาร (มีแล้ว) */
  docNumber?: string;
  /** แสดงแทนเลขที่เมื่อยังไม่มีเลข */
  numberHint?: string;
  closeHref: string;
  saveLabel: string;
  saving?: boolean;
  saveDisabled?: boolean;
  saveTitle?: string;
}) {
  return (
    <div className="docf-topbar">
      <div className="docf-topbar-title">
        <div className="docf-kind">
          <span aria-hidden>{icon}</span> {title}
        </div>
        {docNumber ? (
          <div className="docf-number mono">{docNumber}</div>
        ) : (
          <div className="docf-number-hint">{numberHint || "ระบบออกเลขที่ให้อัตโนมัติเมื่อบันทึก"}</div>
        )}
      </div>
      <div className="docf-topbar-actions">
        <Link href={closeHref} className="app-btn app-btn-secondary docf-btn">
          ปิดหน้าต่าง
        </Link>
        <button
          type="submit"
          className="app-btn app-btn-primary docf-btn docf-btn-save"
          disabled={saving || saveDisabled}
          title={saveTitle}
        >
          {saving ? (
            <>
              <span className="app-spinner" /> กำลังบันทึก...
            </>
          ) : (
            saveLabel
          )}
        </button>
      </div>
    </div>
  );
}

/** การ์ดหลักของฟอร์ม (ส่วนหัว + ตาราง + สรุป อยู่ในแผ่นเดียว) */
export function DocFormSheet({ children }: { children: ReactNode }) {
  return <div className="app-card docf-sheet">{children}</div>;
}

/** ส่วนหัว: ลูกค้า (ซ้าย) · ยอดรวม + ข้อมูลเอกสาร (ขวา) */
export function DocHeadGrid({ left, right }: { left: ReactNode; right: ReactNode }) {
  return (
    <div className="docf-head">
      <div className="docf-head-left">{left}</div>
      <div className="docf-head-right">{right}</div>
    </div>
  );
}

type CustomerLike = {
  customerId: string;
  customerName: string;
  taxId?: string;
  branchType?: string;
  branchNumber?: string;
  branchName?: string;
  address?: string;
  billingAddress?: string;
};

export function branchText(c?: Pick<CustomerLike, "branchType" | "branchNumber" | "branchName">): string {
  if (!c) return "";
  if (c.branchType === "Branch") {
    // BRANCH-NAME: แสดงเหมือนที่จะพิมพ์บนเอกสาร "สาขาที่ 00001 คลองเตย"
    const name = (c.branchName || "").trim();
    return c.branchNumber ? `สาขาที่ ${c.branchNumber}${name ? ` ${name}` : ""}` : "สาขา";
  }
  if (c.branchType === "HQ") return "สำนักงานใหญ่";
  return "";
}

/**
 * ลูกค้า: เลือกจากรายการ + ข้อมูลที่จะพิมพ์บนเอกสาร (ที่อยู่ · เลขผู้เสียภาษี · สาขา) แบบช่องเรียงต่อกัน
 * ข้อมูลลูกค้าแก้ที่หน้า /customers (เอกสาร snapshot จากข้อมูลลูกค้าตอนบันทึก)
 */
export function DocCustomerBlock({
  customers,
  value,
  onChange,
  addressOf,
  onAddNew,
  warning,
  extra,
}: {
  customers: CustomerLike[];
  value: string;
  onChange: (customerId: string) => void;
  /** ที่อยู่ที่จะพิมพ์ (ใบกำกับ = ที่อยู่ตาม ภ.พ.20 · ใบวางบิล = ที่อยู่ส่งบิล) */
  addressOf?: (c: CustomerLike) => string;
  /** มีปุ่มเพิ่มลูกค้าในหน้า (เช่น modal ของใบเสนอราคา) — ไม่มี = ลิงก์ไป /customers */
  onAddNew?: () => void;
  /** ข้อความเตือนใต้ข้อมูลลูกค้า (เช่น ขาดเลขผู้เสียภาษี) */
  warning?: string | null;
  extra?: ReactNode;
}) {
  const c = customers.find((x) => x.customerId === value);
  const address = c ? (addressOf ? addressOf(c) : c.address || c.billingAddress || "") : "";
  return (
    <div className="docf-customer">
      <div className="docf-field-head">
        <label className="docf-label docf-required" htmlFor="docf-customer">
          ชื่อลูกค้า
        </label>
        {onAddNew ? (
          <button type="button" className="docf-link" onClick={onAddNew}>
            + เพิ่มลูกค้าใหม่
          </button>
        ) : (
          <Link href="/customers" target="_blank" className="docf-link">
            + เพิ่ม/แก้ไขลูกค้า ↗
          </Link>
        )}
      </div>
      <select id="docf-customer" value={value} onChange={(e) => onChange(e.target.value)} className="app-select">
        <option value="">เลือกลูกค้า</option>
        {customers.map((x) => (
          <option key={x.customerId} value={x.customerId}>
            {x.customerName}
            {x.taxId ? ` (${x.taxId})` : ""}
          </option>
        ))}
      </select>
      <div className="docf-label" style={{ marginTop: "0.75rem" }}>
        ที่อยู่
      </div>
      <div className="docf-stack" aria-live="polite">
        <div className={`docf-stack-cell docf-stack-address${address ? "" : " is-empty"}`}>
          {address || "รายละเอียดที่อยู่"}
        </div>
        <div className={`docf-stack-cell${c?.taxId ? "" : " is-empty"}`}>
          {c?.taxId ? (
            <>
              <span className="docf-stack-key">เลขประจำตัวผู้เสียภาษี</span> <span className="mono">{c.taxId}</span>
            </>
          ) : (
            "เลขประจำตัวผู้เสียภาษี"
          )}
        </div>
        <div className={`docf-stack-cell${c && branchText(c) ? "" : " is-empty"}`}>
          {c && branchText(c) ? branchText(c) : "สำนักงาน/สาขาเลขที่"}
        </div>
      </div>
      {warning && <div className="docf-warn">⚠️ {warning}</div>}
      {extra}
    </div>
  );
}

/** ยอดรวมตัวใหญ่ด้านขวา */
export function DocTotalHero({ amount, label = "จำนวนเงินรวมทั้งสิ้น" }: { amount: number; label?: string }) {
  return (
    <div className="docf-hero">
      <div className="docf-hero-label">{label}</div>
      <div className="docf-hero-amount num">{formatTHB(amount)}</div>
    </div>
  );
}

/** แถว label : ช่องกรอก (ด้านขวาของส่วนหัว) */
export function DocMetaRow({
  label,
  required,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  required?: boolean;
  htmlFor?: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="docf-meta-row">
      <label className={`docf-meta-label${required ? " docf-required" : ""}`} htmlFor={htmlFor}>
        {label}:
      </label>
      <div className="docf-meta-value">
        {children}
        {hint && <div className="docf-meta-hint">{hint}</div>}
      </div>
    </div>
  );
}

/** แถวตัวเลือกใต้ส่วนหัว (โปรเจกต์ · ชื่อโครงการ · ราคาสินค้า) */
export function DocOptionsRow({ children }: { children: ReactNode }) {
  return <div className="docf-options">{children}</div>;
}

export function DocOption({
  label,
  htmlFor,
  wide,
  children,
}: {
  label: string;
  htmlFor?: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`docf-option${wide ? " is-wide" : ""}`}>
      <label className="docf-option-label" htmlFor={htmlFor}>
        {label}:
      </label>
      <div className="docf-option-control">{children}</div>
    </div>
  );
}

/**
 * ราคาสินค้า: ไม่รวมภาษี / รวมภาษี (/ ไม่มี VAT สำหรับเอกสารที่เลือกได้)
 * value: "exclusive" | "inclusive" | "none"
 */
export type PriceType = "exclusive" | "inclusive" | "none";
export function DocPriceTypeSelect({
  value,
  onChange,
  allowNone,
  id = "docf-price-type",
}: {
  value: PriceType;
  onChange: (v: PriceType) => void;
  allowNone?: boolean;
  id?: string;
}) {
  return (
    <select id={id} className="app-select" value={value} onChange={(e) => onChange(e.target.value as PriceType)}>
      <option value="exclusive">ราคาไม่รวมภาษี</option>
      <option value="inclusive">ราคารวมภาษี</option>
      {allowNone && <option value="none">ไม่มีภาษีมูลค่าเพิ่ม</option>}
    </select>
  );
}

/** หัวข้อส่วนในแผ่นฟอร์ม (รายการ / หมายเหตุ) */
export function DocSectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="docf-section-title">
      <span>{children}</span>
      {aside}
    </div>
  );
}

/** ส่วนท้าย: หมายเหตุ (ซ้าย) · สรุปยอด (ขวา) */
export function DocFootGrid({ left, right }: { left: ReactNode; right: ReactNode }) {
  return (
    <div className="docf-foot">
      <div className="docf-foot-left">{left}</div>
      <div className="docf-foot-right">{right}</div>
    </div>
  );
}

export type SummaryRow =
  | { key: string; label: ReactNode; value: number; tone?: "muted" | "negative" }
  | { key: string; label: ReactNode; control: ReactNode };

/** สรุปยอด — แถวสุดท้าย (grand) เป็นยอดรวมทั้งสิ้น */
export function DocSummary({ rows, grandLabel = "จำนวนเงินรวมทั้งสิ้น", grand, after }: {
  rows: SummaryRow[];
  grandLabel?: string;
  grand: number;
  /** แถวหลังยอดรวม (เช่น หัก ณ ที่จ่าย / ยอดชำระ) */
  after?: SummaryRow[];
}) {
  const render = (r: SummaryRow) => (
    <div key={r.key} className="docf-sum-row">
      <span className="docf-sum-label">{r.label}</span>
      {"control" in r ? (
        <span className="docf-sum-control">{r.control}</span>
      ) : (
        <span className={`docf-sum-value num${r.tone === "negative" ? " is-negative" : r.tone === "muted" ? " is-muted" : ""}`}>
          {r.tone === "negative" && r.value > 0 ? "−" : ""}
          {formatTHB(r.value)}
        </span>
      )}
    </div>
  );
  return (
    <div className="docf-summary">
      {rows.map(render)}
      <div className="docf-sum-row docf-sum-grand">
        <span className="docf-sum-label">{grandLabel}</span>
        <span className="docf-sum-value num">{formatTHB(grand)}</span>
      </div>
      {after?.map(render)}
    </div>
  );
}

/** อัตราหัก ณ ที่จ่ายที่ใช้บ่อย (ค่าบริการ 3% · ขนส่ง 1% · โฆษณา 2% · ค่าเช่า 5% …) */
export const WHT_RATES = [1, 1.5, 2, 3, 5, 10, 15];

/** ค่า % ที่กรอกเองใช้ได้ไหม (0 < % ≤ 15 — เพดานเดียวกับ server) */
export function parseWhtPercent(text: string): number | null {
  const n = parseFloat(text.replace(",", "."));
  if (!Number.isFinite(n) || n <= 0 || n > 15) return null;
  return Math.round(n * 100) / 100;
}

/**
 * TI-WHT: ติ๊ก "หัก ณ ที่จ่าย" + เลือก % — ใช้ร่วมกันใบวางบิล / ใบกำกับภาษี
 * อัตราที่ใช้บ่อยเลือกจากรายการ · อัตราอื่น (เช่น 0.5%, 2.5%) เลือก "อื่น ๆ" แล้วพิมพ์เอง (TI-WHT-01)
 */
export function DocWhtControl({ value, onChange }: { value: number; onChange: (pct: number) => void }) {
  const last = useRef(value > 0 ? value : 3); // ติ๊กออกแล้วติ๊กใหม่ = กลับเป็น % เดิม
  if (value > 0) last.current = value;
  const [customPicked, setCustomPicked] = useState(false);
  const custom = value > 0 && (customPicked || !WHT_RATES.includes(value));
  const [text, setText] = useState(value > 0 ? String(value) : "");
  // ค่าเปลี่ยนจากภายนอก (เลือกลูกค้า / ติ๊กใหม่) → ช่องพิมพ์ตาม · ระหว่างพิมพ์ค่าไม่ครบ (ว่าง, "2.") ไม่ทับ
  useEffect(() => {
    if (value > 0 && parseWhtPercent(text) !== value) setText(String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const textValid = parseWhtPercent(text) !== null;
  return (
    <span className="docf-wht">
      <label className="docf-wht-check">
        <input type="checkbox" checked={value > 0} onChange={(e) => onChange(e.target.checked ? last.current : 0)} />
        หัก ณ ที่จ่าย
      </label>
      {value > 0 && (
        <select
          value={custom ? "other" : String(value)}
          onChange={(e) => {
            if (e.target.value === "other") {
              setCustomPicked(true);
              setText(String(value));
              return;
            }
            setCustomPicked(false);
            onChange(parseFloat(e.target.value) || 0);
          }}
          className="app-select docf-wht-select"
          aria-label="อัตราหัก ณ ที่จ่าย (%)"
        >
          {WHT_RATES.map((r) => (
            <option key={r} value={String(r)}>
              {r}%
            </option>
          ))}
          <option value="other">อื่น ๆ…</option>
        </select>
      )}
      {custom && (
        <span className="docf-wht-custom">
          <input
            type="text"
            inputMode="decimal"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              const n = parseWhtPercent(e.target.value);
              if (n !== null) onChange(n);
            }}
            onBlur={() => !textValid && setText(String(value))}
            className="app-input num docf-wht-input"
            aria-label="อัตราหัก ณ ที่จ่าย (%) กรอกเอง"
            aria-invalid={!textValid}
            title="0.01–15"
          />
          %
        </span>
      )}
    </span>
  );
}

/** แถวสรุปยอดหลังยอดรวม: หัก ณ ที่จ่าย (−ยอด) + ยอดชำระ */
export function docWhtRows({
  percent,
  onChange,
  amount,
  net,
  netLabel = "ยอดชำระ",
}: {
  percent: number;
  onChange: (pct: number) => void;
  amount: number;
  net: number;
  netLabel?: string;
}): SummaryRow[] {
  return [
    { key: "wht", label: <DocWhtControl value={percent} onChange={onChange} />, value: amount, tone: "negative" },
    ...(percent > 0 ? [{ key: "net", label: netLabel, value: net }] : []),
  ];
}

/** ปุ่มบันทึกท้ายฟอร์ม (ฟอร์มยาว ไม่ต้องเลื่อนขึ้นไปกดด้านบน) */
export function DocFormBottomBar({
  closeHref,
  saveLabel,
  saving,
  saveDisabled,
}: {
  closeHref: string;
  saveLabel: string;
  saving?: boolean;
  saveDisabled?: boolean;
}) {
  return (
    <div className="docf-bottombar">
      <Link href={closeHref} className="app-btn app-btn-secondary docf-btn">
        ปิดหน้าต่าง
      </Link>
      <button type="submit" className="app-btn app-btn-primary docf-btn docf-btn-save" disabled={saving || saveDisabled}>
        {saving ? (
          <>
            <span className="app-spinner" /> กำลังบันทึก...
          </>
        ) : (
          saveLabel
        )}
      </button>
    </div>
  );
}
