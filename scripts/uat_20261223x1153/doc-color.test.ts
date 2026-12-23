// UAT DOC-COLOR (Pim 23/12/2569: ให้ผู้ใช้เลือกสีเอกสารเองจากหน้าตั้งค่า · สีแดงสงวนให้ตรายกเลิก)
// รัน: npx -y tsx scripts/<โฟลเดอร์นี้>/doc-color.test.ts
import { readFileSync } from "node:fs";
(async () => {
  const c = await import("../../src/lib/doc-color");
  const CASES: { name: string; got: unknown; want: unknown }[] = [];
  const t = (name: string, got: unknown, want: unknown) => CASES.push({ name, got, want });
  const src = (p: string) => readFileSync(p, "utf8");

  t("สีในตัวเลือกทุกสีอ่านได้บนกระดาษขาว (≥ 4.5:1)", c.DOC_COLOR_PRESETS.filter((p) => c.contrastOnWhite(p.hex) < 4.5).map((p) => p.label), []);
  t("ไม่มีสีโทนแดงในตัวเลือก (สงวนให้ตรายกเลิก)", c.DOC_COLOR_PRESETS.filter((p) => c.isReddish(p.hex)).map((p) => p.label), []);
  t("สีแดงที่เลือกเอง → เตือน", [c.isReddish("#b91c1c"), c.isReddish("#dc2626"), c.isReddish("#be123c")], [true, true, true]);
  t("ส้มอิฐ/ทอง/น้ำเงิน ไม่นับเป็นแดง", [c.isReddish("#c2410c"), c.isReddish("#a16207"), c.isReddish("#1e40af")], [false, false, false]);
  t("สีอ่อนเกินไป → ไม่ให้บันทึก", [c.docColorError("#fde047") !== null, c.docColorError("#93c5fd") !== null, c.docColorError("#1e40af")], [true, true, null]);
  t("รูปแบบผิด → ไม่ให้บันทึก", [c.docColorError("red") !== null, c.docColorError("#12345") !== null], [true, true]);
  t("อ่านค่าจาก settings · ไม่ตั้ง/ผิด = null", [c.readDocColor({ docColor: "#1E40AF" }), c.readDocColor({}), c.readDocColor({ docColor: "#ffff00" }), c.readDocColor(null)], ["#1e40af", null, null, null]);
  t("สีอ่อนสำหรับป้ายต้นฉบับ = hex (html2canvas อ่าน color-mix ไม่ได้)", /^#[0-9a-f]{6}$/.test(c.docAccentSoft("#4338ca")), true);

  const router = src("src/server/routers/org.router.ts");
  t("org.update ตรวจสีด้วย docColorError + null = ลบ key", /docColor: z[\s\S]*?refine\(\(v\) => !docColorError\(v\)/.test(router) && /if \(docColor === null\) delete base\.docColor;/.test(router), true);
  t("org.update เฉพาะ Admin (เดิม)", /if \(ctx\.org\.role !== "admin"\)/.test(router), true);
  t("org.get ส่ง docColor ให้หน้าตั้งค่า", /docColor: readDocColor\(settings\)/.test(router), true);

  const defaults: Record<string, string> = { quotation: "#1e40af", billing: "#7c3aed", "tax-invoice": "#0f766e", "credit-note": "#334155" };
  for (const [k, acc] of Object.entries(defaults)) {
    const d = src(`src/app/documents/${k}/[id]/document.tsx`);
    t(`${k}: ใช้สีองค์กร (ไม่ตั้ง = ${acc})`, d.includes(`<SalesDocSheetStyle accent="${acc}" color={org.docColor} />`), true);
    const style = d.slice(d.indexOf("<style jsx global>"));
    t(`${k}: สีประจำเอกสารอ้างตัวแปร ไม่ฝังค่าแดงในหัว/ยอด`, style.includes(`var(--doc-accent, ${acc})`) && !/\.(doc-title|cn-title) \{[^}]*#b91c1c/.test(style), true);
  }
  for (const k of ["quotation", "billing", "receipt", "tax-invoice", "credit-note"]) {
    t(`${k} page: ส่ง docColor จาก settings`, /docColor: readDocColor\(org\.settings\)/.test(src(`src/app/documents/${k}/[id]/page.tsx`)), true);
  }
  t("หัก ณ ที่จ่าย ไม่ใช้สีแดง", ["billing", "tax-invoice"].every((k) => /\.totals-row-line\.wht \{[^}]*color: #475569;/.test(src(`src/app/documents/${k}/[id]/document.tsx`))), true);
  t("ตรายกเลิกยังเป็นสีแดง", /\.void-banner \{\s*background: #fef2f2;[\s\S]*?color: #991b1b;/.test(src("src/app/documents/tax-invoice/[id]/document.tsx")), true);
  t("หน้าตั้งค่ามีส่วนสีเอกสาร", /<DocColorSection isAdmin=\{isAdmin\} \/>/.test(src("src/app/(app)/settings/org/form.tsx")), true);

  let fail = 0;
  for (const x of CASES) {
    const pass = JSON.stringify(x.got) === JSON.stringify(x.want);
    if (!pass) fail++;
    console.log(`${pass ? "✅" : "❌"} ${x.name}${pass ? "" : `\n     got  ${JSON.stringify(x.got)}\n     want ${JSON.stringify(x.want)}`}`);
  }
  console.log(`\nผ่าน ${CASES.length - fail} · ไม่ผ่าน ${fail}`);
  process.exit(fail ? 1 : 0);
})();
