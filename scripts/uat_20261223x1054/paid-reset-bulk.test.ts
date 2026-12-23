// UAT PAID-RESET + BULK-IMPORT (Pim 23/12/2569)
// รันจากโฟลเดอร์ aim-expense: npx -y tsx scripts/<โฟลเดอร์นี้>/paid-reset-bulk.test.ts
import { readFileSync } from "node:fs";
import * as XLSX from "xlsx";
(async () => {
  const { tiResetBlockReason } = await import("../../src/server/lib/ti-reset");
  const { receiptResetInfo } = await import("../../src/server/lib/receipt-output-vat");
  const { tiPaymentMismatch } = await import("../../src/lib/ti-payment-check");
  const L = await import("../../src/lib/sales-import");
  const { matchImportCustomer } = L;
  // router โหลดนอก Next ไม่ได้ (React.cache) → ดึงฟังก์ชันสูตรจากไฟล์ server มา compile ตรง ๆ
  const ts = await import("typescript");
  const { roundMoney } = await import("../../src/lib/money");
  const fnFrom = (file: string, name: string) => {
    const src = readFileSync(file, "utf8");
    const start = src.indexOf(`export function ${name}(`);
    let i = src.indexOf("{", src.indexOf(")", src.indexOf("): {", start) + 4));
    i = src.indexOf("{", src.indexOf("} {", start) + 1) === -1 ? i : src.indexOf("} {", start) + 2;
    let depth = 0, end = i;
    for (; end < src.length; end++) { if (src[end] === "{") depth++; else if (src[end] === "}" && --depth === 0) break; }
    const js = ts.transpileModule(src.slice(start, end + 1).replace("export ", ""), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
    return new Function("round2", `${js}; return ${name};`)(roundMoney);
  };
  const serverTotals = fnFrom("src/server/routers/billing.router.ts", "computeBillingTotals");
  const serverTiTotals = fnFrom("src/server/routers/taxInvoice.router.ts", "computeTaxInvoiceTotals");
  const read = (p: string) => readFileSync(p, "utf8");
  const CASES: { name: string; got: unknown; want: unknown }[] = [];
  const t = (name: string, got: unknown, want: unknown) => CASES.push({ name, got, want });

  // ===== ข้อ 1: ใบที่รับเงินแล้ว =====
  const issued = { Status: "issued", DocNumber: "TI-2026-12-001", PaidAmount: "1070" };
  t("PAID-RESET: ใบกำกับรับเงินแล้ว → รีเซ็ตได้", tiResetBlockReason(issued, { activeNotes: [] }), null);
  t("ยังห้ามเมื่อมีใบลดหนี้อ้าง (กติกาเดิม)", /CN-2026-12-001/.test(tiResetBlockReason(issued, { activeNotes: ["CN-2026-12-001"] }) || ""), true);
  const rc = { BillingID: "RC1", DocKind: "receipt", TaxDocMode: "separate", ReceiptNumber: "RC-2026-12-001", Status: "paid" };
  const pairedPaid = { TaxInvoiceID: "TI1", SourceBillingID: "RC1", Status: "issued", DocNumber: "TI-2026-12-004", PaidAmount: "500" };
  t("PAID-RESET: ใบเสร็จที่ใบกำกับคู่บันทึกรับเงินแยกไว้ → รีเซ็ตได้", receiptResetInfo(rc, [pairedPaid], []).blockReason, null);
  t("ยอดรับตรง (1070 − 30 + 0 = 1040) → ไม่เตือน", tiPaymentMismatch({ isPaid: true, grandTotal: 1070, paidAmount: 1040, paymentWHTAmount: 30, paymentAdjustmentAmount: 0 }), false);
  t("แก้ยอดเป็น 2140 แต่ยอดรับยังเป็น 1040 → เตือน", tiPaymentMismatch({ isPaid: true, grandTotal: 2140, paidAmount: 1040, paymentWHTAmount: 30, paymentAdjustmentAmount: 0 }), true);
  t("ยังไม่รับเงิน → ไม่เตือน", tiPaymentMismatch({ isPaid: false, grandTotal: 2140, paidAmount: 0, paymentWHTAmount: 0, paymentAdjustmentAmount: 0 }), false);
  const list = read("src/app/(app)/tax-invoices/tax-invoices-client.tsx");
  const detail = read("src/app/(app)/tax-invoices/[id]/tax-invoice-detail-client.tsx");
  const form = read("src/app/(app)/tax-invoices/new/new-tax-invoice-client.tsx");
  const editTi = read("src/app/(app)/tax-invoices/[id]/edit/edit-tax-invoice-client.tsx");
  const rcList = read("src/app/(app)/receipts/receipts-client.tsx");
  const billing = read("src/server/routers/billing.router.ts");
  t("รายการใบกำกับ: ปุ่มรีเซ็ตไม่ปิดเพราะรับเงินแล้ว", /disabledReason: r\.resetBlockReason \|\| \(r\.isPaid/.test(list), false);
  t("หน้ารายละเอียด: ปุ่มรีเซ็ตไม่ปิดเพราะรับเงินแล้ว", /isLoading \|\| header\.isPaid \|\| header\.resetBlockReason/.test(detail), false);
  t("หน้าแก้ไข: ส่งข้อมูลรับเงินเดิมเข้าแบบฟอร์ม", /paymentInitial=\{issued \? tiPaymentInitialFromHeader\(header\)/.test(editTi), true);
  t("แบบฟอร์ม: รีเซ็ตใบที่รับเงินแล้ว เปิดช่องรับชำระพร้อมค่าเดิม", /const canPayHere = \(!reissueNumber \|\| paidReset\)/.test(form) && /useState\(paidReset\)/.test(form) && /initial: paidReset \? paymentInitial/.test(form), true);
  t("เมนูชื่อ \"แก้ไขข้อมูลการเก็บเงิน\" (ใบกำกับ + ใบเสร็จ)", /แก้ไขข้อมูลการเก็บเงิน/.test(list) && /แก้ไขข้อมูลการเก็บเงิน/.test(detail) && /แก้ไขข้อมูลการเก็บเงิน/.test(rcList), true);
  const upd = billing.slice(billing.indexOf("updateReceiptPayment:"), billing.indexOf("updateReceiptDate:"));
  t("ใบเสร็จ: แก้วิธีรับเงิน — lock + อ่านสด + ห้ามใบยกเลิก + งวดปิด", /withLock\(`billing:/.test(upd) && /invalidateTab/.test(upd) && /Status === "void"/.test(upd) && /assertPeriodOpen/.test(upd), true);
  t("ยกเลิกใบที่รับเงินแล้ว: popup บอกว่าข้อมูลรับเงินเก็บไว้กับใบที่ยกเลิก", /voidPaidNote\(dialog\.row\.paidAmount\)/.test(list) && /voidPaidNote\(header\.paidAmount\)/.test(detail), true);

  // ===== ข้อ 2: นำเข้า =====
  t("CSV: เครื่องหมายคำพูด / คอมมาในช่อง / ขึ้นบรรทัด / BOM", L.parseCsv('\uFEFFa,"b,1","c ""x"""\r\n"line\nnext",2,\n'), [["a", "b,1", 'c "x"'], ["line\nnext", "2", ""]]);
  const tis = new Uint8Array([0xca, 0xc7, 0xd1, 0xca, 0xb4, 0xd5]); // "สวัสดี" ใน Windows-874
  t("CSV จาก Excel ไทย (Windows-874) อ่านภาษาไทยได้", L.decodeCsvBytes(tis), "สวัสดี");
  t("CSV UTF-8 อ่านได้", L.decodeCsvBytes(new TextEncoder().encode("ลูกค้า")), "ลูกค้า");
  const serial = Math.round((Date.UTC(2026, 11, 15) - Date.UTC(1899, 11, 30)) / 86400000);
  t("วันที่: พ.ศ. / ค.ศ. / ISO / เลขวันที่ Excel / วันไม่มีจริง", [
    L.parseImportDate("15/12/2569"), L.parseImportDate("15/12/2026"), L.parseImportDate("2026-12-15"),
    L.parseImportDate(String(serial)), L.parseImportDate("31/02/2569"), L.parseImportDate("ธันวา"),
  ], ["2026-12-15", "2026-12-15", "2026-12-15", "2026-12-15", null, null]);
  t("สาขา: สำนักงานใหญ่ / 1 / สาขา 00002 / 00000 / มั่ว", [
    L.parseImportBranch("สำนักงานใหญ่"), L.parseImportBranch("1"), L.parseImportBranch("สาขา 00002"), L.parseImportBranch("00000"), L.parseImportBranch("ABC"),
  ], [
    { branchType: "HQ", branchNumber: "00000" }, { branchType: "Branch", branchNumber: "00001" }, { branchType: "Branch", branchNumber: "00002" },
    { branchType: "HQ", branchNumber: "00000" }, "bad",
  ]);

  const rH = L.columnsFor("receipt").map(L.templateHeader);
  const row = (o: Record<string, string>) => L.columnsFor("receipt").map((c) => o[c.key] ?? "");
  const table = [
    rH,
    row({ ref: "A1", date: "15/12/2569", customerName: "บริษัท เอ จำกัด", taxId: "0105555555555", branch: "สำนักงานใหญ่", description: "ค่าบริการ", qty: "1", unitPrice: "5,000", isVat: "ใช่", whtPercent: "3", paymentMethod: "เงินสด" }),
    row({ ref: "A1", description: "อุปกรณ์", qty: "2", unitPrice: "1500", discountPercent: "10" }),
    row({ ref: "B1", date: "01/12/2569", customerName: "คุณบี", description: "ค่าสอน", qty: "1", unitPrice: "1070", isVat: "ใช่", vatIncluded: "ใช่" }),
    ["", "", ""],
  ];
  const r1 = L.rowsToDocs(table, "receipt", { vatRegistered: true, today: "2026-12-23" });
  t("จัดกลุ่มตามเลขอ้างอิง · เรียงตามวันที่ (B1 วันที่ 1 มาก่อน A1)", r1.docs.map((d) => [d.ref, d.lines.length, d.rows]), [["B1", 1, [4]], ["A1", 2, [2, 3]]]);
  t("ไม่มีข้อผิดพลาด", r1.errors, []);
  const a1 = r1.docs.find((d) => d.ref === "A1")!;
  t("ยอด A1: 5000 + 2×1500×90% = 7700 · VAT 539 · รวม 8239 · หัก 3% 231", [a1.totals.subtotal, a1.totals.vatAmount, a1.totals.grandTotal, a1.totals.whtAmount, a1.paymentMethod], [7700, 539, 8239, 231, "cash"]);
  const b1 = r1.docs.find((d) => d.ref === "B1")!;
  t("ยอด B1 ราคารวม VAT 1070 → ก่อน VAT 1000 + VAT 70 · ลูกค้าไม่มีเลขภาษี", [b1.totals.subtotal, b1.totals.vatAmount, b1.totals.grandTotal, b1.customer.taxId, b1.customer.key], [1000, 70, 1070, "", "name:คุณบี"]);
  {
    const samples: [ { quantity: number; unitPrice: number; discountPercent: number }[], boolean, number, number, boolean][] = [
      [[{ quantity: 3, unitPrice: 333.33, discountPercent: 7 }], false, 12.5, 3, true],
      [[{ quantity: 1, unitPrice: 999.99, discountPercent: 0 }, { quantity: 2.5, unitPrice: 10.01, discountPercent: 15 }], true, 0, 5, true],
      [[{ quantity: 1, unitPrice: 1234.56, discountPercent: 0 }], false, 0, 0, false],
    ];
    const same = samples.every((s) => {
      const a = L.computeSalesTotals(...s);
      const b = (serverTotals as unknown as typeof L.computeSalesTotals)(...s);
      const c = s[4] ? (serverTiTotals as unknown as (l: typeof s[0], i: boolean, d: number) => { subtotal: number; vatAmount: number; grandTotal: number })(s[0], s[1], s[2]) : null;
      return JSON.stringify(a) === JSON.stringify(b) && (!c || (c.subtotal === a.subtotal && c.vatAmount === a.vatAmount && c.grandTotal === a.grandTotal));
    });
    t("ยอดบนหน้าตรวจ = สูตรของ server (ใบเสร็จ + ใบกำกับ)", same, true);
  }
  const bad = [
    rH,
    row({ ref: "X", date: "15/12/2569", customerName: "ก", description: "a", qty: "1", unitPrice: "100", paymentMethod: "เงินสด" }),
    row({ ref: "X", date: "16/12/2569", description: "b", qty: "0", unitPrice: "abc" }),
    row({ ref: "Y", date: "01/01/2570", customerName: "ข", taxId: "12345", description: "c", qty: "1", unitPrice: "1" }),
    row({ ref: "Z", date: "10/12/2569", customerName: "ค", taxId: "0105555555555", description: "d", qty: "1", unitPrice: "1", isVat: "ใช่" }),
  ];
  const e = L.rowsToDocs(bad, "receipt", { vatRegistered: true, today: "2026-12-23" }).errors.map((x) => `${x.row}:${x.message}`);
  t("ค่าระดับเอกสารไม่ตรงแถวแรก → ผิด (แถว 3)", e.some((m) => m.startsWith("3:") && m.includes("วันที่")), true);
  t("จำนวน 0 / ราคาไม่ใช่ตัวเลข → ผิด", e.some((m) => m.includes("จำนวนต้องมากกว่า 0")) && e.some((m) => m.includes("ไม่ใช่ตัวเลข")), true);
  t("วันในอนาคต + เลขภาษีไม่ครบ 13 → ผิด", e.some((m) => m.startsWith("4:") && m.includes("อนาคต")) && e.some((m) => m.includes("13 หลัก")), true);
  t("มีเลขภาษี + VAT แต่ไม่ระบุสาขา → ผิด", e.some((m) => m.startsWith("5:") && m.includes("สาขา")), true);
  const nonVat = L.rowsToDocs(table, "receipt", { vatRegistered: false, today: "2026-12-23" }).errors;
  t("บริษัทไม่จด VAT แต่ไฟล์ใส่มี VAT → ผิด", nonVat.some((x) => x.message.includes("ไม่ได้จด VAT")), true);
  const tiH = L.columnsFor("tax_invoice").map(L.templateHeader);
  const tiRow = (o: Record<string, string>) => L.columnsFor("tax_invoice").map((c) => o[c.key] ?? "");
  const ti = L.rowsToDocs([tiH, tiRow({ ref: "T1", date: "15/12/2569", customerName: "คุณซี", description: "x", nature: "สินค้า", qty: "1", unitPrice: "100" })], "tax_invoice", { vatRegistered: true, today: "2026-12-23" });
  t("ใบกำกับภาษีต้องมีเลขผู้เสียภาษีลูกค้า", ti.errors.some((x) => x.message.includes("ต้องมีเลขผู้เสียภาษี")), true);
  t("ใช้ template ผิดชนิด → บอกว่าเป็น template ของอีกชนิด", L.rowsToDocs(table, "tax_invoice", { vatRegistered: true, today: "2026-12-23" }).errors[0]?.message.includes("template ของใบเสร็จรับเงิน"), true);
  const many = [rH, ...Array.from({ length: 51 }, (_, i) => row({ ref: `R${i}`, date: "15/12/2569", customerName: "ก", description: "a", qty: "1", unitPrice: "1" }))];
  t(`เกิน ${L.IMPORT_MAX_DOCS} ใบ → ไม่รับ`, L.rowsToDocs(many, "receipt", { vatRegistered: true, today: "2026-12-23" }).errors[0]?.message.includes("ไม่เกิน 50 ใบ"), true);

  // xlsx จริง (เขียนด้วย SheetJS) → ตัวอ่านของเรา · แผ่น "ข้อมูล" ก่อนแผ่นแรก · เลขวันที่ Excel · ข้อความไทย
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["ห้ามอ่านแผ่นนี้"]]), "ตัวอย่าง");
  const ws = XLSX.utils.aoa_to_sheet([rH, row({ ref: "A1", customerName: "บริษัท & ลูกค้า <ไทย>", taxId: "0105555555555", branch: "00001", description: "ค่าบริการ", isVat: "ใช่" })]);
  ws[XLSX.utils.encode_cell({ r: 1, c: rH.indexOf("วันที่*") })] = { t: "n", v: serial };
  ws[XLSX.utils.encode_cell({ r: 1, c: rH.indexOf("จำนวน*") })] = { t: "n", v: 2 };
  ws[XLSX.utils.encode_cell({ r: 1, c: rH.indexOf("ราคาต่อหน่วย*") })] = { t: "n", v: 1234.5 };
  XLSX.utils.book_append_sheet(wb, ws, "ข้อมูล");
  const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
  const fromX = L.rowsToDocs(L.readImportFile("data.xlsx", bytes), "receipt", { vatRegistered: true, today: "2026-12-23" });
  t("อ่าน .xlsx: แผ่น \"ข้อมูล\" · วันที่จาก Excel · & < > · ตัวเลข", [fromX.errors, fromX.docs[0]?.docDate, fromX.docs[0]?.customer.customerName, fromX.docs[0]?.customer.branchNumber, fromX.docs[0]?.totals.subtotal], [[], "2026-12-15", "บริษัท & ลูกค้า <ไทย>", "00001", 2469]);
  const reject = (name: string, b: Uint8Array) => { try { L.readImportFile(name, b); return "รับ"; } catch (er) { return (er as Error).message; } };
  t("ไฟล์ปลอม: .xlsx ที่ไม่ใช่ zip / .csv ที่เป็น zip / ชนิดอื่น / เกิน 2 MB → ไม่รับ", [
    reject("a.xlsx", new TextEncoder().encode("a,b")).includes("ไม่ใช่ไฟล์ Excel"),
    reject("a.csv", bytes).includes("ไม่ใช่ข้อความ CSV"),
    reject("a.pdf", new Uint8Array([1])).includes(".xlsx หรือ .csv"),
    reject("a.csv", new Uint8Array(L.IMPORT_MAX_BYTES + 1)).includes("2 MB"),
  ], [true, true, true, true]);

  {
    const ex = [
      { CustomerID: "C1", CustomerName: "บริษัท เอ จำกัด", TaxID: "0105555555555", BranchType: "HQ", BranchNumber: "00000" },
      { CustomerID: "C2", CustomerName: "บริษัท เอ จำกัด", TaxID: "0105555555555", BranchType: "Branch", BranchNumber: "00001" },
      { CustomerID: "C3", CustomerName: "คุณบี", TaxID: "", BranchType: "HQ", BranchNumber: "" },
    ];
    t("จับคู่ลูกค้า: เลขภาษี+สาขา / ชื่อ (ไม่สนช่องว่าง) / มีเลขภาษีแต่ไม่ตรง = ลูกค้าใหม่", [
      matchImportCustomer({ customerName: "x", taxId: "0105555555555", branchNumber: "00001" }, ex)?.CustomerID,
      matchImportCustomer({ customerName: " คุณบี ", taxId: "", branchNumber: "" }, ex)?.CustomerID,
      matchImportCustomer({ customerName: "คุณบี", taxId: "0109999999999", branchNumber: "00000" }, ex),
    ], ["C2", "C3", null]);
  }
  t("กันสร้างซ้ำ: ไฟล์เดิม + เลขอ้างอิงเดิม = กุญแจเดิม", L.importKeyOf("receipt", "ab".repeat(32), "A1") === L.importKeyOf("receipt", "ab".repeat(32), "A1") && L.importKeyOf("receipt", "ab".repeat(32), "A1") !== L.importKeyOf("tax_invoice", "ab".repeat(32), "A1"), true);
  const router = read("src/server/routers/salesImport.router.ts");
  t("server: สร้างผ่าน procedure เดิม + lock + เก็บผลกันซ้ำ", /createCallerFactory\(billingRouter\)\(ctx\)\.createReceipt/.test(router) && /createCallerFactory\(taxInvoiceRouter\)\(ctx\)\.create/.test(router) && /getCache<SalesImportResult>\(key\)/.test(router) && /setCache\(key, result/.test(router), true);
  const page = read("src/app/(app)/sales-import/sales-import-client.tsx");
  t("หน้านำเข้า: ไม่ส่งไฟล์ขึ้น server (ไม่มี fetch/FormData/upload)", /FormData|fetch\(|\/api\/.*upload/.test(page), false);
  t("หน้านำเข้า: ไม่ใช้ xlsx อ่านไฟล์ (XLSX.read)", /XLSX\.read/.test(page), false);

  let fail = 0;
  for (const c of CASES) {
    const pass = JSON.stringify(c.got) === JSON.stringify(c.want);
    if (!pass) fail++;
    console.log(`${pass ? "✅" : "❌"} ${c.name}${pass ? "" : `\n     got  ${JSON.stringify(c.got)}\n     want ${JSON.stringify(c.want)}`}`);
  }
  console.log(`\nผ่าน ${CASES.length - fail} · ไม่ผ่าน ${fail}`);
  process.exit(fail ? 1 : 0);
})();
