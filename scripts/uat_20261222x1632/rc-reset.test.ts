// UAT RC-RESET — ใบเสร็จออกตรงที่เป็นเอกสารภาษีแล้ว รีเซ็ตเพื่อแก้ไข ใช้เลขเดิม (Pim 22/12/2569)
// รัน: npx -y tsx scripts/uat_20261222x1632/rc-reset.test.ts
(async () => {
  const { receiptResetInfo, receiptResetSummary, receiptEditBlockReason } = await import("../../src/server/lib/receipt-output-vat");
  const combined = { BillingID: "R1", DocKind: "receipt", TaxDocMode: "combined", Status: "paid", ReceiptNumber: "RC-2026-12-003" };
  const separate = { ...combined, BillingID: "R2", TaxDocMode: "separate", ReceiptNumber: "RC-2026-12-004" };
  const ti = { TaxInvoiceID: "T2", SourceBillingID: "R2", Status: "issued", DocNumber: "TI-2026-12-007", PaidAmount: "" };
  const info = (r: Record<string, string>, tis: Record<string, string>[] = [], notes: Record<string, string>[] = []) =>
    receiptResetInfo(r, tis, notes);
  const CASES: { name: string; got: unknown; want: unknown }[] = [
    { name: "โหมดรวม = ล็อก รีเซ็ตได้", got: [info(combined).locked, info(combined).blockReason], want: [true, null] },
    { name: "โหมดแยก มีใบกำกับคู่ออกแล้ว = ล็อก รีเซ็ตได้", got: [info(separate, [ti]).locked, info(separate, [ti]).pairedTi?.DocNumber], want: [true, "TI-2026-12-007"] },
    { name: "โหมดแยก ยังไม่มีใบกำกับคู่ = แก้ไขปกติ (ไม่ต้องรีเซ็ต)", got: info(separate, []).locked, want: false },
    { name: "ใบกำกับคู่ที่ยกเลิกแล้วไม่นับ", got: info(separate, [{ ...ti, Status: "void" }]).locked, want: false },
    { name: "ใบเสร็จไม่มี VAT = แก้ไขปกติ", got: info({ ...combined, TaxDocMode: "" }).locked, want: false },
    {
      name: "โหมดรวม มีใบลดหนี้อ้างใบเสร็จ → ห้าม",
      got: /CN-2026-12-001/.test(info(combined, [], [{ SourceID: "R1", Status: "issued", DocNumber: "CN-2026-12-001" }]).blockReason || ""),
      want: true,
    },
    {
      name: "โหมดแยก มีใบลดหนี้อ้างใบกำกับคู่ → ห้าม",
      got: /CN-2026-12-002/.test(info(separate, [ti], [{ SourceID: "T2", Status: "issued", DocNumber: "CN-2026-12-002" }]).blockReason || ""),
      want: true,
    },
    { name: "ใบลดหนี้ที่ยกเลิกแล้วไม่นับ", got: info(combined, [], [{ SourceID: "R1", Status: "void", DocNumber: "CN-1" }]).blockReason, want: null },
    {
      name: "ใบกำกับคู่บันทึกรับเงินแยกแล้ว → ห้าม",
      got: /รับเงิน/.test(info(separate, [{ ...ti, PaidAmount: "1070" }]).blockReason || ""),
      want: true,
    },
    { name: "ใบที่ยกเลิกแล้ว → ห้าม", got: !!info({ ...combined, Status: "void" }).blockReason, want: true },
    { name: "ข้อความสรุป โหมดรวม", got: /RC-2026-12-003.*เลขเดิม/.test(receiptResetSummary(combined, null)), want: true },
    { name: "ข้อความสรุป โหมดแยก บอกทั้ง 2 เลข", got: /RC-2026-12-004.*TI-2026-12-007/.test(receiptResetSummary(separate, ti)), want: true },
    { name: "กติกาเดิม: ใบเสร็จไม่ล็อกยังแก้ได้", got: receiptEditBlockReason(separate, []), want: null },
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
