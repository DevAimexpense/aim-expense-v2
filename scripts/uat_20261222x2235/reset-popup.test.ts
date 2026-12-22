// UAT RESET-POPUP — "รีเซ็ตเพื่อแก้ไข" ต้องขึ้น popup กรอกเหตุผลทุกหน้า (Pim 22/12/2569)
// รันจากโฟลเดอร์ aim-expense: npx -y tsx scripts/<โฟลเดอร์นี้>/reset-popup.test.ts
import { readFileSync } from "node:fs";
(async () => {
  const { receiptResetSummaryText, taxInvoiceResetSummaryText } = await import("../../src/lib/doc-reset-text");
  const { receiptResetSummary } = await import("../../src/server/lib/receipt-output-vat");
  const read = (p: string) => readFileSync(p, "utf8");
  const ENTRY = [
    "src/app/(app)/tax-invoices/tax-invoices-client.tsx",
    "src/app/(app)/tax-invoices/[id]/tax-invoice-detail-client.tsx",
    "src/app/(app)/receipts/receipts-client.tsx",
  ];
  const EDIT = ["src/app/(app)/tax-invoices/[id]/edit/edit-tax-invoice-client.tsx", "src/app/(app)/receipts/[id]/edit/edit-receipt-client.tsx"];
  // ปุ่ม/เมนู "รีเซ็ตเพื่อแก้ไข" ที่ยังเป็นลิงก์ตรงไปหน้าแก้ไข (ไม่ผ่าน popup)
  const directLink = (src: string) =>
    /label: "รีเซ็ตเพื่อแก้ไข",[^}]*?href:/s.test(src) || /<Link[^>]*\/edit`\}[^>]*>\s*🔄 รีเซ็ตเพื่อแก้ไข/s.test(src);

  const CASES: { name: string; got: unknown; want: unknown }[] = [
    ...ENTRY.map((p) => ({
      name: `${p.split("/").slice(-2).join("/")}: กดรีเซ็ต = เปิด popup (useResetToEdit + วาง dialog) ไม่ใช่ลิงก์ตรง`,
      got: /useResetToEdit\(\)/.test(read(p)) && /resetToEdit\.open\(/.test(read(p)) && /\{resetToEdit\.dialog\}/.test(read(p)) && !directLink(read(p)),
      want: true,
    })),
    ...EDIT.map((p) => ({
      name: `${p.split("/").slice(-3).join("/")}: เปิดตรง ๆ ต้องถาม popup เดียวกันก่อน (ResetReasonGate) · ไม่มีหน้ากรอกเหตุผลแบบเต็มหน้าเหลือ`,
      got: /<ResetReasonGate/.test(read(p)) && /useResetReason\(/.test(read(p)) && !/reasonDraft/.test(read(p)),
      want: true,
    })),
    {
      name: "คีย์ส่งเหตุผล = path หน้าแก้ไขเดียวกันทั้งฝั่งเปิด popup และหน้าแก้ไข",
      got: [
        /editHref: `\/tax-invoices\/\$\{r\.taxInvoiceId\}\/edit`/.test(read(ENTRY[0])),
        /editHref: `\/tax-invoices\/\$\{taxInvoiceId\}\/edit`/.test(read(ENTRY[1])),
        /editHref: `\/receipts\/\$\{b\.billingId\}\/edit`/.test(read(ENTRY[2])),
        /useResetReason\(`\/tax-invoices\/\$\{taxInvoiceId\}\/edit`\)/.test(read(EDIT[0])),
        /useResetReason\(`\/receipts\/\$\{billingId\}\/edit`\)/.test(read(EDIT[1])),
      ],
      want: [true, true, true, true, true],
    },
    {
      name: "ข้อความใบเสร็จ: popup หน้ารายการ = ข้อความ server (หน้าแก้ไข)",
      got: [
        receiptResetSummary({ ReceiptNumber: "RC-2026-12-001" } as Record<string, string>, { DocNumber: "TI-2026-12-004" } as Record<string, string>) ===
          receiptResetSummaryText("RC-2026-12-001", "TI-2026-12-004"),
        receiptResetSummary({ ReceiptNumber: "RC-2026-12-002" } as Record<string, string>, null) === receiptResetSummaryText("RC-2026-12-002", null),
      ],
      want: [true, true],
    },
    { name: "ข้อความใบกำกับบอกเลขเดิม", got: taxInvoiceResetSummaryText("TI-2026-12-001").includes("เลขเดิม TI-2026-12-001"), want: true },
    { name: "เหตุผลไม่ใส่ใน URL (ส่งทาง sessionStorage)", got: !/\?reason=|reason=\$\{/.test(ENTRY.map(read).join("")) && /sessionStorage/.test(read("src/components/documents/reset-to-edit.tsx")), want: true },
  ];
  let fail = 0;
  for (const c of CASES) {
    const pass = JSON.stringify(c.got) === JSON.stringify(c.want);
    if (!pass) fail++;
    console.log(`${pass ? "✅" : "❌"} ${c.name}${pass ? "" : `\n     got  ${JSON.stringify(c.got)}\n     want ${JSON.stringify(c.want)}`}`);
  }
  console.log(`\nผ่าน ${CASES.length - fail} · ไม่ผ่าน ${fail}`);
  process.exit(fail ? 1 : 0);
})();
