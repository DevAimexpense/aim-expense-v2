// ===========================================
// BULK-IMPORT (Pim 23/12/2569): สร้างใบเสร็จรับเงิน / ใบกำกับภาษีหลายใบจากไฟล์ template
// - ไฟล์อ่านในเบราว์เซอร์ — server รับเฉพาะข้อมูลที่ตรวจแล้ว (src/lib/sales-import.ts)
// - สร้างเอกสารผ่าน procedure เดิม (billing.createReceipt / taxInvoice.create) → สิทธิ์ แพ็กเกจ งวดปิด
//   เลขเอกสาร lock ใบกำกับคู่ ฯลฯ ใช้กติกาเดียวกับการออกทีละใบทุกข้อ
// - กันสร้างซ้ำ: importKey (hash ไฟล์ + เลขอ้างอิง) → ผลเก็บใน Redis 7 วัน · ส่งซ้ำ = ได้ใบเดิม
// - ลูกค้าใหม่สร้างผ่าน customer.create (ต้องมีสิทธิ์จัดการลูกค้า)
// ===========================================

import { z } from "zod";
import { TRPCError, type inferRouterInputs } from "@trpc/server";
import { createCallerFactory, featureProcedure, router } from "../trpc";
import { getSheetsService } from "../lib/sheets-context";
import { SHEET_TABS } from "../services/google-sheets.service";
import { invalidateTab, getCache, setCache, getRedis } from "../lib/cache";
import { withLock } from "../lib/lock";
import { billingRouter } from "./billing.router";
import { taxInvoiceRouter } from "./taxInvoice.router";
import { customerRouter } from "./customer.router";
import { matchImportCustomer } from "@/lib/sales-import";

const IMPORT_TTL_SEC = 7 * 24 * 3600;
type BillingIn = inferRouterInputs<typeof billingRouter>;
type TaxInvoiceIn = inferRouterInputs<typeof taxInvoiceRouter>;

const ImportCustomerInput = z.object({
  key: z.string().min(1).max(250),
  customerName: z.string().trim().min(1).max(200),
  taxId: z.string().regex(/^(\d{13})?$/, "เลขผู้เสียภาษีต้องเป็น 13 หลัก"),
  branchType: z.enum(["HQ", "Branch"]),
  branchNumber: z.string().regex(/^(\d{5})?$/),
  address: z.string().max(500).default(""),
});

type Row = Record<string, string>;

const importCacheKey = (orgId: string, importKey: string) => `sales-import:${orgId}:${importKey}`;

export type SalesImportResult = {
  id: string;
  docNumber: string;
  /** ใบเสร็จโหมดแยก: ใบกำกับภาษีคู่ที่ออกพร้อมกัน */
  taxInvoiceId?: string;
  taxInvoiceNumber?: string;
  warning?: string;
  duplicate?: boolean;
};

export const salesImportRouter = router({
  /**
   * จับคู่ลูกค้าในไฟล์กับลูกค้าในระบบ · dryRun = ดูอย่างเดียว (หน้าตรวจ) · ไม่ใช่ dryRun = สร้างลูกค้าที่ยังไม่มี
   */
  resolveCustomers: featureProcedure("revenueModule")
    .input(z.object({ dryRun: z.boolean(), customers: z.array(ImportCustomerInput).max(50) }))
    .mutation(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      const run = async () => {
        if (ctx.org.googleSpreadsheetId) await invalidateTab(ctx.org.googleSpreadsheetId, SHEET_TABS.CUSTOMERS);
        const existing = (await sheets.getCustomers()) as Row[];
        const out: { key: string; customerId: string | null; customerName: string; status: "matched" | "new" | "created" }[] = [];
        const customerCaller = createCallerFactory(customerRouter)(ctx);
        for (const c of input.customers) {
          const hit = matchImportCustomer(c, existing);
          if (hit) {
            out.push({ key: c.key, customerId: hit.CustomerID, customerName: hit.CustomerName, status: "matched" });
            continue;
          }
          if (input.dryRun) {
            out.push({ key: c.key, customerId: null, customerName: c.customerName, status: "new" });
            continue;
          }
          const res = await customerCaller.create({
            customerName: c.customerName,
            taxId: c.taxId || undefined,
            branchType: c.taxId ? c.branchType : "HQ",
            branchNumber: c.taxId && c.branchType === "Branch" ? c.branchNumber : undefined,
            isVAT: false,
            address: c.address || undefined,
            paymentTerms: "NET 30",
            defaultWHTPercent: 0,
            notes: "สร้างจากการนำเข้าไฟล์",
          });
          existing.push({
            CustomerID: res.customerId,
            CustomerName: c.customerName,
            TaxID: c.taxId,
            BranchType: c.taxId ? c.branchType : "HQ",
            BranchNumber: c.taxId ? c.branchNumber || "00000" : "00000",
          });
          out.push({ key: c.key, customerId: res.customerId, customerName: c.customerName, status: "created" });
        }
        return out;
      };
      // ไม่ใช่ dryRun: 2 แท็บ/2 คนนำเข้าพร้อมกัน ต้องไม่สร้างลูกค้ารายเดียวกันซ้ำ
      return input.dryRun ? run() : withLock(`customer-import:${ctx.org.orgId}`, run, { ttlMs: 60000 });
    }),

  /** สร้างเอกสาร 1 ใบ (เรียกทีละใบจากหน้านำเข้า) · importKey เดิม = คืนใบที่สร้างไว้แล้ว */
  createOne: featureProcedure("revenueModule")
    .input(
      z.object({
        kind: z.enum(["receipt", "tax_invoice"]),
        importKey: z.string().min(8).max(120),
        payload: z.record(z.string(), z.unknown()),
      }),
    )
    .mutation(async ({ ctx, input }): Promise<SalesImportResult> => {
      if (!getRedis() && process.env.NODE_ENV === "production") {
        // กันสร้างซ้ำต้องใช้ Redis — prod ไม่มี = ไม่ทำ (ทีละใบยังทำได้ตามปกติ)
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "ระบบนำเข้าใช้งานไม่ได้ชั่วคราว — ลองใหม่ภายหลัง" });
      }
      const key = importCacheKey(ctx.org.orgId, input.importKey);
      return withLock(
        key,
        async () => {
          const done = await getCache<SalesImportResult>(key);
          if (done) return { ...done, duplicate: true };
          let result: SalesImportResult;
          if (input.kind === "receipt") {
            // payload ตรวจซ้ำด้วย zod ของ createReceipt เอง
            const r = await createCallerFactory(billingRouter)(ctx).createReceipt(input.payload as BillingIn["createReceipt"]);
            result = {
              id: r.billingId,
              docNumber: r.receiptNumber,
              taxInvoiceId: r.taxInvoiceId || undefined,
              taxInvoiceNumber: r.taxInvoiceNumber || undefined,
              warning: r.warning || undefined,
            };
          } else {
            const r = await createCallerFactory(taxInvoiceRouter)(ctx).create(input.payload as TaxInvoiceIn["create"]);
            result = { id: r.taxInvoiceId, docNumber: r.docNumber, warning: r.warning || undefined };
          }
          await setCache(key, result, IMPORT_TTL_SEC);
          return result;
        },
        { ttlMs: 90000 },
      );
    }),
});
