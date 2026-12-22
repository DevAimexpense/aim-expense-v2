// ⚠️ เลิกใช้แล้ว — กติกา NAME-04 ถูกแทนด้วย NAME-05 (22/12/2569) ดู scripts/uat_20261222x1602/name05.test.ts
// UAT NAME-04 — เอกสารที่ออกแล้วเปลี่ยนชื่อผู้จัดทำเฉพาะเมื่อผู้ใช้ตั้งชื่อเองในโปรไฟล์
// รัน: npx -y tsx scripts/uat_20261204x0943/name04.test.ts
(async () => {
  const { issuedDocPreparerName } = await import("../../src/lib/user-names");
  const CASES: { name: string; got: unknown; want: unknown }[] = [
    { name: "NAME-04: ไม่ได้ตั้งชื่อ แต่เปลี่ยนชื่อ LINE → เอกสารเก่ายังเป็นชื่อตอนออก", got: issuedDocPreparerName({ lineDisplayName: "มิว 🎄" }, "มิว"), want: "มิว" },
    { name: "NAME-04: ตั้งชื่อบนเอกสาร → ใช้ชื่อนั้น", got: issuedDocPreparerName({ lineDisplayName: "มิว", documentName: "นายสมชาย ใจดี" }, "มิว"), want: "นายสมชาย ใจดี" },
    { name: "NAME-04: ตั้งแค่ชื่อในระบบ → ใช้ชื่อในระบบ", got: issuedDocPreparerName({ lineDisplayName: "มิว", displayName: "สมชาย" }, "มิว"), want: "สมชาย" },
    { name: "NAME-04: ตั้งเป็นช่องว่างล้วน = ไม่ได้ตั้ง", got: issuedDocPreparerName({ lineDisplayName: "มิว 🎄", displayName: "  ", documentName: " " }, "มิว"), want: "มิว" },
    { name: "NAME-04: ไม่พบผู้ใช้ → ชื่อตอนออก", got: issuedDocPreparerName(null, "มิว"), want: "มิว" },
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
