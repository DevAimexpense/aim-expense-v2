// UAT NAME-05 — ชื่อผู้ออกบนเอกสาร = ชื่อปัจจุบันของผู้ใช้เสมอ (แทน NAME-04 ของ scripts/uat_20261204x0943)
// รัน: npx -y tsx scripts/uat_20261222x1602/name05.test.ts
(async () => {
  const { issuedDocPreparerName } = await import("../../src/lib/user-names");
  const { printedVersion } = await import("../../src/lib/pdf-version");
  const CASES: { name: string; got: unknown; want: unknown }[] = [
    { name: "ไม่ได้ตั้งชื่อ เปลี่ยนชื่อ LINE แล้ว → เอกสารเก่าใช้ชื่อ LINE ปัจจุบัน", got: issuedDocPreparerName({ lineDisplayName: "มิว 🎄" }, "มิว"), want: "มิว 🎄" },
    { name: "ตั้งชื่อบนเอกสาร → ใช้ชื่อนั้น", got: issuedDocPreparerName({ lineDisplayName: "มิว", documentName: "นายสมชาย ใจดี" }, "มิว"), want: "นายสมชาย ใจดี" },
    { name: "ตั้งแค่ชื่อในระบบ → ใช้ชื่อในระบบ", got: issuedDocPreparerName({ lineDisplayName: "มิว", displayName: "สมชาย" }, "มิว"), want: "สมชาย" },
    { name: "ช่องว่างล้วน = ไม่ได้ตั้ง → ชื่อ LINE ปัจจุบัน", got: issuedDocPreparerName({ lineDisplayName: "มิว 🎄", displayName: "  ", documentName: " " }, "มิว"), want: "มิว 🎄" },
    { name: "ไม่พบผู้ใช้ → ชื่อตอนออก", got: issuedDocPreparerName(null, "มิว"), want: "มิว" },
    { name: "ผู้ใช้ไม่มีชื่อเลย → ชื่อตอนออก", got: issuedDocPreparerName({}, "มิว"), want: "มิว" },
    { name: "ชื่อเปลี่ยน → เวอร์ชัน PDF เปลี่ยน (Drive ได้ฉบับใหม่)", got: printedVersion("2026-12-01T00:00:00Z", "สมชาย", "มิว") !== "2026-12-01T00:00:00Z", want: true },
    { name: "ชื่อเท่าเดิม → เวอร์ชันเดิม (ไม่สร้างไฟล์ซ้ำ)", got: printedVersion("2026-12-01T00:00:00Z", "มิว", "มิว"), want: "2026-12-01T00:00:00Z" },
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
