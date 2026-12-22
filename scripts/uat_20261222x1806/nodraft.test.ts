// UAT ไม่มีร่าง + สถานะใบวางบิลแบบ FlowAccount + แก้ BUGS_20261222x1758 (NODRAFT-01/02, BILL-ST-01..03, TI-03)
// รัน: npx -y tsx scripts/uat_20261222x1806/nodraft.test.ts
import { readFileSync } from "node:fs";
(async () => {
  // --- NODRAFT-01: Enter ในช่องกรอกห้ามส่งฟอร์ม (บันทึก = ออกเลข) ---
  class FakeInput { constructor(public type: string) {} }
  class FakeTextarea {}
  (globalThis as Record<string, unknown>).HTMLInputElement = FakeInput;
  const { blockEnterSubmit } = await import("../../src/components/documents/doc-form-layout");
  const press = (key: string, target: unknown, isComposing = false) => {
    let prevented = false;
    blockEnterSubmit({ key, target, nativeEvent: { isComposing }, preventDefault: () => { prevented = true; } } as never);
    return prevented;
  };

  const { billingDisplayStatus, billingOutstanding } = await import("../../src/lib/billing-status");
  const { createIssueRollback } = await import("../../src/server/lib/ti-reset");
  const today = "2026-12-22";
  const row = (status: string, extra: Record<string, unknown> = {}) =>
    ({ status, dueDate: "2027-01-21", balance: 1070, linkedTaxInvoiceStatus: "", ...extra }) as never;
  const lbl = (r: never, personal = false) => billingDisplayStatus(r, personal, today).label;

  const tiSrc = readFileSync("src/server/routers/taxInvoice.router.ts", "utf8");
  const blSrc = readFileSync("src/server/routers/billing.router.ts", "utf8");
  const draftBranch = tiSrc.slice(tiSrc.indexOf("// ===== ร่าง ====="), tiSrc.indexOf("if (issued) return"));
  const issueFn = tiSrc.slice(tiSrc.indexOf("async function issueDraftTaxInvoice"), tiSrc.indexOf("export const taxInvoiceRouter"));
  const formFiles = [
    "src/app/(app)/tax-invoices/new/new-tax-invoice-client.tsx",
    "src/app/(app)/billings/new/new-billing-client.tsx",
    "src/app/(app)/quotations/new/new-quotation-client.tsx",
  ].map((f) => readFileSync(f, "utf8"));

  const CASES: { name: string; got: unknown; want: unknown }[] = [
    { name: "NODRAFT-01 Enter ในช่องข้อความ → ไม่ส่งฟอร์ม", got: press("Enter", new FakeInput("text")), want: true },
    { name: "NODRAFT-01 Enter ในช่องตัวเลข → ไม่ส่งฟอร์ม", got: press("Enter", new FakeInput("number")), want: true },
    { name: "NODRAFT-01 Enter ใน textarea (หมายเหตุ) → ขึ้นบรรทัดได้", got: press("Enter", new FakeTextarea()), want: false },
    { name: "NODRAFT-01 Enter บนปุ่มบันทึก → ยังกดได้", got: press("Enter", new FakeInput("submit")), want: false },
    { name: "NODRAFT-01 Enter ตอนพิมพ์ไทย/IME ยังไม่จบ → ไม่แตะ", got: press("Enter", new FakeInput("text"), true), want: false },
    { name: "NODRAFT-01 ปุ่มอื่น → ไม่แตะ", got: press("Tab", new FakeInput("text")), want: false },
    { name: "NODRAFT-01 ทั้ง 3 ฟอร์มใช้ blockEnterSubmit + กันกดซ้ำ", got: formFiles.map((s) => /onKeyDown=\{blockEnterSubmit\}/.test(s) && /if \(submitLock\.current\) return;/.test(s)), want: [true, true, true] },

    { name: "NODRAFT-02 ออกเลขสำเร็จแล้ว (error ทีหลัง) → ถือว่าสำเร็จ ห้ามลบ", got: createIssueRollback({ Status: "issued", DocNumber: "TI-2026-12-007" }), want: "issued" },
    { name: "NODRAFT-02 ยังเป็นร่างไม่มีเลข → ลบ", got: createIssueRollback({ Status: "draft", DocNumber: "" }), want: "delete" },
    { name: "NODRAFT-02 อ่านแถวไม่เจอ → ไม่แตะ", got: createIssueRollback(null), want: "keep" },
    { name: "NODRAFT-02 ร่างที่มีเลข (แบบเก่า) → ไม่ลบ", got: createIssueRollback({ Status: "draft", DocNumber: "TI-2026-11-003" }), want: "keep" },

    { name: "สถานะ: draft = รอวางบิล", got: lbl(row("draft")), want: "รอวางบิล" },
    { name: "สถานะ: sent = วางบิลแล้ว", got: lbl(row("sent")), want: "วางบิลแล้ว" },
    { name: "สถานะ: รอวางบิล + ใบกำกับออกเลขแล้ว = เปิดบิลแล้ว", got: lbl(row("draft", { linkedTaxInvoiceStatus: "issued" })), want: "เปิดบิลแล้ว" },
    { name: "สถานะ: วางบิลแล้ว + ใบกำกับออกเลขแล้ว = เปิดบิลแล้ว", got: lbl(row("sent", { linkedTaxInvoiceStatus: "issued" })), want: "เปิดบิลแล้ว" },
    { name: "สถานะ: ใบกำกับยังเป็นร่างเก่า → ไม่ใช่เปิดบิลแล้ว", got: lbl(row("sent", { linkedTaxInvoiceStatus: "draft" })), want: "วางบิลแล้ว" },
    { name: "สถานะ: เลยครบกำหนด", got: lbl(row("sent", { dueDate: "2026-12-01" })), want: "วางบิลแล้ว · เกินกำหนด" },
    { name: "สถานะ: รับบางส่วน / ชำระครบ / ยกเลิก", got: [lbl(row("partial")), lbl(row("paid")), lbl(row("void"))], want: ["รับบางส่วน", "ชำระครบ", "ยกเลิก"] },
    { name: "BILL-ST-03 บุคคล: ร่าง / รอรับเงิน (ป้ายเดิม)", got: [lbl(row("draft"), true), lbl(row("sent"), true)], want: ["ร่าง", "รอรับเงิน"] },
    { name: "BILL-ST-03 บุคคล เลยกำหนด = เกินกำหนด (เดิม)", got: lbl(row("sent", { dueDate: "2026-12-01" }), true), want: "เกินกำหนด" },
    {
      name: "BILL-ST-02 ค้างรับ: นับรอวางบิล+วางบิลแล้ว+รับบางส่วน ไม่นับเปิดบิลแล้ว/ชำระครบ/ยกเลิก",
      got: billingOutstanding([row("draft"), row("sent"), row("partial", { balance: 500 }), row("sent", { linkedTaxInvoiceStatus: "issued" }), row("paid", { balance: 0 }), row("void")], false),
      want: 2640,
    },
    { name: "BILL-ST-02 บุคคลไม่นับร่าง (เหมือนเดิม)", got: billingOutstanding([row("draft"), row("sent")], true), want: 1070 },
    { name: "BILL-ST-01 หน้ารายละเอียดใช้ billingDisplayStatus เดียวกับหน้ารายการ", got: /billingDisplayStatus\(/.test(readFileSync("src/app/(app)/billings/[id]/billing-detail-client.tsx", "utf8")), want: true },

    { name: "รอวางบิลรับเงินได้ (ไม่มี gate ต้องส่งก่อน)", got: blSrc.includes("ต้องส่งใบวางบิลก่อนถึงจะบันทึกรับเงินได้"), want: false },
    { name: "TI-03 บันทึกร่างอยู่ใน withLocks + อ่านสด + ออกเลขใน lock", got: [/withLocks\(/.test(draftBranch), /getTaxInvoiceById/.test(draftBranch), /issueDraftTaxInvoice/.test(draftBranch)], want: [true, true, true] },
    { name: "ออกเลข: อ่านสถานะสดใน lock เลขรัน (กดซ้ำไม่ได้เลขที่ 2)", got: /withDocNumberLock[\s\S]*getTaxInvoiceById[\s\S]*Status !== "draft"/.test(issueFn), want: true },
    { name: "create(issue): ตรวจเลขภาษี/สาขา/งวดเปิด ก่อนเขียนชีต", got: /if \(input\.issue\) \{[\s\S]*assertPeriodOpen[\s\S]*appendRowByHeaders/.test(tiSrc.slice(tiSrc.indexOf("  create: featureProcedure"))), want: true },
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
