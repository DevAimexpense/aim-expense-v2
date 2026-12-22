// UAT TI-RESET — รีเซ็ตใบกำกับภาษีที่ออกแล้วกลับเป็นร่าง (เลขเดิม) + DOC-LIST กติกาใบวางบิล
// รัน: npx -y tsx scripts/uat_20261222x1554/ti-reset.test.ts
(async () => {
  const { isResetDraft, docNumberPeriod, resetDraftDateBlockReason, tiResetBlockReason } = await import(
    "../../src/server/lib/ti-reset"
  );
  const { billingEditBlockReason } = await import("../../src/server/lib/receipt-output-vat");
  const { matchesSearch } = await import("../../src/components/documents/doc-list-kit");

  const issued = { Status: "issued", DocNumber: "TI-2026-12-005", PaidAmount: "" };
  const CASES: { name: string; got: unknown; want: unknown }[] = [
    { name: "ร่างปกติ (ไม่มีเลข) ≠ ร่างที่รีเซ็ต", got: isResetDraft({ Status: "draft", DocNumber: "" }), want: false },
    { name: "ร่างที่มีเลข = รีเซ็ตมา", got: isResetDraft({ Status: "draft", DocNumber: "TI-2026-12-005" }), want: true },
    { name: "ใบที่ออกแล้วไม่ใช่ร่างรีเซ็ต", got: isResetDraft(issued), want: false },
    { name: "เดือนของเลข", got: docNumberPeriod("TI-2026-12-005"), want: "2026-12" },
    { name: "prefix มีขีด", got: docNumberPeriod("INV-TX-2026-01-012"), want: "2026-01" },
    { name: "เลขรูปแบบเก่า → อ่านไม่ได้", got: docNumberPeriod("TI-2026-0001"), want: "" },
    { name: "แก้วันที่ในเดือนเดิม → ได้", got: resetDraftDateBlockReason("TI-2026-12-005", "2026-12-28"), want: null },
    {
      name: "ย้ายเดือน → ห้าม",
      got: typeof resetDraftDateBlockReason("TI-2026-12-005", "2027-01-02"),
      want: "string",
    },
    { name: "เลขรูปแบบเก่า ไม่บังคับเดือน", got: resetDraftDateBlockReason("TI-2026-0001", "2027-01-02"), want: null },
    { name: "ออกแล้ว ยังไม่รับเงิน → รีเซ็ตได้", got: tiResetBlockReason(issued, { activeNotes: [] }), want: null },
    {
      name: "รับเงินแล้ว → ห้ามรีเซ็ต",
      got: /รับเงินแล้ว/.test(tiResetBlockReason({ ...issued, PaidAmount: "1070" }, { activeNotes: [] }) || ""),
      want: true,
    },
    {
      name: "มีใบลดหนี้อ้าง → ห้ามรีเซ็ต",
      got: /CN-2026-12-001/.test(tiResetBlockReason(issued, { activeNotes: ["CN-2026-12-001"] }) || ""),
      want: true,
    },
    {
      name: "ใบกำกับคู่ของใบเสร็จออกตรง → ห้ามรีเซ็ต",
      got: /RC-2026-12-003/.test(tiResetBlockReason(issued, { activeNotes: [], pairedReceiptNo: "RC-2026-12-003" }) || ""),
      want: true,
    },
    { name: "ร่าง → ห้ามรีเซ็ต (แก้ได้เลย)", got: !!tiResetBlockReason({ Status: "draft" }, { activeNotes: [] }), want: true },
    { name: "ยกเลิกแล้ว → ห้ามรีเซ็ต", got: !!tiResetBlockReason({ ...issued, Status: "void" }, { activeNotes: [] }), want: true },
    {
      name: "ใบวางบิลที่ใบกำกับถูกรีเซ็ต (ร่างมีเลข) → ยังแก้ใบวางบิลไม่ได้",
      got: !!billingEditBlockReason({ BillingID: "B1", Status: "sent" }, [
        { SourceBillingID: "B1", Status: "draft", DocNumber: "TI-2026-12-005" },
      ]),
      want: true,
    },
    {
      name: "ใบวางบิลที่มีแค่ร่างใบกำกับ (ไม่มีเลข) → แก้ได้",
      got: billingEditBlockReason({ BillingID: "B1", Status: "sent" }, [{ SourceBillingID: "B1", Status: "draft", DocNumber: "" }]),
      want: null,
    },
    { name: "ค้นหาไม่สนตัวพิมพ์", got: matchesSearch("ti-2026", "TI-2026-12-005"), want: true },
    { name: "ค้นหาคำว่าง = ผ่าน", got: matchesSearch("  ", "x"), want: true },
    { name: "ค้นหาไม่เจอ", got: matchesSearch("บริษัท ข", "บริษัท ก จำกัด", null), want: false },
  ];
  let fail = 0;
  for (const c of CASES) {
    const ok = JSON.stringify(c.got) === JSON.stringify(c.want);
    if (!ok) fail++;
    console.log(`${ok ? "✅" : "❌"} ${c.name}${ok ? "" : ` — got ${JSON.stringify(c.got)} want ${JSON.stringify(c.want)}`}`);
  }
  console.log(`\n${CASES.length - fail}/${CASES.length} ผ่าน`);
  process.exit(fail ? 1 : 0);
})();
