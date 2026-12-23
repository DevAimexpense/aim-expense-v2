// ===========================================
// GET /api/documents/sales-pdf?kind=&id=
// BULK-03 (Pim 23/12/2569): ส่งไฟล์ PDF ของเอกสารขายที่บันทึกใน Drive ให้เบราว์เซอร์ (ดาวน์โหลด/พิมพ์หลายใบ)
//   ส่งเฉพาะไฟล์ที่ "ตรงกับข้อมูลปัจจุบัน" (ลายนิ้วมือสิ่งที่พิมพ์ CTRL-10 ตรงกัน) — ไม่ตรง/ยังไม่มีไฟล์ → 409
//   แล้วเบราว์เซอร์สร้างไฟล์ใหม่จากหน้าเอกสารแทน · ส่งต่อเท่านั้น ไม่เก็บไฟล์ (Zero Data Retention)
// ===========================================

import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { getOrgContext } from "@/lib/auth/middleware";
import { getSheetsService, getDriveService, ensureTabsCached } from "@/server/lib/sheets-context";
import { hasFeature, PLAN_LABELS } from "@/lib/plans";
import { isDocInScope } from "@/server/lib/doc-scope";
import { salesDocFingerprint } from "@/server/lib/sales-doc-fingerprint";
import { printedPreparerName } from "@/server/lib/preparer-name";
import { SALES_DOC_KIND, isSalesDocKind, salesDocFingerprintOpts } from "@/server/lib/sales-doc-kinds";
import { GoogleDriveService } from "@/server/services/google-drive.service";
import { generatedPdfError } from "@/lib/security/upload-types";

export const runtime = "nodejs";

/** ต่ำกว่าเพดานขนาดคำตอบของ Vercel (4.5 MB) — ไฟล์ใหญ่กว่านี้ให้เบราว์เซอร์สร้างเอง */
const MAX_BYTES = 4 * 1024 * 1024;

const stale = (reason: string) => NextResponse.json({ error: reason, stale: true }, { status: 409 });

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const org = await getOrgContext(session.userId, session.activeOrgId);
  if (!org) return NextResponse.json({ error: "No organization" }, { status: 400 });

  const kind = req.nextUrl.searchParams.get("kind");
  const id = req.nextUrl.searchParams.get("id") || "";
  if (!isSalesDocKind(kind)) return NextResponse.json({ error: "kind ไม่ถูกต้อง" }, { status: 400 });
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(id)) return NextResponse.json({ error: "id ไม่ถูกต้อง" }, { status: 400 });
  if (!hasFeature(org.plan, "revenueModule")) {
    return NextResponse.json({ error: `แพ็กเกจ ${PLAN_LABELS[org.plan]} ยังไม่รองรับฟีเจอร์นี้` }, { status: 403 });
  }

  try {
    const cfg = SALES_DOC_KIND[kind];
    const sheets = await getSheetsService(org.orgId);
    await ensureTabsCached(sheets, org.orgId);
    const row = await sheets.getById(cfg.tab, cfg.idCol, id);
    // กติกาเดียวกับหน้าเอกสาร: project_manager เห็นเฉพาะในขอบเขต/ที่ตัวเองสร้าง — นอกนั้น = ไม่พบ
    if (!row || !isDocInScope(org, session.userId, row.EventID, row.PreparedByUserId)) {
      return NextResponse.json({ error: "ไม่พบเอกสาร" }, { status: 404 });
    }
    if ((row.Status || "draft") === "draft") return stale("draft");
    const url = row[cfg.urlCol];
    if (!url) return stale("ยังไม่มีไฟล์ใน Drive");
    const lines = cfg.linesTab ? (await sheets.getAll(cfg.linesTab)).filter((l) => l[cfg.idCol] === id) : [];
    const printedRow = { ...row, PreparedBy: await printedPreparerName(row) }; // NAME-03 เหมือนตอนบันทึก
    if (row[cfg.fpCol] !== salesDocFingerprint(kind, printedRow, lines, await salesDocFingerprintOpts(org.orgId, kind))) return stale("ไฟล์ใน Drive เก่ากว่าข้อมูล");

    const fileId = GoogleDriveService.fileIdFromUrl(url);
    if (!fileId) return stale("ลิงก์ไฟล์ไม่ถูกต้อง");
    const { drive } = await getDriveService(org.orgId);
    const buf = await drive.downloadPdf(fileId, MAX_BYTES);
    if (!buf || generatedPdfError(new Uint8Array(buf))) return stale("เปิดไฟล์ใน Drive ไม่ได้");

    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(buf.length),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    console.error("[sales-pdf]", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "เกิดข้อผิดพลาด" }, { status: 500 });
  }
}
