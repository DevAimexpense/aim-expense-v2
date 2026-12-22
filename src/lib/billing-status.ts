// สถานะใบวางบิลที่แสดงผล — แบบ FlowAccount (Pim 22/12/2569)
// ใช้ร่วมกัน: หน้ารายการ + หน้ารายละเอียด (BILL-ST-01) · ไม่มี React/tRPC — ทดสอบได้ด้วย tsx
import { todayBangkok } from "@/lib/utils/date";

export type BillingStatus = "draft" | "sent" | "partial" | "paid" | "void";
export type BillingTone = "neutral" | "info" | "warn" | "success" | "danger" | "muted" | "edit";

// ไม่มีร่าง — บันทึกแล้วได้เลขเลย: draft = รอวางบิล · sent = วางบิลแล้ว
export const STATUS_LABEL: Record<BillingStatus, string> = {
  draft: "รอวางบิล",
  sent: "วางบิลแล้ว",
  partial: "รับบางส่วน",
  paid: "ชำระครบ",
  void: "ยกเลิก",
};
// BILL-ST-03: รายรับบุคคลไม่ได้ "วางบิล" — คงป้ายเดิม
const PERSONAL_STATUS_LABEL: Record<BillingStatus, string> = { ...STATUS_LABEL, draft: "ร่าง", sent: "รอรับเงิน" };

export const statusLabelOf = (s: BillingStatus, isPersonal: boolean) =>
  (isPersonal ? PERSONAL_STATUS_LABEL : STATUS_LABEL)[s];

export type BillingStatusInput = {
  status: BillingStatus;
  dueDate: string;
  balance: number;
  /** ใบกำกับภาษีที่ออกจากใบนี้ ("issued" = ออกเลขแล้ว) */
  linkedTaxInvoiceStatus: "" | "draft" | "issued";
};

export function isOverdue(dueDate: string, status: BillingStatus, balance: number, today = todayBangkok()): boolean {
  if (status === "void" || status === "paid") return false;
  if (balance <= 0) return false;
  if (!dueDate) return false;
  return dueDate < today;
}

/** เปิดบิลแล้ว = ออกใบกำกับภาษี (ออกเลขแล้ว) จากใบนี้ — เก็บเงินต่อที่ใบกำกับภาษี ยอดค้างไม่อยู่ที่ใบวางบิล */
export const isBilledOut = (b: Pick<BillingStatusInput, "status" | "linkedTaxInvoiceStatus">) =>
  (b.status === "draft" || b.status === "sent") && b.linkedTaxInvoiceStatus === "issued";

export function billingDisplayStatus(
  b: BillingStatusInput,
  isPersonal = false,
  today = todayBangkok(),
): { label: string; tone: BillingTone } {
  if (isBilledOut(b)) return { label: "เปิดบิลแล้ว", tone: "success" };
  const overdue = isOverdue(b.dueDate, b.status, b.balance, today);
  switch (b.status) {
    case "draft": {
      const label = statusLabelOf("draft", isPersonal);
      return overdue && !isPersonal ? { label: `${label} · เกินกำหนด`, tone: "danger" } : { label, tone: "neutral" };
    }
    case "sent":
      if (overdue) return isPersonal ? { label: "เกินกำหนด", tone: "danger" } : { label: "วางบิลแล้ว · เกินกำหนด", tone: "danger" };
      return { label: statusLabelOf("sent", isPersonal), tone: "info" };
    case "partial":
      return overdue ? { label: "รับบางส่วน · เกินกำหนด", tone: "danger" } : { label: "รับบางส่วน", tone: "warn" };
    case "paid":
      return { label: "ชำระครบ", tone: "success" };
    default:
      return { label: "ยกเลิก", tone: "muted" };
  }
}

/** ยอดค้างรับบนหน้ารายการ — BILL-ST-02: ไม่นับใบที่เปิดบิลแล้ว · บุคคลไม่นับร่าง (เหมือนเดิม) */
export function billingOutstanding(rows: BillingStatusInput[], isPersonal: boolean): number {
  const sum = rows
    .filter(
      (b) =>
        ((b.status === "draft" && !isPersonal) || b.status === "sent" || b.status === "partial") && !isBilledOut(b),
    )
    .reduce((acc, b) => acc + b.balance, 0);
  return Math.round(sum * 100) / 100;
}
