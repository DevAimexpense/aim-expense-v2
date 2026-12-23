// ===========================================
// DOC-LOOK (Pim 23/12/2569): หน้าตาเอกสารขายทุกแบบ (ใบเสนอราคา · ใบวางบิล/ใบเสร็จ · ใบกำกับภาษี · ใบลด/เพิ่มหนี้)
//   • 1 ฉบับ = กระดาษ A4 พอดี 1 หน้า (สัดส่วน 210×297) — ไฟล์ PDF / พิมพ์ / Drive ได้หน้าเดียวกัน
//   • ไม่เติมแถวว่างในตาราง — มีกี่รายการแสดงเท่านั้น
//   • ช่องลงชื่ออยู่ท้ายกระดาษเสมอ (ไม่ลอยขึ้นมาตามจำนวนรายการ)
//   • ตารางเส้นบางแนวนอน หัวตารางไม่ถมสี (เบาตา + พิมพ์ประหยัดหมึก)
// วางหลัง <style> ของแต่ละหน้า → กติกานี้ทับของเดิม (specificity เท่ากัน ลำดับหลังชนะ)
// ===========================================

import { PAYMENT_BOX_CSS } from "./payment-box";
import { docAccentSoft } from "@/lib/doc-color";

/**
 * @param accent สีเดิมของเอกสารประเภทนี้
 * @param color DOC-COLOR: สีที่องค์กรเลือก (ตั้งค่า → สีเอกสาร) · null = ใช้ accent
 * สีหลักส่งให้ทั้งหน้าผ่าน --doc-accent / --doc-accent-soft (CSS ของแต่ละเอกสารอ้างตัวแปรนี้)
 */
export function SalesDocSheetStyle({ accent, color }: { accent: string; color?: string | null }) {
  const main = color || accent;
  const css = PAYMENT_BOX_CSS + `
      .doc-page {
        --doc-accent: ${main};
        --doc-accent-soft: ${docAccentSoft(main)};
        /* กว้าง A4 เสมอ (จอแคบเลื่อนดูด้านข้าง) — ไฟล์ PDF ที่ถ่ายจากหน้านี้จึงไม่ถูกบีบตามจอ */
        width: 210mm;
        max-width: none;
        aspect-ratio: 210 / 297;
        box-sizing: border-box;
        padding: 12mm 13mm 11mm;
        display: flex;
        flex-direction: column;
      }
      .doc-page > .signatures,
      .doc-page > .cn-sign {
        margin-top: auto;
        padding-top: 1.5rem;
      }
      .doc-page .empty-row { display: none; }
      .doc-table th {
        background: transparent;
        color: #0f172a;
        border: 0;
        border-top: 1.5px solid var(--doc-accent);
        border-bottom: 1px solid #cbd5e1;
        padding: 0.45rem 0.5rem;
        font-weight: 600;
      }
      .doc-table td {
        border: 0;
        border-bottom: 1px solid #e5e7eb;
        padding: 0.45rem 0.5rem;
        background: transparent;
      }
      .doc-table tbody tr:last-child td { border-bottom: 1px solid #cbd5e1; }
      .doc-table .qty-unit { color: #475569; }
      .amount-words {
        margin-bottom: 0.75rem;
        font-size: 0.8125rem;
        color: #334155;
      }
      /* PDF-01: html2canvas วาดตัวหนังสือไทยต่ำกว่าเบราว์เซอร์ ~0.3em → ป้าย "ต้นฉบับ/สำเนา" จมติดขอบล่าง
         (ใบลด/เพิ่มหนี้โดนตัด) · ดันขึ้นเฉพาะตอนถ่ายเป็น PDF (onclone ใส่ class pdf-capture) — หน้าจอ/พิมพ์ไม่เปลี่ยน */
      html.pdf-capture .copy-stamp { padding-bottom: 0.72em; }
      html.pdf-capture .cn-stamp { padding-bottom: 0.7em; }
      html.pdf-capture .paid-info { padding-top: 0.3rem; padding-bottom: 0.7rem; }
      /* PDF-03: ข้อความในตารางรายการจมชิดเส้นล่างใน PDF → ย้าย padding บนไปล่าง (ความสูงแถวเท่าเดิม) ให้อยู่กลางแถว */
      html.pdf-capture .doc-table th,
      html.pdf-capture .doc-table td { padding-top: 0; padding-bottom: 0.9rem; }
      html.pdf-capture .cn-table td { padding-top: 0.1rem; padding-bottom: 0.9rem; }
      html.pdf-capture .cn-box { padding-top: 0.35rem; padding-bottom: 0.9rem; }
      @media print {
        .doc-page {
          width: auto;
          padding: 0 4mm;
          aspect-ratio: auto;
          min-height: 272mm;
        }
      }
    `;
  // ใส่เป็น HTML ตรง ๆ — ข้อความใน <style> ปกติถูก escape (">" → &gt;) ทำให้ hydrate ไม่ตรง
  return <style dangerouslySetInnerHTML={{ __html: css }} />;
}
