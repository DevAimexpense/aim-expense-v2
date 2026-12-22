// UAT UX-02 — เมนูรีเซ็ตบอกเหตุผลล่วงหน้า (กติกาเดียวกับ server ผ่าน tiResetContext)
// รัน: npx -y tsx scripts/uat_20261222x1619/ux02.test.ts
(async () => {
  const { tiResetReasonFor, tiResetContext } = await import("../../src/server/lib/ti-reset");
  const ti = { TaxInvoiceID: "TI1", Status: "issued", DocNumber: "TI-2026-12-004", PaidAmount: "", SourceBillingID: "B1" };
  const bill = { BillingID: "B1", DocNumber: "BIL-2026-12-003", Status: "sent", PaidAmount: "", ReceiptNumber: "" };
  const has = (s: string | null, re: RegExp) => re.test(s || "");
  const CASES: { name: string; got: unknown; want: unknown }[] = [
    { name: "ใบปกติ → รีเซ็ตได้", got: tiResetReasonFor(ti, [], [bill]), want: null },
    { name: "ใบวางบิลมีใบเสร็จ → บอกเหตุผล", got: has(tiResetReasonFor(ti, [], [{ ...bill, ReceiptNumber: "RC-2026-12-002" }]), /RC-2026-12-002/), want: true },
    { name: "ใบวางบิลรับเงินแล้ว → บอกเหตุผล", got: has(tiResetReasonFor(ti, [], [{ ...bill, PaidAmount: "500" }]), /รับเงินแล้ว/), want: true },
    { name: "ใบวางบิลยกเลิกแล้ว → ไม่นับ", got: tiResetReasonFor(ti, [], [{ ...bill, Status: "void", ReceiptNumber: "RC-1" }]), want: null },
    {
      name: "มีใบลดหนี้ที่ออกแล้วอ้างอยู่ → บอกเหตุผล",
      got: has(tiResetReasonFor(ti, [{ SourceID: "TI1", Status: "issued", DocNumber: "CN-2026-12-001" }], [bill]), /CN-2026-12-001/),
      want: true,
    },
    { name: "ใบลดหนี้ที่ยกเลิกแล้ว → ไม่นับ", got: tiResetReasonFor(ti, [{ SourceID: "TI1", Status: "void", DocNumber: "CN-1" }], [bill]), want: null },
    {
      name: "ใบกำกับคู่ของใบเสร็จออกตรง → บอกให้แก้ที่ใบเสร็จ",
      got: has(tiResetReasonFor(ti, [], [{ ...bill, DocKind: "receipt", ReceiptNumber: "RC-2026-12-009" }]), /เมนูใบเสร็จ/),
      want: true,
    },
    { name: "ใบร่าง → ไม่ต้องบอก (ไม่มีปุ่ม)", got: tiResetReasonFor({ ...ti, Status: "draft" }, [], [bill]), want: null },
    { name: "หาใบวางบิลไม่เจอ → ไม่บล็อก", got: tiResetContext(ti, [], []), want: { activeNotes: [] } },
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
