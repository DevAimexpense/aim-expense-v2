// UAT SORT-01 (Pim 23/12/2569): หน้ารายการเรียงตามเลขที่เอกสาร ไม่ใช่ตามเวลาที่เพิ่มแถว
// รัน: npx -y tsx scripts/<โฟลเดอร์นี้>/sort01.test.ts
import { readFileSync } from "node:fs";
(async () => {
  const { byDocNumberDesc, compareDocNumberDesc } = await import("../../src/lib/doc-number-order");
  const CASES: { name: string; got: unknown; want: unknown }[] = [];
  const t = (name: string, got: unknown, want: unknown) => CASES.push({ name, got, want });
  // เคสจริงจากรูป: วันเดียวกัน TI-006 เพิ่มแถวก่อน 003 (CreatedAt เก่ากว่า) → เดิมไปอยู่ล่าง 003
  const rows = [
    { DocNumber: "TI-2026-12-003", DocDate: "2026-12-22", CreatedAt: "2026-12-22T03:00:00Z" },
    { DocNumber: "TI-2026-12-006", DocDate: "2026-12-22", CreatedAt: "2026-12-22T01:00:00Z" },
    { DocNumber: "TI-2026-12-010", DocDate: "2026-12-22", CreatedAt: "2026-12-22T09:00:00Z" },
    { DocNumber: "TI-2026-12-004", DocDate: "2026-12-22", CreatedAt: "2026-12-22T04:00:00Z" },
    { DocNumber: "TI-2026-12-005", DocDate: "2026-12-22", CreatedAt: "2026-12-22T05:00:00Z" },
    { DocNumber: "TI-2026-11-031", DocDate: "2026-11-30", CreatedAt: "2026-12-01T00:00:00Z" },
    { DocNumber: "", DocDate: "2026-12-23", CreatedAt: "2026-12-23T00:00:00Z" },
  ];
  t("เรียงตามเลขที่ ใหม่ → เก่า · เดือนก่อนอยู่ใต้ · ไม่มีเลขอยู่ท้าย", [...rows].sort(byDocNumberDesc()).map((r) => r.DocNumber), [
    "TI-2026-12-010", "TI-2026-12-006", "TI-2026-12-005", "TI-2026-12-004", "TI-2026-12-003", "TI-2026-11-031", "",
  ]);
  t("เลขเกิน 999 เทียบเป็นตัวเลข (1000 ใหม่กว่า 999)", compareDocNumberDesc("RC-2026-12-1000", "RC-2026-12-999") < 0, true);
  t("ข้ามปี: 2027-01-001 ใหม่กว่า 2026-12-050", compareDocNumberDesc("TI-2027-01-001", "TI-2026-12-050") < 0, true);
  t("ใบลดหนี้/ใบเพิ่มหนี้ปนกัน เรียงตามปี·เดือน·ลำดับ", ["CN-2026-12-002", "DN-2026-12-001", "CN-2026-12-001"].sort(compareDocNumberDesc), ["CN-2026-12-002", "DN-2026-12-001", "CN-2026-12-001"]);
  const src = (p: string) => readFileSync(p, "utf8");
  t("ใบกำกับภาษี / ใบเสนอราคา / ใบลดหนี้ ใช้ตัวเรียงกลาง", ["taxInvoice", "quotation", "creditNote"].every((r) => /\.sort\(byDocNumberDesc\(\)\)/.test(src(`src/server/routers/${r}.router.ts`))), true);
  t("ใบวางบิล/ใบเสร็จ (billing.list) เรียงตามเลขที่", /compareDocNumberDesc\(a\.DocNumber \|\| a\.ReceiptNumber/.test(src("src/server/routers/billing.router.ts")), true);
  t("หน้าใบเสร็จเรียงตามเลขใบเสร็จด้วยตัวเรียงกลาง", /compareDocNumberDesc\(a\.receiptNumber, b\.receiptNumber\)/.test(src("src/app/(app)/receipts/receipts-client.tsx")), true);
  t("ไม่เหลือการเรียงตาม CreatedAt เป็นหลักในหน้ารายการ", /filtered\.sort\(\(a, b\) => \{\s*const d = \(b\.DocDate/.test(src("src/server/routers/taxInvoice.router.ts") + src("src/server/routers/quotation.router.ts")), false);
  let fail = 0;
  for (const c of CASES) {
    const pass = JSON.stringify(c.got) === JSON.stringify(c.want);
    if (!pass) fail++;
    console.log(`${pass ? "✅" : "❌"} ${c.name}${pass ? "" : `\n     got  ${JSON.stringify(c.got)}\n     want ${JSON.stringify(c.want)}`}`);
  }
  console.log(`\nผ่าน ${CASES.length - fail} · ไม่ผ่าน ${fail}`);
  process.exit(fail ? 1 : 0);
})();
