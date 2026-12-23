// ===========================================
// PAY-BOX (Pim 23/12/2569): กล่องรับเงินท้ายเอกสารที่เป็นใบเสร็จ
//   (ใบเสร็จรับเงิน · ใบเสร็จรับเงิน/ใบกำกับภาษี โหมดรวม)
//   ☐ เงินสด ☐ เช็ค ☐ โอนเงิน ☐ บัตรเครดิต — ติ๊กตามวิธีที่บันทึก · วันที่ / จำนวนเงินจากข้อมูลรับเงิน
//   ยังไม่บันทึกรับเงิน = กล่องว่างให้เขียนเอง · ธนาคาร/เลขที่ เว้นช่องให้เขียน (ระบบไม่เก็บบัญชีผู้จ่าย)
// ===========================================

import { formatDate } from "@/lib/utils/date";

const METHODS: { key: string; label: string }[] = [
  { key: "cash", label: "เงินสด" },
  { key: "cheque", label: "เช็ค" },
  { key: "transfer", label: "โอนเงิน" },
  { key: "creditCard", label: "บัตรเครดิต" },
];

const money = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function PaymentBox({
  method,
  paidDate,
  amount,
}: {
  /** transfer | cash | cheque | creditCard | other · ว่าง = ยังไม่รับเงิน */
  method?: string;
  /** YYYY-MM-DD */
  paidDate?: string;
  /** ยอดที่ได้รับ · 0/ไม่ส่ง = เว้นว่าง */
  amount?: number;
}) {
  const paid = !!method || (amount ?? 0) > 0;
  const other = !!method && !METHODS.some((m) => m.key === method);
  return (
    <div className="pay-box">
      <div className="pay-box-row">
        <span className="pay-box-note">การชำระเงินจะสมบูรณ์เมื่อบริษัทได้รับเงินเรียบร้อยแล้ว</span>
        <span className="pay-box-methods">
          {METHODS.map((m) => (
            <span key={m.key} className="pay-box-method">
              <span className={`pay-box-check${method === m.key ? " on" : ""}`} aria-label={method === m.key ? "เลือก" : undefined} />
              {m.label}
            </span>
          ))}
          {other && (
            <span className="pay-box-method">
              <span className="pay-box-check on" aria-label="เลือก" />อื่น ๆ
            </span>
          )}
        </span>
      </div>
      <div className="pay-box-row pay-box-fields">
        <span className="pay-box-field">
          ธนาคาร <span className="pay-box-blank" />
        </span>
        <span className="pay-box-field">
          เลขที่ <span className="pay-box-blank" />
        </span>
        <span className="pay-box-field">
          วันที่ <span className="pay-box-value">{paid && paidDate ? formatDate(paidDate) : ""}</span>
        </span>
        <span className="pay-box-field">
          จำนวนเงิน <span className="pay-box-value num">{paid && (amount ?? 0) > 0 ? money(amount as number) : ""}</span>
        </span>
      </div>
    </div>
  );
}

/** CSS ของกล่องรับเงิน — ใส่ใน SalesDocSheetStyle */
export const PAYMENT_BOX_CSS = `
  .doc-page > .pay-box { margin-top: auto; }
  .doc-page > .pay-box + .signatures { margin-top: 0; padding-top: 1rem; }
  .pay-box {
    border-top: 1px solid #cbd5e1;
    border-bottom: 1px solid #cbd5e1;
    padding: 0.5rem 0 0.625rem;
    font-size: 0.8125rem;
    color: #0f172a;
  }
  .pay-box-row { display: flex; align-items: center; justify-content: space-between; gap: 1rem; flex-wrap: wrap; }
  .pay-box-methods { display: inline-flex; gap: 1rem; }
  .pay-box-method { display: inline-block; white-space: nowrap; }
  /* inline-block + vertical-align (ไม่ใช้ flex) — html2canvas วางช่องติ๊กตรงแนวตัวหนังสือ */
  .pay-box-check {
    display: inline-block; position: relative; box-sizing: border-box; vertical-align: -0.2em; margin-right: 0.375rem;
    width: 0.95rem; height: 0.95rem; border: 1px solid #475569; border-radius: 0.2rem;
  }
  /* เครื่องหมายถูกวาดด้วยเส้น (ไม่ใช้ตัวอักษร ✓) — ตำแหน่งตรงกันทั้งหน้าจอและ PDF */
  .pay-box-check.on::after {
    content: ""; position: absolute; left: 0.28rem; top: 0.06rem;
    width: 0.24rem; height: 0.5rem; border: solid #0f172a; border-width: 0 2px 2px 0;
    transform: rotate(45deg);
  }
  /* html2canvas วางตัวหนังสือต่ำกว่าเบราว์เซอร์ ~0.3em → ขยับช่องติ๊กลงเฉพาะตอนถ่าย PDF */
  .pdf-capture .pay-box-check { top: 0.3em; }
  .pay-box-fields { margin-top: 0.625rem; justify-content: flex-start; gap: 1.25rem; }
  .pay-box-field { display: inline-flex; align-items: baseline; gap: 0.375rem; flex: 1; }
  .pay-box-blank, .pay-box-value {
    flex: 1; min-width: 4.5rem; border-bottom: 1px dotted #64748b; min-height: 1.1em;
    font-weight: 600; text-align: center;
  }
`;
