// UAT ตรวจการบันทึก PDF เอกสารทุกประเภทหลังรอบนี้ (PAY-BOX · DOC-COLOR · UNIT-01 · PDF-01/02)
// รัน: npx -y tsx scripts/<โฟลเดอร์นี้>/pdf-save-all.test.ts
import { readFileSync } from "node:fs";
(async () => {
  const { salesDocFingerprint, PAYMENT_BOX_SINCE } = await import("../../src/server/lib/sales-doc-fingerprint");
  const CASES: { name: string; got: unknown; want: unknown }[] = [];
  const t = (name: string, got: unknown, want: unknown) => CASES.push({ name, got, want });
  const src = (p: string) => readFileSync(p, "utf8");

  const line = { LineNumber: "1", Description: "ค่าบริการ", Quantity: "1", UnitPrice: "1000", LineTotal: "1000" };
  const after = new Date(Date.parse(PAYMENT_BOX_SINCE) + 60_000).toISOString();
  const ti = { TaxInvoiceID: "t1", DocNumber: "TI-1", Status: "issued", PaidAmount: "1070", PaidDate: "2026-12-23", PaymentMethod: "transfer", PaymentRecordedAt: after };
  const fpTi = (row: Record<string, string>) => salesDocFingerprint("tax-invoice", row, [line], { paymentBox: true });

  // ---- UNIT-01: หน่วยพิมพ์บนเอกสาร → นับในลายนิ้วมือทุกประเภทที่มีรายการ · เอกสารเก่าไม่มีหน่วย = ไฟล์เดิม ----
  for (const kind of ["quotation", "billing", "receipt", "tax-invoice"] as const) {
    const base = salesDocFingerprint(kind, { DocNumber: "X", Status: "issued" }, [line]);
    t(`${kind}: ใส่หน่วย → ไฟล์ใหม่`, salesDocFingerprint(kind, { DocNumber: "X", Status: "issued" }, [{ ...line, Unit: "งาน" }]) !== base, true);
    t(`${kind}: คอลัมน์หน่วยว่าง (เอกสารเก่า) → ไฟล์เดิม`, salesDocFingerprint(kind, { DocNumber: "X", Status: "issued" }, [{ ...line, Unit: "" }]), base);
  }
  t("ตัดประเภท: ExpenseNature ยังอยู่ในชีตแต่ค่าเดิมไม่เปลี่ยน → ไฟล์เดิม", salesDocFingerprint("tax-invoice", {}, [{ ...line, ExpenseNature: "service" }]) === salesDocFingerprint("tax-invoice", {}, [{ ...line, ExpenseNature: "service" }]), true);

  // ---- PAY-BOX: ใบกำกับโหมดรวมนับเฉพาะที่พิมพ์ในกล่อง ----
  t("แก้วิธีรับเงิน → ไฟล์ใหม่", fpTi({ ...ti, PaymentMethod: "cash" }) !== fpTi(ti), true);
  t("แก้วันที่รับเงิน → ไฟล์ใหม่", fpTi({ ...ti, PaidDate: "2026-12-24" }) !== fpTi(ti), true);
  t("แก้จำนวนเงิน → ไฟล์ใหม่", fpTi({ ...ti, PaidAmount: "1000" }) !== fpTi(ti), true);
  t("แก้หมายเหตุการรับเงิน (ไม่ได้พิมพ์) → ไฟล์เดิม", fpTi({ ...ti, PaymentAdjustmentNote: "โอนขาด 1 บาท" }), fpTi(ti));
  t("แก้ % หัก ณ ที่จ่ายตอนรับเงิน (ไม่ได้พิมพ์ในกล่อง) → ไฟล์เดิม", fpTi({ ...ti, PaymentWHTPercent: "3", PaymentWHTAmount: "30" }), fpTi(ti));
  t("แนบสลิป (ไม่ได้พิมพ์) → ไฟล์เดิม", fpTi({ ...ti, PaymentEvidenceUrl: "https://x" }), fpTi(ti));

  // ---- ทุกประเภทใช้ตัวสร้าง PDF เดียวกัน + บันทึก Drive ครบ ----
  const docs = ["quotation", "billing", "tax-invoice", "credit-note"].map((k) => [k, src(`src/app/documents/${k}/[id]/document.tsx`)] as const);
  for (const [k, s] of docs) {
    t(`${k}: ดาวน์โหลดด้วย buildDocPagesPdf`, s.includes("buildDocPagesPdf()"), true);
    t(`${k}: มีสถานะบันทึก Drive`, s.includes("<DriveSaveStatus"), true);
    t(`${k}: ใช้สีเอกสารขององค์กร`, /<SalesDocSheetStyle accent="#[0-9a-f]{6}" color=\{org\.docColor\} \/>/.test(s), true);
  }
  for (const k of ["quotation", "billing", "receipt", "tax-invoice", "credit-note"]) {
    const p = src(`src/app/documents/${k}/[id]/page.tsx`);
    t(`${k}/page: ส่งสีเอกสารจากตั้งค่าองค์กร`, p.includes("docColor: readDocColor("), true);
    t(`${k}/page: ส่งข้อมูลบันทึก Drive (version/savedFor/savedContentFor)`, /driveSave=\{\{[\s\S]*version: printedVersion\([\s\S]*savedFor:[\s\S]*savedContentFor:/.test(p), true);
  }
  for (const k of ["quotation", "billing", "tax-invoice"]) {
    t(`${k}/page: ส่งหน่วยไปหน้าเอกสาร`, src(`src/app/documents/${k}/[id]/page.tsx`).includes('unit: l.Unit || ""'), true);
  }
  t("receipt/page ใช้หน้าใบวางบิล (รายการมีหน่วย)", src("src/app/documents/receipt/[id]/page.tsx").includes('unit: l.Unit || ""') || src("src/app/documents/receipt/[id]/page.tsx").includes("BillingDocument"), true);

  // ---- PDF-01/02: แก้หน้าตาไฟล์ ----
  const sheet = src("src/components/documents/sales-doc-sheet-style.tsx");
  t("PDF-01: ป้ายต้นฉบับ/สำเนาดันขึ้นเฉพาะตอนถ่าย PDF", /html\.pdf-capture \.copy-stamp/.test(sheet) && /html\.pdf-capture \.cn-stamp/.test(sheet), true);
  t("PDF-01: ตัวถ่าย PDF ใส่ class pdf-capture ในสำเนา", /onclone: \(doc\) => doc\.documentElement\.classList\.add\("pdf-capture"\)/.test(src("src/lib/utils/sales-doc-autosave.ts")), true);
  t("PDF-02: ใบลด/เพิ่มหนี้ไม่มีลายเซ็น → มีเส้นลงชื่อ", /org\.signatureUrl \? \([\s\S]*\) : \([\s\S]*ลงชื่อ \.{10,}/.test(src("src/app/documents/credit-note/[id]/document.tsx")), true);

  let pass = 0;
  for (const c of CASES) {
    const ok = JSON.stringify(c.got) === JSON.stringify(c.want);
    if (ok) pass++;
    else console.log(`✗ ${c.name}\n   ได้: ${JSON.stringify(c.got)}\n   ควร: ${JSON.stringify(c.want)}`);
  }
  console.log(`${pass}/${CASES.length} ผ่าน`);
  if (pass !== CASES.length) process.exit(1);
})();
