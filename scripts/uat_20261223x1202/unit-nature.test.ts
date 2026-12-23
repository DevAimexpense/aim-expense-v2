// UAT UNIT-01 + NATURE-OFF (Pim 23/12/2569: ตัดช่อง "ประเภท" ออก · เพิ่ม "หน่วย" ไม่บังคับ · เช็คว่าไม่กระทบภาษี)
// รัน: npx -y tsx scripts/<โฟลเดอร์นี้>/unit-nature.test.ts
import { readFileSync } from "node:fs";
(async () => {
  const L = await import("../../src/lib/sales-import");
  const CASES: { name: string; got: unknown; want: unknown }[] = [];
  const t = (name: string, got: unknown, want: unknown) => CASES.push({ name, got, want });
  const src = (p: string) => readFileSync(p, "utf8");
  const ROUTERS = ["quotation", "billing", "taxInvoice"].map((r) => src(`src/server/routers/${r}.router.ts`));

  // ---- ไม่กระทบการคำนวณภาษี ----
  t("สูตรยอด/VAT ทั้ง 3 เอกสาร รับแค่ จำนวน/ราคา/ส่วนลด (ไม่มีประเภท)", ROUTERS.every((s) => /Totals\(\n\s*lines: \{ quantity: number; unitPrice: number; discountPercent: number \}\[\],/.test(s)), true);
  const report = src("src/server/routers/report.router.ts");
  t("ภ.พ.30/รายงานภาษีขาย: ประเภทใช้แค่แยก goodsBase/serviceBase (ไม่มีหน้าไหนแสดง)", /goodsBase/.test(report) && !/goodsBase|serviceBase|totalGoodsBase/.test(src("src/app/(app)/reports/vat/vat-client.tsx")), true);
  t("ฝั่งค่าใช้จ่าย (ภาษีซื้อ) ไม่ถูกแตะ — ยังมีประเภทเหมือนเดิม", /expenseNature: p\.ExpenseNature/.test(report), true);

  // ---- ตัดช่องประเภท ----
  t("ฟอร์มใบกำกับไม่มีช่องเลือกประเภท", !/value=\{line\.expenseNature\}/.test(src("src/app/(app)/tax-invoices/new/new-tax-invoice-client.tsx")), true);
  t("เอกสารใบกำกับไม่มีคอลัมน์ประเภท", !/>ประเภท</.test(src("src/app/documents/tax-invoice/[id]/document.tsx")), true);
  t("หน้ารายละเอียดใบกำกับไม่มีคอลัมน์ประเภท", !/>ประเภท</.test(src("src/app/(app)/tax-invoices/[id]/tax-invoice-detail-client.tsx")), true);
  t("ใบเดิมแก้ไข: ค่าประเภทเดิมยังเก็บไว้ (ไม่หายจาก Sheet)", /expenseNature: l\.expenseNature/.test(src("src/app/(app)/tax-invoices/[id]/edit/edit-tax-invoice-client.tsx")), true);

  // ---- หน่วย ----
  t("Sheet: คอลัมน์ Unit ต่อท้าย 3 แท็บรายการ", (src("src/server/services/google-sheets.service.ts").match(/"Notes",\n    "Unit", \/\/ UNIT-01/g) || []).length, 3);
  t("Router: รับ unit ไม่บังคับ ≤ 20 ตัว ทั้ง 3", ROUTERS.every((s) => /unit: z\.string\(\)\.trim\(\)\.max\(20, "หน่วยยาวไม่เกิน 20 ตัวอักษร"\)\.optional\(\)/.test(s)), true);
  t("Router: อ่าน/เขียน Unit ทุกจุดที่เขียน Quantity", ROUTERS.every((s) => (s.match(/Quantity: (l\.quantity|parseFloat\((ql|bl)\.Quantity\) \|\| 0),\n\s*Unit: /g) || []).length === (s.match(/Quantity: (l\.quantity|parseFloat\((ql|bl)\.Quantity\) \|\| 0),/g) || []).length), true);
  t("แปลงเอกสาร (ใบเสนอราคา→ใบวางบิล/ใบกำกับ, ใบวางบิล→ใบกำกับ) พาหน่วยไปด้วย", /Unit: ql\.Unit/.test(ROUTERS[0]) && /Unit: bl\.Unit/.test(ROUTERS[2]) && /Unit: ql\.Unit/.test(ROUTERS[2]), true);
  for (const f of ["quotations/new/new-quotation-client.tsx", "billings/new/new-billing-client.tsx", "tax-invoices/new/new-tax-invoice-client.tsx"]) {
    const s = src(`src/app/(app)/${f}`);
    t(`${f.split("/")[0]}: ฟอร์มมีช่องหน่วย (ไม่บังคับ)`, />หน่วย<\/th>/.test(s) && /updateLine\(line\.id, \{ unit: e\.target\.value \}\)/.test(s) && !/required[^>]*หน่วย/.test(s), true);
  }
  for (const k of ["quotation", "billing", "tax-invoice"]) {
    t(`${k}: เอกสารแสดง "จำนวน หน่วย" · ไม่มีหน่วย = ตัวเลขอย่างเดียว`, /\{l\.unit \? <span className="qty-unit"> \{l\.unit\}<\/span> : null\}/.test(src(`src/app/documents/${k}/[id]/document.tsx`)), true);
  }
  for (const k of ["quotation", "billing", "receipt", "tax-invoice"]) {
    t(`${k} page: ส่ง unit จาก Sheet`, /unit: l\.Unit \|\| "", \/\/ UNIT-01/.test(src(`src/app/documents/${k}/[id]/page.tsx`)), true);
  }

  // ---- นำเข้าจากไฟล์ ----
  const cols = L.columnsFor("tax_invoice").map((c) => c.header);
  t("template: มีหน่วย ไม่มีประเภท", cols.includes("หน่วย") && !cols.includes("ประเภท"), true);
  const H = L.columnsFor("receipt").map(L.templateHeader);
  const row = (o: Record<string, string>) => L.columnsFor("receipt").map((c) => o[c.key] ?? "");
  const ok = L.rowsToDocs([H, row({ ref: "A", date: "15/12/2569", customerName: "ก", description: "x", qty: "2", unit: "ชิ้น", unitPrice: "100" })], "receipt", { vatRegistered: true, today: "2026-12-23" });
  t("นำเข้า: หน่วยติดไปกับรายการ", ok.docs[0]?.lines[0]?.unit, "ชิ้น");
  const noUnit = L.rowsToDocs([H, row({ ref: "A", date: "15/12/2569", customerName: "ก", description: "x", qty: "1", unitPrice: "100" })], "receipt", { vatRegistered: true, today: "2026-12-23" });
  t("นำเข้า: ไม่ใส่หน่วยก็ผ่าน", [noUnit.errors.length, noUnit.docs[0]?.lines[0]?.unit], [0, ""]);
  const long = L.rowsToDocs([H, row({ ref: "A", date: "15/12/2569", customerName: "ก", description: "x", qty: "1", unit: "ก".repeat(21), unitPrice: "100" })], "receipt", { vatRegistered: true, today: "2026-12-23" });
  t("นำเข้า: หน่วยยาวเกิน 20 → แจ้ง", long.errors.some((e) => e.message.includes("หน่วยยาวเกิน")), true);
  const legacyH = [...H, "ประเภท"];
  const legacy = L.rowsToDocs([legacyH, [...row({ ref: "A", date: "15/12/2569", customerName: "ก", description: "x", qty: "1", unitPrice: "100" }), "สินค้า"]], "receipt", { vatRegistered: true, today: "2026-12-23" });
  t("นำเข้า: template เก่าที่มีคอลัมน์ประเภท ยังใช้ได้ (ข้ามคอลัมน์นั้น)", legacy.errors.length, 0);

  let fail = 0;
  for (const x of CASES) {
    const pass = JSON.stringify(x.got) === JSON.stringify(x.want);
    if (!pass) fail++;
    console.log(`${pass ? "✅" : "❌"} ${x.name}${pass ? "" : `\n     got  ${JSON.stringify(x.got)}\n     want ${JSON.stringify(x.want)}`}`);
  }
  console.log(`\nผ่าน ${CASES.length - fail} · ไม่ผ่าน ${fail}`);
  process.exit(fail ? 1 : 0);
})();
