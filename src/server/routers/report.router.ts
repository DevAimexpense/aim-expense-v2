// ===========================================
// Aim Expense — Report Router
// Aggregate reports from Google Sheets (payments + events + payees)
// ===========================================
//
// Design notes
// ------------
// Reports are READ-ONLY aggregations over the org's Payments sheet, joined
// with Events (for project name) and Payees (for vendor name). All filtering
// happens in-memory after a single getPayments() pull — Google Sheets has no
// query DSL, so this is the canonical pattern (matches payment.router.ts).
//
// Date semantics:
//   - We filter on PaymentDate when present, else fall back to DueDate, else CreatedAt.
//     This way "expense-summary for April" includes:
//       (a) payments actually paid in April,
//       (b) payments scheduled to be paid in April but not yet,
//       (c) recently created drafts dated to April.
//
// Status defaults:
//   - We exclude "rejected" by default (mirrors event.router.ts list logic).
//
// Currency:
//   - All amounts use GTTLAmount (gross total = TTL - WTH + VAT). This is
//     the "actual money out the door" number used everywhere else in the app.

import {
  receiptOutputVatRows,
  linkableTaxInvoices,
  uncoveredBillingReceipts,
  type LinkCandidate,
} from "@/server/lib/receipt-output-vat";
import { z } from "zod";
import { router, permissionProcedure } from "../trpc";
import { scopedEventIds } from "@/lib/permissions";
import { isSettled } from "@/lib/payment-status";
import { getPndForm, whtPeriodDate, resolveWhtIncome } from "@/lib/wht-doc-utils";
import { todayBangkok } from "@/lib/utils/date";
import { taxableBaseFromVat } from "@/lib/calculations";
import { isInputVatClaimable, resolveNonDeductibleVat, nonDeductibleLabel } from "@/lib/input-vat-rules";
import { noteOutputVatRows } from "@/lib/credit-note";
import { vendorTaxIdFor, inputVatPeriodDate, singleClosedMonth, periodTotalsDiffs, thaiPeriodLabel } from "@/lib/period-close";
import { getClosedThrough, getPeriodClose } from "../lib/period-lock";
import { purchaseNoteInputRows } from "@/lib/purchase-note";
import { getSheetsService, ensureTabsCached } from "../lib/sheets-context";
import { isResetDraft } from "../lib/ti-reset";
import { SHEET_TABS } from "../services/google-sheets.service";

// -------------------------------------------------------------------
// Helpers
// -------------------------------------------------------------------

/** Pick the most relevant date for a payment row, normalized to YYYY-MM-DD. */
function pickRowDate(p: Record<string, string>): string {
  const raw = p.PaymentDate || p.DueDate || p.CreatedAt || "";
  // CreatedAt is ISO timestamp — slice to date portion
  return raw.length >= 10 ? raw.slice(0, 10) : raw;
}

/** Safe number parse with default 0. */
function num(v: string | undefined): number {
  if (!v) return 0;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

// -------------------------------------------------------------------
// Schemas
// -------------------------------------------------------------------

const ExpenseSummaryInput = z.object({
  /** ISO YYYY-MM-DD inclusive */
  from: z.string().min(10),
  /** ISO YYYY-MM-DD inclusive */
  to: z.string().min(10),
  eventId: z.string().optional(),
  /** Filter by status; default = exclude "rejected" only */
  status: z
    .enum(["pending", "approved", "paid", "rejected", "cleared"])
    .optional(),
  expenseType: z.enum(["team", "account"]).optional(),
});

const ByProjectInput = z.object({
  /** ISO YYYY-MM-DD inclusive */
  from: z.string().min(10),
  /** ISO YYYY-MM-DD inclusive */
  to: z.string().min(10),
  status: z
    .enum(["pending", "approved", "paid", "rejected", "cleared"])
    .optional(),
  expenseType: z.enum(["team", "account"]).optional(),
  /** Include events with no payments in the range (default false) */
  includeEmpty: z.boolean().default(false),
});

const ByVendorInput = z.object({
  /** ISO YYYY-MM-DD inclusive */
  from: z.string().min(10),
  /** ISO YYYY-MM-DD inclusive */
  to: z.string().min(10),
  eventId: z.string().optional(),
  status: z
    .enum(["pending", "approved", "paid", "rejected", "cleared"])
    .optional(),
  expenseType: z.enum(["team", "account"]).optional(),
});

const CombinedInput = z.object({
  /** ISO YYYY-MM-DD inclusive */
  from: z.string().min(10),
  /** ISO YYYY-MM-DD inclusive */
  to: z.string().min(10),
  /** Project filter (applies to summary + byVendor; ignored for byProject) */
  eventId: z.string().optional(),
  status: z
    .enum(["pending", "approved", "paid", "rejected", "cleared"])
    .optional(),
  expenseType: z.enum(["team", "account"]).optional(),
  /** byProject only — include events with no payments in the range */
  includeEmpty: z.boolean().default(false),
});

const ClearanceInput = z.object({
  /** ISO YYYY-MM-DD inclusive — uses PaymentDate / PaidAt for "paid in range" */
  from: z.string().min(10),
  /** ISO YYYY-MM-DD inclusive */
  to: z.string().min(10),
  /** Optional project filter */
  eventId: z.string().optional(),
  /**
   * "pending"  → only items waiting to be cleared (paid + not cleared)
   * "cleared"  → only items already cleared
   * undefined  → both groups (default)
   */
  bucket: z.enum(["pending", "cleared"]).optional(),
});

const WHTInput = z.object({
  /** ISO YYYY-MM-DD inclusive — filtered by PaymentDate (date money actually went out) */
  from: z.string().min(10),
  /** ISO YYYY-MM-DD inclusive */
  to: z.string().min(10),
  /** Optional project filter */
  eventId: z.string().optional(),
  /**
   * Vendor type filter:
   *   "pnd3"  → personal (บุคคลธรรมดา) — TaxID prefix not "0", or empty
   *   "pnd53" → juristic (นิติบุคคล) — TaxID 13 digits starting with "0"
   *   undefined → return both buckets
   */
  type: z.enum(["pnd3", "pnd53"]).optional(),
});

const VatInput = z.object({
  /** ISO YYYY-MM-DD inclusive */
  from: z.string().min(10),
  /** ISO YYYY-MM-DD inclusive */
  to: z.string().min(10),
  /** Optional project filter */
  eventId: z.string().optional(),
  /**
   * Which date column drives the filter.
   *   "receiptDate" (default) — date on the tax invoice itself (Revenue Dept canonical)
   *   "paymentDate"           — date money was actually paid (cash-flow view)
   * The Revenue Dept canonical date is "วันที่ในใบกำกับภาษี" but some users want
   * to see the cash-flow view, so we support both.
   */
  dateField: z.enum(["receiptDate", "paymentDate"]).default("receiptDate"),
});

// -------------------------------------------------------------------
// Router
// -------------------------------------------------------------------

export const reportRouter = router({
  /**
   * Expense Summary — used by /reports/expense-summary
   *
   * Returns:
   *   - stats: { total, count, average, max } — KPI tiles
   *   - rows:  [{ paymentId, date, eventName, payeeName, description,
   *               expenseType, amount, status }] — DataTable rows
   */
  expenseSummary: permissionProcedure("viewReports") // CTRL-06: เมนูรายงานกันด้วยสิทธิ์นี้อยู่แล้ว — กันฝั่ง server ด้วย (เข้าด้วย URL ตรง)
    .input(ExpenseSummaryInput)
    .query(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      // NOTE: skip ensureAllTabsExist — read-only reports rely on
      // tabs existing from onboarding. Each call adds ~7 sequential
      // Sheets API roundtrips (~3-7s). If a brand-new org somehow
      // hits a report page before onboarding finishes, we'll just
      // get an empty list, which is the correct behaviour.

      // Pull master tables in parallel (each is a single Sheets API call)
      const [payments, events, payees] = await Promise.all([
        sheets.getPayments(),
        sheets.getEvents(),
        sheets.getPayees(),
      ]);

      // Build lookup maps for join
      const eventMap = new Map(events.map((e) => [e.EventID, e.EventName]));
      const payeeMap = new Map(payees.map((p) => [p.PayeeID, p.PayeeName]));

      // Project-scoped roles only see their assigned events.
      const scope = scopedEventIds(ctx.org);

      // Filter
      const filtered = payments.filter((p) => {
        if (scope !== null && !scope.includes((p.EventID || "").trim())) return false;
        // Status filter
        if (input.status) {
          if (p.Status !== input.status) return false;
        } else {
          // Default: exclude rejected (matches event.router behavior)
          if (p.Status === "rejected" || p.Status === "cancelled") return false;
        }
        if (input.expenseType && (p.ExpenseType || "account") !== input.expenseType) {
          return false;
        }
        if (input.eventId && p.EventID !== input.eventId) return false;

        const rowDate = pickRowDate(p);
        if (!rowDate) return false;
        if (rowDate < input.from || rowDate > input.to) return false;

        return true;
      });

      // Aggregate
      const amounts = filtered.map((p) => num(p.GTTLAmount));
      const total = amounts.reduce((s, x) => s + x, 0);
      const count = filtered.length;
      const average = count > 0 ? total / count : 0;
      const max = amounts.length > 0 ? Math.max(...amounts) : 0;

      // Shape rows for DataTable
      const rows = filtered.map((p) => ({
        paymentId: p.PaymentID,
        date: pickRowDate(p),
        eventId: p.EventID,
        eventName: eventMap.get(p.EventID) || p.EventID || "—",
        payeeId: p.PayeeID,
        payeeName: payeeMap.get(p.PayeeID) || p.PayeeID || "—",
        description: p.Description || "",
        expenseType: (p.ExpenseType || "account") as "team" | "account",
        amount: num(p.GTTLAmount),
        status: (p.Status || "pending") as
          | "pending"
          | "approved"
          | "paid"
          | "rejected"
          | "cleared",
        categoryMain: p.CategoryMain || "",
        categorySub: p.CategorySub || "",
      }));

      // Sort newest first for nicer default table view
      rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

      return {
        stats: { total, count, average, max },
        rows,
      };
    }),

  /**
   * By Project — used by /reports/by-project
   *
   * Aggregate spend per event/project within the date range.
   * Returns one row per project with budget vs spent comparison.
   *
   * Returns:
   *   - stats: { projectCount, totalBudget, totalSpent, overBudgetCount }
   *   - projects: [{ eventId, eventName, status, budget, totalSpent, remaining,
   *                  percentage, isOverBudget, paymentCount, startDate, endDate }]
   */
  byProject: permissionProcedure("viewReports") // CTRL-06: เมนูรายงานกันด้วยสิทธิ์นี้อยู่แล้ว — กันฝั่ง server ด้วย (เข้าด้วย URL ตรง)
    .input(ByProjectInput)
    .query(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      // NOTE: skip ensureAllTabsExist — read-only reports rely on
      // tabs existing from onboarding. Each call adds ~7 sequential
      // Sheets API roundtrips (~3-7s). If a brand-new org somehow
      // hits a report page before onboarding finishes, we'll just
      // get an empty list, which is the correct behaviour.

      const [payments, allEvents] = await Promise.all([
        sheets.getPayments(),
        sheets.getEvents(),
      ]);

      // Project-scoped roles only see their assigned events.
      const scope = scopedEventIds(ctx.org);
      const events =
        scope === null
          ? allEvents
          : allEvents.filter((e) => scope.includes((e.EventID || "").trim()));

      // Filter payments by date + status + type
      const filteredPayments = payments.filter((p) => {
        if (scope !== null && !scope.includes((p.EventID || "").trim())) return false;
        if (input.status) {
          if (p.Status !== input.status) return false;
        } else {
          if (p.Status === "rejected" || p.Status === "cancelled") return false;
        }
        if (input.expenseType && (p.ExpenseType || "account") !== input.expenseType) {
          return false;
        }
        const rowDate = pickRowDate(p);
        if (!rowDate) return false;
        if (rowDate < input.from || rowDate > input.to) return false;
        return true;
      });

      // Group payments by EventID
      const byEvent = new Map<string, { count: number; total: number }>();
      for (const p of filteredPayments) {
        const key = p.EventID;
        const cur = byEvent.get(key) || { count: 0, total: 0 };
        cur.count += 1;
        cur.total += num(p.GTTLAmount);
        byEvent.set(key, cur);
      }

      // Build project rows (one per event)
      const projects = events
        .map((e) => {
          const agg = byEvent.get(e.EventID) || { count: 0, total: 0 };
          const budget = num(e.Budget);
          const totalSpent = agg.total;
          const remaining = budget - totalSpent;
          const percentage = budget > 0 ? (totalSpent / budget) * 100 : 0;

          return {
            eventId: e.EventID,
            eventName: e.EventName || e.EventID || "—",
            status: e.Status || "active",
            startDate: e.StartDate || "",
            endDate: e.EndDate || "",
            budget,
            totalSpent,
            remaining,
            percentage,
            isOverBudget: budget > 0 && totalSpent > budget,
            paymentCount: agg.count,
          };
        })
        .filter((p) => input.includeEmpty || p.paymentCount > 0)
        // Sort by total spent desc (biggest spenders first)
        .sort((a, b) => b.totalSpent - a.totalSpent);

      // Aggregate stats across projects
      const projectCount = projects.length;
      const totalBudget = projects.reduce((s, p) => s + p.budget, 0);
      const totalSpent = projects.reduce((s, p) => s + p.totalSpent, 0);
      const overBudgetCount = projects.filter((p) => p.isOverBudget).length;

      return {
        stats: { projectCount, totalBudget, totalSpent, overBudgetCount },
        projects,
      };
    }),

  /**
   * By Vendor — used by /reports (tab "แยกผู้รับเงิน")
   *
   * Aggregate spend per payee/vendor within the date range.
   * Returns one row per vendor sorted by total spent (highest first).
   *
   * Returns:
   *   - stats: { vendorCount, totalSpent, topVendorAmount, averagePerVendor }
   *   - vendors: [{ payeeId, payeeName, taxId, totalSpent, paymentCount,
   *                 lastPaymentDate, branchInfo }]
   */
  byVendor: permissionProcedure("viewReports") // CTRL-06: เมนูรายงานกันด้วยสิทธิ์นี้อยู่แล้ว — กันฝั่ง server ด้วย (เข้าด้วย URL ตรง)
    .input(ByVendorInput)
    .query(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      // NOTE: skip ensureAllTabsExist — read-only reports rely on
      // tabs existing from onboarding. Each call adds ~7 sequential
      // Sheets API roundtrips (~3-7s). If a brand-new org somehow
      // hits a report page before onboarding finishes, we'll just
      // get an empty list, which is the correct behaviour.

      const [payments, payees] = await Promise.all([
        sheets.getPayments(),
        sheets.getPayees(),
      ]);

      // Project-scoped roles only see their assigned events.
      const scope = scopedEventIds(ctx.org);

      // Filter payments
      const filtered = payments.filter((p) => {
        if (scope !== null && !scope.includes((p.EventID || "").trim())) return false;
        if (input.status) {
          if (p.Status !== input.status) return false;
        } else {
          if (p.Status === "rejected" || p.Status === "cancelled") return false;
        }
        if (input.expenseType && (p.ExpenseType || "account") !== input.expenseType) {
          return false;
        }
        if (input.eventId && p.EventID !== input.eventId) return false;

        const rowDate = pickRowDate(p);
        if (!rowDate) return false;
        if (rowDate < input.from || rowDate > input.to) return false;
        return true;
      });

      // Build payee lookup map (need TaxID + branch info too)
      const payeeMap = new Map(
        payees.map((p) => [
          p.PayeeID,
          {
            name: p.PayeeName || p.PayeeID,
            taxId: p.TaxID || "",
            branchType: p.BranchType || "",
            branchNumber: p.BranchNumber || "",
          },
        ])
      );

      // Group by payee
      type Agg = {
        total: number;
        count: number;
        lastDate: string;
      };
      const byPayee = new Map<string, Agg>();
      for (const p of filtered) {
        const key = p.PayeeID;
        const cur = byPayee.get(key) || { total: 0, count: 0, lastDate: "" };
        cur.total += num(p.GTTLAmount);
        cur.count += 1;
        const d = pickRowDate(p);
        if (d > cur.lastDate) cur.lastDate = d;
        byPayee.set(key, cur);
      }

      // Build vendor rows
      const vendors = Array.from(byPayee.entries())
        .map(([payeeId, agg]) => {
          const info = payeeMap.get(payeeId);
          const branchInfo =
            info?.branchType === "Branch" && info.branchNumber
              ? `สาขา ${info.branchNumber}`
              : info?.branchType === "HQ"
              ? "สำนักงานใหญ่"
              : "";
          return {
            payeeId,
            payeeName: info?.name || payeeId,
            taxId: info?.taxId || "",
            branchInfo,
            totalSpent: agg.total,
            paymentCount: agg.count,
            lastPaymentDate: agg.lastDate,
          };
        })
        .sort((a, b) => b.totalSpent - a.totalSpent);

      // Stats
      const vendorCount = vendors.length;
      const totalSpent = vendors.reduce((s, v) => s + v.totalSpent, 0);
      const topVendorAmount = vendors[0]?.totalSpent ?? 0;
      const averagePerVendor = vendorCount > 0 ? totalSpent / vendorCount : 0;

      return {
        stats: { vendorCount, totalSpent, topVendorAmount, averagePerVendor },
        vendors,
      };
    }),

  /**
   * Combined Reports — single-query aggregator used by /reports.
   *
   * Why: the unified /reports page has 3 tabs (overview/byProject/byVendor).
   * Calling 3 separate procedures means 3× HTTP roundtrips and 3× duplicate
   * Sheets API pulls of the same `getPayments()`. This procedure pulls master
   * tables ONCE then aggregates all 3 views in-memory in a single response.
   *
   * Result: tab-switch on /reports is instant (data already in client cache),
   * and initial load is roughly half the wall-clock time of the old approach.
   *
   * Returns: { summary, byProject, byVendor } — same shape as the individual
   * procedures (intentional, so each tab component can keep its existing typings).
   */
  combined: permissionProcedure("viewReports") // CTRL-06: เมนูรายงานกันด้วยสิทธิ์นี้อยู่แล้ว — กันฝั่ง server ด้วย (เข้าด้วย URL ตรง)
    .input(CombinedInput)
    .query(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      // NOTE: skip ensureAllTabsExist — read-only reports rely on
      // tabs existing from onboarding. Each call adds ~7 sequential
      // Sheets API roundtrips (~3-7s). If a brand-new org somehow
      // hits a report page before onboarding finishes, we'll just
      // get an empty list, which is the correct behaviour.

      // Pull master tables ONCE in parallel (3 calls for the whole page)
      const [allPayments, allEvents, payees] = await Promise.all([
        sheets.getPayments(),
        sheets.getEvents(),
        sheets.getPayees(),
      ]);

      // Project-scoped roles only see their assigned events (applies to all 3
      // sections: summary / byProject / byVendor).
      const scope = scopedEventIds(ctx.org);
      const payments =
        scope === null
          ? allPayments
          : allPayments.filter((p) => scope.includes((p.EventID || "").trim()));
      const events =
        scope === null
          ? allEvents
          : allEvents.filter((e) => scope.includes((e.EventID || "").trim()));

      // Lookup maps
      const eventMap = new Map(events.map((e) => [e.EventID, e.EventName]));
      const payeeMap = new Map(
        payees.map((p) => [
          p.PayeeID,
          {
            name: p.PayeeName || p.PayeeID,
            taxId: p.TaxID || "",
            branchType: p.BranchType || "",
            branchNumber: p.BranchNumber || "",
          },
        ])
      );

      // Shared filter helpers — applied to "summary" + "byVendor"
      function inDate(p: Record<string, string>): boolean {
        const rowDate = pickRowDate(p);
        if (!rowDate) return false;
        return rowDate >= input.from && rowDate <= input.to;
      }
      function passStatus(p: Record<string, string>): boolean {
        if (input.status) return p.Status === input.status;
        return p.Status !== "rejected" && p.Status !== "cancelled";
      }
      function passType(p: Record<string, string>): boolean {
        if (!input.expenseType) return true;
        return (p.ExpenseType || "account") === input.expenseType;
      }

      // ===== 1) Summary (overview) — eventId filter applies =====
      const summaryFiltered = payments.filter((p) => {
        if (!passStatus(p)) return false;
        if (!passType(p)) return false;
        if (input.eventId && p.EventID !== input.eventId) return false;
        if (!inDate(p)) return false;
        return true;
      });

      const summaryAmounts = summaryFiltered.map((p) => num(p.GTTLAmount));
      const summaryTotal = summaryAmounts.reduce((s, x) => s + x, 0);
      const summaryCount = summaryFiltered.length;
      const summaryAverage = summaryCount > 0 ? summaryTotal / summaryCount : 0;
      const summaryMax =
        summaryAmounts.length > 0 ? Math.max(...summaryAmounts) : 0;

      const summaryRows = summaryFiltered
        .map((p) => ({
          paymentId: p.PaymentID,
          date: pickRowDate(p),
          eventId: p.EventID,
          eventName: eventMap.get(p.EventID) || p.EventID || "—",
          payeeId: p.PayeeID,
          payeeName: payeeMap.get(p.PayeeID)?.name || p.PayeeID || "—",
          description: p.Description || "",
          expenseType: (p.ExpenseType || "account") as "team" | "account",
          amount: num(p.GTTLAmount),
          status: (p.Status || "pending") as
            | "pending"
            | "approved"
            | "paid"
            | "rejected"
            | "cleared",
          categoryMain: p.CategoryMain || "",
          categorySub: p.CategorySub || "",
        }))
        .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

      // ===== 2) By Project — eventId filter does NOT apply (each row IS a project) =====
      const byProjectFiltered = payments.filter((p) => {
        if (!passStatus(p)) return false;
        if (!passType(p)) return false;
        if (!inDate(p)) return false;
        return true;
      });

      const byEvent = new Map<string, { count: number; total: number }>();
      for (const p of byProjectFiltered) {
        const cur = byEvent.get(p.EventID) || { count: 0, total: 0 };
        cur.count += 1;
        cur.total += num(p.GTTLAmount);
        byEvent.set(p.EventID, cur);
      }

      const projects = events
        .map((e) => {
          const agg = byEvent.get(e.EventID) || { count: 0, total: 0 };
          const budget = num(e.Budget);
          const totalSpent = agg.total;
          const remaining = budget - totalSpent;
          const percentage = budget > 0 ? (totalSpent / budget) * 100 : 0;
          return {
            eventId: e.EventID,
            eventName: e.EventName || e.EventID || "—",
            status: e.Status || "active",
            startDate: e.StartDate || "",
            endDate: e.EndDate || "",
            budget,
            totalSpent,
            remaining,
            percentage,
            isOverBudget: budget > 0 && totalSpent > budget,
            paymentCount: agg.count,
          };
        })
        .filter((p) => input.includeEmpty || p.paymentCount > 0)
        .sort((a, b) => b.totalSpent - a.totalSpent);

      const byProjectStats = {
        projectCount: projects.length,
        totalBudget: projects.reduce((s, p) => s + p.budget, 0),
        totalSpent: projects.reduce((s, p) => s + p.totalSpent, 0),
        overBudgetCount: projects.filter((p) => p.isOverBudget).length,
      };

      // ===== 3) By Vendor — eventId filter applies =====
      // Reuse summaryFiltered (same filter rules: status + type + eventId + date)
      type VendorAgg = { total: number; count: number; lastDate: string };
      const byPayee = new Map<string, VendorAgg>();
      for (const p of summaryFiltered) {
        const cur = byPayee.get(p.PayeeID) || {
          total: 0,
          count: 0,
          lastDate: "",
        };
        cur.total += num(p.GTTLAmount);
        cur.count += 1;
        const d = pickRowDate(p);
        if (d > cur.lastDate) cur.lastDate = d;
        byPayee.set(p.PayeeID, cur);
      }

      const vendors = Array.from(byPayee.entries())
        .map(([payeeId, agg]) => {
          const info = payeeMap.get(payeeId);
          const branchInfo =
            info?.branchType === "Branch" && info.branchNumber
              ? `สาขา ${info.branchNumber}`
              : info?.branchType === "HQ"
              ? "สำนักงานใหญ่"
              : "";
          return {
            payeeId,
            payeeName: info?.name || payeeId,
            taxId: info?.taxId || "",
            branchInfo,
            totalSpent: agg.total,
            paymentCount: agg.count,
            lastPaymentDate: agg.lastDate,
          };
        })
        .sort((a, b) => b.totalSpent - a.totalSpent);

      const byVendorStats = {
        vendorCount: vendors.length,
        totalSpent: vendors.reduce((s, v) => s + v.totalSpent, 0),
        topVendorAmount: vendors[0]?.totalSpent ?? 0,
        averagePerVendor:
          vendors.length > 0
            ? vendors.reduce((s, v) => s + v.totalSpent, 0) / vendors.length
            : 0,
      };

      return {
        summary: {
          stats: {
            total: summaryTotal,
            count: summaryCount,
            average: summaryAverage,
            max: summaryMax,
          },
          rows: summaryRows,
        },
        byProject: {
          stats: byProjectStats,
          projects,
        },
        byVendor: {
          stats: byVendorStats,
          vendors,
        },
      };
    }),

  /**
   * Clearance Report — used by /reports/clearance
   *
   * "เคลียร์งบ" = the reconciliation step for Team Expenses (cash advances).
   * After a Team Expense is paid, the staff member must come back with
   * receipts → mark as "cleared". This report tracks:
   *   - what's still waiting to be cleared (status=paid, IsCleared!="TRUE")
   *   - what's already cleared (status=cleared)
   *
   * Date semantics: filter by "PaymentDate || PaidAt slice 0-10" — i.e.
   * when the cash advance was actually paid out, not when it was created.
   * This matches the user's mental model: "ที่จ่ายไปเดือนนี้ เคลียร์ครบหรือยัง"
   *
   * NOTE: only Team Expenses (`ExpenseType="team"`) qualify — Account
   * expenses are direct vendor transfers and don't need reconciliation.
   *
   * Returns:
   *   - stats: { pendingCount, pendingAmount, clearedCount, clearedAmount,
   *              overdueCount, overdueAmount, averageDaysToClear }
   *   - pending:  rows waiting to be cleared (sorted by daysSincePaid desc)
   *   - cleared:  rows already cleared (sorted by clearedAt desc)
   */
  clearance: permissionProcedure("viewReports") // CTRL-06: เมนูรายงานกันด้วยสิทธิ์นี้อยู่แล้ว — กันฝั่ง server ด้วย (เข้าด้วย URL ตรง)
    .input(ClearanceInput)
    .query(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      // NOTE: skip ensureAllTabsExist — read-only reports rely on
      // tabs existing from onboarding. Each call adds ~7 sequential
      // Sheets API roundtrips (~3-7s). If a brand-new org somehow
      // hits a report page before onboarding finishes, we'll just
      // get an empty list, which is the correct behaviour.

      const [payments, events, payees] = await Promise.all([
        sheets.getPayments(),
        sheets.getEvents(),
        sheets.getPayees(),
      ]);

      const eventMap = new Map(events.map((e) => [e.EventID, e.EventName]));
      const payeeMap = new Map(payees.map((p) => [p.PayeeID, p.PayeeName]));

      // Project-scoped roles only see their assigned events (CO-07)
      const scope = scopedEventIds(ctx.org);

      /** Use PaymentDate (preferred) → PaidAt slice → empty */
      function paidDateOf(p: Record<string, string>): string {
        if (p.PaymentDate) return p.PaymentDate;
        if (p.PaidAt && p.PaidAt.length >= 10) return p.PaidAt.slice(0, 10);
        return "";
      }

      /** Days between two YYYY-MM-DD dates (b - a). Negative if a > b. */
      function daysBetween(a: string, b: string): number {
        if (!a || !b) return 0;
        const da = new Date(a + "T00:00:00").getTime();
        const db = new Date(b + "T00:00:00").getTime();
        return Math.floor((db - da) / 86_400_000);
      }

      // Today ตามเวลาไทย — RPT-12: เดิมใช้เวลาเครื่อง (Vercel = UTC) → 00:00–07:00 นับวันค้างเคลียร์ขาด 1 วัน
      const today = todayBangkok();

      type PendingRow = {
        paymentId: string;
        paidDate: string;
        eventId: string;
        eventName: string;
        payeeId: string;
        payeeName: string;
        description: string;
        amount: number;
        daysSincePaid: number;
        isOverdue: boolean; // > 14 days = overdue (configurable later)
        notes: string;
      };

      type ClearedRow = {
        paymentId: string;
        paidDate: string;
        clearedAt: string; // YYYY-MM-DD
        eventId: string;
        eventName: string;
        payeeId: string;
        payeeName: string;
        description: string;
        amount: number;
        daysToClear: number;
        receiptUrl: string;
      };

      const OVERDUE_THRESHOLD_DAYS = 14;

      const pending: PendingRow[] = [];
      const cleared: ClearedRow[] = [];

      for (const p of payments) {
        if (scope !== null && !scope.includes((p.EventID || "").trim())) continue;
        // Only Team Expenses qualify for clearance
        if ((p.ExpenseType || "account") !== "team") continue;
        // Apply project filter
        if (input.eventId && p.EventID !== input.eventId) continue;

        const paidDate = paidDateOf(p);
        const isCleared =
          p.IsCleared === "TRUE" || p.Status === "cleared";

        // ----- Cleared bucket -----
        if (isCleared) {
          // Filter by clearance/payment date in range
          if (!paidDate) continue;
          if (paidDate < input.from || paidDate > input.to) continue;

          const clearedAtRaw = p.ClearedAt || "";
          const clearedAt =
            clearedAtRaw.length >= 10 ? clearedAtRaw.slice(0, 10) : "";

          cleared.push({
            paymentId: p.PaymentID,
            paidDate,
            clearedAt,
            eventId: p.EventID,
            eventName: eventMap.get(p.EventID) || p.EventID || "—",
            payeeId: p.PayeeID,
            payeeName: payeeMap.get(p.PayeeID) || p.PayeeID || "—",
            description: p.Description || "",
            amount: num(p.GTTLAmount),
            daysToClear: clearedAt ? daysBetween(paidDate, clearedAt) : 0,
            receiptUrl: p.ReceiptURL || "",
          });
          continue;
        }

        // ----- Pending bucket: must be paid + NOT cleared -----
        // (จงใจเทียบ "paid" ตรง ๆ — "cleared" ถูกจัดเข้า bucket cleared ด้านบนแล้ว)
        if (p.Status !== "paid") continue;
        if (!paidDate) continue;
        if (paidDate < input.from || paidDate > input.to) continue;

        const days = daysBetween(paidDate, today);
        pending.push({
          paymentId: p.PaymentID,
          paidDate,
          eventId: p.EventID,
          eventName: eventMap.get(p.EventID) || p.EventID || "—",
          payeeId: p.PayeeID,
          payeeName: payeeMap.get(p.PayeeID) || p.PayeeID || "—",
          description: p.Description || "",
          amount: num(p.GTTLAmount),
          daysSincePaid: Math.max(0, days),
          isOverdue: days > OVERDUE_THRESHOLD_DAYS,
          notes: p.Notes || "",
        });
      }

      // Sort: pending → most overdue first; cleared → most recent first
      pending.sort((a, b) => b.daysSincePaid - a.daysSincePaid);
      cleared.sort((a, b) =>
        a.clearedAt < b.clearedAt ? 1 : a.clearedAt > b.clearedAt ? -1 : 0
      );

      // Stats
      const pendingCount = pending.length;
      const pendingAmount = pending.reduce((s, r) => s + r.amount, 0);
      const clearedCount = cleared.length;
      const clearedAmount = cleared.reduce((s, r) => s + r.amount, 0);
      const overdue = pending.filter((r) => r.isOverdue);
      const overdueCount = overdue.length;
      const overdueAmount = overdue.reduce((s, r) => s + r.amount, 0);
      const averageDaysToClear =
        cleared.length > 0
          ? cleared.reduce((s, r) => s + r.daysToClear, 0) / cleared.length
          : 0;

      // Apply optional bucket filter on response shape
      const responsePending =
        input.bucket === "cleared" ? [] : pending;
      const responseCleared =
        input.bucket === "pending" ? [] : cleared;

      return {
        stats: {
          pendingCount,
          pendingAmount,
          clearedCount,
          clearedAmount,
          overdueCount,
          overdueAmount,
          averageDaysToClear,
          overdueThresholdDays: OVERDUE_THRESHOLD_DAYS,
        },
        pending: responsePending,
        cleared: responseCleared,
      };
    }),

  // NOTE: `weeklyPayment` procedure was removed in S19 (orphan cleanup).
  // It lived alongside the now-deleted /reports/weekly-payment page +
  // src/lib/utils/bank-csv.ts helper. The /payment-prep workflow page
  // already covers per-bank batching + Excel export, so the duplicate
  // was retired. See git history at commit e9ba6e8 if needed.

  /**
   * Withholding Tax Report — used by /reports/wht (ภงด.3 + ภงด.53)
   *
   * Filing context (Thai tax law):
   *   - **ภ.ง.ด.3** (form PND3) = WHT certificate aggregator for **personal**
   *     income recipients (บุคคลธรรมดา). Filed monthly with the Revenue Dept
   *     within 7 days of month-end.
   *   - **ภ.ง.ด.53** (form PND53) = same, but for **juristic** recipients
   *     (นิติบุคคล — บริษัท / หจก. / มูลนิธิ). Same filing cadence.
   *
   * Vendor type detection (Thai TaxID rule):
   *   - Juristic entities use a 13-digit Tax ID starting with "0".
   *   - Individuals use their 13-digit national ID (starts with 1–8).
   *   - We use `TaxID.startsWith("0") && length === 13` → juristic (pnd53).
   *     Anything else (incl. empty TaxID) → personal (pnd3, the default
   *     bucket — Revenue Dept treats no-TaxID payees as personal income).
   *
   * Filter rules:
   *   - status === "paid" only (Revenue Dept files are based on actual cash-out,
   *     not approvals).
   *   - WTHAmount > 0 (no point listing rows with no withholding).
   *   - Date filter on PaymentDate (fall back to PaidAt slice).
   *
   * Read-only aggregation per SYSTEM_REQUIREMENTS principle 3 — no caching.
   *
   * Returns:
   *   - stats:    overall { totalCount, totalIncome, totalWHT, payeeCount } across both buckets
   *   - pnd3:     { stats: {...}, rows: [...] } — personal recipients
   *   - pnd53:    { stats: {...}, rows: [...] } — juristic recipients
   *
   * The page can render either bucket via the `type` filter, or both at once
   * (default — UI uses tabs to flip between them without refetching).
   */
  wht: permissionProcedure("viewReports") // CTRL-06: เมนูรายงานกันด้วยสิทธิ์นี้อยู่แล้ว — กันฝั่ง server ด้วย (เข้าด้วย URL ตรง)
    .input(WHTInput)
    .query(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      const periodSettings = await getPeriodClose(ctx.org.orgId); // PUR-09b + CTRL-03
      const closedThrough = periodSettings.closedThrough;
      // NOTE: skip ensureAllTabsExist (read-only — same as other reports).

      const [payments, events, payees] = await Promise.all([
        sheets.getPayments(),
        sheets.getEvents(),
        sheets.getPayees(),
      ]);

      // Project-scoped roles only see their assigned events (CO-07)
      const scope = scopedEventIds(ctx.org);

      const eventMap = new Map(events.map((e) => [e.EventID, e.EventName]));
      const payeeMap = new Map(
        payees.map((p) => [
          p.PayeeID,
          {
            name: p.PayeeName || p.PayeeID,
            taxId: p.TaxID || "",
            branchType: p.BranchType || "",
            branchNumber: p.BranchNumber || "",
            address: p.Address || "",
            isVAT: p.IsVAT || "",
          },
        ]),
      );

      /** WHT-12: งวด ภ.ง.ด. = วันเดียวกับที่พิมพ์บน 50 ทวิ (resolveWhtCertDate) */
      function paidDateOf(p: Record<string, string>): string {
        return whtPeriodDate(p);
      }

      /**
       * Classify a payee by Tax ID prefix per Thai standard.
       *   - Juristic (นิติบุคคล) → 13-digit TaxID starting with "0" → ภงด.53
       *   - Personal (บุคคลธรรมดา) → anything else (incl. empty TaxID) → ภงด.3
       */
      // ใช้กฎเดียวกับหนังสือรับรอง 50 ทวิ (getPndForm: TaxID 13 หลักขึ้นต้น 0 = นิติบุคคล,
      // ไม่มีเลข → ดู BranchType HQ/Branch) — ไม่เช่นนั้นผู้รับเงินคนเดียวเป็น ภ.ง.ด.3 ในรายงาน
      // แต่ ภ.ง.ด.53 บนใบ (DOC-07)
      function vendorTypeOf(taxId: string, branchType?: string): "pnd3" | "pnd53" {
        return getPndForm(taxId, branchType) === "53" ? "pnd53" : "pnd3";
      }

      /**
       * Format a Thai branch label per Revenue Dept convention.
       *   - HQ (สำนักงานใหญ่)   → "00000"
       *   - Branch with number → 5-digit zero-padded
       *   - Empty / unknown    → ""
       */
      function branchLabelOf(
        branchType: string,
        branchNumber: string,
      ): string {
        if (branchType === "HQ") return "00000";
        if (branchType === "Branch" && branchNumber) {
          // already 5 digits in spec but defensive pad
          return branchNumber.padStart(5, "0");
        }
        return "";
      }

      type WHTRow = {
        // Identity
        paymentId: string;
        paidDate: string; // YYYY-MM-DD
        payeeId: string;
        payeeName: string;
        taxId: string;
        branchType: string; // HQ / Branch / "" — ใช้ตัดสิน ภ.ง.ด.3/53 เมื่อไม่มี TaxID (DOC-07)
        branchLabel: string; // "00000" / "00001" / ""
        address: string;
        // Project context
        eventId: string;
        eventName: string;
        // Form fields (per Revenue Dept ใบแนบ ภงด.3/53 spec)
        incomeType: string; // ประเภทเงินได้ (Description / CategoryMain — user-facing label)
        rate: number; // อัตราภาษีร้อยละ — derived from PctWTH
        incomeAmount: number; // จำนวนเงินที่จ่าย (TTLAmount — pre-WHT base)
        whtAmount: number; // ภาษีหัก ณ ที่จ่าย (WTHAmount)
        condition: number; // เงื่อนไข — default 1 (หัก ณ ที่จ่าย); 2/3 not yet captured
        // Auxiliary (for cross-reference)
        invoiceNumber: string;
        description: string; // raw description (mirrors incomeType when no category set)
      };

      const rowsAll: WHTRow[] = [];

      for (const p of payments) {
        if (scope !== null && !scope.includes((p.EventID || "").trim())) continue;
        // Status filter — จ่ายแล้วจริง (paid | cleared) — DOC-02
        if (!isSettled(p.Status)) continue;

        const wth = num(p.WTHAmount);
        if (wth <= 0) continue;

        // Project filter
        if (input.eventId && p.EventID !== input.eventId) continue;

        const paidDate = paidDateOf(p);
        if (!paidDate) continue;
        if (paidDate < input.from || paidDate > input.to) continue;

        const info = payeeMap.get(p.PayeeID);
        const taxId = vendorTaxIdFor(p.VendorTaxIdSnapshot, info?.taxId, paidDate, closedThrough) /* PUR-09b: งวดปิด = ตามที่บันทึกตอนจ่าย · งวดเปิด = ทะเบียนปัจจุบัน */;

        const incomeAmount = num(p.TTLAmount);
        const rate = num(p.PctWTH);
        // WHT-13b: ประเภทเงินได้ต้องตรงกับหนังสือรับรอง 50 ทวิ ของรายการเดียวกัน (ประเภทที่เลือก + อัตรา)
        const incomeType = resolveWhtIncome(p.WthTypeId, num(p.PctWTH)).label;

        rowsAll.push({
          paymentId: p.PaymentID,
          paidDate,
          payeeId: p.PayeeID,
          payeeName: info?.name || p.PayeeID || "—",
          taxId,
          branchType: info?.branchType || "",
          branchLabel: branchLabelOf(
            info?.branchType || "",
            info?.branchNumber || "",
          ),
          address: info?.address || "",
          eventId: p.EventID,
          eventName: eventMap.get(p.EventID) || p.EventID || "—",
          incomeType,
          rate,
          incomeAmount,
          whtAmount: wth,
          condition: 1, // 1 = หัก ณ ที่จ่าย (default — system doesn't yet capture 2/3)
          invoiceNumber: p.InvoiceNumber || "",
          description: p.Description || "",
        });
      }

      // Split into pnd3 / pnd53 buckets by vendor type
      const pnd3Rows: WHTRow[] = [];
      const pnd53Rows: WHTRow[] = [];
      for (const r of rowsAll) {
        if (vendorTypeOf(r.taxId, r.branchType) === "pnd53") {
          pnd53Rows.push(r);
        } else {
          pnd3Rows.push(r);
        }
      }

      // Sort: paidDate asc, then payeeName (Thai locale)
      function sortRows(rows: WHTRow[]) {
        rows.sort((a, b) => {
          if (a.paidDate !== b.paidDate)
            return a.paidDate < b.paidDate ? -1 : 1;
          return a.payeeName.localeCompare(b.payeeName, "th");
        });
      }
      sortRows(pnd3Rows);
      sortRows(pnd53Rows);

      function statsOf(rows: WHTRow[]) {
        const totalIncome = rows.reduce((s, r) => s + r.incomeAmount, 0);
        const totalWHT = rows.reduce((s, r) => s + r.whtAmount, 0);
        const payeeIds = new Set(rows.map((r) => r.payeeId));
        return {
          totalCount: rows.length,
          totalIncome,
          totalWHT,
          payeeCount: payeeIds.size,
        };
      }

      const pnd3Stats = statsOf(pnd3Rows);
      const pnd53Stats = statsOf(pnd53Rows);
      const overallStats = {
        totalCount: pnd3Stats.totalCount + pnd53Stats.totalCount,
        totalIncome: pnd3Stats.totalIncome + pnd53Stats.totalIncome,
        totalWHT: pnd3Stats.totalWHT + pnd53Stats.totalWHT,
        payeeCount: new Set(rowsAll.map((r) => r.payeeId)).size,
      };

      // If caller filtered to a specific bucket, return only that one's rows
      // (the other bucket still ships its stats so badges render zero counts).
      const filtered = {
        pnd3:
          input.type === "pnd53"
            ? { stats: pnd3Stats, rows: [] as WHTRow[] }
            : { stats: pnd3Stats, rows: pnd3Rows },
        pnd53:
          input.type === "pnd3"
            ? { stats: pnd53Stats, rows: [] as WHTRow[] }
            : { stats: pnd53Stats, rows: pnd53Rows },
      };

      // CTRL-03: รายงานเดือนที่ปิดแล้ว (ทั้งองค์กร ไม่กรองโครงการ) → เทียบยอดกับตอนปิดงวด
      const closeMonth = scope === null && !input.eventId ? singleClosedMonth(input.from, input.to, periodSettings) : "";
      const closeCheck = closeMonth
        ? {
            month: closeMonth,
            label: thaiPeriodLabel(closeMonth),
            diffs: periodTotalsDiffs(periodSettings.snapshots![closeMonth], { wht: overallStats.totalWHT }),
          }
        : null;

      return {
        stats: overallStats,
        ...filtered,
        closeCheck,
      };
    }),

  /**
   * Purchase VAT Report (รายงานภาษีซื้อ) — used by /reports/vat
   *
   * Filing context (Thai tax law):
   *   - VAT-registered businesses must file ภ.พ.30 monthly. The form aggregates:
   *       (a) Output VAT — VAT charged on SALES (not yet captured by Aim Expense)
   *       (b) Input VAT  — VAT paid on PURCHASES (this report)
   *   - This procedure produces the "รายงานภาษีซื้อ" attachment that supports
   *     the Input VAT line on ภ.พ.30. Once a sales/quotation module ships,
   *     a future procedure will combine both halves into the full ภ.พ.30 view.
   *
   * Filter rules:
   *   - status === "paid" (matches WHT logic — Revenue Dept reports are based on
   *     actual booked entries; we treat status=paid as "settled enough to claim
   *     the input VAT credit"). This may need to relax to include "approved"
   *     once accountants ask for accrual-style views.
   *   - DocumentType === "tax_invoice" — only ใบกำกับภาษี qualifies. Plain
   *     receipts (DocumentType="receipt") and rows where the field is empty are
   *     excluded — Revenue Dept will not let you claim VAT credit without one.
   *   - VATAmount > 0 — defensive; some payees are flagged ไม่จดทะเบียน VAT.
   *
   * Date filter:
   *   - Driven by `input.dateField`:
   *       "receiptDate"  → ReceiptDate (canonical: date on the invoice itself)
   *       "paymentDate"  → PaymentDate / PaidAt (cash-flow view)
   *   - Empty source date → row excluded (cannot place it on a calendar).
   *
   * Read-only aggregation per SYSTEM_REQUIREMENTS principle 3 — no caching.
   *
   * Returns:
   *   - stats: { totalCount, totalBase, totalVAT, vendorCount }
   *   - rows:  one entry per qualifying payment, sorted by date asc then vendor name
   */
  vat: permissionProcedure("viewReports") // CTRL-06: เมนูรายงานกันด้วยสิทธิ์นี้อยู่แล้ว — กันฝั่ง server ด้วย (เข้าด้วย URL ตรง)
    .input(VatInput)
    .query(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      const closedThrough = await getClosedThrough(ctx.org.orgId); // PUR-09b
      // NOTE: skip ensureAllTabsExist (read-only — same as other reports).

      await ensureTabsCached(sheets, ctx.org.orgId); // PUR-11: แท็บ PurchaseNotes
      const [payments, events, payees, purchaseNotes] = await Promise.all([
        sheets.getPayments(),
        sheets.getEvents(),
        sheets.getPayees(),
        sheets.getAll(SHEET_TABS.PURCHASE_NOTES),
      ]);

      // Project-scoped roles only see their assigned events (CO-07)
      const scope = scopedEventIds(ctx.org);

      const eventMap = new Map(events.map((e) => [e.EventID, e.EventName]));
      const payeeMap = new Map(
        payees.map((p) => [
          p.PayeeID,
          {
            name: p.PayeeName || p.PayeeID,
            taxId: p.TaxID || "",
            branchType: p.BranchType || "",
            branchNumber: p.BranchNumber || "",
            address: p.Address || "",
            isVAT: p.IsVAT || "",
          },
        ]),
      );

      /** Branch label per Revenue Dept convention. */
      function branchLabelOf(
        branchType: string,
        branchNumber: string,
      ): string {
        if (branchType === "HQ") return "00000";
        if (branchType === "Branch" && branchNumber) {
          return branchNumber.padStart(5, "0");
        }
        return "";
      }

      /** Pick the date used for filtering, normalized to YYYY-MM-DD. */
      function pickDate(p: Record<string, string>): string {
        if (input.dateField === "paymentDate") {
          if (p.PaymentDate) return p.PaymentDate;
          if (p.PaidAt && p.PaidAt.length >= 10) return p.PaidAt.slice(0, 10);
          return "";
        }
        // default: receiptDate — ไม่มีวันที่ใบเสร็จ → fallback วันที่จ่าย (ให้ตรงกับ vat30
        // ไม่เช่นนั้นยอดภาษีซื้อเดือนเดียวกันของ 2 รายงานต่างกัน) — DOC-07
        if (p.ReceiptDate) return p.ReceiptDate;
        if (p.PaymentDate) return p.PaymentDate;
        if (p.PaidAt && p.PaidAt.length >= 10) return p.PaidAt.slice(0, 10);
        return "";
      }

      type VatRow = {
        // Identity
        paymentId: string;
        date: string; // YYYY-MM-DD (whichever dateField was selected)
        receiptDate: string; // raw — for cross-check display
        paymentDate: string; // raw — for cross-check display
        // Document
        invoiceNumber: string;
        receiptNumber: string;
        // Vendor
        payeeId: string;
        payeeName: string;
        taxId: string;
        branchLabel: string;
        address: string;
        // Project
        eventId: string;
        eventName: string;
        // Amounts
        baseAmount: number; // ฐานภาษี (TTLAmount = pre-VAT amount)
        vatAmount: number; // ภาษีซื้อ (VATAmount)
        // Auxiliary
        description: string;
        expenseNature: string; // "goods" | "service" | ""
        /** PUR-11: แถวปรับจากใบลด/เพิ่มหนี้ของผู้ขาย (ยอดมีเครื่องหมาย · วันที่ = วันที่ได้รับ) */
        kind?: "credit_note" | "debit_note";
        refDocNumber?: string;
      };

      const rows: VatRow[] = [];

      for (const p of payments) {
        if (scope !== null && !scope.includes((p.EventID || "").trim())) continue;
        // Status filter — จ่ายแล้วจริง (paid | cleared) — DOC-02
        if (!isSettled(p.Status)) continue;

        // Document type filter — only tax invoices qualify for input VAT credit
        // PUR-03/04: ใบกำกับเต็มรูปเท่านั้น (อย่างย่อไม่ได้) และไม่ใช่ภาษีซื้อต้องห้าม ม.82/5
        if (!isInputVatClaimable(p)) continue;

        // VAT amount must be positive
        const vatAmount = num(p.VATAmount);
        if (vatAmount <= 0) continue;

        // Project filter
        if (input.eventId && p.EventID !== input.eventId) continue;

        // Date filter
        const date = pickDate(p);
        if (!date) continue;
        // PUR-08: ใบที่เดือนเดิมปิดงวดไปแล้ว → ใช้สิทธิ์ในเดือน VatClaimMonth (แสดงวันที่ใบตามเดิม)
        const periodDate = input.dateField === "paymentDate" ? date : inputVatPeriodDate(p, date);
        if (periodDate < input.from || periodDate > input.to) continue;

        const info = payeeMap.get(p.PayeeID);
        const taxId = vendorTaxIdFor(p.VendorTaxIdSnapshot, info?.taxId, date, closedThrough) /* PUR-09b: งวดปิด = ตามที่บันทึกตอนจ่าย · งวดเปิด = ทะเบียนปัจจุบัน */;

        rows.push({
          paymentId: p.PaymentID,
          date,
          receiptDate: p.ReceiptDate || "",
          paymentDate: p.PaymentDate || (p.PaidAt ? p.PaidAt.slice(0, 10) : ""),
          invoiceNumber: p.InvoiceNumber || "",
          receiptNumber: p.ReceiptNumber || "",
          payeeId: p.PayeeID,
          payeeName: info?.name || p.PayeeID || "—",
          taxId,
          branchLabel: branchLabelOf(
            info?.branchType || "",
            info?.branchNumber || "",
          ),
          address: info?.address || "",
          eventId: p.EventID,
          eventName: eventMap.get(p.EventID) || p.EventID || "—",
          baseAmount: taxableBaseFromVat(num(p.TTLAmount), vatAmount), // PUR-02d
          vatAmount,
          description: p.Description || "",
          expenseNature: p.ExpenseNature || "",
        });
      }

      // PUR-11: ใบลด/เพิ่มหนี้ที่ได้รับจากผู้ขาย — ลงเดือนที่ได้รับใบ (ม.82/10)
      {
        const paymentsById = new Map(payments.map((p) => [p.PaymentID, p]));
        for (const r of purchaseNoteInputRows(purchaseNotes, paymentsById)) {
          const p = r.payment;
          if (scope !== null && !scope.includes((p.EventID || "").trim())) continue;
          if (input.eventId && p.EventID !== input.eventId) continue;
          if (r.date < input.from || r.date > input.to) continue;
          const info = payeeMap.get(p.PayeeID);
          rows.push({
            paymentId: p.PaymentID,
            date: r.date,
            receiptDate: r.note.VendorDocDate || "",
            paymentDate: r.date,
            invoiceNumber: r.note.VendorDocNumber || "",
            receiptNumber: "",
            payeeId: p.PayeeID,
            payeeName: info?.name || r.note.VendorNameSnapshot || p.PayeeID || "—",
            taxId: r.note.VendorTaxIdSnapshot || info?.taxId || "",
            branchLabel: branchLabelOf(info?.branchType || "", info?.branchNumber || ""),
            address: info?.address || "",
            eventId: p.EventID,
            eventName: eventMap.get(p.EventID) || p.EventID || "—",
            baseAmount: r.base,
            vatAmount: r.vat,
            description: `${r.kind === "credit_note" ? "ใบลดหนี้" : "ใบเพิ่มหนี้"} อ้าง ${r.note.RefInvoiceNumber || p.Description || ""}`.trim(),
            expenseNature: p.ExpenseNature || "",
            kind: r.kind,
            refDocNumber: r.note.RefInvoiceNumber || "",
          });
        }
      }

      // Sort: date asc, then payeeName (Thai locale)
      rows.sort((a, b) => {
        if (a.date !== b.date) return a.date < b.date ? -1 : 1;
        return a.payeeName.localeCompare(b.payeeName, "th");
      });

      const totalBase = rows.reduce((s, r) => s + r.baseAmount, 0);
      const totalVAT = rows.reduce((s, r) => s + r.vatAmount, 0);
      const vendorCount = new Set(rows.map((r) => r.payeeId)).size;

      return {
        stats: {
          totalCount: rows.length,
          totalBase,
          totalVAT,
          vendorCount,
        },
        rows,
      };
    }),

  /**
   * VAT Sales report (ภาษีขาย) — Output VAT side of ภ.พ.30 (S25B Phase 2).
   *
   * Source: TaxInvoices + TaxInvoiceLines (status="issued", in date range).
   * Voided TIs are excluded (no output VAT to report); drafts are excluded
   * (no DocNumber yet).
   *
   * Date field: DocDate of the tax invoice (canonical "วันที่ในใบกำกับภาษี").
   *
   * Aggregation:
   *   - per-document totals from header (Subtotal, VATAmount)
   *   - per-line goods/service split (sums of LineTotals — pre-VAT base by nature)
   *
   * Returns:
   *   - stats: counts + total base + total VAT + customer count + goods/service split
   *   - rows:  one entry per qualifying tax invoice, sorted by date asc
   */
  vatSales: permissionProcedure("viewReports") // CTRL-06: เมนูรายงานกันด้วยสิทธิ์นี้อยู่แล้ว — กันฝั่ง server ด้วย (เข้าด้วย URL ตรง)
    .input(
      z.object({
        from: z.string().min(10),
        to: z.string().min(10),
        customerId: z.string().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      const batch = await sheets.getAllBatch([
        SHEET_TABS.TAX_INVOICES,
        SHEET_TABS.TAX_INVOICE_LINES,
        SHEET_TABS.BILLINGS,
        SHEET_TABS.CREDIT_NOTES, // SALE-02
      ]);
      const headers = batch[SHEET_TABS.TAX_INVOICES] || [];
      const allLines = batch[SHEET_TABS.TAX_INVOICE_LINES] || [];
      // Project-scoped roles only see their assigned events (CO-07)
      const scope = scopedEventIds(ctx.org);

      type SalesRow = {
        taxInvoiceId: string;
        /** SALE-01: tax_invoice = แท็บใบกำกับ · receipt = ใบเสร็จออกตรงที่มี VAT (ใบเสร็จ/ใบกำกับ หรือยังไม่มีใบกำกับคู่) */
        kind?: "tax_invoice" | "receipt" | "credit_note" | "debit_note";
        /** SALE-02: ใบลด/เพิ่มหนี้ อ้างใบกำกับเลขที่ */
        refDocNumber?: string;
        docNumber: string;
        docDate: string;
        customerId: string;
        customerName: string;
        customerTaxId: string;
        customerBranch: string;
        projectName: string;
        baseAmount: number; // ฐานภาษี (subtotal pre-VAT, post-discount)
        vatAmount: number; // ภาษีขาย (output VAT)
        // Per-nature base (sums of LineTotals by ExpenseNature, pre-discount)
        goodsBase: number;
        serviceBase: number;
        /** VAT-21: ใบเสร็จนี้น่าจะซ้ำกับใบกำกับที่ออกแยกไว้ (เลขที่) — ผูกได้ที่หน้า ภ.พ.30 */
        possibleDuplicateOf?: string[];
      };
      const scopedHeaders =
        scope === null ? headers : headers.filter((t) => scope.includes((t.EventID || "").trim()));

      const rows: SalesRow[] = [];

      for (const h of headers) {
        if (scope !== null && !scope.includes((h.EventID || "").trim())) continue;
        if (h.Status !== "issued") continue;
        if (!h.DocDate) continue;
        if (h.DocDate < input.from || h.DocDate > input.to) continue;
        if (input.customerId && h.CustomerID !== input.customerId) continue;

        const linesForDoc = allLines.filter(
          (l) => l.TaxInvoiceID === h.TaxInvoiceID,
        );
        const goodsBase = linesForDoc
          .filter((l) => l.ExpenseNature === "goods")
          .reduce((s, l) => s + num(l.LineTotal), 0);
        const serviceBase = linesForDoc
          .filter(
            (l) => l.ExpenseNature !== "goods", // service or empty
          )
          .reduce((s, l) => s + num(l.LineTotal), 0);

        rows.push({
          taxInvoiceId: h.TaxInvoiceID,
          docNumber: h.DocNumber || "",
          docDate: h.DocDate,
          customerId: h.CustomerID,
          customerName: h.CustomerNameSnapshot || h.CustomerID || "—",
          customerTaxId: h.CustomerTaxIdSnapshot || "",
          customerBranch: h.CustomerBranchSnapshot || "",
          projectName: h.ProjectName || "",
          baseAmount: num(h.Subtotal),
          vatAmount: num(h.VATAmount),
          goodsBase,
          serviceBase,
        });
      }

      // SALE-01: ใบเสร็จออกตรงที่มี VAT ที่ยังไม่มีใบกำกับคู่ (นับครั้งเดียว — ดู receipt-output-vat.ts)
      for (const r of receiptOutputVatRows(batch[SHEET_TABS.BILLINGS] || [], headers)) {
        if (scope !== null && !scope.includes(r.eventId)) continue;
        if (r.date < input.from || r.date > input.to) continue;
        if (input.customerId && r.customerId !== input.customerId) continue;
        rows.push({
          taxInvoiceId: r.billingId,
          kind: "receipt",
          docNumber: r.docNumber,
          docDate: r.date,
          customerId: r.customerId,
          customerName: r.customerName,
          customerTaxId: r.customerTaxId,
          customerBranch: "",
          projectName: r.projectName,
          baseAmount: r.baseAmount,
          vatAmount: r.vatAmount,
          goodsBase: 0,
          serviceBase: r.baseAmount,
          possibleDuplicateOf:
            r.mode === "combined"
              ? []
              : linkableTaxInvoices(r.customerId, r.vatAmount, scopedHeaders).map((c) => c.docNumber),
        });
      }
      // SALE-02: ใบลดหนี้ (ติดลบ) / ใบเพิ่มหนี้ — ลงงวดตามวันที่ออกใบ (ม.82/9-10)
      for (const n of noteOutputVatRows(batch[SHEET_TABS.CREDIT_NOTES] || [])) {
        if (scope !== null && !scope.includes(n.eventId)) continue;
        if (n.date < input.from || n.date > input.to) continue;
        if (input.customerId && n.customerId !== input.customerId) continue;
        rows.push({
          taxInvoiceId: n.noteId,
          kind: n.kind === "credit" ? "credit_note" : "debit_note",
          refDocNumber: n.sourceDocNumber,
          docNumber: n.docNumber,
          docDate: n.date,
          customerId: n.customerId,
          customerName: n.customerName,
          customerTaxId: n.customerTaxId,
          customerBranch: "",
          projectName: "",
          baseAmount: n.baseAmount,
          vatAmount: n.vatAmount,
          goodsBase: 0,
          serviceBase: n.baseAmount,
        });
      }
      // VAT-21: ใบเสร็จจากใบวางบิลที่มี VAT แต่ยังไม่มีใบกำกับ — ไม่อยู่ในรายงาน (ยังไม่มีใบกำกับ) แต่บอกจำนวนไว้
      const uncoveredInPeriod = uncoveredBillingReceipts(batch[SHEET_TABS.BILLINGS] || [], headers).filter(
        (r) =>
          (scope === null || scope.includes(r.eventId)) &&
          r.date >= input.from &&
          r.date <= input.to &&
          (!input.customerId || r.customerId === input.customerId),
      );

      rows.sort((a, b) => {
        if (a.docDate !== b.docDate) return a.docDate < b.docDate ? -1 : 1;
        return a.docNumber.localeCompare(b.docNumber);
      });

      const totalBase = rows.reduce((s, r) => s + r.baseAmount, 0);
      const totalVAT = rows.reduce((s, r) => s + r.vatAmount, 0);
      const totalGoodsBase = rows.reduce((s, r) => s + r.goodsBase, 0);
      const totalServiceBase = rows.reduce((s, r) => s + r.serviceBase, 0);
      const customerCount = new Set(
        rows.map((r) => r.customerId).filter(Boolean),
      ).size;

      return {
        stats: {
          totalCount: rows.length,
          totalBase,
          totalVAT,
          customerCount,
          totalGoodsBase,
          totalServiceBase,
          // VAT-21: ตัวเลขเตือนเดียวกับหน้า ภ.พ.30
          possibleDuplicates: rows.filter((r) => (r.possibleDuplicateOf?.length || 0) > 0).length,
          uncoveredReceiptCount: uncoveredInPeriod.length,
          uncoveredReceiptVAT: uncoveredInPeriod.reduce((s, r) => s + r.vatAmount, 0),
        },
        rows,
      };
    }),

  /**
   * VAT 30 — combined Input + Output VAT summary for ภ.พ.30 filing (S25B Phase 2).
   *
   * Combines:
   *   - Input VAT (ภาษีซื้อ)  — from `report.vat` logic (paid tax-invoice payments)
   *   - Output VAT (ภาษีขาย)  — from `report.vatSales` logic (issued tax invoices)
   *   - Net VAT
   *       positive → ต้องเสียเพิ่ม (Pay)
   *       negative → ภาษีคงเหลือยกไป (Carry-forward credit)
   *
   * Read-only aggregation per SYSTEM_REQUIREMENTS principle 3 (no caching).
   *
   * Returns: { input: {totalBase, totalVAT, count}, output: {...}, net: {...} }
   */
  vat30: permissionProcedure("viewReports") // CTRL-06: เมนูรายงานกันด้วยสิทธิ์นี้อยู่แล้ว — กันฝั่ง server ด้วย (เข้าด้วย URL ตรง)
    .input(
      z.object({
        from: z.string().min(10),
        to: z.string().min(10),
      }),
    )
    .query(async ({ ctx, input }) => {
      const sheets = await getSheetsService(ctx.org.orgId);
      const periodSettings = await getPeriodClose(ctx.org.orgId); // PUR-09b + CTRL-03
      const closedThrough = periodSettings.closedThrough;

      // แท็บที่เพิ่มทีหลัง (CreditNotes / PurchaseNotes) ต้องมีก่อน batchGet — ไม่งั้นทั้งรายงาน error
      await ensureTabsCached(sheets, ctx.org.orgId);
      const [payments, payees, batch] = await Promise.all([
        sheets.getPayments(),
        sheets.getPayees(),
        sheets.getAllBatch([
          SHEET_TABS.TAX_INVOICES,
          SHEET_TABS.TAX_INVOICE_LINES,
          SHEET_TABS.BILLINGS,
          SHEET_TABS.CREDIT_NOTES, // SALE-02
          SHEET_TABS.PURCHASE_NOTES, // PUR-11
        ]),
      ]);

      const payeeMap = new Map(
        payees.map((p) => [
          p.PayeeID,
          {
            name: p.PayeeName || p.PayeeID,
            taxId: p.TaxID || "",
          },
        ]),
      );

      // Project-scoped roles only see their assigned events (CO-07)
      const scope = scopedEventIds(ctx.org);

      // ===== INPUT VAT (purchases) =====
      // Mirrors `report.vat` logic — status=paid + DocumentType=tax_invoice + VAT>0
      const inputDateOf = (p: Record<string, string>): string => {
        if (p.ReceiptDate) return p.ReceiptDate;
        if (p.PaymentDate) return p.PaymentDate;
        if (p.PaidAt && p.PaidAt.length >= 10) return p.PaidAt.slice(0, 10);
        return "";
      };

      type InputRow = {
        paymentId: string;
        date: string;
        invoiceNumber: string;
        receiptNumber: string;
        payeeId: string;
        payeeName: string;
        taxId: string;
        baseAmount: number;
        vatAmount: number;
        /** PUR-11: แถวปรับจากใบลด/เพิ่มหนี้ของผู้ขาย (ยอดมีเครื่องหมาย) */
        kind?: "credit_note" | "debit_note";
        refDocNumber?: string;
      };
      const inputRows: InputRow[] = [];
      // PUR-03/04: ภาษีซื้อที่ไม่นำมาหัก (ต้องห้าม / ใบกำกับอย่างย่อ) — แสดงแยกให้ผู้ทำบัญชีเห็น ไม่รวมในยอด
      const nonDeductibleRows: { paymentId: string; date: string; payeeName: string; vatAmount: number; reason: string }[] = [];
      for (const p of payments) {
        if (scope !== null && !scope.includes((p.EventID || "").trim())) continue;
        if (!isSettled(p.Status)) continue; // paid | cleared — DOC-02
        const vat = num(p.VATAmount);
        if (vat <= 0) continue;
        const date = inputDateOf(p);
        if (!date) continue;
        // PUR-08: เดือนที่ใช้สิทธิ์ภาษีซื้อ (ใบของเดือนที่ปิดแล้ว → เดือนถัดไปที่ยังเปิด) — วันที่ที่แสดงยังเป็นวันที่ใบ
        const periodDate = inputVatPeriodDate(p, date);
        if (periodDate < input.from || periodDate > input.to) continue;
        if (!isInputVatClaimable(p)) {
          const reasonCode = resolveNonDeductibleVat(p.CategoryMain, p.NonDeductibleVat);
          if (p.DocumentType === "tax_invoice" || p.DocumentType === "tax_invoice_abbr") {
            nonDeductibleRows.push({
              paymentId: p.PaymentID,
              date,
              payeeName: payeeMap.get(p.PayeeID)?.name || p.PayeeID || "—",
              vatAmount: vat,
              reason: p.DocumentType === "tax_invoice_abbr" ? "ใบกำกับภาษีอย่างย่อ (ม.82/5(6))" : nonDeductibleLabel(reasonCode),
            });
          }
          continue;
        }
        const info = payeeMap.get(p.PayeeID);
        inputRows.push({
          paymentId: p.PaymentID,
          date,
          invoiceNumber: p.InvoiceNumber || "",
          receiptNumber: p.ReceiptNumber || "",
          payeeId: p.PayeeID,
          payeeName: info?.name || p.PayeeID || "—",
          taxId: vendorTaxIdFor(p.VendorTaxIdSnapshot, info?.taxId, date, closedThrough) /* PUR-09b: งวดปิด = ตามที่บันทึกตอนจ่าย · งวดเปิด = ทะเบียนปัจจุบัน */,
          baseAmount: taxableBaseFromVat(num(p.TTLAmount), vat), // PUR-02d
          vatAmount: vat,
        });
      }
      // PUR-11: ใบลด/เพิ่มหนี้ที่ได้รับจากผู้ขาย — ปรับภาษีซื้อในเดือนที่ได้รับ (ม.82/10)
      {
        const paymentsById = new Map(payments.map((p) => [p.PaymentID, p]));
        for (const r of purchaseNoteInputRows(batch[SHEET_TABS.PURCHASE_NOTES] || [], paymentsById)) {
          if (scope !== null && !scope.includes((r.payment.EventID || "").trim())) continue;
          if (r.date < input.from || r.date > input.to) continue;
          const info = payeeMap.get(r.payment.PayeeID);
          inputRows.push({
            paymentId: r.payment.PaymentID,
            date: r.date,
            invoiceNumber: r.note.VendorDocNumber || "",
            receiptNumber: "",
            payeeId: r.payment.PayeeID,
            payeeName: info?.name || r.note.VendorNameSnapshot || r.payment.PayeeID || "—",
            taxId: r.note.VendorTaxIdSnapshot || info?.taxId || "",
            baseAmount: r.base,
            vatAmount: r.vat,
            kind: r.kind,
            refDocNumber: r.note.RefInvoiceNumber || "",
          });
        }
      }
      inputRows.sort((a, b) =>
        a.date !== b.date ? (a.date < b.date ? -1 : 1) : 0,
      );

      // ===== OUTPUT VAT (sales) =====
      const tiHeaders = batch[SHEET_TABS.TAX_INVOICES] || [];
      // SCOPE-01: ปุ่ม "ผูก" เสนอเฉพาะใบกำกับในขอบเขตของผู้ดู (หัวหน้าโครงการไม่เห็นเลขของโครงการอื่น)
      const scopedTis = scope === null ? tiHeaders : tiHeaders.filter((t) => scope.includes((t.EventID || "").trim()));
      type OutputRow = {
        taxInvoiceId: string;
        /** SALE-01: receipt = ใบเสร็จออกตรงที่มี VAT (ใบเสร็จ/ใบกำกับ หรือยังไม่มีใบกำกับคู่) */
        kind?: "tax_invoice" | "receipt" | "credit_note" | "debit_note";
        receiptMode?: "combined" | "separate";
        /** SALE-02: ใบลด/เพิ่มหนี้ อ้างใบกำกับเลขที่ */
        refDocNumber?: string;
        docNumber: string;
        date: string;
        customerName: string;
        customerTaxId: string;
        baseAmount: number;
        vatAmount: number;
        /** SALE-01c: ใบกำกับที่ออกแยกไว้ ลูกค้า/VAT ตรงกัน — น่าจะนับซ้ำกับใบเสร็จนี้ */
        linkCandidates?: LinkCandidate[];
      };
      const outputRows: OutputRow[] = [];
      for (const h of tiHeaders) {
        if (scope !== null && !scope.includes((h.EventID || "").trim())) continue;
        if (h.Status !== "issued") continue;
        if (!h.DocDate) continue;
        if (h.DocDate < input.from || h.DocDate > input.to) continue;
        outputRows.push({
          taxInvoiceId: h.TaxInvoiceID,
          docNumber: h.DocNumber || "",
          date: h.DocDate,
          customerName: h.CustomerNameSnapshot || h.CustomerID || "—",
          customerTaxId: h.CustomerTaxIdSnapshot || "",
          baseAmount: num(h.Subtotal),
          vatAmount: num(h.VATAmount),
        });
      }
      // SALE-01: ใบเสร็จออกตรงที่มี VAT ที่ยังไม่มีใบกำกับคู่ที่ออกเลขแล้ว
      for (const r of receiptOutputVatRows(batch[SHEET_TABS.BILLINGS] || [], tiHeaders)) {
        if (scope !== null && !scope.includes(r.eventId)) continue;
        if (r.date < input.from || r.date > input.to) continue;
        outputRows.push({
          taxInvoiceId: r.billingId,
          kind: "receipt",
          receiptMode: r.mode,
          docNumber: r.docNumber,
          date: r.date,
          customerName: r.customerName,
          customerTaxId: r.customerTaxId,
          baseAmount: r.baseAmount,
          vatAmount: r.vatAmount,
          // โหมดรวม = ตัวใบเสร็จเป็นใบกำกับ → ไม่เสนอผูก (ถ้าซ้ำต้องยกเลิกใบใดใบหนึ่ง)
          linkCandidates: r.mode === "combined" ? [] : linkableTaxInvoices(r.customerId, r.vatAmount, scopedTis),
        });
      }
      // SALE-02: ใบลดหนี้ (ติดลบ) / ใบเพิ่มหนี้ ลดหรือเพิ่มภาษีขายในเดือนที่ออกใบ (ม.82/9-10)
      for (const n of noteOutputVatRows(batch[SHEET_TABS.CREDIT_NOTES] || [])) {
        if (scope !== null && !scope.includes(n.eventId)) continue;
        if (n.date < input.from || n.date > input.to) continue;
        outputRows.push({
          taxInvoiceId: n.noteId,
          kind: n.kind === "credit" ? "credit_note" : "debit_note",
          refDocNumber: n.sourceDocNumber,
          docNumber: n.docNumber,
          date: n.date,
          customerName: n.customerName,
          customerTaxId: n.customerTaxId,
          baseAmount: n.baseAmount,
          vatAmount: n.vatAmount,
        });
      }
      // SALE-01d: ใบเสร็จจากใบวางบิลที่มี VAT แต่ยังไม่มีใบกำกับ — ไม่รวมในยอด แสดงเป็นรายการยกเว้น
      const uncovered = uncoveredBillingReceipts(batch[SHEET_TABS.BILLINGS] || [], tiHeaders)
        .filter((r) => (scope === null || scope.includes(r.eventId)) && r.date >= input.from && r.date <= input.to)
        .map((r) => ({ ...r, linkCandidates: linkableTaxInvoices(r.customerId, r.vatAmount, scopedTis) }))
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      // TR-01: ใบกำกับที่รีเซ็ตค้าง (ร่างที่มีเลข) — ไม่รวมในยอด แสดงเป็นรายการยกเว้นให้ออกใบอีกครั้งก่อนยื่น
      const resetDrafts = scopedTis
        .filter((t) => isResetDraft(t))
        .map((t) => ({
          taxInvoiceId: t.TaxInvoiceID,
          docNumber: t.DocNumber || "",
          date: t.DocDate || "",
          customerName: t.CustomerNameSnapshot || t.CustomerID || "—",
          vatAmount: num(t.VATAmount),
        }))
        .filter((r) => r.date >= input.from && r.date <= input.to)
        .sort((a, b) => a.docNumber.localeCompare(b.docNumber));
      outputRows.sort((a, b) =>
        a.date !== b.date ? (a.date < b.date ? -1 : 1) : 0,
      );

      // ===== Aggregates =====
      const inputTotalBase = inputRows.reduce((s, r) => s + r.baseAmount, 0);
      const inputTotalVAT = inputRows.reduce((s, r) => s + r.vatAmount, 0);
      const outputTotalBase = outputRows.reduce((s, r) => s + r.baseAmount, 0);
      const outputTotalVAT = outputRows.reduce((s, r) => s + r.vatAmount, 0);
      const closeMonth = scope === null ? singleClosedMonth(input.from, input.to, periodSettings) : ""; // CTRL-03
      const netVAT = outputTotalVAT - inputTotalVAT;

      return {
        input: {
          rows: inputRows,
          totalCount: inputRows.length,
          totalBase: inputTotalBase,
          totalVAT: inputTotalVAT,
          /** PUR-03/04: ภาษีซื้อที่ไม่นำมาหัก (ไม่รวมในยอดด้านบน) */
          nonDeductible: {
            rows: nonDeductibleRows,
            totalVAT: nonDeductibleRows.reduce((s, r) => s + r.vatAmount, 0),
          },
        },
        output: {
          rows: outputRows,
          totalCount: outputRows.length,
          totalBase: outputTotalBase,
          totalVAT: outputTotalVAT,
          /** SALE-01c: จำนวนแถวที่น่าจะนับซ้ำกับใบกำกับที่ออกแยก */
          possibleDuplicates: outputRows.filter((r) => (r.linkCandidates?.length || 0) > 0).length,
        },
        /** SALE-01d: ใบเสร็จจากใบวางบิลที่มี VAT แต่ยังไม่มีใบกำกับ (ไม่รวมในยอดด้านบน) */
        uncoveredReceipts: {
          rows: uncovered,
          totalVAT: uncovered.reduce((s, r) => s + r.vatAmount, 0),
        },
        /** TR-01: ใบกำกับที่รีเซ็ตค้างอยู่ (ไม่รวมในยอดภาษีขายจนกว่าจะออกใบอีกครั้ง) */
        resetDrafts: {
          rows: resetDrafts,
          totalVAT: resetDrafts.reduce((s, r) => s + r.vatAmount, 0),
        },
        /** CTRL-03: เดือนที่ปิดแล้ว — ยอดไม่ตรงกับตอนปิดงวด = มีการแก้ข้อมูลหลังปิด (เช่นแก้ในชีตตรง) */
        closeCheck: closeMonth
          ? {
              month: closeMonth,
              label: thaiPeriodLabel(closeMonth),
              diffs: periodTotalsDiffs(periodSettings.snapshots![closeMonth], {
                outputVat: outputTotalVAT,
                inputVat: inputTotalVAT,
              }),
            }
          : null,
        net: {
          // Positive = ต้องเสียเพิ่มภาษีขาย, Negative = ภาษีคงเหลือยกไป
          netVAT,
          inputTotalVAT,
          outputTotalVAT,
          direction: (netVAT > 0
            ? "pay"
            : netVAT < 0
              ? "carry_forward"
              : "balanced") as "pay" | "carry_forward" | "balanced",
        },
      };
    }),
});

export type ReportRouter = typeof reportRouter;
