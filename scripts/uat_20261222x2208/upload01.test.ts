// UAT UPLOAD-01 — แนบไฟล์ทั้งระบบ: PDF/JPG/PNG เท่านั้น (ตามเนื้อไฟล์จริง) · ไม่รับไฟล์อันตราย · ลากวางได้
// รันจากโฟลเดอร์ aim-expense: npx -y tsx scripts/<โฟลเดอร์นี้>/upload01.test.ts
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
(async () => {
  const { checkUpload, generatedPdfError } = await import("../../src/lib/security/upload-types");
  const { validateUploadedFile } = await import("../../src/lib/security/file-validation");
  const enc = (s: string) => new Uint8Array(Buffer.from(s, "latin1"));
  const PDF = enc("%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n%%EOF");
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46]);
  const EXE = enc("MZ\x90\x00 this program cannot be run in DOS mode");
  const HTML = enc("<html><script>alert(1)</script></html>");
  const SVG = enc('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
  const f = (name: string, bytes: Uint8Array, type = "") => checkUpload({ name, type, size: bytes.length }, bytes);
  const ok = (r: ReturnType<typeof checkUpload>) => (r.ok ? `ok:${r.mime}:${r.ext}` : "reject");

  const pdfWith = (body: string) => enc(`%PDF-1.7\n${body}\n%%EOF`);
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  const tsx = walk("src").filter((p) => p.endsWith(".tsx") && !p.includes("zz-smoke"));
  const rawImageAccept = tsx.filter((p) => /accept="[^"]*image\/\*/.test(readFileSync(p, "utf8")));
  const routes = ["billings/upload", "tax-invoices/upload", "payments/upload", "statements/upload", "ocr/receipt"].map((r) =>
    readFileSync(`src/app/api/${r}/route.ts`, "utf8"),
  );
  const line = readFileSync("src/lib/line/handlers.ts", "utf8");

  const CASES: { name: string; got: unknown; want: unknown }[] = [
    { name: "PDF จริง → รับ", got: ok(f("slip.pdf", PDF, "application/pdf")), want: "ok:application/pdf:pdf" },
    { name: "JPG จริง → รับ", got: ok(f("slip.jpg", JPG, "image/jpeg")), want: "ok:image/jpeg:jpg" },
    { name: "PNG จริง → รับ", got: ok(f("slip.png", PNG, "image/png")), want: "ok:image/png:png" },
    { name: ".JPEG ตัวใหญ่ → รับ", got: ok(f("SLIP.JPEG", JPG)), want: "ok:image/jpeg:jpg" },
    { name: "PNG ตั้งชื่อ .jpg (รูปเหมือนกัน) → รับ ใช้ชนิดจริง png", got: ok(f("a.jpg", PNG, "image/jpeg")), want: "ok:image/png:png" },
    { name: "โปรแกรม .exe เปลี่ยนชื่อเป็น .pdf → ไม่รับ", got: ok(f("slip.pdf", EXE, "application/pdf")), want: "reject" },
    { name: "HTML (มีสคริปต์) เปลี่ยนชื่อเป็น .png → ไม่รับ", got: ok(f("slip.png", HTML, "image/png")), want: "reject" },
    { name: "SVG → ไม่รับ", got: ok(f("logo.svg", SVG, "image/svg+xml")), want: "reject" },
    { name: "PNG ตั้งชื่อ .pdf → ไม่รับ (คนละกลุ่ม)", got: ok(f("a.pdf", PNG)), want: "reject" },
    { name: "PDF ตั้งชื่อ .jpg → ไม่รับ", got: ok(f("a.jpg", PDF)), want: "reject" },
    { name: ".webp / .gif / .heic / .docx / .xlsx / .zip → ไม่รับ", got: ["a.webp", "a.gif", "a.heic", "a.docx", "a.xlsx", "a.zip"].map((n) => ok(f(n, JPG))), want: Array(6).fill("reject") },
    { name: "ไม่มีนามสกุล + ชนิดแปลก → ไม่รับ", got: ok(f("", JPG, "application/octet-stream")), want: "reject" },
    { name: "ไฟล์ว่าง → ไม่รับ", got: ok(f("a.pdf", new Uint8Array(0))), want: "reject" },
    { name: "เกิน 10 MB → ไม่รับ", got: checkUpload({ name: "a.pdf", size: 10 * 1024 * 1024 + 1 }, PDF).ok, want: false },
    { name: "PDF ฝัง JavaScript → ไม่รับ", got: ok(f("a.pdf", pdfWith("<< /S /JavaScript /JS (app.alert(1)) >>"))), want: "reject" },
    { name: "PDF ซ่อนชื่อ /J#61vaScript → ไม่รับ", got: ok(f("a.pdf", pdfWith("<< /S /J#61vaScript >>"))), want: "reject" },
    { name: "PDF สั่งเปิดโปรแกรม /Launch → ไม่รับ", got: ok(f("a.pdf", pdfWith("<< /S /Launch /F (cmd.exe) >>"))), want: "reject" },
    { name: "PDF มี \"/JS\" บังเอิญในข้อมูลรูป (ใน stream) → รับ", got: ok(f("a.pdf", pdfWith("stream\n\x00/JS \x01\x02\nendstream"))), want: "ok:application/pdf:pdf" },
    { name: "e-Tax PDF ฝัง XML (/EmbeddedFile) → รับ", got: ok(f("etax.pdf", pdfWith("<< /Type /EmbeddedFile /Subtype /text#2Fxml >>"))), want: "ok:application/pdf:pdf" },
    { name: "โลโก้ (รูปเท่านั้น) ส่ง PDF → ไม่รับ", got: checkUpload({ name: "a.pdf", size: PDF.length }, PDF, { imagesOnly: true }).ok, want: false },
    { name: "server คืนชนิดจริงไว้ตั้งชื่อไฟล์ใน Drive", got: validateUploadedFile({ type: "image/jpeg", size: PNG.length, name: "a.jpg" }, Buffer.from(PNG)), want: { mime: "image/png", ext: "png" } },
    { name: "server โยน error เมื่อไม่ผ่าน", got: (() => { try { validateUploadedFile({ type: "application/pdf", size: EXE.length, name: "a.pdf" }, Buffer.from(EXE)); return "passed"; } catch { return "threw"; } })(), want: "threw" },
    { name: "PDF ที่ระบบสร้าง: HTML ปลอมเป็น PDF → ไม่รับ", got: generatedPdfError(HTML) !== null, want: true },
    { name: "PDF ที่ระบบสร้าง: PDF จริง → รับ", got: generatedPdfError(PDF), want: null },
    { name: "API อัปโหลดทั้ง 5 ใช้ชนิดตามเนื้อไฟล์ (ส่งชื่อไฟล์ + checked)", got: routes.every((r) => /checked = validateUploadedFile\(\{ type: file\.type, size: file\.size, name: file\.name \}/.test(r)), want: true },
    { name: "LINE: ไม่รับ .webp และตรวจเนื้อไฟล์หลังดาวน์โหลด", got: !/"webp"\]/.test(line) && /checkUpload\(\{ size: buffer\.length, type: declaredMimeType \}, buffer\)/.test(line), want: true },
    { name: "ไม่เหลือช่องเลือกไฟล์ที่รับรูปทุกชนิด (image/*)", got: rawImageAccept, want: [] },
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
