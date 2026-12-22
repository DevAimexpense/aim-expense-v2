// UAT BUGS_20261222x2214 — UP-01 (รับสคริปต์จัดรูปแบบ AF* ของ Acrobat) · UP-02 (ชื่อไม่มีนามสกุล) · R2-04 · UP-05
// รันจากโฟลเดอร์ aim-expense: npx -y tsx scripts/<โฟลเดอร์นี้>/bugs2214.test.ts
// ถ้ามีโฟลเดอร์ reference ของกรมสรรพากร (../WTH3.pdf ฯลฯ) จะลองกับไฟล์จริงด้วย
import { existsSync, readFileSync } from "node:fs";
(async () => {
  const { checkUpload, isAcrobatFormatScript, isBrandingImageValue } = await import("../../src/lib/security/upload-types");
  const enc = (s: string) => new Uint8Array(Buffer.from(s, "latin1"));
  const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46]);
  const EXE = enc("MZ\x90\x00 this program cannot be run in DOS mode");
  const pdfWith = (body: string) => enc(`%PDF-1.7\n${body}\n%%EOF`);
  const f = (name: string, bytes: Uint8Array, type = "") => checkUpload({ name, type, size: bytes.length }, bytes);
  const ok = (r: ReturnType<typeof checkUpload>) => (r.ok ? `ok:${r.ext}` : "reject");
  const field = (js: string) => pdfWith(`5 0 obj << /AA << /F << /JS(${js})/S/JavaScript>> >> >> endobj`);
  const route = readFileSync("src/app/api/payments/upload/route.ts", "utf8");
  const orgRouter = readFileSync("src/server/routers/org.router.ts", "utf8");

  const CASES: { name: string; got: unknown; want: unknown }[] = [
    // UP-01
    { name: "AF: จัดรูปแบบตัวเลข (แบบฟอร์มกรมฯ) → รับ", got: ok(f("50tawi.pdf", field('AFNumber_Format\\(2, 0, 0, 0, "", true\\);'))), want: "ok:pdf" },
    { name: "AF: ช่องเลขผู้เสียภาษี AFSpecial_KeystrokeEx → รับ", got: ok(f("a.pdf", field('AFSpecial_KeystrokeEx\\("9 9999 99999 99 9"\\);'))), want: "ok:pdf" },
    { name: "AF: หลายคำสั่งต่อกัน + รวมยอด new Array → รับ", got: isAcrobatFormatScript('AFNumber_Keystroke(2, 0, 0, 0, "", true); AFSimple_Calculate("SUM", new Array ("a", "b"));'), want: true },
    { name: "AF: hex string → รับ", got: ok(f("a.pdf", pdfWith(`<< /JS <${Buffer.from('AFDate_FormatEx("dd/mm/yyyy");').toString("hex")}> /S /JavaScript >>`))), want: "ok:pdf" },
    { name: "AF ตามด้วยคำสั่งอื่น → ไม่รับ", got: ok(f("a.pdf", field('AFNumber_Format\\(2\\); app.launchURL\\("http://x"\\);'))), want: "reject" },
    { name: "AF ที่อาร์กิวเมนต์เป็นนิพจน์ (เรียกฟังก์ชันซ้อน) → ไม่รับ", got: isAcrobatFormatScript("AFNumber_Format(eval(\"1\"))"), want: false },
    { name: "ชื่อคล้าย AF แต่ไม่ใช่ฟังก์ชันมาตรฐาน (AFEvil_x) → ไม่รับ", got: isAcrobatFormatScript("AFEvil_Run(1)"), want: false },
    { name: "สคริปต์ทั่วไป app.alert → ไม่รับ", got: ok(f("a.pdf", field("app.alert\\(1\\)"))), want: "reject" },
    { name: "/JS ชี้ไป object อื่น (ตรวจเนื้อไม่ได้) → ไม่รับ", got: ok(f("a.pdf", pdfWith("<< /S /JavaScript /JS 12 0 R >>"))), want: "reject" },
    { name: "สคริปต์ระดับเอกสาร (Names /JavaScript) → ไม่รับ", got: ok(f("a.pdf", pdfWith("<< /Names << /JavaScript 9 0 R >> >>"))), want: "reject" },
    { name: "AF + /Launch ในไฟล์เดียวกัน → ไม่รับ", got: ok(f("a.pdf", pdfWith('<< /JS(AFNumber_Format\\(2\\);)/S/JavaScript >> << /S /Launch /F (cmd.exe) >>'))), want: "reject" },
    { name: "ซ่อนชื่อ /J#53 กับสคริปต์ทั่วไป → ไม่รับ", got: ok(f("a.pdf", pdfWith("<< /S /JavaScript /J#53 (app.alert(1)) >>"))), want: "reject" },
    { name: "UTF-16 สคริปต์ทั่วไป → ไม่รับ", got: ok(f("a.pdf", pdfWith(`<< /S /JavaScript /JS <FEFF${Buffer.from("app.alert(1)", "utf16le").swap16().toString("hex")}> >>`))), want: "reject" },
    { name: "regex ไม่ช้าผิดปกติกับอาร์กิวเมนต์ยาวที่ตั้งใจให้พัง", got: (() => { const t = Date.now(); isAcrobatFormatScript(`AFNumber_Format(${"1 ,".repeat(5000)} x)`); return Date.now() - t < 500; })(), want: true },
    // UP-02
    { name: "ชื่อไม่มีนามสกุล + เนื้อ JPG + ชนิด image/jpeg → รับ", got: ok(f("IMG_20261222_1015", JPG, "image/jpeg")), want: "ok:jpg" },
    { name: "ชื่อไม่มีนามสกุล + เนื้อ .exe → ไม่รับ", got: ok(f("IMG_1015", EXE, "image/jpeg")), want: "reject" },
    { name: "ชื่อไม่มีนามสกุล + ชนิดโปรแกรม → ไม่รับ", got: ok(f("IMG_1015", JPG, "application/x-msdownload")), want: "reject" },
    { name: "นามสกุลอื่น (.heic) ยังไม่รับ", got: ok(f("a.heic", JPG, "image/heic")), want: "reject" },
    // R2-04
    { name: "R2-04: route แนบใบเสร็จตรวจงวดก่อนอัปโหลด แม้วันที่ไม่เปลี่ยน", got: /else if \(fileType === "receipt"\) \{[\s\S]{0,400}assertPaymentPeriodOpen\(org\.orgId, \[payment\], "แนบใบเสร็จ"\)/.test(route) && route.indexOf('"แนบใบเสร็จ"') < route.indexOf("drive.uploadPaymentFile"), want: true },
    // UP-05
    { name: "UP-05: โลโก้ PNG data URL → รับ / ล้างค่า → รับ", got: [isBrandingImageValue("data:image/png;base64,iVBORw0KGgo="), isBrandingImageValue("")], want: [true, true] },
    { name: "UP-05: SVG / ข้อความ / javascript: → ไม่รับ", got: ["data:image/svg+xml;base64,PHN2Zz4=", "hello", "javascript:alert(1)", "data:image/png;base64,<x>"].map(isBrandingImageValue), want: [false, false, false, false] },
    { name: "UP-05: org.update ใช้ตัวตรวจนี้กับ logoUrl + signatureUrl", got: /logoUrl: brandingImage/.test(orgRouter) && /signatureUrl: brandingImage/.test(orgRouter), want: true },
  ];

  // ไฟล์จริงของกรมสรรพากร (ถ้ามี) — ทุกฉบับต้องรับ
  const RD = ["WTH3.pdf", "ภงด.3.pdf", "ภงด.53.pdf", "ใบแนบภงด.53.pdf", "AttachPP30_010968.pdf"].map((n) => `../${n}`).filter((p) => existsSync(p));
  for (const p of RD) {
    const b = new Uint8Array(readFileSync(p));
    CASES.push({ name: `ไฟล์จริงกรมสรรพากร ${p.slice(3)} → รับ`, got: ok(checkUpload({ name: p.slice(3), type: "application/pdf", size: 1 }, b)), want: "ok:pdf" });
  }

  let fail = 0;
  for (const c of CASES) {
    const pass = JSON.stringify(c.got) === JSON.stringify(c.want);
    if (!pass) fail++;
    console.log(`${pass ? "✅" : "❌"} ${c.name}${pass ? "" : `\n     got  ${JSON.stringify(c.got)}\n     want ${JSON.stringify(c.want)}`}`);
  }
  console.log(`\nผ่าน ${CASES.length - fail} · ไม่ผ่าน ${fail}`);
  process.exit(fail ? 1 : 0);
})();
