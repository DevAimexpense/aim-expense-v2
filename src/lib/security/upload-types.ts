// ===========================================
// UPLOAD-01: กติกาไฟล์แนบชุดเดียวทั้งระบบ (ใช้ทั้งหน้าจอและ server) — Pim 22/12/2569
//   รับเฉพาะ PDF / JPG / PNG เท่านั้น · ตัดสินจาก "เนื้อไฟล์จริง" (magic bytes) ไม่ใช่นามสกุลหรือชนิดที่เบราว์เซอร์บอก
//   ไม่รับไฟล์ที่อาจเป็นอันตราย: ไฟล์ปลอมนามสกุล · PDF ที่ฝังสคริปต์/คำสั่งเปิดโปรแกรม · ไฟล์ว่าง · เกิน 10 MB
// ไม่มี import ฝั่ง server — ใช้ในเบราว์เซอร์ได้
// ===========================================

export type UploadMime = "application/pdf" | "image/jpeg" | "image/png";

export const UPLOAD_TYPES: { mime: UploadMime; ext: string; exts: string[] }[] = [
  { mime: "application/pdf", ext: "pdf", exts: ["pdf"] },
  { mime: "image/jpeg", ext: "jpg", exts: ["jpg", "jpeg"] },
  { mime: "image/png", ext: "png", exts: ["png"] },
];

/** ค่า accept ของ <input type="file"> — ตัวเลือกไฟล์แสดงเฉพาะชนิดที่รับ */
export const UPLOAD_ACCEPT = ".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png";
/** รูปเท่านั้น (โลโก้ / ลายเซ็น) */
export const IMAGE_UPLOAD_ACCEPT = ".jpg,.jpeg,.png,image/jpeg,image/png";
export const UPLOAD_TYPES_LABEL = "PDF, JPG หรือ PNG";
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const ALLOWED_EXTS = UPLOAD_TYPES.flatMap((t) => t.exts);
const ALLOWED_MIMES: string[] = UPLOAD_TYPES.map((t) => t.mime);

/** ชนิดไฟล์จากเนื้อไฟล์ (ไบต์แรก) · null = ไม่ใช่ PDF/JPG/PNG */
export function sniffUploadType(bytes: Uint8Array): UploadMime | null {
  const at = (sig: number[], offset = 0) => sig.every((b, i) => bytes[offset + i] === b);
  if (at([0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf"; // %PDF-
  if (at([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (at([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  return null;
}

/**
 * PDF ที่มีของที่สั่งทำงานได้ (สคริปต์ / เปิดโปรแกรม / สื่อฝังตัว) — ใบเสร็จ/สลิป/ใบกำกับจริงไม่มีของพวกนี้
 * ถอดรหัสชื่อแบบ #xx ก่อนค้น (กันซ่อนเป็น /J#61vaScript) · ไฟล์แนบใน PDF (/EmbeddedFile) ยังรับ —
 * ใบกำกับภาษีอิเล็กทรอนิกส์ (e-Tax, PDF/A-3) ฝัง XML ไว้แบบนี้
 * ข้ามเนื้อใน stream (ข้อมูลบีบอัด/รูป) — ไบต์สุ่มอาจบังเอิญเป็น "/JS" ทำให้ไฟล์ดีถูกปฏิเสธ
 * ข้อจำกัด: สคริปต์ที่ซ่อนใน object stream แบบบีบอัดตรวจไม่เจอ — ไฟล์เก็บใน Google Drive ซึ่งเปิดดูโดยไม่รันสคริปต์ใน PDF
 * UP-01 (Pim 22/12/2569): ยกเว้นสคริปต์จัดรูปแบบช่องกรอกมาตรฐานของ Acrobat (AF*) — ดู isAcrobatFormatScript
 */
const PDF_ACTIVE = /\/(JavaScript|JS|Launch|RichMedia)(?=[\s/<>[\]()%{}]|$)/g;

/**
 * สคริปต์จัดรูปแบบช่องกรอกมาตรฐานของ Acrobat (AFNumber_Format, AFSpecial_KeystrokeEx …) ทำแค่จัดรูปแบบตัวเลข/วันที่ในช่อง
 * แบบฟอร์ม PDF ของกรมสรรพากร (50 ทวิ, ภ.ง.ด.3/53, ใบแนบ ภ.พ.30) มีทุกฉบับ → รับ
 * ต้องเป็นการเรียกฟังก์ชัน AF* ล้วน ๆ ที่อาร์กิวเมนต์เป็นค่าคงที่ (ตัวเลข / ข้อความ / true-false / new Array ของข้อความ)
 */
const AF_STR = `(?:"[^"\\\\]*"|'[^'\\\\]*')`;
const AF_ARG = `(?:-?\\d+(?:\\.\\d+)?|${AF_STR}|true|false|new\\s+Array\\s*\\(\\s*(?:${AF_STR}(?:\\s*,\\s*${AF_STR})*)?\\s*\\))`;
// คั่นอาร์กิวเมนต์ด้วย "," เสมอ (ไม่มีทางจับซ้อน — กัน regex ช้าผิดปกติกับไฟล์ที่ตั้งใจโจมตี)
const AF_CALL = new RegExp(
  `^AF(?:Number|Percent|Date|Time|Special|Range|Simple)_[A-Za-z]+\\s*\\(\\s*(?:${AF_ARG}(?:\\s*,\\s*${AF_ARG})*)?\\s*\\)$`,
);
export function isAcrobatFormatScript(js: string): boolean {
  const statements = js.split(";").map((s) => s.trim()).filter(Boolean);
  return statements.length > 0 && statements.every((s) => AF_CALL.test(s));
}

/** อ่าน PDF literal string ที่เริ่มหลัง "(" (รองรับ escape + วงเล็บซ้อน) · null = ไม่ปิดวงเล็บ */
function readPdfLiteral(text: string, start: number): string | null {
  const ESC: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };
  let depth = 1;
  let out = "";
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") {
      const n = text[i + 1];
      if (n === undefined) return null;
      const oct = /^[0-7]{1,3}/.exec(text.slice(i + 1, i + 4));
      if (oct) {
        out += String.fromCharCode(parseInt(oct[0], 8));
        i += oct[0].length;
      } else {
        out += ESC[n] ?? (n === "\r" || n === "\n" ? "" : n);
        i += 1;
      }
      continue;
    }
    if (c === "(") depth++;
    if (c === ")" && --depth === 0) return out;
    out += c;
  }
  return null;
}

/** เนื้อสคริปต์หลัง /JS (literal หรือ hex string) · null = อ้างไป object/stream อื่น (ตรวจเนื้อไม่ได้ → ไม่รับ) */
function readJsValue(text: string, at: number): string | null {
  let i = at;
  while (i < text.length && /\s/.test(text[i])) i++;
  let raw: string | null = null;
  if (text[i] === "(") raw = readPdfLiteral(text, i + 1);
  else if (text[i] === "<" && text[i + 1] !== "<") {
    const end = text.indexOf(">", i);
    if (end < 0) return null;
    const hex = text.slice(i + 1, end).replace(/\s/g, "");
    if (!/^[0-9A-Fa-f]*$/.test(hex)) return null;
    raw = (hex.length % 2 ? hex + "0" : hex).replace(/../g, (h) => String.fromCharCode(parseInt(h, 16)));
  }
  if (raw === null) return null;
  if (raw.charCodeAt(0) === 0xfe && raw.charCodeAt(1) === 0xff) {
    // UTF-16BE (มี BOM)
    let s = "";
    for (let k = 2; k + 1 < raw.length; k += 2) s += String.fromCharCode((raw.charCodeAt(k) << 8) | raw.charCodeAt(k + 1));
    raw = s;
  }
  return raw;
}

export function findPdfActiveContent(bytes: Uint8Array): string | null {
  let text = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    text += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
  }
  // ถอด #xx เฉพาะในชื่อ — ไม่แตะเนื้อ string ของสคริปต์
  // ชื่อคำสั่งที่ถูกซ่อนด้วย #xx (เช่น /J#61vaScript) = ตั้งใจหลบการตรวจ (โปรแกรมทั่วไปไม่เขียนแบบนี้) → ไม่รับทันที
  let hidden: string | null = null;
  const decoded = text
    .replace(/stream\r?\n[\s\S]*?endstream/g, " ")
    .replace(/\/[^\s/<>[\]()%{}]*/g, (name) => {
      if (!name.includes("#")) return name;
      const plain = name.replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
      const hit = /^\/(JavaScript|JS|Launch|RichMedia)$/.exec(plain);
      if (hit && plain !== name) hidden ??= hit[1];
      return plain;
    });
  if (hidden) return hidden;
  PDF_ACTIVE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PDF_ACTIVE.exec(decoded))) {
    const name = m[1];
    const at = m.index;
    if (name === "JavaScript") {
      // "/S /JavaScript" = ชนิดของ action (เนื้อตรวจที่ /JS คู่กัน) · ที่อื่น (เช่น Names tree = สคริปต์ระดับเอกสาร) ไม่รับ
      if (/\/S\s*$/.test(decoded.slice(Math.max(0, at - 8), at))) continue;
      return name;
    }
    if (name === "JS") {
      const js = readJsValue(decoded, at + 3);
      if (js !== null && isAcrobatFormatScript(js)) continue;
      return name;
    }
    return name; // Launch / RichMedia
  }
  return null;
}

export type UploadCheck =
  | { ok: true; mime: UploadMime; ext: string }
  | { ok: false; error: string };

/**
 * ตรวจไฟล์ทั้งก้อน — ใช้ทั้งหน้าจอ (ก่อนส่ง) และ server (ด่านจริง)
 * mime/ext ที่คืน = ตามเนื้อไฟล์จริง (ใช้ตั้งชื่อ/ชนิดตอนเก็บลง Drive)
 */
export function checkUpload(
  file: { name?: string; type?: string; size: number },
  bytes: Uint8Array,
  opts?: { imagesOnly?: boolean },
): UploadCheck {
  const label = opts?.imagesOnly ? "JPG หรือ PNG" : UPLOAD_TYPES_LABEL;
  if (!file.size || bytes.length === 0) return { ok: false, error: "ไฟล์ว่าง — กรุณาเลือกไฟล์ใหม่" };
  if (file.size > MAX_UPLOAD_BYTES) {
    return { ok: false, error: `ไฟล์ใหญ่เกิน ${MAX_UPLOAD_BYTES / 1024 / 1024} MB` };
  }
  const ext = (file.name || "").includes(".") ? (file.name || "").split(".").pop()!.toLowerCase() : "";
  // UP-02: ชื่อไม่มีนามสกุล (มือถือบางแอป) → ใช้ชนิดที่เบราว์เซอร์บอก + เนื้อไฟล์ตัดสินแทน
  if (ext && !ALLOWED_EXTS.includes(ext)) {
    return { ok: false, error: `รับเฉพาะไฟล์ ${label} เท่านั้น (ไฟล์นี้เป็น .${ext})` };
  }
  const real = sniffUploadType(bytes);
  // ชนิดที่ไฟล์อ้าง (นามสกุลก่อน · ไม่มีชื่อไฟล์ = ชนิดที่เบราว์เซอร์บอก) ต้องเป็นกลุ่มเดียวกับเนื้อจริง (PDF ↔ รูป)
  const declared = ext || (file.type === "application/pdf" ? "pdf" : file.type?.startsWith("image/") ? "jpg" : "");
  if (!ext && file.type && !ALLOWED_MIMES.includes(file.type)) {
    return { ok: false, error: `รับเฉพาะไฟล์ ${label} เท่านั้น` };
  }
  const declaredPdf = declared === "pdf";
  const declaredImage = declared !== "" && declared !== "pdf";
  if (!real || (real === "application/pdf" ? declaredImage : declaredPdf)) {
    return {
      ok: false,
      error: `เนื้อไฟล์ไม่ใช่ ${label} จริง — อาจเป็นไฟล์อันตรายที่เปลี่ยนนามสกุล ระบบไม่รับไฟล์นี้`,
    };
  }
  if (opts?.imagesOnly && real === "application/pdf") {
    return { ok: false, error: `รับเฉพาะรูป ${label} เท่านั้น` };
  }
  if (real === "application/pdf") {
    const active = findPdfActiveContent(bytes);
    if (active) {
      return {
        ok: false,
        error: `PDF นี้มีคำสั่งฝังอยู่ (/${active}) ระบบไม่รับเพื่อความปลอดภัย — เปิดไฟล์แล้วสั่งพิมพ์เป็น PDF ใหม่ (Print → Save as PDF) แล้วแนบอีกครั้ง`,
      };
    }
  }
  const t = UPLOAD_TYPES.find((x) => x.mime === real)!;
  return { ok: true, mime: real, ext: t.ext };
}

/** หน้าจอ: ตรวจไฟล์ก่อนรับ (อ่านเนื้อไฟล์จริง) · null = ผ่าน */
export async function checkUploadFile(file: File, opts?: { imagesOnly?: boolean }): Promise<string | null> {
  if (file.size > MAX_UPLOAD_BYTES) return `ไฟล์ใหญ่เกิน ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const r = checkUpload({ name: file.name, type: file.type, size: file.size }, bytes, opts);
    return r.ok ? null : r.error;
  } catch {
    return "อ่านไฟล์ไม่ได้ — กรุณาเลือกไฟล์ใหม่";
  }
}

/** PDF ที่ระบบสร้างเอง (ใบเอกสาร) — ไม่จำกัด 10 MB แต่ต้องเป็น PDF จริงและไม่มีสคริปต์ · null = ผ่าน */
export function generatedPdfError(bytes: Uint8Array): string | null {
  if (sniffUploadType(bytes) !== "application/pdf") return "เนื้อไฟล์ไม่ใช่ PDF จริง — ระบบไม่รับไฟล์นี้";
  const active = findPdfActiveContent(bytes);
  return active ? `PDF มีคำสั่งฝังอยู่ (/${active}) ระบบไม่รับเพื่อความปลอดภัย` : null;
}

/** UP-05: ค่าโลโก้/ลายเซ็นที่เก็บได้ — data URL ของรูป PNG/JPG เท่านั้น · "" = ล้าง */
export function isBrandingImageValue(v: string): boolean {
  return v === "" || /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(v);
}
