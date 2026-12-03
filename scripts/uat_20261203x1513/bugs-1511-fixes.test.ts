// UAT แก้ BUGS_20261203x1511 — NAME-02 (ชื่อสดจาก DB ก่อน JWT) · BULK-02 (สูงสุด 50 ใบต่อครั้ง)
// รัน: npx -y tsx scripts/uat_20261203x1513/bugs-1511-fixes.test.ts
(async () => {
  const { pickSessionNames, sessionNames } = await import("../../src/lib/user-names");
  const { bulkLimitError, MAX_BULK_DOCS } = await import("../../src/lib/utils/bulk-doc-download");
  const staleJwt = { displayName: "🐱 มิว", documentName: "🐱 มิว" };
  const freshDb = sessionNames({ lineDisplayName: "🐱 มิว", displayName: "สมชาย", documentName: "นายสมชาย ใจดี" });
  const CASES: { name: string; got: unknown; want: unknown }[] = [
    { name: "NAME-02: มือถือที่ล็อกอินค้าง (JWT ชื่อเก่า) → ใช้ชื่อใหม่จาก DB", got: pickSessionNames(staleJwt, freshDb), want: { displayName: "สมชาย", documentName: "นายสมชาย ใจดี" } },
    { name: "NAME-02: ยังไม่เลือก org (ไม่มีชื่อจาก DB) → ใช้ชื่อใน JWT", got: pickSessionNames(staleJwt, null), want: staleJwt },
    { name: "NAME-02: JWT รุ่นก่อนไม่มี documentName → ใช้ displayName", got: pickSessionNames({ displayName: "A" }, undefined), want: { displayName: "A", documentName: "A" } },
    { name: "NAME-02: ไม่ตั้งชื่อเลย → ชื่อ LINE เหมือนเดิม", got: pickSessionNames(staleJwt, sessionNames({ lineDisplayName: "🐱 มิว" })), want: staleJwt },
    { name: "BULK-02: สูงสุด 50 ใบ", got: [MAX_BULK_DOCS, bulkLimitError(50), typeof bulkLimitError(51)], want: [50, null, "string"] },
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
