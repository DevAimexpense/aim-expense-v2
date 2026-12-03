// UAT — NAME-01 (ชื่อในระบบ/ชื่อบนเอกสาร ตั้งเองได้) · BULK-01 (ZIP / รวม PDF)
// รัน: npx -y tsx scripts/uat_20261203x1503/names-bulk.test.ts
(async () => {
  const N = await import("../../src/lib/user-names");
  const Z = await import("../../src/lib/utils/zip-store");
  const { PDFDocument } = await import("pdf-lib");
  const fs = await import("fs");
  const os = await import("os");
  const path = await import("path");
  const { execFileSync } = await import("child_process");

  const line = { lineDisplayName: "🐱 มิว", fullName: "Miew G" };

  // สร้าง ZIP จริง แล้วให้ unzip ของเครื่องตรวจ
  const pdf = async (text: string) => {
    const d = await PDFDocument.create();
    d.addPage([200, 200]).drawText(text);
    return d.save();
  };
  const files = [
    { name: "INV-2026-11-001.pdf", data: await pdf("one") },
    { name: "ใบเสร็จ RC-2026-11-002.pdf", data: await pdf("two") },
  ];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uat-zip-"));
  const zipPath = path.join(dir, "test.zip");
  fs.writeFileSync(zipPath, Z.makeZip(files));
  let unzipOk = false;
  let listing = "";
  try {
    execFileSync("unzip", ["-tq", zipPath], { stdio: "pipe" });
    // ชื่อไฟล์อ่านด้วย Python zipfile (เคารพ UTF-8 flag เหมือน Finder/Windows) — unzip ของ macOS แสดงไทยเป็น ???
    listing = execFileSync("python3", ["-c", "import zipfile,sys;print(chr(10).join(i.filename for i in zipfile.ZipFile(sys.argv[1]).infolist()))", zipPath], { stdio: "pipe" }).toString("utf8");
    unzipOk = true;
  } catch (e) {
    listing = String(e);
  }
  // รวม PDF แบบเดียวกับ bulkDownloadDocs (mode merged)
  const merged = await PDFDocument.create();
  for (const f of files) {
    const src = await PDFDocument.load(f.data);
    (await merged.copyPages(src, src.getPageIndices())).forEach((p) => merged.addPage(p));
  }
  const mergedPages = (await PDFDocument.load(await merged.save())).getPageCount();

  const CASES: { name: string; got: unknown; want: unknown }[] = [
    // ---------- NAME-01 ----------
    { name: "NAME-01: ยังไม่ตั้งชื่อ → ใช้ชื่อ LINE ทั้งในระบบและบนเอกสาร (เหมือนเดิม)", got: N.sessionNames(line), want: { displayName: "🐱 มิว", documentName: "🐱 มิว" } },
    { name: "NAME-01: ตั้งชื่อในระบบ → เอกสารใช้ชื่อนั้นด้วย", got: N.sessionNames({ ...line, displayName: "สมชาย ใจดี" }), want: { displayName: "สมชาย ใจดี", documentName: "สมชาย ใจดี" } },
    { name: "NAME-01: ตั้งชื่อบนเอกสารแยก", got: N.sessionNames({ ...line, displayName: "สมชาย", documentName: "นายสมชาย ใจดี (ผู้จัดการฝ่ายขาย)" }), want: { displayName: "สมชาย", documentName: "นายสมชาย ใจดี (ผู้จัดการฝ่ายขาย)" } },
    { name: "NAME-01: ช่องว่าง/เว้นวรรคล้วน = กลับไปใช้ค่าเริ่มต้น", got: [N.normalizeNameInput("   "), N.normalizeNameInput("  นาย   สมชาย  "), N.userDisplayName({ ...line, displayName: "   " })], want: [null, "นาย สมชาย", "🐱 มิว"] },
    { name: "NAME-01: ไม่มีชื่อ LINE → ใช้ fullName", got: N.userDisplayName({ lineDisplayName: "", fullName: "Miew G" }), want: "Miew G" },
    // ---------- BULK-01 ----------
    { name: "BULK-01: CRC32 ตรงมาตรฐาน (\"123456789\" = cbf43926)", got: Z.crc32(new TextEncoder().encode("123456789")).toString(16), want: "cbf43926" },
    { name: "BULK-01: ZIP ผ่าน unzip -t (ไฟล์ไม่เสีย) + ชื่อไทยถูกต้อง (UTF-8)", got: [unzipOk, listing.trim().split("\n")], want: [true, ["INV-2026-11-001.pdf", "ใบเสร็จ RC-2026-11-002.pdf"]] },
    { name: "BULK-01: รวม PDF เดียว = จำนวนหน้ารวมทุกใบ", got: mergedPages, want: 2 },
    { name: "BULK-01: ชื่อไฟล์ซ้ำ/ว่าง/อักขระห้าม → ไม่ชนกัน", got: Z.uniqueFileNames(["INV-001", "INV-001", "", "A/B:C"]), want: ["INV-001.pdf", "INV-001_2.pdf", "document-3.pdf", "A-B-C.pdf"] },
  ];
  let fail = 0;
  for (const c of CASES) {
    const ok = JSON.stringify(c.got) === JSON.stringify(c.want);
    if (!ok) fail++;
    console.log(`${ok ? "✅" : "❌"} ${c.name}${ok ? "" : `\n     got  ${JSON.stringify(c.got)}\n     want ${JSON.stringify(c.want)}`}`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\nผ่าน ${CASES.length - fail} · ไม่ผ่าน ${fail}`);
  process.exit(fail ? 1 : 0);
})();
