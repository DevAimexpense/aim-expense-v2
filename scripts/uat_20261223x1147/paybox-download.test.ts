// UAT PAY-BOX + DL-01 (Pim 23/12/2569: เลือก "ก." คงไฟล์ Drive เดิม + เพิ่มกล่องรับเงิน · ไฟล์ดาวน์โหลดบีบตามจอ)
// รัน: npx -y tsx scripts/<โฟลเดอร์นี้>/paybox-download.test.ts
import { readFileSync } from "node:fs";
(async () => {
  const { salesDocFingerprint, PAYMENT_BOX_SINCE } = await import("../../src/server/lib/sales-doc-fingerprint");
  const CASES: { name: string; got: unknown; want: unknown }[] = [];
  const t = (name: string, got: unknown, want: unknown) => CASES.push({ name, got, want });
  const src = (p: string) => readFileSync(p, "utf8");

  const lines = [{ LineNumber: "1", Description: "ค่าบริการ", Quantity: "1", UnitPrice: "75000", LineTotal: "75000" }];
  const ti = { TaxInvoiceID: "t1", DocNumber: "TI-2026-12-015", GrandTotal: "80250", Status: "issued" };
  const after = new Date(Date.parse(PAYMENT_BOX_SINCE) + 60_000).toISOString();
  const before = new Date(Date.parse(PAYMENT_BOX_SINCE) - 86_400_000).toISOString();
  const paid = (at: string) => ({ ...ti, PaidAmount: "78000", PaidDate: "2026-12-23", PaymentMethod: "transfer", PaymentRecordedAt: at });
  const fp = (row: Record<string, string>, box: boolean) => salesDocFingerprint("tax-invoice", row, lines, { paymentBox: box });

  // ---- ลายนิ้วมือ (เมื่อไหร่ต้องบันทึก PDF ใหม่ลง Drive) ----
  t("โหมดรวม · รับเงินหลังเปิดใช้กล่อง → ไฟล์ใหม่ (กล่องติ๊กวิธีรับเงิน)", fp(paid(after), true) !== fp(ti, true), true);
  t("โหมดรวม · แก้วิธีรับเงินภายหลัง → ไฟล์ใหม่", fp({ ...paid(after), PaymentMethod: "cash" }, true) !== fp(paid(after), true), true);
  t("โหมดรวม · รับเงินไว้ก่อนเปิดใช้ → ใช้ไฟล์เดิม (Pim เลือก ก.)", fp(paid(before), true), fp(ti, true));
  t("โหมดแยก (ใบกำกับไม่มีกล่อง) · รับเงิน → ใช้ไฟล์เดิมเหมือนเดิม", fp(paid(after), false), fp(ti, false));
  t("ไม่ส่งตัวเลือก = พฤติกรรมเดิม", salesDocFingerprint("tax-invoice", paid(after), lines), fp(ti, false));
  t("ใบเสร็จ: ข้อมูลรับเงินนับอยู่แล้ว (ไม่เปลี่ยน)", salesDocFingerprint("receipt", { ...ti, PaymentMethod: "cash" }, lines) !== salesDocFingerprint("receipt", { ...ti, PaymentMethod: "transfer" }, lines), true);
  const kinds = src("src/server/lib/sales-doc-kinds.ts");
  t("ตัวเลือกกล่องรับเงิน = ใบกำกับภาษีขององค์กรโหมดรวมเท่านั้น", /if \(kind !== "tax-invoice"\) return \{\};[\s\S]*readReceiptMode\(org\?\.settings\) === "combined"/.test(kinds), true);
  for (const p of ["src/app/api/documents/save-sales-pdf/route.ts", "src/app/api/documents/sales-pdf/route.ts"]) {
    const s = src(p);
    const calls = s.match(/salesDocFingerprint\([^;]*/g) || [];
    t(`${p.split("/").slice(-2, -1)[0]}: ทุกจุดคำนวณลายนิ้วมือส่งตัวเลือกองค์กร`, calls.length > 0 && calls.every((c) => c.includes("salesDocFingerprintOpts")), true);
  }

  // ---- หน้าเอกสาร ----
  const tiDoc = src("src/app/documents/tax-invoice/[id]/document.tsx");
  t("ใบกำกับภาษี: กล่องรับเงินเฉพาะโหมดรวม", /\{org\.combinedReceipt && \(\s*<PaymentBox/.test(tiDoc), true);
  t("ใบกำกับภาษี: ส่งข้อมูลรับเงินเมื่อบันทึกรับแล้วเท่านั้น", /parseFloat\(header\.PaidAmount\) > 0[\s\S]*paymentMethod: header\.PaymentMethod/.test(src("src/app/documents/tax-invoice/[id]/page.tsx")), true);
  t("ใบเสร็จ: กล่องรับเงินทุกใบ + วิธีรับเงินจากแถว", /\{receipt && <PaymentBox method=\{header\.paymentMethod\}/.test(src("src/app/documents/billing/[id]/document.tsx")) && /paymentMethod: header\.PaymentMethod/.test(src("src/app/documents/receipt/[id]/page.tsx")), true);
  const box = src("src/components/documents/payment-box.tsx");
  t("ช่องติ๊ก 4 แบบ + อื่น ๆ · เครื่องหมายถูกวาดด้วย CSS", ["cash", "cheque", "transfer", "creditCard"].every((k) => box.includes(`key: "${k}"`)) && /\.pay-box-check\.on::after/.test(box), true);

  // ---- DL-01: ไฟล์ดาวน์โหลด = ตัวสร้างเดียวกับ Drive/พิมพ์ · ไม่บีบตามจอ ----
  for (const k of ["quotation", "billing", "tax-invoice"]) {
    const d = src(`src/app/documents/${k}/[id]/document.tsx`);
    t(`${k}: ดาวน์โหลดใช้ buildDocPagesPdf (ไม่มี html2canvas ของตัวเอง)`, /await buildDocPagesPdf\(\)/.test(d) && !/html2canvas/.test(d), true);
  }
  const auto = src("src/lib/utils/sales-doc-autosave.ts");
  t("ถ่ายภาพเหมือนจอกว้าง (จอแคบไม่บีบ)", /windowWidth: Math\.max\(window\.innerWidth, 1280\)/.test(auto), true);
  t("หน้าเอกสารกว้าง A4 คงที่", /width: 210mm;\s*max-width: none;/.test(src("src/components/documents/sales-doc-sheet-style.tsx")), true);

  let fail = 0;
  for (const c of CASES) {
    const pass = JSON.stringify(c.got) === JSON.stringify(c.want);
    if (!pass) fail++;
    console.log(`${pass ? "✅" : "❌"} ${c.name}${pass ? "" : `\n     got  ${JSON.stringify(c.got)}\n     want ${JSON.stringify(c.want)}`}`);
  }
  console.log(`\nผ่าน ${CASES.length - fail} · ไม่ผ่าน ${fail}`);
  process.exit(fail ? 1 : 0);
})();
