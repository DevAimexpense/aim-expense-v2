// UAT BRANCH-NAME: สาขาต่อท้ายชื่อบริษัท "(สำนักงานใหญ่)" / "(สาขาที่ 00001 คลองเตย)" ทั้งผู้ออกและลูกค้า · ไม่พิมพ์คู่เลขผู้เสียภาษี
// รัน: npx -y tsx scripts/<โฟลเดอร์นี้>/branch-name.test.ts
import { readFileSync } from "node:fs";
(async () => {
  const B = await import("../../src/lib/branch-label");
  const { salesDocFingerprint } = await import("../../src/server/lib/sales-doc-fingerprint");
  const CASES: { name: string; got: unknown; want: unknown }[] = [];
  const t = (name: string, got: unknown, want: unknown) => CASES.push({ name, got, want });
  const src = (p: string) => readFileSync(p, "utf8");
  const TAX = "0105559876543";

  // ---- ข้อความสาขา ----
  t("HQ", B.branchText("00000"), "สำนักงานใหญ่");
  t("สาขา + ชื่อ", B.branchText("00001", "คลองเตย"), "สาขาที่ 00001 คลองเตย");
  t("สาขาไม่มีชื่อ", B.branchText("00001"), "สาขาที่ 00001");
  t("ชื่อที่พิมพ์คำว่าสาขามาเอง ไม่ซ้ำ", B.branchText("00002", "สาขาสีลม"), "สาขาที่ 00002 สีลม");
  t("ไม่ระบุสาขา", B.branchText(""), "");
  // ---- ผู้ออกเอกสาร: snapshot เก่า/ใหม่ แสดงแบบเดียวกัน ----
  t("snapshot เก่า สาขา 00001", B.issuerBranchText("สาขา 00001"), "สาขาที่ 00001");
  t("snapshot เก่า สำนักงานใหญ่ (00000)", B.issuerBranchText("สำนักงานใหญ่ (00000)"), "สำนักงานใหญ่");
  t("snapshot ใหม่ มีชื่อสาขา", B.issuerBranchText("สาขาที่ 00001 คลองเตย"), "สาขาที่ 00001 คลองเตย");
  t("ไม่มี snapshot → ใช้ข้อมูลองค์กร HQ", B.issuerBranchText("") || B.orgBranchFallback({ branchType: "HQ", branchNumber: "00000" }), "สำนักงานใหญ่");
  t("ไม่มี snapshot → องค์กรจดเป็นสาขา", B.orgBranchFallback({ branchType: "Branch", branchNumber: "3" }), "สาขาที่ 00003");
  // ---- ลูกค้า ----
  t("ลูกค้า HQ มีเลขภาษี", B.customerBranchText(TAX, "00000", ""), "สำนักงานใหญ่");
  t("ลูกค้าสาขา + ชื่อ", B.customerBranchText(TAX, "00003", "สีลม"), "สาขาที่ 00003 สีลม");
  t("บุคคลทั่วไป (ไม่มีเลขภาษี) ไม่พิมพ์สาขา", B.customerBranchText("", "00000", ""), "");
  t("เอกสารเก่าไม่มี snapshot สาขา → ไม่พิมพ์", B.customerBranchText(TAX, "", ""), "");
  t("snapshot ลูกค้าสาขา", B.customerBranchSnapshot({ BranchType: "Branch", BranchNumber: "3", BranchName: " สีลม " }), { CustomerBranchSnapshot: "00003", CustomerBranchNameSnapshot: "สีลม" });
  t("snapshot ลูกค้า HQ ไม่เก็บชื่อสาขา", B.customerBranchSnapshot({ BranchType: "HQ", BranchNumber: "00000", BranchName: "เก่า" }), { CustomerBranchSnapshot: "00000", CustomerBranchNameSnapshot: "" });
  t("ต่อจากใบเสนอราคา ใช้สาขาของต้นทาง", B.inheritCustomerBranch({ CustomerBranchSnapshot: "00002", CustomerBranchNameSnapshot: "บางนา" }, { BranchType: "HQ" }), { CustomerBranchSnapshot: "00002", CustomerBranchNameSnapshot: "บางนา" });
  t("ต้นทางเก่าไม่มีสาขา → ใช้ทะเบียนลูกค้า", B.inheritCustomerBranch({}, { BranchType: "HQ" }), { CustomerBranchSnapshot: "00000", CustomerBranchNameSnapshot: "" });

  // ---- ไฟล์ใน Drive: เอกสารเก่าไม่มีคอลัมน์ใหม่ = ไฟล์เดิม · ชื่อสาขาเปลี่ยน = ไฟล์ใหม่ ----
  const row = { DocNumber: "TI-1", Status: "issued", CustomerBranchSnapshot: "00003" };
  const line = { LineNumber: "1", Description: "x", Quantity: "1", UnitPrice: "1", LineTotal: "1" };
  t("คอลัมน์ชื่อสาขาว่าง (เอกสารเก่า) → ไฟล์เดิม", salesDocFingerprint("tax-invoice", { ...row, CustomerBranchNameSnapshot: "" }, [line]), salesDocFingerprint("tax-invoice", row, [line]));
  t("ใส่ชื่อสาขา → ไฟล์ใหม่", salesDocFingerprint("tax-invoice", { ...row, CustomerBranchNameSnapshot: "สีลม" }, [line]) !== salesDocFingerprint("tax-invoice", row, [line]), true);

  // ---- ชีต: ต่อท้าย ไม่ขยับคอลัมน์เดิม ----
  const sh = src("src/server/services/google-sheets.service.ts");
  const tab = (name: string) => { const i = sh.indexOf(`[SHEET_TABS.${name}]: [`); return sh.slice(i, sh.indexOf("],", i)); };
  const lastCol = (name: string) => (tab(name).match(/"([A-Za-z]+)",/g) || []).map((x) => x.slice(1, -2)).pop();
  t("Customers: BranchName ต่อท้าย", lastCol("CUSTOMERS"), "BranchName");
  for (const k of ["QUOTATIONS", "BILLINGS", "TAX_INVOICES", "CREDIT_NOTES"]) t(`${k}: CustomerBranchNameSnapshot ต่อท้าย`, lastCol(k), "CustomerBranchNameSnapshot");
  t("Quotations มีสาขาลูกค้า", tab("QUOTATIONS").includes('"CustomerBranchSnapshot"'), true);

  // ---- จุดบันทึก snapshot ----
  const q = src("src/server/routers/quotation.router.ts");
  const b = src("src/server/routers/billing.router.ts");
  const ti = src("src/server/routers/taxInvoice.router.ts");
  const cn = src("src/server/routers/creditNote.router.ts");
  t("ใบเสนอราคา สร้าง+แก้ บันทึกสาขาลูกค้า", (q.match(/\.\.\.customerBranchSnapshot\(customer\)/g) || []).length, 2);
  t("ใบเสนอราคา → ใบวางบิล ใช้สาขาจากใบเสนอราคา + สาขาผู้ออกเดิม", q.includes("...inheritCustomerBranch(q, customer)") && q.includes("IssuerBranchSnapshot: q.IssuerBranchSnapshot"), true);
  t("ใบวางบิล/ใบเสร็จ 5 จุด บันทึกสาขาลูกค้า", (b.match(/\.\.\.customerBranchSnapshot\(customer\)/g) || []).length, 5);
  t("ใบกำกับ 4 จุด บันทึกสาขาลูกค้า", (ti.match(/\.\.\.customerBranchSnapshot\(customer\)/g) || []).length, 4);
  t("ใบลด/เพิ่มหนี้ ใช้ชื่อสาขาจากเอกสารต้นทาง", cn.includes("CustomerBranchNameSnapshot: src.customerBranchName"), true);
  t("สาขาผู้ออกใช้ชื่อสาขา", src("src/server/lib/issuer-branch.ts").includes("branch.name"), true);
  const cr = src("src/server/routers/customer.router.ts");
  t("ทะเบียนลูกค้ารับชื่อสาขา", cr.includes("branchName: z.string()") && cr.includes("BranchName:"), true);
  t("ฟอร์มลูกค้ามีช่องชื่อสาขา", src("src/app/(app)/customers/customers-client.tsx").includes('<label className="app-label">ชื่อสาขา</label>'), true);

  // ---- เอกสาร: สาขาต่อท้ายชื่อ ไม่อยู่บรรทัดเลขภาษี ----
  for (const k of ["quotation", "billing", "tax-invoice"]) {
    const d = src(`src/app/documents/${k}/[id]/document.tsx`);
    t(`${k}: ผู้ออก ชื่อ (สาขา)`, d.includes("{org.branchInfo ? ` (${org.branchInfo})` : \"\"}"), true);
    t(`${k}: ลูกค้า ชื่อ (สาขา)`, d.includes("{header.customerBranch ? ` (${header.customerBranch})` : \"\"}"), true);
    t(`${k}: บรรทัดเลขภาษีไม่มีสาขา`, /formatTaxId\(org\.taxId\)\} •/.test(d) || d.includes("branchLabel}"), false);
  }
  const cnd = src("src/app/documents/credit-note/[id]/document.tsx");
  t("ใบลดหนี้: ผู้ออก/ลูกค้า ชื่อ (สาขา) · เลขภาษีไม่มีสาขา", cnd.includes("{org.branchInfo ? ` (${org.branchInfo})` : \"\"}") && cnd.includes("{note.customerBranch ? ` (${note.customerBranch})` : \"\"}") && !cnd.includes("· {org.branchInfo}"), true);
  for (const k of ["quotation", "billing", "receipt", "tax-invoice", "credit-note"]) {
    const p = src(`src/app/documents/${k}/[id]/page.tsx`);
    t(`${k} page: ใช้ตัวช่วยกลาง + บุคคลธรรมดาไม่มีสาขา`, p.includes("issuerBranchText(") && p.includes("customerBranchText(") && p.includes('org.entityType === "personal"'), true);
  }

  // ---- PDF-03: ข้อความในตารางอยู่กลางแถวใน PDF · PRINT-02: Ctrl+P/⌘P = พิมพ์จาก PDF ชุดเดียวกับปุ่ม ----
  const st = src("src/components/documents/sales-doc-sheet-style.tsx");
  t("PDF-03 ตารางรายการ", st.includes("html.pdf-capture .doc-table td { padding-top: 0; padding-bottom: 0.9rem; }"), true);
  t("PDF-03 ตาราง/กล่องใบลดหนี้", st.includes("html.pdf-capture .cn-table td") && st.includes("html.pdf-capture .cn-box"), true);
  const pb = src("src/components/documents/print-pdf-button.tsx");
  t("PRINT-02 คีย์ลัดพิมพ์ใช้ PDF + กันสั่งซ้ำ", pb.includes('e.key.toLowerCase() !== "p"') && pb.includes("e.preventDefault()") && pb.includes("e.defaultPrevented"), true);

  let fail = 0;
  for (const c of CASES) {
    const ok = JSON.stringify(c.got) === JSON.stringify(c.want);
    if (!ok) { fail++; console.log("✗", c.name, "got", JSON.stringify(c.got), "want", JSON.stringify(c.want)); }
  }
  console.log(`${CASES.length - fail}/${CASES.length} ผ่าน`);
  process.exit(fail ? 1 : 0);
})();
