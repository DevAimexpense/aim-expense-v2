// UAT R2-01 (BUGS_20261222x1851) — รับเงินใบวางบิลไม่มี VAT / รายรับบุคคล ตรวจงวดปิด + วันอนาคต เหมือนใบกำกับ
// รัน: npx -y tsx scripts/uat_20261222x2113/r2-01.test.ts
import { readFileSync } from "node:fs";
(async () => {
  const { isDateInClosedPeriod } = await import("../../src/lib/period-close");
  const router = readFileSync("src/server/routers/billing.router.ts", "utf8");
  const start = router.indexOf("  recordPayment: featureProcedure");
  const recordPay = router.slice(start, router.indexOf("\n  }),", start));
  const gateAt = recordPay.indexOf("assertPeriodOpen(ctx.org.orgId, input.paidDate");
  const writeAt = recordPay.indexOf("sheets.updateById(");

  const CASES: { name: string; got: unknown; want: unknown }[] = [
    { name: "R2-01 recordPayment ตรวจงวดปิดด้วยวันรับเงิน", got: gateAt > 0, want: true },
    { name: "R2-01 ตรวจก่อนเขียนชีต", got: gateAt > 0 && gateAt < writeAt, want: true },
    { name: "R2-01 ปฏิเสธวันที่รับเงินในอนาคต (server)", got: /input\.paidDate > todayBangkok\(\)/.test(recordPay), want: true },
    {
      name: "R2-01 ไม่ตรวจวันรับงวดก่อน (รับงวด 2 ได้ แม้งวด 1 อยู่ในเดือนที่ปิดแล้ว)",
      got: /assertPeriodOpen\([^)]*PaidDate/.test(recordPay),
      want: false,
    },
    // ตรรกะงวดปิด: ปิดถึง พ.ย. 2569 (2026-11)
    { name: "ปิดถึง 2026-11 → รับเงิน 15/11/2569 ถูกปฏิเสธ", got: isDateInClosedPeriod("2026-11-15", "2026-11"), want: true },
    { name: "ปิดถึง 2026-11 → รับเงิน 01/12/2569 ผ่าน", got: isDateInClosedPeriod("2026-12-01", "2026-11"), want: false },
    { name: "ยังไม่เคยปิดงวด → ผ่าน", got: isDateInClosedPeriod("2026-11-15", ""), want: false },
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
