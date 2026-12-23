// ===========================================
// BULK-IMPORT (Pim 23/12/2569): สร้างใบเสร็จรับเงิน / ใบกำกับภาษีหลายใบจากไฟล์ template (.xlsx / .csv)
// - ไฟล์อ่านในเบราว์เซอร์อย่างเดียว ไม่ส่งไฟล์ขึ้น server / Drive (ส่งเฉพาะข้อมูลที่ตรวจแล้ว)
// - 1 แถว = 1 รายการ · แถวที่ "เลขอ้างอิง" เดียวกัน = เอกสารใบเดียวกัน
// - ค่าระดับเอกสาร (วันที่ ลูกค้า VAT ฯลฯ) ใช้แถวแรกของใบ · แถวต่อไปเว้นว่างได้ ใส่ต่างกัน = ผิด
// - ยอดบนหน้าตรวจคิดด้วยสูตรเดียวกับ server (computeSalesTotals) — ตรวจตรงกันใน UAT
// pure / isomorphic — ใช้ทั้งหน้าเว็บและ UAT (ไม่มี DOM)
// ===========================================

import { unzipSync, strFromU8 } from "fflate";
import { roundMoney } from "@/lib/money";

export type ImportKind = "receipt" | "tax_invoice";

export const IMPORT_MAX_DOCS = 50;
export const IMPORT_MAX_ROWS = 500;
export const IMPORT_MAX_BYTES = 2 * 1024 * 1024;
const XLSX_MAX_UNZIPPED = 20 * 1024 * 1024; // กัน zip bomb

export const IMPORT_KIND_LABEL: Record<ImportKind, string> = {
  receipt: "ใบเสร็จรับเงิน",
  tax_invoice: "ใบกำกับภาษี",
};

type ColKey =
  | "ref"
  | "date"
  | "customerName"
  | "taxId"
  | "branch"
  | "address"
  | "project"
  | "description"
  | "unit"
  | "qty"
  | "unitPrice"
  | "discountPercent"
  | "isVat"
  | "vatIncluded"
  | "docDiscount"
  | "whtPercent"
  | "paymentMethod"
  | "notes";

type Col = {
  key: ColKey;
  header: string;
  required?: boolean;
  /** ค่าระดับเอกสาร — ใช้แถวแรกของใบ */
  docLevel?: boolean;
  kinds: ImportKind[];
  help: string;
  example: [string, string];
};

const BOTH: ImportKind[] = ["receipt", "tax_invoice"];

export const IMPORT_COLUMNS: Col[] = [
  { key: "ref", header: "เลขอ้างอิง", required: true, kinds: BOTH, help: "แถวที่เลขอ้างอิงเดียวกัน = เอกสารใบเดียวกัน (ใช้จัดกลุ่มเท่านั้น ไม่ใช่เลขเอกสาร — ระบบออกเลขให้)", example: ["A001", "A001"] },
  { key: "date", header: "วันที่", required: true, docLevel: true, kinds: BOTH, help: "วัน/เดือน/ปี เช่น 15/12/2569 (พ.ศ. หรือ ค.ศ.) ห้ามเป็นวันในอนาคต", example: ["15/12/2569", ""] },
  { key: "customerName", header: "ชื่อลูกค้า", required: true, docLevel: true, kinds: BOTH, help: "ไม่มีในระบบ → สร้างลูกค้าใหม่ให้ (หาจากเลขผู้เสียภาษี + สาขาก่อน แล้วค่อยใช้ชื่อ)", example: ["บริษัท ตัวอย่าง จำกัด", ""] },
  { key: "taxId", header: "เลขผู้เสียภาษีลูกค้า", docLevel: true, kinds: BOTH, help: "13 หลัก · ใบกำกับภาษีต้องมี", example: ["0105555555555", ""] },
  { key: "branch", header: "สาขาลูกค้า", docLevel: true, kinds: BOTH, help: "สำนักงานใหญ่ หรือเลขสาขา 5 หลัก เช่น 00001 · มีเลขผู้เสียภาษีต้องระบุ", example: ["สำนักงานใหญ่", ""] },
  { key: "address", header: "ที่อยู่ลูกค้า", docLevel: true, kinds: BOTH, help: "ใช้ตอนสร้างลูกค้าใหม่ (ลูกค้าที่มีอยู่แล้วใช้ที่อยู่ในระบบ)", example: ["99 ถนนสุขุมวิท กรุงเทพฯ 10110", ""] },
  { key: "project", header: "ชื่องาน/โปรเจกต์", docLevel: true, kinds: BOTH, help: "ไม่บังคับ", example: ["งานติดตั้งระบบ", ""] },
  { key: "description", header: "รายการ", required: true, kinds: BOTH, help: "ชื่อสินค้า/บริการ", example: ["ค่าบริการติดตั้ง", "อุปกรณ์"] },
  { key: "qty", header: "จำนวน", required: true, kinds: BOTH, help: "มากกว่า 0", example: ["1", "2"] },
  { key: "unit", header: "หน่วย", kinds: BOTH, help: "ไม่บังคับ เช่น งาน ชิ้น เดือน (ไม่เกิน 20 ตัวอักษร)", example: ["งาน", "ชิ้น"] },
  { key: "unitPrice", header: "ราคาต่อหน่วย", required: true, kinds: BOTH, help: "บาท (ไม่ติดลบ)", example: ["5000", "1500"] },
  { key: "discountPercent", header: "ส่วนลด %", kinds: BOTH, help: "ส่วนลดของรายการ 0–100 (ว่าง = 0)", example: ["", "10"] },
  { key: "isVat", header: "มี VAT", docLevel: true, kinds: ["receipt"], help: "ใช่ / ไม่ (ว่าง = ตามการจด VAT ของบริษัท)", example: ["ใช่", ""] },
  { key: "vatIncluded", header: "ราคารวม VAT แล้ว", docLevel: true, kinds: BOTH, help: "ใช่ / ไม่ (ว่าง = ไม่ — บวก VAT 7% เพิ่ม)", example: ["ไม่", ""] },
  { key: "docDiscount", header: "ส่วนลดท้ายบิล (บาท)", docLevel: true, kinds: BOTH, help: "ไม่บังคับ", example: ["", ""] },
  { key: "whtPercent", header: "หัก ณ ที่จ่าย %", docLevel: true, kinds: BOTH, help: "ลูกค้าหัก ณ ที่จ่ายเรา 0–15 (ว่าง = 0)", example: ["3", ""] },
  { key: "paymentMethod", header: "วิธีรับเงิน", docLevel: true, kinds: ["receipt"], help: "โอนเงิน / เงินสด / เช็ค / บัตรเครดิต / อื่น ๆ (ว่าง = โอนเงิน)", example: ["โอนเงิน", ""] },
  { key: "notes", header: "หมายเหตุ", docLevel: true, kinds: BOTH, help: "พิมพ์บนเอกสาร", example: ["", ""] },
];

export function columnsFor(kind: ImportKind): Col[] {
  return IMPORT_COLUMNS.filter((c) => c.kinds.includes(kind));
}

/** หัวคอลัมน์ในไฟล์ template (มี * = ต้องกรอก) */
export function templateHeader(c: Col): string {
  return c.required ? `${c.header}*` : c.header;
}

const normHeader = (s: string) => s.replace(/\*/g, "").replace(/\s+/g, "").toLowerCase();

// ---------- อ่านไฟล์ ----------

/** CSV แบบ RFC 4180 (ช่องในเครื่องหมายคำพูด · "" = " · ขึ้นบรรทัดในช่องได้) */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const s = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** ไฟล์ CSV จาก Excel ไทยอาจเป็น UTF-8 (มี/ไม่มี BOM) หรือ Windows-874 */
export function decodeCsvBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-874").decode(bytes);
  }
}

const XML_ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function xmlText(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return XML_ENT[e.toLowerCase()] ?? m;
  });
}
/** ข้อความทั้งหมดใน <t> (รวม rich text หลายช่วง) */
const allT = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => xmlText(m[1])).join("");

function colIndex(ref: string): number {
  const letters = (ref.match(/^[A-Z]+/) || [""])[0];
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/**
 * อ่าน .xlsx เอง (ไม่ใช้ไลบรารี xlsx 0.18 ที่มีช่องโหว่ตอน "อ่าน" ไฟล์) — อ่านแค่ข้อความในเซลล์
 * แผ่นงานชื่อ "ข้อมูล" ก่อน ไม่มี = แผ่นแรก · ไม่รันสูตร/มาโคร (อ่านค่าที่บันทึกไว้เท่านั้น)
 */
export function parseXlsx(bytes: Uint8Array): string[][] {
  let total = 0;
  const files = unzipSync(bytes, {
    filter: (f) => {
      const want =
        f.name === "xl/workbook.xml" ||
        f.name === "xl/_rels/workbook.xml.rels" ||
        f.name === "xl/sharedStrings.xml" ||
        /^xl\/worksheets\/[^/]+\.xml$/.test(f.name);
      if (!want) return false;
      total += f.originalSize;
      if (f.originalSize > XLSX_MAX_UNZIPPED || total > XLSX_MAX_UNZIPPED) throw new Error("ไฟล์ใหญ่เกินไป");
      return true;
    },
  });
  const wb = files["xl/workbook.xml"] ? strFromU8(files["xl/workbook.xml"]) : "";
  const rels = files["xl/_rels/workbook.xml.rels"] ? strFromU8(files["xl/_rels/workbook.xml.rels"]) : "";
  if (!wb) throw new Error("ไม่ใช่ไฟล์ Excel (.xlsx)");
  const sheets = [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => ({
    name: xmlText((m[0].match(/\bname="([^"]*)"/) || [])[1] || ""),
    rid: (m[0].match(/\br:id="([^"]*)"/) || [])[1] || "",
  }));
  const target = (rid: string) => {
    const rel = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((r) => r.includes(`Id="${rid}"`));
    const t = rel ? (rel.match(/\bTarget="([^"]*)"/) || [])[1] || "" : "";
    return t ? `xl/${t.replace(/^\/?xl\//, "").replace(/^\//, "")}` : "";
  };
  const pick = sheets.find((s) => s.name.trim() === "ข้อมูล") || sheets[0];
  const path = pick ? target(pick.rid) : "";
  const sheetXml = path && files[path] ? strFromU8(files[path]) : "";
  if (!sheetXml) throw new Error("ไม่พบแผ่นงานในไฟล์");

  const shared = files["xl/sharedStrings.xml"]
    ? [...strFromU8(files["xl/sharedStrings.xml"]).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => allT(m[1]))
    : [];
  const out: string[][] = [];
  for (const rm of sheetXml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const rowNo = parseInt((rm[1].match(/\br="(\d+)"/) || [])[1] || "", 10);
    const r: string[] = [];
    for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1];
      const inner = cm[2] || "";
      const ref = (attrs.match(/\br="([A-Z]+\d+)"/) || [])[1] || "";
      const t = (attrs.match(/\bt="([^"]*)"/) || [])[1] || "n";
      const v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      let val = "";
      if (t === "s") val = shared[parseInt(v || "", 10)] ?? "";
      else if (t === "inlineStr") val = allT(inner);
      else if (t === "b") val = v === "1" ? "TRUE" : "FALSE";
      else if (t === "e") val = "";
      else val = v !== undefined ? xmlText(v) : "";
      const idx = ref ? colIndex(ref) : r.length;
      if (idx >= 0 && idx < 200) r[idx] = val;
    }
    const at = Number.isFinite(rowNo) && rowNo > 0 ? rowNo - 1 : out.length;
    if (at < IMPORT_MAX_ROWS + 50) out[at] = Array.from(r, (x) => x ?? "");
  }
  return Array.from(out, (x) => x ?? []);
}

export function readImportFile(name: string, bytes: Uint8Array): string[][] {
  if (bytes.length > IMPORT_MAX_BYTES) throw new Error("ไฟล์ใหญ่เกิน 2 MB");
  const lower = name.toLowerCase();
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b; // "PK"
  if (lower.endsWith(".xlsx")) {
    if (!isZip) throw new Error("ไฟล์ .xlsx นี้ไม่ใช่ไฟล์ Excel จริง");
    return parseXlsx(bytes);
  }
  if (lower.endsWith(".csv")) {
    if (isZip) throw new Error("ไฟล์ .csv นี้ไม่ใช่ข้อความ CSV");
    return parseCsv(decodeCsvBytes(bytes));
  }
  throw new Error("รับเฉพาะไฟล์ .xlsx หรือ .csv จาก template");
}

// ---------- แปลงค่า ----------

/** วันที่ → YYYY-MM-DD (ค.ศ.) · รับ วว/ดด/ปปปป (พ.ศ./ค.ศ.), ปปปป-ดด-วว, เลขวันที่ของ Excel */
export function parseImportDate(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  let y: number, m: number, d: number;
  const serial = /^\d{5}(\.\d+)?$/.test(s) ? Math.floor(parseFloat(s)) : NaN;
  let mm: RegExpMatchArray | null;
  if (Number.isFinite(serial) && serial > 20000 && serial < 80000) {
    const dt = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
    y = dt.getUTCFullYear();
    m = dt.getUTCMonth() + 1;
    d = dt.getUTCDate();
  } else if ((mm = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) {
    d = +mm[1];
    m = +mm[2];
    y = +mm[3];
  } else if ((mm = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) {
    y = +mm[1];
    m = +mm[2];
    d = +mm[3];
  } else return null;
  if (y > 2400) y -= 543;
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null; // 31/02
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function parseImportNumber(raw: string): number | null {
  const s = raw.replace(/[,\s฿]/g, "").replace(/บาท$/, "");
  if (!s) return null;
  if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
  return parseFloat(s);
}

function parseYesNo(raw: string): boolean | null | "bad" {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (["ใช่", "มี", "yes", "y", "true", "1"].includes(s)) return true;
  if (["ไม่", "ไม่ใช่", "ไม่มี", "no", "n", "false", "0"].includes(s)) return false;
  return "bad";
}

/** สาขาลูกค้า → HQ / เลขสาขา 5 หลัก · null = ไม่ได้ระบุ · "bad" = อ่านไม่ออก */
export function parseImportBranch(raw: string): { branchType: "HQ" | "Branch"; branchNumber: string } | null | "bad" {
  const s = raw.trim();
  if (!s) return null;
  if (/^(สำนักงานใหญ่|สนญ\.?|hq|head ?office|headoffice)$/i.test(s.replace(/\s+/g, " "))) {
    return { branchType: "HQ", branchNumber: "00000" };
  }
  const digits = s.replace(/^สาขา(ที่)?\s*/, "").replace(/\D/g, "");
  if (!digits || digits.length > 5) return "bad";
  const n = digits.padStart(5, "0");
  return n === "00000" ? { branchType: "HQ", branchNumber: "00000" } : { branchType: "Branch", branchNumber: n };
}

const PAYMENT_METHOD_MAP: Record<string, "transfer" | "cash" | "cheque" | "creditCard" | "other"> = {
  โอน: "transfer",
  โอนเงิน: "transfer",
  เงินโอน: "transfer",
  transfer: "transfer",
  เงินสด: "cash",
  cash: "cash",
  เช็ค: "cheque",
  cheque: "cheque",
  บัตรเครดิต: "creditCard",
  creditcard: "creditCard",
  อื่นๆ: "other",
  อื่น: "other",
  other: "other",
};

// ---------- ยอดเงิน (สูตรเดียวกับ server: computeBillingTotals / computeTaxInvoiceTotals) ----------

export function computeSalesTotals(
  lines: { quantity: number; unitPrice: number; discountPercent: number }[],
  vatIncluded: boolean,
  discountAmount: number,
  whtPercent: number,
  isVat: boolean,
) {
  const lineTotals = lines.map((l) => roundMoney(l.quantity * l.unitPrice * (1 - l.discountPercent / 100)));
  const sumLines = lineTotals.reduce((a, b) => a + b, 0);
  let subtotal: number, vatAmount: number, grandTotal: number;
  if (!isVat) {
    subtotal = roundMoney(sumLines - discountAmount);
    vatAmount = 0;
    grandTotal = subtotal;
  } else if (vatIncluded) {
    grandTotal = roundMoney(sumLines - discountAmount);
    vatAmount = roundMoney((grandTotal * 7) / 107);
    subtotal = roundMoney(grandTotal - vatAmount);
  } else {
    subtotal = roundMoney(sumLines - discountAmount);
    vatAmount = roundMoney(subtotal * 0.07);
    grandTotal = roundMoney(subtotal + vatAmount);
  }
  const whtAmount = roundMoney((subtotal * whtPercent) / 100);
  return { lineTotals, subtotal, vatAmount, grandTotal, whtAmount, amountReceivable: roundMoney(grandTotal - whtAmount) };
}

// ---------- แถว → เอกสาร ----------

export type ImportCustomer = {
  key: string;
  customerName: string;
  taxId: string;
  branchType: "HQ" | "Branch";
  branchNumber: string;
  address: string;
};

export type ImportDoc = {
  ref: string;
  /** แถวในไฟล์ (นับแบบ Excel: หัวตาราง = แถว 1) */
  rows: number[];
  docDate: string;
  customer: ImportCustomer;
  projectName: string;
  isVat: boolean;
  vatIncluded: boolean;
  discountAmount: number;
  whtPercent: number;
  paymentMethod: "transfer" | "cash" | "cheque" | "creditCard" | "other";
  notes: string;
  lines: { description: string; unit: string; quantity: number; unitPrice: number; discountPercent: number }[];
  totals: ReturnType<typeof computeSalesTotals>;
};

export type ImportIssue = { row: number | null; message: string };

export function customerKeyOf(c: { taxId: string; branchNumber: string; customerName: string }): string {
  return c.taxId ? `tax:${c.taxId}:${c.branchNumber}` : `name:${c.customerName.replace(/\s+/g, " ").trim().toLowerCase()}`;
}

export function rowsToDocs(
  table: string[][],
  kind: ImportKind,
  opts: { vatRegistered: boolean; today: string },
): { docs: ImportDoc[]; errors: ImportIssue[] } {
  const errors: ImportIssue[] = [];
  const cols = columnsFor(kind);
  const headerIdx = table.findIndex((r) => r.some((c) => c.trim()));
  if (headerIdx < 0) return { docs: [], errors: [{ row: null, message: "ไฟล์ว่าง — ไม่พบหัวตาราง" }] };
  const header = table[headerIdx].map(normHeader);
  const pos = new Map<ColKey, number>();
  for (const c of cols) {
    const i = header.indexOf(normHeader(c.header));
    if (i >= 0) pos.set(c.key, i);
  }
  // template ผิดชนิด: มีคอลัมน์เฉพาะของอีกชนิด แต่ไม่มีคอลัมน์เฉพาะของชนิดนี้เลย
  const otherKindFirst: ImportKind = kind === "receipt" ? "tax_invoice" : "receipt";
  const only = (a: ImportKind, b: ImportKind) => columnsFor(a).filter((c) => !c.kinds.includes(b)).map((c) => normHeader(c.header));
  if (only(otherKindFirst, kind).some((h) => header.includes(h)) && !only(kind, otherKindFirst).some((h) => header.includes(h))) {
    return {
      docs: [],
      errors: [{ row: headerIdx + 1, message: `ไฟล์นี้เป็น template ของ${IMPORT_KIND_LABEL[otherKindFirst]} — เลือกชนิดเอกสารให้ตรง หรือใช้ template ของ${IMPORT_KIND_LABEL[kind]}` }],
    };
  }
  const missing = cols.filter((c) => c.required && !pos.has(c.key));
  if (missing.length) {
    const otherKind: ImportKind = kind === "receipt" ? "tax_invoice" : "receipt";
    const looksOther = columnsFor(otherKind).some((c) => !c.kinds.includes(kind) && header.includes(normHeader(c.header)));
    return {
      docs: [],
      errors: [
        {
          row: headerIdx + 1,
          message: `ไม่พบคอลัมน์ ${missing.map((c) => `"${c.header}"`).join(", ")} — ใช้ template ของ${IMPORT_KIND_LABEL[kind]}${
            looksOther ? ` (ไฟล์นี้ดูเหมือน template ของ${IMPORT_KIND_LABEL[otherKind]})` : ""
          }`,
        },
      ],
    };
  }
  const get = (r: string[], k: ColKey) => (pos.has(k) ? String(r[pos.get(k)!] ?? "").trim() : "");

  type Group = { ref: string; rows: { no: number; cells: string[] }[] };
  const groups = new Map<string, Group>();
  let dataRows = 0;
  for (let i = headerIdx + 1; i < table.length; i++) {
    const r = table[i] || [];
    if (!r.some((c) => String(c ?? "").trim())) continue;
    dataRows++;
    const no = i + 1;
    const ref = get(r, "ref");
    if (!ref) {
      errors.push({ row: no, message: "ไม่มีเลขอ้างอิง" });
      continue;
    }
    if (!groups.has(ref)) groups.set(ref, { ref, rows: [] });
    groups.get(ref)!.rows.push({ no, cells: r });
  }
  if (dataRows === 0) return { docs: [], errors: [{ row: null, message: "ไม่มีข้อมูลใต้หัวตาราง" }] };
  if (dataRows > IMPORT_MAX_ROWS) return { docs: [], errors: [{ row: null, message: `มีข้อมูล ${dataRows} แถว — นำเข้าได้ครั้งละไม่เกิน ${IMPORT_MAX_ROWS} แถว` }] };
  if (groups.size > IMPORT_MAX_DOCS) {
    return { docs: [], errors: [{ row: null, message: `มี ${groups.size} ใบ — นำเข้าได้ครั้งละไม่เกิน ${IMPORT_MAX_DOCS} ใบ (แบ่งเป็นหลายไฟล์)` }] };
  }

  const docs: ImportDoc[] = [];
  for (const g of groups.values()) {
    const first = g.rows[0];
    const err = (row: number, m: string) => errors.push({ row, message: `${g.ref}: ${m}` });
    const before = errors.length;
    // ค่าระดับเอกสาร: แถวแรก · แถวต่อไปว่างหรือเท่ากันได้
    for (const c of cols.filter((c) => c.docLevel)) {
      const v0 = get(first.cells, c.key);
      for (const r of g.rows.slice(1)) {
        const v = get(r.cells, c.key);
        if (v && v !== v0) err(r.no, `"${c.header}" ไม่ตรงกับแถวแรกของใบ (แถว ${first.no}) — เว้นว่างหรือใส่ให้เหมือนกัน`);
      }
    }
    const docDate = parseImportDate(get(first.cells, "date"));
    if (!get(first.cells, "date")) err(first.no, "ไม่มีวันที่");
    else if (!docDate) err(first.no, `วันที่ "${get(first.cells, "date")}" อ่านไม่ออก — ใช้ วว/ดด/ปปปป เช่น 15/12/2569`);
    else if (docDate > opts.today) err(first.no, "วันที่ต้องไม่เป็นวันในอนาคต");

    const customerName = get(first.cells, "customerName");
    if (!customerName) err(first.no, "ไม่มีชื่อลูกค้า");
    else if (customerName.length > 200) err(first.no, "ชื่อลูกค้ายาวเกิน 200 ตัวอักษร");
    const taxRaw = get(first.cells, "taxId").replace(/[\s-]/g, "");
    if (taxRaw && !/^\d{13}$/.test(taxRaw)) err(first.no, "เลขผู้เสียภาษีต้องเป็นตัวเลข 13 หลัก");
    const branch = parseImportBranch(get(first.cells, "branch"));
    if (branch === "bad") err(first.no, `สาขา "${get(first.cells, "branch")}" อ่านไม่ออก — ใช้ "สำนักงานใหญ่" หรือเลข 5 หลัก`);

    let isVat = kind === "tax_invoice" ? true : opts.vatRegistered;
    if (kind === "receipt") {
      const v = parseYesNo(get(first.cells, "isVat"));
      if (v === "bad") err(first.no, `"มี VAT" ใส่ได้ ใช่ / ไม่`);
      else if (v !== null) isVat = v;
      if (isVat && !opts.vatRegistered) err(first.no, "บริษัทไม่ได้จด VAT — ออกใบเสร็จแบบมี VAT ไม่ได้ (ใส่ \"ไม่\" ในช่องมี VAT)");
    } else if (!opts.vatRegistered) err(first.no, "บริษัทไม่ได้จด VAT — ออกใบกำกับภาษีไม่ได้");
    const inc = parseYesNo(get(first.cells, "vatIncluded"));
    if (inc === "bad") err(first.no, `"ราคารวม VAT แล้ว" ใส่ได้ ใช่ / ไม่`);
    const vatIncluded = inc === true;

    if (kind === "tax_invoice" && !taxRaw) err(first.no, "ใบกำกับภาษีต้องมีเลขผู้เสียภาษีลูกค้า");
    if (taxRaw && (kind === "tax_invoice" || isVat) && branch === null) err(first.no, "มีเลขผู้เสียภาษี ต้องระบุสาขาลูกค้า (สำนักงานใหญ่ หรือเลข 5 หลัก)");
    const br = branch && branch !== "bad" ? branch : { branchType: "HQ" as const, branchNumber: taxRaw ? "00000" : "" };

    const num = (r: { no: number; cells: string[] }, k: ColKey, label: string, o: { min?: number; max?: number; def?: number } = {}) => {
      const raw = get(r.cells, k);
      const n = parseImportNumber(raw);
      if (n === null) {
        if (o.def === undefined) err(r.no, `ไม่มี${label}`);
        return o.def ?? 0;
      }
      if (Number.isNaN(n)) {
        err(r.no, `${label} "${raw}" ไม่ใช่ตัวเลข`);
        return 0;
      }
      if (o.min !== undefined && n < o.min) err(r.no, `${label}ต้องไม่น้อยกว่า ${o.min}`);
      if (o.max !== undefined && n > o.max) err(r.no, `${label}ต้องไม่เกิน ${o.max}`);
      return n;
    };
    const discountAmount = num(first, "docDiscount", "ส่วนลดท้ายบิล", { min: 0, def: 0 });
    const whtPercent = num(first, "whtPercent", "หัก ณ ที่จ่าย %", { min: 0, max: 15, def: 0 });

    let paymentMethod: ImportDoc["paymentMethod"] = "transfer";
    if (kind === "receipt") {
      const raw = get(first.cells, "paymentMethod").replace(/\s+/g, "").toLowerCase();
      if (raw) {
        const m = PAYMENT_METHOD_MAP[raw];
        if (!m) err(first.no, `วิธีรับเงิน "${get(first.cells, "paymentMethod")}" ใช้ได้: โอนเงิน / เงินสด / เช็ค / บัตรเครดิต / อื่น ๆ`);
        else paymentMethod = m;
      }
    }

    const lines: ImportDoc["lines"] = [];
    for (const r of g.rows) {
      const description = get(r.cells, "description");
      if (!description) err(r.no, "ไม่มีรายการ");
      else if (description.length > 500) err(r.no, "รายการยาวเกิน 500 ตัวอักษร");
      const quantity = num(r, "qty", "จำนวน");
      if (get(r.cells, "qty") && quantity <= 0) err(r.no, "จำนวนต้องมากกว่า 0");
      const unitPrice = num(r, "unitPrice", "ราคาต่อหน่วย", { min: 0 });
      const discountPercent = num(r, "discountPercent", "ส่วนลด %", { min: 0, max: 100, def: 0 });
      // UNIT-01: หน่วย ไม่บังคับ · คอลัมน์ "ประเภท" (template เก่า) ไม่ใช้แล้ว — ข้ามไป
      const unit = get(r.cells, "unit");
      if (unit.length > 20) err(r.no, "หน่วยยาวเกิน 20 ตัวอักษร");
      lines.push({ description, unit, quantity, unitPrice, discountPercent });
    }
    if (lines.length > 100) err(first.no, "ใบเดียวมีได้ไม่เกิน 100 รายการ");

    const totals = computeSalesTotals(lines, vatIncluded, discountAmount, whtPercent, isVat);
    if (errors.length === before && !(totals.grandTotal > 0)) err(first.no, "ยอดรวมต้องมากกว่า 0");
    const notes = get(first.cells, "notes");
    if (notes.length > 1000) err(first.no, "หมายเหตุยาวเกิน 1000 ตัวอักษร");
    const projectName = get(first.cells, "project");
    if (projectName.length > 200) err(first.no, "ชื่องานยาวเกิน 200 ตัวอักษร");

    const customer = {
      customerName,
      taxId: taxRaw,
      branchType: br.branchType,
      branchNumber: br.branchNumber,
      address: get(first.cells, "address").slice(0, 500),
    };
    docs.push({
      ref: g.ref,
      rows: g.rows.map((r) => r.no),
      docDate: docDate || "",
      customer: { key: customerKeyOf(customer), ...customer },
      projectName,
      isVat,
      vatIncluded,
      discountAmount,
      whtPercent,
      paymentMethod,
      notes,
      lines,
      totals,
    });
  }
  // ออกเลขตามลำดับวันที่ (เลขเรียงตามวันในไฟล์นี้)
  docs.sort((a, b) => (a.docDate < b.docDate ? -1 : a.docDate > b.docDate ? 1 : a.rows[0] - b.rows[0]));
  errors.sort((a, b) => (a.row ?? 0) - (b.row ?? 0));
  return { docs, errors };
}

const normName = (s: string) => (s || "").replace(/\s+/g, " ").trim().toLowerCase();
const branchOfRow = (c: Record<string, string>) => (c.BranchType === "Branch" ? (c.BranchNumber || "").padStart(5, "0") : "00000");

/**
 * หาลูกค้าในระบบ (แถวชีต Customers): มีเลขผู้เสียภาษี = เลข + สาขาต้องตรง (ใบกำกับใช้เลขจากลูกค้าในระบบ)
 * · ไม่มีเลข = ชื่อตรงกัน (ไม่สนช่องว่าง/ตัวพิมพ์) · ไม่พบ = null (สร้างลูกค้าใหม่)
 */
export function matchImportCustomer(
  c: { customerName: string; taxId: string; branchNumber: string },
  existing: Record<string, string>[],
): Record<string, string> | null {
  if (c.taxId) {
    return existing.find((e) => (e.TaxID || "").replace(/\D/g, "") === c.taxId && branchOfRow(e) === (c.branchNumber || "00000")) || null;
  }
  const n = normName(c.customerName);
  return existing.find((e) => normName(e.CustomerName) === n) || null;
}

/** ลูกค้าไม่ซ้ำในไฟล์ (ชื่อ/ที่อยู่จากใบแรกที่พบ) */
export function uniqueCustomers(docs: ImportDoc[]): ImportCustomer[] {
  const m = new Map<string, ImportCustomer>();
  for (const d of docs) if (!m.has(d.customer.key)) m.set(d.customer.key, d.customer);
  return [...m.values()];
}

// ---------- ข้อมูลที่ส่งให้ server (สร้างเอกสารผ่าน procedure เดิม — กติกาเดิมทุกข้อ) ----------

export function receiptPayload(d: ImportDoc, customerId: string) {
  return {
    docDate: d.docDate,
    customerId,
    projectName: d.projectName || undefined,
    vatIncluded: d.vatIncluded,
    isVat: d.isVat,
    discountAmount: d.discountAmount,
    whtPercent: d.whtPercent,
    notes: d.notes || undefined,
    paymentMethod: d.paymentMethod,
    lines: d.lines.map((l) => ({
      description: l.description,
      unit: l.unit,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      discountPercent: l.discountPercent,
    })),
  };
}

export function taxInvoicePayload(d: ImportDoc, customerId: string) {
  return {
    docDate: d.docDate,
    customerId,
    projectName: d.projectName || undefined,
    vatIncluded: d.vatIncluded,
    discountAmount: d.discountAmount,
    whtPercent: d.whtPercent,
    notes: d.notes || undefined,
    lines: d.lines.map((l) => ({
      description: l.description,
      unit: l.unit,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      discountPercent: l.discountPercent,
    })),
    issue: true,
  };
}

/** กุญแจกันสร้างซ้ำ: ไฟล์เดิม (hash) + ชนิด + เลขอ้างอิง → อัปโหลดไฟล์เดิมซ้ำ = ได้ใบเดิม ไม่ออกเลขใหม่ */
export function importKeyOf(kind: ImportKind, fileHash: string, ref: string): string {
  return `${kind}:${fileHash.slice(0, 32)}:${ref}`.slice(0, 120);
}
