// UAT เตือนออกจากหน้า (LEAVE-01) · หัก ณ ที่จ่ายบนใบกำกับภาษี (TI-WHT) · รับชำระในฟอร์มใบกำกับ (TI-PAY) · คลิกทั้งแถว (ROW-01)
// รัน: npx -y tsx scripts/uat_20261222x1833/leave-wht-row.test.ts
import { readFileSync } from "node:fs";
(async () => {
  const { leaveHrefFromClick } = await import("../../src/lib/hooks/use-leave-guard");
  const here = { origin: "https://aimexpense.com", pathname: "/tax-invoices/new", search: "?fromBilling=B1" };
  const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
  const a = (href: string, target = "", hasDownload = false) => ({ href, target, hasDownload });
  const read = (f: string) => readFileSync(f, "utf8");

  const ti = read("src/app/(app)/tax-invoices/new/new-tax-invoice-client.tsx");
  const tiRouter = read("src/server/routers/taxInvoice.router.ts");
  const headers = read("src/server/services/google-sheets.service.ts");
  const tiDoc = read("src/app/documents/tax-invoice/[id]/document.tsx");
  const forms = [
    "src/app/(app)/tax-invoices/new/new-tax-invoice-client.tsx",
    "src/app/(app)/billings/new/new-billing-client.tsx",
    "src/app/(app)/quotations/new/new-quotation-client.tsx",
  ].map(read);
  const lists: [string, RegExp][] = [
    ["src/app/(app)/billings/billings-client.tsx", /data-row-href=\{`\/billings\//],
    ["src/app/(app)/quotations/quotations-client.tsx", /data-row-href=\{`\/quotations\//],
    ["src/app/(app)/tax-invoices/tax-invoices-client.tsx", /data-row-href=\{`\/tax-invoices\//],
    ["src/app/(app)/receipts/receipts-client.tsx", /data-row-href=\{`\/documents\/receipt\//],
    ["src/app/(app)/credit-notes/credit-notes-client.tsx", /data-row-href=\{`\/documents\/credit-note\//],
    ["src/app/(app)/customers/customers-client.tsx", /rowOpen\(/],
    ["src/app/(app)/payees/page.tsx", /rowOpen\(/],
    ["src/app/(app)/events/page.tsx", /rowOpen\(/],
    ["src/app/(app)/payments/page.tsx", /rowOpen\(/],
    ["src/app/(app)/expenses/page.tsx", /rowOpen\(/],
  ];
  const tiHeaderBlock = headers.slice(headers.indexOf("[SHEET_TABS.TAX_INVOICES]: ["), headers.indexOf("[SHEET_TABS.TAX_INVOICE_LINES]: ["));

  const CASES: { name: string; got: unknown; want: unknown }[] = [
    // LEAVE-01
    { name: "LEAVE-01 คลิกเมนูไปหน้าอื่นในแอป → ถาม", got: leaveHrefFromClick(click, a("https://aimexpense.com/billings"), here), want: "/billings" },
    { name: "LEAVE-01 ปุ่มปิดหน้าต่าง (ลิงก์ในเว็บ) → ถาม", got: leaveHrefFromClick(click, a("/tax-invoices", "_self"), here), want: "/tax-invoices" },
    { name: "LEAVE-01 ลิงก์เปิดแท็บใหม่ → ไม่ถาม (หน้านี้ยังอยู่)", got: leaveHrefFromClick(click, a("/account/profile", "_blank"), here), want: null },
    { name: "LEAVE-01 Ctrl/⌘+คลิก → ไม่ถาม", got: leaveHrefFromClick({ ...click, metaKey: true }, a("/billings"), here), want: null },
    { name: "LEAVE-01 ลิงก์ดาวน์โหลด → ไม่ถาม", got: leaveHrefFromClick(click, a("/api/x.pdf", "", true), here), want: null },
    { name: "LEAVE-01 #anchor ในหน้าเดิม → ไม่ถาม", got: leaveHrefFromClick(click, a("/tax-invoices/new?fromBilling=B1#lines"), here), want: null },
    { name: "LEAVE-01 ออกนอกเว็บ → ให้ beforeunload ดูแล", got: leaveHrefFromClick(click, a("https://google.com/"), here), want: null },
    { name: "LEAVE-01 คลิกขวา/คลิกกลาง → ไม่ถาม", got: leaveHrefFromClick({ ...click, button: 1 }, a("/billings"), here), want: null },
    {
      name: "LEAVE-01 ฟอร์มเอกสารขายทั้ง 3 ใช้ guard: อ่านปลายทางก่อน await + ไปต่อด้วย guard.finish (ไม่ router.push ตรง)",
      got: forms.map((s) => /useLeaveGuard\(/.test(s) && /const leaveTo = guard\.takeLeaveTarget\(\)/.test(s) && /guard\.finish\(/.test(s) && !/router\.push\(`\//.test(s) && /ref=\{formRef\}/.test(s)),
      want: [true, true, true],
    },
    { name: "LEAVE-01 ใบลด/เพิ่มหนี้: เตือนได้ ไม่มีปุ่มบันทึกในหน้าต่าง (ต้องยืนยันยอดก่อนเสมอ)", got: /saveLabel: null/.test(read("src/app/(app)/credit-notes/new/new-credit-note-client.tsx")), want: true },
    { name: "LEAVE-01 หน้าต่าง: โฟกัสเริ่มที่ 'อยู่หน้านี้ต่อ' + Esc = อยู่ต่อ", got: /ref=\{stayRef\}[\s\S]*อยู่หน้านี้ต่อ/.test(read("src/components/ui/app-dialog.tsx")) && /done\("stay"\)/.test(read("src/components/ui/app-dialog.tsx")), want: true },

    // TI-WHT
    { name: "TI-WHT ชีตใบกำกับมีคอลัมน์ WHTPercent/WHTAmount (ต่อท้าย ไม่เลื่อนคอลัมน์เดิม)", got: /"PdfContentFor"[\s\S]*"WHTPercent",\s*\n\s*"WHTAmount"/.test(tiHeaderBlock), want: true },
    { name: "TI-WHT update ไม่ส่ง % = คงค่าเดิม (ไม่ล้าง WHT ของใบที่รีเซ็ต)", got: /input\.whtPercent \?\? \(parseFloat\(existing\.WHTPercent\) \|\| 0\)/.test(tiRouter), want: true },
    { name: "TI-WHT update เรียก ensureTabsCached (ชีตเก่าไม่มีคอลัมน์ = ค่าหายเงียบ)", got: /update: featureProcedure[\s\S]{0,900}ensureTabsCached/.test(tiRouter), want: true },
    { name: "TI-WHT ออกจากใบวางบิล: ใช้ % ตามใบวางบิล (ทั้งฟอร์มและใบคู่ใบเสร็จ)", got: [/whtPercent: input\.billingId\s*\?\s*parseFloat\(src\.WHTPercent\)/.test(tiRouter), /WHTPercent: parseFloat\(billing\.WHTPercent\)/.test(tiRouter)], want: [true, true] },
    { name: "TI-WHT พิมพ์ หัก ณ ที่จ่าย + ยอดชำระ บนใบกำกับ (เมื่อ > 0)", got: /whtPercent \?\? 0\) > 0[\s\S]*หัก ณ ที่จ่าย[\s\S]*ยอดชำระ/.test(tiDoc), want: true },
    { name: "TI-WHT คำว่า 'ยอดที่ลูกค้าจ่ายจริง' ไม่เหลือ (เปลี่ยนเป็น 'ยอดชำระ')", got: ["src/components/documents/doc-form-layout.tsx", "src/app/documents/billing/[id]/document.tsx", "src/app/documents/tax-invoice/[id]/document.tsx", "src/app/(app)/tax-invoices/[id]/tax-invoice-detail-client.tsx"].some((f) => read(f).includes("ยอดที่ลูกค้าจ่ายจริง")), want: false },
    { name: "TI-WHT ใบวางบิลกับใบกำกับใช้ตัวเลือกหัก ณ ที่จ่ายตัวเดียวกัน (docWhtRows)", got: [forms[0], forms[1]].map((s) => /after=\{docWhtRows\(/.test(s)), want: [true, true] },

    // TI-PAY
    { name: "TI-PAY ฟอร์ม: บันทึกรับชำระหลังออกเลข (saveTiPayment) · ไม่สำเร็จ = ใบยังอยู่ แจ้งให้บันทึกซ้ำ", got: /saveTiPayment\(pay, id[\s\S]*payError[\s\S]*guard\.finish\(`\/tax-invoices\/\$\{id\}`, payError \? null : leaveTo\)/.test(ti), want: true },
    { name: "TI-PAY ไม่เปิดช่องรับชำระตอนรีเซ็ต และเมื่อใบวางบิลต้นทางรับเงินแล้ว", got: /canPayHere = !reissueNumber && !\(sourcePaidAmount > 0\)/.test(ti), want: true },
    { name: "TI-PAY หัก ณ ที่จ่ายในช่องรับชำระ = ตามสรุปยอดเอกสาร (lockWht)", got: /docWhtPercent: form\.whtPercent,\s*\n\s*lockWht: true/.test(ti), want: true },
    { name: "TI-PAY หน้าต่างรับเงินเดิมใช้ช่องกรอกชุดเดียวกัน", got: /TiPaymentFields/.test(read("src/app/(app)/tax-invoices/[id]/payment-modal.tsx")), want: true },

    // ROW-01
    ...lists.map(([f, re]) => ({ name: `ROW-01 คลิกทั้งแถว: ${f.split("/(app)/")[1]}`, got: re.test(read(f)), want: true })),
    { name: "ROW-01 RowLinkHost วางที่ root layout", got: /<RowLinkHost \/>/.test(read("src/app/layout.tsx")), want: true },
  ];
  let fail = 0;
  for (const c of CASES) {
    const ok = JSON.stringify(c.got) === JSON.stringify(c.want);
    if (!ok) fail++;
    console.log(`${ok ? "✅" : "❌"} ${c.name}${ok ? "" : `\n     got  ${JSON.stringify(c.got)}\n     want ${JSON.stringify(c.want)}`}`);
  }
  console.log(`\nผ่าน ${CASES.length - fail} · ไม่ผ่าน ${fail}`);
  process.exit(fail ? 1 : 0);
})();
