// ===========================================
// TI-RESET: แก้ใบกำกับภาษีที่ออกเลขแล้ว — คงเลขเดิม (Pim ตัดสิน 2026-12-22)
//
// ปัจจุบัน: กด "รีเซ็ตเพื่อแก้ไข" → ระบุเหตุผล → แก้ → บันทึก = ออกใหม่ด้วยเลขเดิมทันที (taxInvoice.update)
// ไม่ผ่านร่างแล้ว (Pim: ไม่ต้องเป็นร่างแล้วกดออกอีกรอบ เสียเวลา)
// "ร่างที่มีเลข" ยังรองรับสำหรับใบที่รีเซ็ตแบบเดิมค้างไว้ — เลขถูกจองไว้ ห้ามใช้ซ้ำ/ห้ามลบ ·
// กดออกใบอีกครั้ง = ใช้เลขเดิม · ระหว่างเป็นร่าง ใบนี้ไม่ถูกนับในรายงานภาษีขาย
// ===========================================

type Row = Record<string, string | undefined>;

/** ร่างที่เคยออกเลขแล้ว (ถูกรีเซ็ต) — เลขยังเป็นของใบนี้ */
export function isResetDraft(row: Row): boolean {
  return (row.Status || "draft") === "draft" && !!(row.DocNumber || "").trim();
}

/** เดือนของเลขเอกสาร `{PREFIX}-{YYYY}-{MM}-{NNN}` → "YYYY-MM" · รูปแบบเก่า/อ่านไม่ได้ → "" */
export function docNumberPeriod(docNumber: string): string {
  const m = /-(\d{4})-(\d{2})-\d+$/.exec((docNumber || "").trim());
  return m ? `${m[1]}-${m[2]}` : "";
}

/**
 * ร่างที่มีเลข: วันที่ใหม่ต้องอยู่เดือนเดียวกับเลข (เลขรันรายเดือน — ย้ายเดือนแล้วเลขจะผิดลำดับของเดือนใหม่)
 * คืนข้อความเมื่อห้าม · null = ได้
 */
export function resetDraftDateBlockReason(docNumber: string, newDocDate: string): string | null {
  const period = docNumberPeriod(docNumber);
  if (!period || !newDocDate) return null;
  if (newDocDate.slice(0, 7) === period) return null;
  const [y, m] = period.split("-");
  return `ใบ ${docNumber} ใช้เลขของเดือน ${m}/${Number(y) + 543} — วันที่เอกสารต้องอยู่ในเดือนเดียวกัน (ถ้าต้องย้ายเดือน ให้ยกเลิกใบนี้แล้วออกใบใหม่)`;
}

/**
 * เหตุที่รีเซ็ตไม่ได้ (ไม่รวมงวดปิด — ตรวจแยกด้วย assertPeriodOpen) · null = รีเซ็ตได้
 * - ต้องเป็นใบที่ออกเลขแล้ว
 * - รับเงินแล้ว → แก้ยอดไม่ได้ (ยอดรับ/หัก ณ ที่จ่ายผูกกับยอดเดิม) ใช้ใบลด/เพิ่มหนี้
 * - มีใบลด/เพิ่มหนี้อ้างอยู่ → แก้แล้วฐานของใบลด/เพิ่มหนี้ผิด
 * - ใบกำกับคู่ของใบเสร็จออกตรง → ระบบสร้าง/ลบตามใบเสร็จ ต้องแก้ที่ใบเสร็จ
 * - TR-02: ใบวางบิลต้นทางออกใบเสร็จ/รับเงินแล้ว → ใช้ใบลด/เพิ่มหนี้
 */
export function tiResetBlockReason(
  ti: Row,
  ctx: {
    activeNotes: string[];
    pairedReceiptNo?: string | null;
    /** TR-02: ใบวางบิลต้นทาง (ไม่ใช่ใบเสร็จออกตรง) ที่ออกใบเสร็จแล้ว */
    sourceReceiptNo?: string | null;
    /** TR-02: ยอดที่บันทึกรับเงินไว้ที่ใบวางบิลต้นทาง */
    sourcePaidAmount?: number;
    sourceDocNumber?: string | null;
  },
): string | null {
  const status = ti.Status || "draft";
  if (status === "void") return "ใบกำกับภาษีนี้ถูกยกเลิกแล้ว — รีเซ็ตไม่ได้";
  if (status !== "issued") return "รีเซ็ตได้เฉพาะใบที่ออกเลขแล้ว (ใบร่างกดแก้ไขได้เลย)";
  if ((parseFloat(ti.PaidAmount || "") || 0) > 0) {
    return `ใบ ${ti.DocNumber} บันทึกรับเงินแล้ว — แก้ยอดไม่ได้ ให้ออกใบลดหนี้/เพิ่มหนี้แทน`;
  }
  if (ctx.activeNotes.length > 0) {
    return `ใบ ${ti.DocNumber} มีใบลด/เพิ่มหนี้ ${ctx.activeNotes.join(", ")} อ้างอยู่ — ยกเลิกใบเหล่านั้นก่อน`;
  }
  if (ctx.pairedReceiptNo) {
    return `ใบ ${ti.DocNumber} เป็นใบกำกับคู่ของใบเสร็จ ${ctx.pairedReceiptNo} — กด "รีเซ็ตเพื่อแก้ไข" ที่เมนูใบเสร็จรับเงิน (ออกใหม่ทั้งคู่ด้วยเลขเดิม)`;
  }
  // TR-02: รับเงิน/ออกใบเสร็จที่ใบวางบิลแล้ว → แก้ยอดใบกำกับแล้วจะไม่ตรงกับใบเสร็จที่ลูกค้าถืออยู่
  const src = ctx.sourceDocNumber ? `ใบวางบิล ${ctx.sourceDocNumber}` : "ใบวางบิลต้นทาง";
  if (ctx.sourceReceiptNo) {
    return `${src} ออกใบเสร็จ ${ctx.sourceReceiptNo} แล้ว — แก้ยอดใบ ${ti.DocNumber} ไม่ได้ ให้ยกเลิกใบเสร็จก่อน หรือออกใบลดหนี้/เพิ่มหนี้แทน`;
  }
  if ((ctx.sourcePaidAmount || 0) > 0) {
    return `${src} บันทึกรับเงินแล้ว — แก้ยอดใบ ${ti.DocNumber} ไม่ได้ ให้ออกใบลดหนี้/เพิ่มหนี้แทน`;
  }
  return null;
}

/** TR-01: เดือนภาษีของร่างที่มีเลข = เดือนของวันที่เอกสาร (ย้ายข้ามเดือนไม่ได้อยู่แล้ว) · ไม่มีวันที่ → เดือนของเลข */
export function resetDraftMonth(row: Row): string {
  return (row.DocDate || "").slice(0, 7) || docNumberPeriod(row.DocNumber || "");
}

/**
 * TR-01: ใบกำกับที่รีเซ็ตค้างอยู่ (ร่างที่มีเลข) ในเดือนนี้หรือก่อนหน้า — ปิดงวดถึงเดือนนี้ไม่ได้
 * (ระหว่างเป็นร่าง ใบไม่ถูกนับในภาษีขาย ถ้าปิดงวดไปก่อน ภ.พ.30 จะขาด และออกใบอีกครั้งไม่ได้)
 */
export function resetDraftsThrough<T extends Row>(rows: T[], month: string): T[] {
  return rows.filter((r) => {
    if (!isResetDraft(r)) return false;
    const m = resetDraftMonth(r);
    return !!m && m <= month;
  });
}

/**
 * UX-02: สร้าง ctx ของ tiResetBlockReason จากข้อมูลแท็บ — ใช้ร่วมกันทั้งปุ่มรีเซ็ต (list/detail) และ server
 * จะได้บอกเหตุผลที่รีเซ็ตไม่ได้ตั้งแต่ในเมนู ไม่ต้องรอพิมพ์เหตุผลแล้วค่อยโดนปฏิเสธ
 * notes = แท็บ CreditNotes · billings = แถวใบวางบิล (ทั้งแท็บ หรือเฉพาะใบต้นทางก็ได้)
 */
export function tiResetContext(ti: Row, notes: Row[], billings: Row[]): Parameters<typeof tiResetBlockReason>[1] {
  const activeNotes =
    ti.Status === "issued"
      ? notes.filter((n) => n.SourceID === ti.TaxInvoiceID && n.Status === "issued").map((n) => n.DocNumber || "")
      : [];
  const sourceId = (ti.SourceBillingID || "").trim();
  const source = sourceId ? billings.find((b) => b.BillingID === sourceId) : undefined;
  if (!source) return { activeNotes };
  if (source.DocKind === "receipt") {
    return { activeNotes, pairedReceiptNo: source.ReceiptNumber || source.DocNumber || "ใบเสร็จรับเงิน" };
  }
  if (source.Status === "void") return { activeNotes };
  return {
    activeNotes,
    sourceReceiptNo: (source.ReceiptNumber || "").trim() || null,
    sourcePaidAmount: parseFloat(source.PaidAmount || "") || 0,
    sourceDocNumber: source.DocNumber || null,
  };
}

/** UX-02: เหตุผลที่รีเซ็ตไม่ได้ (สำหรับแสดงในเมนู) — เฉพาะใบที่ออกเลขแล้ว · ใบอื่นคืน null (ปุ่มไม่แสดงอยู่แล้ว) */
export function tiResetReasonFor(ti: Row, notes: Row[], billings: Row[]): string | null {
  if (ti.Status !== "issued") return null;
  return tiResetBlockReason(ti, tiResetContext(ti, notes, billings));
}

/**
 * NODRAFT-02: "บันทึกเอกสาร" (create + ออกเลข) ล้มเหลว → ต้องทำอะไรกับแถวที่เพิ่งสร้าง (อ่านสดจากชีตแล้ว)
 * - issued + มีเลข → ออกเลขสำเร็จแล้ว (error มาทีหลัง) = ถือว่าสำเร็จ ห้ามลบ (เลขขาดช่วง)
 * - ร่างไม่มีเลข → ลบทิ้ง (ไม่ทิ้งร่างค้าง)
 * - อื่น ๆ / อ่านไม่ได้ → ไม่แตะ
 */
export function createIssueRollback(fresh: Record<string, string> | null | undefined): "issued" | "delete" | "keep" {
  if (!fresh) return "keep";
  if (fresh.Status === "issued" && (fresh.DocNumber || "").trim()) return "issued";
  if ((fresh.Status || "draft") === "draft" && !(fresh.DocNumber || "").trim()) return "delete";
  return "keep";
}
