// ===========================================
// SALE-22: สาขาของผู้ซื้อบนใบกำกับภาษี (ประกาศอธิบดีฯ ฉบับที่ 199 — ผู้ซื้อที่จด VAT ต้องระบุ
// "สำนักงานใหญ่" หรือ "สาขาที่ xxxxx") — รหัสแบบเดียวกับ TaxInvoices.CustomerBranchSnapshot
// ===========================================

/** รหัสสาขา 5 หลัก: HQ = "00000" · Branch = เลขสาขาเติม 0 · ไม่ระบุ = "" */
export function branchCode(branchType: string | undefined, branchNumber: string | undefined): string {
  if (branchType === "HQ") return "00000";
  if (branchType === "Branch" && branchNumber) return String(branchNumber).padStart(5, "0");
  return "";
}

/** ข้อความแสดงบนเอกสาร */
export function branchDisplay(code: string | undefined): string {
  if (!code) return "";
  return code === "00000" ? "สำนักงานใหญ่ (00000)" : `สาขาที่ ${code}`;
}

/**
 * SALE-24: ใบเสร็จรับเงิน/ใบกำกับภาษี (โหมดรวม) = ใบกำกับเต็มรูป → ผู้ซื้อที่มีเลขผู้เสียภาษีต้องมีสาขา
 * (กติกาเดียวกับ taxInvoice.issue) · บุคคลทั่วไปไม่มีเลขภาษี ออกได้ · คืนข้อความผิดพลาด หรือ null
 */
export function combinedReceiptBuyerBranchError(
  taxDocMode: string,
  customer: { TaxID?: string; BranchType?: string; BranchNumber?: string; CustomerName?: string },
): string | null {
  if (taxDocMode !== "combined") return null;
  const hasTaxId = String(customer.TaxID ?? "").replace(/\D/g, "").length === 13;
  if (!hasTaxId) return null;
  if (branchCode(customer.BranchType, customer.BranchNumber)) return null;
  return `ลูกค้า${customer.CustomerName ? ` "${customer.CustomerName}"` : ""} มีเลขผู้เสียภาษีแต่ยังไม่ระบุสาขา (สำนักงานใหญ่/สาขาที่) — ใบเสร็จรับเงิน/ใบกำกับภาษีต้องมีสาขาของผู้ซื้อ · แก้ที่ทะเบียนลูกค้าก่อน`;
}

// ===========================================
// BRANCH-NAME: สาขาต่อท้ายชื่อบริษัท — "บริษัท ก จำกัด (สำนักงานใหญ่)" / "(สาขาที่ 00001 คลองเตย)"
// ทั้งผู้ออกเอกสารและลูกค้า · ไม่พิมพ์คู่กับเลขผู้เสียภาษีแล้ว
// ===========================================

/** ข้อความสาขา (ไม่มีวงเล็บ): HQ = "สำนักงานใหญ่" · สาขา = "สาขาที่ 00001" + ชื่อสาขา (ถ้ามี) · ไม่ระบุ = "" */
export function branchText(code: string | undefined, name?: string): string {
  const c = String(code ?? "").trim();
  if (!c) return "";
  if (c === "00000") return "สำนักงานใหญ่";
  // ผู้ใช้อาจพิมพ์ "สาขาคลองเตย" มาเอง → ตัดคำว่าสาขาออก ไม่ให้ซ้ำ "สาขาที่ 00001 สาขาคลองเตย"
  const n = String(name ?? "").trim().replace(/^สาขา(?:ที่)?\s*/, "");
  return `สาขาที่ ${c.padStart(5, "0")}${n ? ` ${n}` : ""}`;
}

/**
 * สาขาผู้ออกเอกสารจาก IssuerBranchSnapshot — รองรับค่าเก่า "สาขา 00001" / "สำนักงานใหญ่ (00000)"
 * และค่าใหม่ "สาขาที่ 00001 คลองเตย" → แสดงรูปแบบเดียวกันทุกใบ
 */
export function issuerBranchText(snapshot: string | undefined): string {
  const s = String(snapshot ?? "").trim();
  if (!s) return "";
  if (/^สำนักงานใหญ่/.test(s)) return "สำนักงานใหญ่";
  const m = s.match(/^สาขา\s*(?:ที่)?\s*(\d{1,5})\s*(.*)$/);
  if (m) return branchText(m[1].padStart(5, "0"), m[2]);
  return s;
}

/** สาขาผู้ออกเอกสารตอนยังไม่มี snapshot (ข้อมูลองค์กร) */
export function orgBranchFallback(org: { branchType?: string | null; branchNumber?: string | null }): string {
  return org.branchType === "Branch" && org.branchNumber
    ? branchText(String(org.branchNumber).padStart(5, "0"))
    : "สำนักงานใหญ่";
}

/** สาขาลูกค้า — พิมพ์เฉพาะลูกค้าที่มีเลขผู้เสียภาษี 13 หลัก (บุคคลทั่วไปไม่มีสาขา) */
export function customerBranchText(taxId: string | undefined, code: string | undefined, name?: string): string {
  if (String(taxId ?? "").replace(/\D/g, "").length !== 13) return "";
  return branchText(code, name);
}

/** ค่าที่บันทึกลงหัวเอกสารตอนออก/แก้ไข (snapshot) — รหัสสาขา + ชื่อสาขาของลูกค้า */
export function customerBranchSnapshot(customer: {
  BranchType?: string;
  BranchNumber?: string;
  BranchName?: string;
}): { CustomerBranchSnapshot: string; CustomerBranchNameSnapshot: string } {
  const code = branchCode(customer.BranchType, customer.BranchNumber);
  return {
    CustomerBranchSnapshot: code,
    CustomerBranchNameSnapshot: code && code !== "00000" ? String(customer.BranchName ?? "").trim() : "",
  };
}

/** "ชื่อ (สาขา)" */
export function withBranch(name: string, branch: string): string {
  return branch ? `${name} (${branch})` : name;
}

/** เอกสารที่สร้างต่อจากเอกสารต้นทาง (ใบเสนอราคา → ใบวางบิล/ใบกำกับ) — ใช้สาขาที่ snapshot ไว้ในต้นทางก่อน */
export function inheritCustomerBranch(
  src: { CustomerBranchSnapshot?: string; CustomerBranchNameSnapshot?: string },
  customer: { BranchType?: string; BranchNumber?: string; BranchName?: string },
): { CustomerBranchSnapshot: string; CustomerBranchNameSnapshot: string } {
  if (src.CustomerBranchSnapshot) {
    return {
      CustomerBranchSnapshot: src.CustomerBranchSnapshot,
      CustomerBranchNameSnapshot: src.CustomerBranchNameSnapshot || "",
    };
  }
  return customerBranchSnapshot(customer);
}
