// UAT แก้ BUGS_20261222x1841 (LEAVE-02/03/04 · TI-WHT-01/02/03 · TI-PAY-01 · PRE-01)
// รัน: npx -y tsx scripts/uat_20261222x1848/fixes1841.test.ts
import { readFileSync } from "node:fs";
(async () => {
  const { parseWhtPercent } = await import("../../src/components/documents/doc-form-layout");
  const { salesDocFingerprint } = await import("../../src/server/lib/sales-doc-fingerprint");
  const read = (f: string) => readFileSync(f, "utf8");
  const hook = read("src/lib/hooks/use-leave-guard.ts");
  const ti = read("src/app/(app)/tax-invoices/new/new-tax-invoice-client.tsx");
  const tiEdit = read("src/app/(app)/tax-invoices/[id]/edit/edit-tax-invoice-client.tsx");
  const cn = read("src/app/(app)/credit-notes/new/new-credit-note-client.tsx");
  const bl = read("src/app/(app)/billings/new/new-billing-client.tsx");
  const qt = read("src/app/(app)/quotations/new/new-quotation-client.tsx");
  const pf = read("src/app/(app)/tax-invoices/payment-fields.tsx");
  const modal = read("src/app/(app)/tax-invoices/[id]/payment-modal.tsx");
  const router = read("src/server/routers/taxInvoice.router.ts");
  const recordPay = router.slice(router.indexOf("  recordPayment: featureProcedure"), router.indexOf("  attachUploadedFile:"));
  const createFn = router.slice(router.indexOf("  create: featureProcedure"), router.indexOf("  update: featureProcedure"));

  // ใบเก่า (ไม่มีคอลัมน์ WHT) vs รีเซ็ตแล้วไม่หัก → ลายนิ้วมือ PDF ต้องเท่ากัน
  const oldRow = { DocNumber: "TI-2026-12-001", GrandTotal: "1070", Subtotal: "1000" };
  const fpOld = salesDocFingerprint("tax-invoice", oldRow, []);
  const fpBlank = salesDocFingerprint("tax-invoice", { ...oldRow, WHTPercent: "", WHTAmount: "" }, []);
  const fpZero = salesDocFingerprint("tax-invoice", { ...oldRow, WHTPercent: "0", WHTAmount: "0" }, []);
  const fp3 = salesDocFingerprint("tax-invoice", { ...oldRow, WHTPercent: "3", WHTAmount: "30" }, []);

  const CASES: { name: string; got: unknown; want: unknown }[] = [
    // TI-WHT-01
    { name: "TI-WHT-01 กรอกเอง 2.5 → 2.5", got: parseWhtPercent("2.5"), want: 2.5 },
    { name: "TI-WHT-01 กรอก 0,75 (จุลภาค) → 0.75", got: parseWhtPercent("0,75"), want: 0.75 },
    { name: "TI-WHT-01 15 = เพดาน → ใช้ได้", got: parseWhtPercent("15"), want: 15 },
    { name: "TI-WHT-01 เกิน 15 / 0 / ว่าง / ตัวอักษร → ไม่รับ (ค่าเดิมคงอยู่)", got: ["20", "0", "", "abc"].map(parseWhtPercent), want: [null, null, null, null] },
    { name: "TI-WHT-01 ตัวเลือก 'อื่น ๆ' มีในรายการ", got: /<option value="other">อื่น ๆ…<\/option>/.test(read("src/components/documents/doc-form-layout.tsx")), want: true },
    { name: "TI-WHT-01 หน้าต่างรับเงินใช้อัตราชุดเดียวกับเอกสาร (WHT_RATES)", got: /WHT_RATES/.test(pf) && !/WHT_OPTIONS/.test(pf), want: true },
    // TI-WHT-02
    { name: "TI-WHT-02 หน้าต่างรับเงินไม่ล็อก % (ลูกค้าอาจหักไม่ตรง)", got: /lockWht/.test(modal), want: false },
    { name: "TI-WHT-02 เตือนเมื่อ % ที่บันทึก ≠ % บนใบกำกับ", got: /p\.docWhtPercent > 0 && \(p\.hasWHT \? p\.whtPercent : 0\) !== p\.docWhtPercent/.test(pf), want: true },
    // TI-WHT-03
    { name: "TI-WHT-03 ไม่หัก = เว้นว่าง → ลายนิ้วมือเท่าใบเก่า (ไม่เกิด PDF เวอร์ชันใหม่)", got: fpBlank === fpOld, want: true },
    { name: "TI-WHT-03 (เหตุผล) ถ้าเขียน \"0\" ลายนิ้วมือจะต่าง", got: fpZero === fpOld, want: false },
    { name: "TI-WHT-03 หัก 3% → ลายนิ้วมือเปลี่ยน (พิมพ์ต่างจริง)", got: fp3 === fpOld, want: false },
    { name: "TI-WHT-03 whtFields คืนค่าว่างเมื่อ 0", got: /if \(pct === 0\) return \{ WHTPercent: "", WHTAmount: "" \}/.test(router), want: true },
    // LEAVE-02
    { name: "LEAVE-02 ใบลดหนี้: ไปหน้ารายการด้วย guard.finish (แทนที่ชั้นกัน)", got: /guard\.finish\("\/credit-notes", null\)/.test(cn) && !/router\.push\("\/credit-notes"\)/.test(cn), want: true },
    // LEAVE-03
    { name: "LEAVE-03 hook: go() ไม่ขยับ (ไม่มี popstate/pagehide) → replace ไปหน้ารายการ", got: /if \(!moved\) router\.replace\(fallback\)/.test(hook) && /\["popstate", "beforeunload", "pagehide"\]/.test(hook), want: true },
    { name: "LEAVE-03 ทุกฟอร์มส่ง backFallback", got: [ti, bl, qt, cn].map((s) => /backFallback:/.test(s)), want: [true, true, true, true] },
    // LEAVE-04
    { name: "LEAVE-04 hook: ยังไม่ ready = ไม่เริ่มนับ", got: /if \(baselineRef\.current !== null \|\| !readyRef\.current\) return;/.test(hook), want: true },
    { name: "LEAVE-04 ใบวางบิล/ใบเสนอราคา รอค่า VAT ขององค์กรก่อน", got: [bl, qt].map((s) => /ready: mode !== "create" \|\| !orgQuery\.isLoading/.test(s)), want: [true, true] },
    // TI-PAY-01
    { name: "TI-PAY-01 แก้ร่างจากใบวางบิล: ส่งยอดที่ใบวางบิลรับแล้วเข้าฟอร์ม", got: /sourcePaidAmount=\{srcBilling\.data\?\.header\.paidAmount \|\| 0\}/.test(tiEdit) && /sourcePaidAmountProp \|\| prefill/.test(ti), want: true },
    // PRE-01
    { name: "PRE-01 recordPayment ตรวจวันที่ใหม่+เดิม กับงวดปิด (ใน lock)", got: /assertPaymentDateOk\(ctx\.org\.orgId, input\.paidDate, fresh\.PaidDate\)/.test(recordPay), want: true },
    { name: "PRE-01 ฟอร์มออกใบ: ตรวจวันที่รับเงินก่อนเขียนชีต (ไม่ออกเลขแล้วค่อยรับเงินไม่ได้)", got: /assertPaymentDateOk\(ctx\.org\.orgId, input\.paymentDate\)[\s\S]*appendRowByHeaders/.test(createFn), want: true },
    { name: "PRE-01 ฟอร์มส่ง paymentDate เฉพาะเมื่อบันทึกรับชำระ", got: /paymentDate: paying \? pay\.paidDate : undefined/.test(ti), want: true },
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
