// UAT BULK-03 / PRINT-01 / DOC-LOOK (Pim 23/12/2569)
// รัน: npx -y tsx scripts/<โฟลเดอร์นี้>/bulk03-print01-doclook.test.ts
import { readFileSync } from "node:fs";
(async () => {
  const { thaiBahtText } = await import("../../src/lib/thai-baht-text");
  const { compareDocNumberAsc } = await import("../../src/lib/doc-number-order");
  const CASES: { name: string; got: unknown; want: unknown }[] = [];
  const t = (name: string, got: unknown, want: unknown) => CASES.push({ name, got, want });
  const src = (p: string) => readFileSync(p, "utf8");

  // ---- จำนวนเงินเป็นตัวอักษร ----
  t("13,910.00", thaiBahtText(13910), "หนึ่งหมื่นสามพันเก้าร้อยสิบบาทถ้วน");
  t("80,250.00", thaiBahtText(80250), "แปดหมื่นสองร้อยห้าสิบบาทถ้วน");
  t("240,750.00", thaiBahtText(240750), "สองแสนสี่หมื่นเจ็ดร้อยห้าสิบบาทถ้วน");
  t("21 / 101 / 1,000,001 (เอ็ด)", [thaiBahtText(21), thaiBahtText(101), thaiBahtText(1000001)], ["ยี่สิบเอ็ดบาทถ้วน", "หนึ่งร้อยเอ็ดบาทถ้วน", "หนึ่งล้านเอ็ดบาทถ้วน"]);
  t("มีสตางค์ 1,234.25 / ติดลบ", [thaiBahtText(1234.25), thaiBahtText(-500)], ["หนึ่งพันสองร้อยสามสิบสี่บาทยี่สิบห้าสตางค์", "ห้าร้อยบาทถ้วน"]);

  // ---- BULK-03 ----
  t("พิมพ์/รวมไฟล์ เรียงเลขที่น้อย → มาก", ["TI-2026-12-015", "TI-2026-12-003", "TI-2026-12-006", "TI-2026-11-030"].sort(compareDocNumberAsc), ["TI-2026-11-030", "TI-2026-12-003", "TI-2026-12-006", "TI-2026-12-015"]);
  const bulk = src("src/lib/utils/bulk-doc-download.ts");
  t("ดึงไฟล์จาก Drive ก่อน แล้วค่อยสร้างใหม่", /const drive = await fetchDrivePdf\(kind, items\[i\]\.id\);[\s\S]*renderDocPdf\(kind, items\[i\]\.id\)/.test(bulk), true);
  t("ใบที่พลาด ลองสร้างใหม่อีกรอบ", /ลองใหม่ \$\{items\[i\]\.name\}/.test(bulk), true);
  t("โหมดพิมพ์: รวมไฟล์เดียวแล้วสั่งพิมพ์", /mode === "print"[\s\S]*printPdfBytes\(bytes\)/.test(bulk), true);
  const bar = src("src/components/documents/bulk-download-bar.tsx");
  t("ปุ่ม พิมพ์ทั้งหมด + แสดงเหตุผลรายใบ", /run\("print"\)/.test(bar) && /\{f\.name\} — \{f\.error\}/.test(bar), true);
  const route = src("src/app/api/documents/sales-pdf/route.ts");
  t("route: ตรวจขอบเขต + ลายนิ้วมือ + ไม่แคช", /isDocInScope\(/.test(route) && /salesDocFingerprint\(kind, printedRow, lines, await salesDocFingerprintOpts\(org\.orgId, kind\)\)/.test(route) && /no-store/.test(route), true);
  t("route: ไฟล์ไม่ตรงข้อมูล → 409 (ให้สร้างใหม่) ไม่ส่งไฟล์เก่า", /return stale\("ไฟล์ใน Drive เก่ากว่าข้อมูล"\)/.test(route), true);
  t("save-sales-pdf ใช้ค่าชนิดเอกสารชุดกลาง", /const KIND = SALES_DOC_KIND;/.test(src("src/app/api/documents/save-sales-pdf/route.ts")), true);
  t("สร้าง PDF ไม่ค้างเมื่อแท็บไม่ได้อยู่ข้างหน้า (ไม่รอ rAF อย่างเดียว)", /setTimeout\(r, 250\)/.test(src("src/lib/utils/sales-doc-autosave.ts")), true);

  // ---- PRINT-01 + DOC-LOOK ----
  for (const k of ["quotation", "billing", "tax-invoice", "credit-note"]) {
    const d = src(`src/app/documents/${k}/[id]/document.tsx`);
    t(`${k}: ปุ่มพิมพ์ใช้ PDF ชุดเดียวกัน · ไม่มี window.print`, /<PrintPdfButton \/>/.test(d) && !/window\.print\(\)/.test(d), true);
    t(`${k}: ใช้หน้าตากลาง`, /<SalesDocSheetStyle accent=/.test(d), true);
    if (k !== "credit-note") {
      t(`${k}: ไม่เติมแถวว่าง + มีจำนวนเงินตัวอักษร`, !/className="empty-row"/.test(d) && /thaiBahtText\(header\.grandTotal\)/.test(d), true);
    }
  }
  const look = src("src/components/documents/sales-doc-sheet-style.tsx");
  t("หน้า A4 พอดี + ช่องลงชื่ออยู่ท้ายหน้า", /aspect-ratio: 210 \/ 297/.test(look) && /\.signatures,[\s\S]*margin-top: auto/.test(look), true);

  let fail = 0;
  for (const c of CASES) {
    const pass = JSON.stringify(c.got) === JSON.stringify(c.want);
    if (!pass) fail++;
    console.log(`${pass ? "✅" : "❌"} ${c.name}${pass ? "" : `\n     got  ${JSON.stringify(c.got)}\n     want ${JSON.stringify(c.want)}`}`);
  }
  console.log(`\nผ่าน ${CASES.length - fail} · ไม่ผ่าน ${fail}`);
  process.exit(fail ? 1 : 0);
})();
