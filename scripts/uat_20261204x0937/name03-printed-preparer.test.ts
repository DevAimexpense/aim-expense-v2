// UAT NAME-03 — เอกสารที่ออกไปแล้วพิมพ์ชื่อผู้จัดทำตามโปรไฟล์ล่าสุด + Drive ได้ไฟล์ใหม่ครั้งเดียว ไม่บันทึกวน
// รัน: npx -y tsx scripts/uat_20261204x0937/name03-printed-preparer.test.ts
(async () => {
  const { printedVersion, isSavedFor, nameTag } = await import("../../src/lib/pdf-version");
  const U = "2026-11-20T03:00:00.000Z";
  const line = "🐱 มิว";
  const set = "นายสมชาย ใจดี";
  const vNew = printedVersion(U, set, line); // หน้าเอกสารหลังตั้งชื่อ
  const CASES: { name: string; got: unknown; want: unknown }[] = [
    { name: "NAME-03: ยังไม่ตั้งชื่อ (ชื่อที่พิมพ์ = ชื่อตอนออก) → เวอร์ชันเดิม = UpdatedAt (ไม่สร้างไฟล์ใหม่)", got: printedVersion(U, line, line), want: U },
    { name: "NAME-03: ตั้งชื่อแล้ว → เวอร์ชันใหม่ UpdatedAt~รหัสชื่อ", got: vNew, want: `${U}~${nameTag(set)}` },
    { name: "NAME-03: ไฟล์เดิม (บันทึกด้วย UpdatedAt) ไม่ตรงเวอร์ชันใหม่ → หน้าเอกสารบันทึกใหม่ 1 ครั้ง", got: isSavedFor(U, vNew), want: false },
    { name: "NAME-03: บันทึกแล้ว (UpdatedAt~ชื่อ) → เปิดครั้งต่อไปไม่บันทึกซ้ำ", got: isSavedFor(vNew, vNew), want: true },
    { name: "NAME-03: หน้ารายการ/รายละเอียดที่ส่งแค่ UpdatedAt → ถือว่าไฟล์ UpdatedAt~ชื่อ ยังใช้ได้ (ไม่บันทึกวนสลับกัน)", got: isSavedFor(vNew, U), want: true },
    { name: "NAME-03: เปลี่ยนชื่ออีกรอบ → บันทึกใหม่อีกครั้ง", got: isSavedFor(vNew, printedVersion(U, "นายสมชาย ใจดี (ผู้จัดการ)", line)), want: false },
    { name: "NAME-03: แก้เอกสาร (UpdatedAt เปลี่ยน) → ไฟล์เก่าไม่นับ", got: [isSavedFor(vNew, "2026-11-21T00:00:00.000Z"), isSavedFor(U, "2026-11-21T00:00:00.000Z")], want: [false, false] },
    { name: "NAME-03: ยังไม่เคยบันทึก / ไม่มีเวอร์ชัน → ไม่นับว่าบันทึกแล้ว", got: [isSavedFor("", U), isSavedFor(U, "")], want: [false, false] },
    { name: "NAME-03: รหัสชื่อคงที่และต่างกันตามชื่อ", got: [nameTag(set) === nameTag(set), nameTag(set) === nameTag(line)], want: [true, false] },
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
