// ===========================================
// Aim Expense — Google Drive Service
// จัดการ folder + upload ใบเสร็จใน Drive ของ user
// ===========================================

import { google, drive_v3 } from "googleapis";
import { Readable } from "stream"; // static import — หลีกเลี่ยง dynamic import ที่อาจ return undefined ใน Next.js runtime

const escapeQ = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

/** Drive query: ชื่อมี base หรือ relatedKey (DOC-05b) */
function nameMatchQuery(base: string, relatedKey?: string): string {
  return relatedKey
    ? `(name contains '${escapeQ(base)}' or name contains '${escapeQ(relatedKey)}')`
    : `name contains '${escapeQ(base)}'`;
}

/** ไฟล์นี้เป็นฉบับหนึ่งของเอกสารเดียวกันไหม — ชื่อขึ้นต้นด้วย base หรือมี relatedKey (เช่น PaymentID) */
export function isVersionOf(name: string, base: string, relatedKey?: string): boolean {
  if (!/\.pdf$/i.test(name)) return false;
  // relatedKey ต้องเป็นท้ายชื่อ (ก่อน .pdf หรือ _vN) — กัน "_PMT-1" ไปตรงกับ "_PMT-10"
  return (
    name.startsWith(base) ||
    (!!relatedKey && (name.toLowerCase().endsWith(`${relatedKey}.pdf`.toLowerCase()) || name.includes(`${relatedKey}_v`)))
  );
}

/**
 * GoogleDriveService
 * ใช้ owner's OAuth token เพื่อ access Google Drive
 */
export class GoogleDriveService {
  private drive: drive_v3.Drive;

  constructor(accessToken: string) {
    const auth = new google.auth.OAuth2();
    auth.setCredentials({ access_token: accessToken });
    this.drive = google.drive({ version: "v3", auth });
  }

  /**
   * สร้าง root folder สำหรับ org + sub-folders
   * Returns IDs of root + sub-folders
   */
  async createOrgFolder(orgName: string): Promise<{
    rootId: string;
    receiptsId: string;
    documentsId: string;
    reportsId: string;
  }> {
    const folder = await this.drive.files.create({
      requestBody: {
        name: `Aim Expense — ${orgName}`,
        mimeType: "application/vnd.google-apps.folder",
      },
      fields: "id",
    });

    const rootId = folder.data.id!;

    // สร้าง sub-folders พร้อมกัน
    const [receiptsId, documentsId, reportsId] = await Promise.all([
      this.createSubFolder(rootId, "Receipts"),
      this.createSubFolder(rootId, "Documents"),
      this.createSubFolder(rootId, "Reports"),
    ]);

    return { rootId, receiptsId, documentsId, reportsId };
  }

  /**
   * สร้าง/ดึง folder Year → Month (nested) ใน Receipts
   * โครงสร้าง: Receipts/{YYYY}/{MM}/
   * เช่น Receipts/2026/04/
   */
  async getOrCreateYearMonthFolder(
    receiptsFolderId: string,
    year: number,
    month: number
  ): Promise<string> {
    const yearName = String(year);
    const paddedMonth = String(month).padStart(2, "0");

    // Step 1: Year folder
    let yearFolderId = await this.getSubFolderId(receiptsFolderId, yearName);
    if (!yearFolderId) {
      yearFolderId = await this.createSubFolder(receiptsFolderId, yearName);
    }

    // Step 2: Month folder (inside year)
    let monthFolderId = await this.getSubFolderId(yearFolderId, paddedMonth);
    if (!monthFolderId) {
      monthFolderId = await this.createSubFolder(yearFolderId, paddedMonth);
    }

    return monthFolderId;
  }

  /**
   * Upload file สำหรับ payment (invoice หรือ receipt)
   *
   * โครงสร้าง folder: Receipts/{YYYY}/{MM}/ (ตามวันที่ใบเสร็จ/ใบกำกับ)
   * Format ชื่อไฟล์: {YYYYMMDD}_{description}_{paymentId}.{ext}
   *   เช่น 20260414_ค่าอาหาร_PMT_1234567_ABC.pdf
   */
  async uploadPaymentFile(params: {
    receiptsFolderId: string;
    orgName: string;
    /** วันที่ใบเสร็จ/ใบกำกับ (ISO YYYY-MM-DD) — ใช้จัด folder + prefix ชื่อไฟล์ */
    receiptDate: string;
    /** Unique key ของ payment record — ใช้ผูกไฟล์กับ record */
    paymentId: string;
    /** รายละเอียดรายจ่าย (จาก Payment.Description) — สำหรับชื่อไฟล์ */
    description: string;
    projectName: string;
    payeeName: string;
    invoiceNumber?: string;
    fileType: "invoice" | "receipt" | "vendor_note";
    fileName: string; // original filename (for extension)
    mimeType: string;
    fileBuffer: Buffer;
  }): Promise<{ fileId: string; webViewLink: string; fileName: string; folderPath: string }> {
    // Parse date → year/month/day (fallback = today ถ้า parse ไม่ได้)
    let date = new Date(params.receiptDate);
    if (isNaN(date.getTime())) {
      console.warn(`[drive] invalid receiptDate "${params.receiptDate}", using today`);
      date = new Date();
    }
    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    const day = date.getDate();
    const paddedMonth = String(month).padStart(2, "0");
    const paddedDay = String(day).padStart(2, "0");
    const datePrefix = `${year}${paddedMonth}${paddedDay}`;

    // Get or create Year/Month folder (nested)
    const monthFolderId = await this.getOrCreateYearMonthFolder(
      params.receiptsFolderId,
      year,
      month
    );

    // Generate filename: YYYYMMDD_description_paymentId.ext
    const ext = (params.fileName.split(".").pop() || "pdf").toLowerCase();
    // sanitize: เก็บได้ทั้งตัวอักษรไทย/อังกฤษ/ตัวเลข/_/- (ตัด char พิเศษอื่น ๆ)
    const sanitize = (s: string) =>
      s.replace(/[^\w\u0E00-\u0E7F-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
    const descPart = sanitize(params.description || params.payeeName || "expense");
    const idPart = params.paymentId; // paymentId เป็น unique key อยู่แล้ว — ไม่ sanitize
    const finalFileName = `${datePrefix}_${descPart}_${idPart}.${ext}`;
    const folderPath = `Receipts/${year}/${paddedMonth}`;

    console.log(`[drive] uploading to ${folderPath}/${finalFileName}`);

    const result = await this.uploadFile(
      monthFolderId,
      finalFileName,
      params.mimeType,
      params.fileBuffer
    );

    console.log(`[drive] uploaded → ${result.webViewLink}`);

    return { ...result, fileName: finalFileName, folderPath };
  }

  /**
   * Upload system-generated PDF (WHT cert, substitute-receipt, receipt-voucher)
   * โครงสร้าง folder: Documents/{YYYY}/{MM}/
   * ชื่อไฟล์: {YYYYMMDD}_{docType}_{description}_{paymentId}.pdf
   */
  async uploadSystemDocument(params: {
    documentsFolderId: string;
    docDate: string; // ISO YYYY-MM-DD
    paymentId: string;
    docType: string; // "wht-cert" | "substitute-receipt" | "receipt-voucher"
    description: string;
    fileBuffer: Buffer;
  }): Promise<{ fileId: string; webViewLink: string; fileName: string; folderPath: string }> {
    let date = new Date(params.docDate);
    if (isNaN(date.getTime())) date = new Date();
    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    const day = date.getDate();
    const paddedMonth = String(month).padStart(2, "0");
    const paddedDay = String(day).padStart(2, "0");
    const datePrefix = `${year}${paddedMonth}${paddedDay}`;

    // Get/create Year/Month folder ภายใต้ Documents/
    const monthFolderId = await this.getOrCreateYearMonthFolder(
      params.documentsFolderId,
      year,
      month
    );

    // Filename: YYYYMMDD_docType_desc_paymentId.pdf
    const sanitize = (s: string) =>
      s.replace(/[^\w\u0E00-\u0E7F-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
    const descPart = sanitize(params.description || "doc");
    const fileName = `${datePrefix}_${params.docType}_${descPart}_${params.paymentId}.pdf`;
    const folderPath = `Documents/${year}/${paddedMonth}`;

    console.log(`[drive-sys-doc] uploading ${folderPath}/${fileName}`);

    const result = await this.uploadFile(
      monthFolderId,
      fileName,
      "application/pdf",
      params.fileBuffer
    );

    console.log(`[drive-sys-doc] uploaded → ${result.webViewLink}`);

    return { ...result, fileName, folderPath };
  }

  /**
   * สร้าง sub-folder
   */
  private async createSubFolder(
    parentId: string,
    name: string
  ): Promise<string> {
    const folder = await this.drive.files.create({
      requestBody: {
        name,
        mimeType: "application/vnd.google-apps.folder",
        parents: [parentId],
      },
      fields: "id",
    });
    return folder.data.id!;
  }

  /**
   * Upload ไฟล์ (ใบเสร็จ/เอกสาร)
   */
  async uploadFile(
    folderId: string,
    fileName: string,
    mimeType: string,
    fileBuffer: Buffer
  ): Promise<{ fileId: string; webViewLink: string }> {
    // ใช้ Readable จาก static import ด้านบน — แก้ bug "reading 'from'"
    // (dynamic import บางครั้ง return undefined ใน Next.js serverless build)
    const file = await this.drive.files.create({
      requestBody: {
        name: fileName,
        parents: [folderId],
      },
      media: {
        mimeType,
        body: Readable.from(fileBuffer),
      },
      fields: "id, webViewLink",
    });

    return {
      fileId: file.data.id!,
      webViewLink: file.data.webViewLink!,
    };
  }

  /**
   * ดึง sub-folder ID (เช่น Receipts folder)
   */
  async getSubFolderId(
    parentId: string,
    folderName: string
  ): Promise<string | null> {
    const response = await this.drive.files.list({
      q: `'${parentId}' in parents and name = '${folderName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
      fields: "files(id)",
    });

    return response.data.files?.[0]?.id || null;
  }

  /**
   * List files in a folder
   */
  async listFiles(
    folderId: string
  ): Promise<{ id: string; name: string; webViewLink: string }[]> {
    const response = await this.drive.files.list({
      q: `'${folderId}' in parents and trashed = false`,
      fields: "files(id, name, webViewLink, mimeType, size, createdTime)",
      orderBy: "createdTime desc",
    });

    return (response.data.files || []).map((f) => ({
      id: f.id!,
      name: f.name!,
      webViewLink: f.webViewLink || "",
    }));
  }

  /**
   * บันทึกเอกสารระบบ (ใบเสนอราคา/ใบวางบิล/ใบกำกับภาษี/ใบเสร็จ/50 ทวิ) ลง Documents/{YYYY}/{MM}/
   * CTRL-09 (ตัดสินใจ 16/11/2569): เอกสารที่เคยบันทึกแล้วถูกแก้ → **สร้างไฟล์เวอร์ชันใหม่ ห้ามเขียนทับ**
   * (ฉบับที่ส่งให้ลูกค้า/ผู้รับเงินไปแล้วต้องคงอยู่ · Drive เก็บ revision เก่าแค่ ~30 วัน)
   *   ครั้งแรก → `<ชื่อ>.pdf` · มีไฟล์เดิม (existingUrl) → `<ชื่อ>_v2.pdf`, `_v3` … ไฟล์เดิมไม่ถูกแตะ
   */
  async uploadDocumentVersion(params: {
    documentsFolderId: string;
    docDate: string; // ISO YYYY-MM-DD — ใช้จัดโฟลเดอร์ปี/เดือน
    fileName: string;
    fileBuffer: Buffer;
    existingUrl?: string;
    /**
     * DOC-05b: ส่วนของชื่อไฟล์ที่ไม่เปลี่ยนแม้วันที่เปลี่ยน (เช่น PaymentID ของ 50 ทวิ ที่ชื่อขึ้นต้นด้วยวันที่)
     * ใช้หาฉบับก่อน ๆ ทุกฉบับตอนย้ายเดือน + นับเลขเวอร์ชัน
     */
    relatedKey?: string;
  }): Promise<{ fileId: string; webViewLink: string; fileName: string; folderPath: string; version: number }> {
    let date = new Date(params.docDate);
    if (isNaN(date.getTime())) date = new Date();
    const year = date.getFullYear();
    const paddedMonth = String(date.getMonth() + 1).padStart(2, "0");
    const folderPath = `Documents/${year}/${paddedMonth}`;
    const monthFolderId = await this.getOrCreateYearMonthFolder(params.documentsFolderId, year, date.getMonth() + 1);

    let version = 1;
    let fileName = params.fileName;
    if (params.existingUrl) {
      const base = params.fileName.replace(/\.pdf$/i, "");
      // DOC-05: วันที่เอกสารย้ายข้ามเดือน → ย้ายฉบับก่อน ๆ (เนื้อไฟล์/ชื่อ/ลิงก์เดิม) มาไว้เดือนใหม่ด้วย
      // ไม่ให้ใบเดียวกันค้างอยู่ 2 เดือน (สนง.บัญชีรวบเอกสารรายเดือน) · ย้ายไม่ได้ → ข้าม (ไม่ล้มการบันทึก)
      const prevId = GoogleDriveService.fileIdFromUrl(params.existingUrl);
      if (prevId) {
        try {
          await this.moveVersionsToFolder(prevId, base, monthFolderId, params.relatedKey);
        } catch (err) {
          console.warn("[drive] move previous versions failed — keep in old month", err);
        }
      }
      let maxSeen = 1; // ไฟล์เดิมนับเป็นเวอร์ชัน 1
      try {
        const res = await this.drive.files.list({
          q: `'${monthFolderId}' in parents and trashed=false and ${nameMatchQuery(base, params.relatedKey)}`,
          fields: "files(name)",
          pageSize: 100,
        });
        for (const f of res.data.files || []) {
          const m = (f.name || "").match(/_v(\d+)\.pdf$/i);
          if (m && isVersionOf(f.name || "", base, params.relatedKey)) maxSeen = Math.max(maxSeen, parseInt(m[1], 10) || 1);
        }
      } catch (err) {
        console.warn("[drive] list versions failed — using timestamp suffix", err);
        maxSeen = 0;
      }
      if (maxSeen === 0) {
        // อ่านรายการไฟล์ไม่ได้ → ใช้เวลาแทนเลขเวอร์ชัน (กันชื่อชน ไม่ทับไฟล์เดิมแน่นอน)
        const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
        fileName = `${base}_v${stamp}.pdf`;
        version = 2;
      } else {
        version = maxSeen + 1;
        fileName = `${base}_v${version}.pdf`;
      }
    }

    const result = await this.uploadFile(monthFolderId, fileName, "application/pdf", params.fileBuffer);
    return { ...result, fileName, folderPath, version };
  }

  /** file id จากลิงก์ Drive (…/d/<id>/view หรือ ?id=<id>) */
  static fileIdFromUrl(url: string): string | null {
    const m = /\/d\/([A-Za-z0-9_-]{10,})/.exec(url) || /[?&]id=([A-Za-z0-9_-]{10,})/.exec(url);
    return m ? m[1] : null;
  }

  /**
   * DOC-05: ย้ายไฟล์ฉบับเดิม (prevId) + ฉบับก่อนหน้าในโฟลเดอร์เดียวกันที่ชื่อขึ้นต้นด้วย base
   * ไปโฟลเดอร์ปลายทาง — ย้ายเท่านั้น ไม่แก้เนื้อไฟล์/ชื่อ (ลิงก์ที่ส่งให้ลูกค้ายังใช้ได้)
   */
  private async moveVersionsToFolder(
    prevId: string,
    base: string,
    targetFolderId: string,
    relatedKey?: string,
  ): Promise<void> {
    const prev = await this.drive.files.get({ fileId: prevId, fields: "id,parents", supportsAllDrives: true });
    const parents = prev.data.parents || [];
    if (parents.length === 0 || parents.includes(targetFolderId)) return;
    const oldFolderId = parents[0];
    const ids = new Set<string>([prevId]);
    const res = await this.drive.files.list({
      q: `'${oldFolderId}' in parents and trashed=false and ${nameMatchQuery(base, relatedKey)}`,
      fields: "files(id,name)",
      pageSize: 100,
    });
    for (const f of res.data.files || []) {
      if (f.id && isVersionOf(f.name || "", base, relatedKey)) ids.add(f.id);
    }
    for (const fileId of ids) {
      await this.drive.files.update({
        fileId,
        addParents: targetFolderId,
        removeParents: oldFolderId,
        fields: "id",
        supportsAllDrives: true,
      });
    }
  }

  /**
   * แอปเข้าถึงไฟล์/โฟลเดอร์นี้ได้ไหม (อ่านแค่ metadata — ไม่อ่านข้อมูลในไฟล์)
   * ใช้ตรวจสิทธิ์ drive.file ของชีต/โฟลเดอร์ของ org ก่อนและหลังยืนยันผ่าน Google Picker
   */
  async getFileAccess(
    fileId: string,
  ): Promise<{ status: "ok" | "trashed" | "no_access"; name?: string }> {
    try {
      const res = await this.drive.files.get({
        fileId,
        fields: "id,name,trashed",
        supportsAllDrives: true,
      });
      return { status: res.data.trashed ? "trashed" : "ok", name: res.data.name ?? undefined };
    } catch (err) {
      const status = Number(
        (err as { response?: { status?: number }; code?: number | string })?.response?.status ??
          (err as { code?: number | string })?.code,
      );
      if (status === 404 || status === 403) return { status: "no_access" };
      throw err;
    }
  }

  /**
   * BULK-03: อ่านไฟล์ PDF ที่แอปบันทึกไว้ (ส่งต่อให้เบราว์เซอร์ ไม่เก็บที่ไหน)
   * ไม่ใช่ PDF / อยู่ในถังขยะ / ใหญ่เกิน maxBytes / เข้าถึงไม่ได้ → null (ผู้เรียกสร้างไฟล์ใหม่แทน)
   */
  async downloadPdf(fileId: string, maxBytes: number): Promise<Buffer | null> {
    try {
      const meta = await this.drive.files.get({ fileId, fields: "id,mimeType,size,trashed", supportsAllDrives: true });
      if (meta.data.trashed || meta.data.mimeType !== "application/pdf") return null;
      if (Number(meta.data.size || 0) > maxBytes) return null;
      const res = await this.drive.files.get(
        { fileId, alt: "media", supportsAllDrives: true },
        { responseType: "arraybuffer" },
      );
      const buf = Buffer.from(res.data as ArrayBuffer);
      return buf.length > 0 && buf.length <= maxBytes ? buf : null;
    } catch (err) {
      const status = Number(
        (err as { response?: { status?: number }; code?: number | string })?.response?.status ??
          (err as { code?: number | string })?.code,
      );
      if (status === 404 || status === 403) return null;
      throw err;
    }
  }

  /** ย้ายไฟล์ลงถังขยะ Drive (กู้คืนได้ 30 วัน) — ใช้แทนการลบถาวร */
  async trashFile(fileId: string): Promise<void> {
    await this.drive.files.update({ fileId, requestBody: { trashed: true } });
  }

  /**
   * Delete file
   */
  async deleteFile(fileId: string): Promise<void> {
    await this.drive.files.delete({ fileId });
  }
}
