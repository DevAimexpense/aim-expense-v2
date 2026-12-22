// ===========================================
// /tax-invoices/new — Server entry (plan-gated)
//
// Supports `?fromBilling=BIL-xxx` and `?fromQuotation=QT-xxx`: the form is
// prefilled from the source (taxInvoice.prefill) and "บันทึกเอกสาร" creates +
// issues the TI at once (no drafts — Pim 2026-12-22).
// ===========================================

import { NewTaxInvoiceClient } from "./new-tax-invoice-client";
import { requireFeature, requireCompanyOrg } from "@/lib/auth/require-plan";

export const metadata = {
  title: "สร้างใบกำกับภาษี | Aim Expense",
};


interface PageProps {
  searchParams: { fromBilling?: string; fromQuotation?: string };
}

export default async function NewTaxInvoicePage({ searchParams }: PageProps) {
  await requireCompanyOrg();
  await requireFeature("revenueModule");

  // Prefill is done client-side (tRPC query). The server entry just gates auth/plan.
  const fromBilling = searchParams?.fromBilling || null;
  const fromQuotation = searchParams?.fromQuotation || null;

  return (
    <NewTaxInvoiceClient
      mode="create"
      fromBilling={fromBilling}
      fromQuotation={fromQuotation}
    />
  );
}
