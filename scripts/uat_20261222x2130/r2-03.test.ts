// UAT R2-03 (BUGS_20261222x2114) — หน้าต่างรับเงินตรวจงวดปิดแบบสดก่อนอัปโหลดสลิป
// รันจากโฟลเดอร์ aim-expense: npx -y tsx scripts/<โฟลเดอร์นี้>/r2-03.test.ts
import { readFileSync } from "node:fs";
(async () => {
  const { closedPeriodMessage } = await import("../../src/lib/period-close");
  const read = (f: string) => readFileSync(f, "utf8");
  const bm = read("src/app/(app)/billings/[id]/billing-payment-modal.tsx");
  const pf = read("src/app/(app)/tax-invoices/payment-fields.tsx");
  const tm = read("src/app/(app)/tax-invoices/[id]/payment-modal.tsx");
  const lock = read("src/server/lib/period-lock.ts");
  const saveFn = pf.slice(pf.indexOf("export async function saveTiPayment"), pf.indexOf("export function TiPaymentFields"));
  const bmSubmit = bm.slice(bm.indexOf("const submitLocked"), bm.indexOf("const isLoading"));
  const msg = closedPeriodMessage("2026-11-15", "2026-11", "บันทึกการรับชำระ");
  const CASES: { name: string; got: unknown; want: unknown }[] = [
    { name: "ข้อความเดียวกับ server (closedPeriodMessage ใช้ใน assertPeriodOpen)", got: /closedPeriodMessage\(list/.test(lock), want: true },
    { name: "ข้อความระบุงวด", got: msg?.startsWith("งวด พ.ย. 2569 ปิดแล้ว — บันทึกการรับชำระไม่ได้"), want: true },
    { name: "งวดเปิด → ไม่มีข้อความ", got: closedPeriodMessage("2026-12-01", "2026-11", "x"), want: null },
    { name: "ใบกำกับ: ตรวจสดก่อนอัปโหลด", got: saveFn.indexOf("checkPeriod()") > 0 && saveFn.indexOf("checkPeriod()") < saveFn.indexOf("uploadOne("), want: true },
    { name: "ใบกำกับ: ตรวจวันรับเดิม + ใหม่ (เหมือน server)", got: /periodDates = \[initial\?\.paidDate, paidDate\]/.test(pf), want: true },
    { name: "ใบวางบิล: ตรวจสดก่อนอัปโหลด", got: bmSubmit.indexOf("period.check(") > 0 && bmSubmit.indexOf("period.check(") < bmSubmit.indexOf("uploadOne("), want: true },
    { name: "ไม่ตัดสินจากค่าที่จำไว้ (เพิ่งเปิดงวดคืนต้องบันทึกได้)", got: /if \(periodWarning\) return/.test(bm + pf), want: false },
    { name: "กันกดซ้ำระหว่างตรวจ/อัปโหลด (ทั้ง 2 หน้าต่าง)", got: /submitLock\.current = true/.test(bm) && /submitLock\.current = true/.test(tm), want: true },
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
