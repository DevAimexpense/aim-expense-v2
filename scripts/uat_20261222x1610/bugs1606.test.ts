// UAT รอบแก้ BUGS_20261222x1606 — TR-01 (ปิดงวดกับใบรีเซ็ตค้าง) · TR-02 (ใบวางบิลออกใบเสร็จ/รับเงินแล้ว)
// รัน: npx -y tsx scripts/uat_20261222x1610/bugs1606.test.ts
(async () => {
  const { resetDraftsThrough, resetDraftMonth, tiResetBlockReason } = await import("../../src/server/lib/ti-reset");

  const stuck = { Status: "draft", DocNumber: "TI-2026-11-005", DocDate: "2026-11-30", VATAmount: "7000" };
  const plainDraft = { Status: "draft", DocNumber: "", DocDate: "2026-11-20" };
  const issuedNov = { Status: "issued", DocNumber: "TI-2026-11-004", DocDate: "2026-11-10" };
  const stuckDec = { Status: "draft", DocNumber: "TI-2026-12-001", DocDate: "2026-12-02" };
  const stuckOct = { Status: "draft", DocNumber: "TI-2026-10-009", DocDate: "2026-10-31" };
  const issued = { Status: "issued", DocNumber: "TI-2026-12-004", PaidAmount: "" };

  const CASES: { name: string; got: unknown; want: unknown }[] = [
    // TR-01
    {
      name: "TR-01: ใบรีเซ็ตค้างเดือน 11 → ปิดงวด 11 ไม่ได้",
      got: resetDraftsThrough([stuck, plainDraft, issuedNov], "2026-11").map((r) => r.DocNumber),
      want: ["TI-2026-11-005"],
    },
    { name: "TR-01: ร่างปกติ (ไม่มีเลข) ไม่กันปิดงวด", got: resetDraftsThrough([plainDraft], "2026-11").length, want: 0 },
    { name: "TR-01: ใบที่ออกแล้วไม่กันปิดงวด", got: resetDraftsThrough([issuedNov], "2026-11").length, want: 0 },
    { name: "TR-01: ใบรีเซ็ตเดือนถัดไปไม่กันปิดงวดเดือนนี้", got: resetDraftsThrough([stuckDec], "2026-11").length, want: 0 },
    {
      name: "TR-01: ปิดถึงเดือน 11 รวมเดือนก่อนหน้า (ใบเดือน 10 ค้าง → กัน)",
      got: resetDraftsThrough([stuckOct], "2026-11").length,
      want: 1,
    },
    { name: "TR-01: ใบที่ยกเลิกแล้วไม่กัน", got: resetDraftsThrough([{ ...stuck, Status: "void" }], "2026-11").length, want: 0 },
    { name: "TR-01: เดือนของใบ = เดือนของวันที่", got: resetDraftMonth(stuck), want: "2026-11" },
    { name: "TR-01: ไม่มีวันที่ → เดือนของเลข", got: resetDraftMonth({ ...stuck, DocDate: "" }), want: "2026-11" },
    // TR-02
    {
      name: "TR-02: ใบวางบิลออกใบเสร็จแล้ว → ห้ามรีเซ็ต",
      got: /ออกใบเสร็จ RC-2026-12-002/.test(
        tiResetBlockReason(issued, { activeNotes: [], sourceReceiptNo: "RC-2026-12-002", sourceDocNumber: "BIL-2026-12-003" }) || "",
      ),
      want: true,
    },
    {
      name: "TR-02: รับเงินที่ใบวางบิลแล้ว → ห้ามรีเซ็ต",
      got: /บันทึกรับเงินแล้ว/.test(tiResetBlockReason(issued, { activeNotes: [], sourcePaidAmount: 5000 }) || ""),
      want: true,
    },
    {
      name: "TR-02: ใบวางบิลยังไม่รับเงิน → รีเซ็ตได้",
      got: tiResetBlockReason(issued, { activeNotes: [], sourceReceiptNo: null, sourcePaidAmount: 0 }),
      want: null,
    },
    { name: "TR-02: ไม่มีใบวางบิลต้นทาง → รีเซ็ตได้ (เหมือนเดิม)", got: tiResetBlockReason(issued, { activeNotes: [] }), want: null },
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
