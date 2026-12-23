// ===========================================
// /documents/tax-invoice/[id] — Printable RD-compliant tax invoice
// (window.print() + html2canvas-based PDF download)
// ===========================================

import { readDocColor } from "@/lib/doc-color";
import { printedPreparerName } from "@/server/lib/preparer-name";
import { printedVersion } from "@/lib/pdf-version";
import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { getOrgContext } from "@/lib/auth/middleware";
import { requireCompanyOrg } from "@/lib/auth/require-plan";
import { getSheetsService, ensureTabsCached } from "@/server/lib/sheets-context";
import { SHEET_TABS } from "@/server/services/google-sheets.service";
import { prisma } from "@/lib/prisma";
import { customerBranchText, issuerBranchText, orgBranchFallback } from "@/lib/branch-label";
import { isDocInScope } from "@/server/lib/doc-scope";
import { readReceiptMode } from "@/lib/org-settings";
import { TaxInvoiceDocument } from "./document";

export const metadata = {
  title: "ใบกำกับภาษี | Aim Expense",
};

export default async function TaxInvoiceDocumentPage({
  params,
}: {
  params: { id: string };
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  await requireCompanyOrg();

  const orgCtx = await getOrgContext(session.userId, session.activeOrgId);
  if (!orgCtx) redirect("/");

  const id = params.id;
  const sheets = await getSheetsService(orgCtx.orgId);
  await ensureTabsCached(sheets, orgCtx.orgId);

  const [batch, org] = await Promise.all([
    sheets.getAllBatch([SHEET_TABS.TAX_INVOICES, SHEET_TABS.TAX_INVOICE_LINES]),
    prisma.organization.findUnique({
      where: { id: orgCtx.orgId },
      select: {
        name: true,
        taxId: true,
        address: true,
        phone: true,
        entityType: true,
        branchType: true,
        branchNumber: true,
        logoUrl: true,
        signatureUrl: true,
        signatoryName: true,
        settings: true,
      },
    }),
  ]);

  const header = (batch[SHEET_TABS.TAX_INVOICES] || []).find(
    (r) => r.TaxInvoiceID === id,
  );
  if (!header) {
    return (
      <div style={{ padding: "2rem", fontFamily: "system-ui, sans-serif" }}>
        <h1>ไม่พบใบกำกับภาษี</h1>
        <a href="/tax-invoices">← กลับ</a>
      </div>
    );
  }

  // CO-07b: project_manager เห็นเฉพาะเอกสารในขอบเขต หรือที่ตัวเองสร้าง — นอกนั้น = ไม่พบ (กฎเดียวกับ tRPC getById)
  if (!isDocInScope(orgCtx, session.userId, header.EventID, header.PreparedByUserId)) notFound();
  const preparer = await printedPreparerName(header); // NAME-03

  const lines = (batch[SHEET_TABS.TAX_INVOICE_LINES] || [])
    .filter((r) => r.TaxInvoiceID === id)
    .sort(
      (a, b) =>
        (parseInt(a.LineNumber, 10) || 0) -
        (parseInt(b.LineNumber, 10) || 0),
    );

  if (!org) redirect("/");

  return (
    <TaxInvoiceDocument
      taxInvoiceId={id}
      driveSave={{
        kind: "tax-invoice",
        id,
        version: printedVersion(header.UpdatedAt || "", preparer, header.PreparedBy || ""), // NAME-03
        savedFor: header.PdfFor || "",
        savedUrl: header.PdfUrl || "",
        savedContentFor: header.PdfContentFor || "", // CTRL-12
        enabled: (header.Status || "draft") !== "draft",
      }}
      org={{
        name: org.name,
        taxId: org.taxId,
        address: header.IssuerAddressSnapshot || org.address || "",
        phone: org.phone || "",
        // BRANCH-NAME: "(สำนักงานใหญ่)" / "(สาขาที่ 00001 คลองเตย)" ต่อท้ายชื่อ · บุคคลธรรมดาไม่มีสาขา
        branchInfo:
          org.entityType === "personal"
            ? ""
            : issuerBranchText(header.IssuerBranchSnapshot) || orgBranchFallback(org),
        logoUrl: org.logoUrl,
        signatureUrl: org.signatureUrl,
        signatoryName: org.signatoryName,
        docColor: readDocColor(org.settings), // DOC-COLOR
        combinedReceipt: readReceiptMode(org.settings) === "combined",
      }}
      header={{
        docNumber: header.DocNumber || "",
        docDate: header.DocDate,
        status: header.Status || "draft",
        customerName: header.CustomerNameSnapshot,
        customerTaxId: header.CustomerTaxIdSnapshot,
        customerBranch: customerBranchText(header.CustomerTaxIdSnapshot, header.CustomerBranchSnapshot, header.CustomerBranchNameSnapshot), // BRANCH-NAME: ข้อความพร้อมพิมพ์
        customerAddress: header.CustomerAddressSnapshot,
        projectName: header.ProjectName || "",
        subtotal: parseFloat(header.Subtotal) || 0,
        discountAmount: parseFloat(header.DiscountAmount) || 0,
        vatAmount: parseFloat(header.VATAmount) || 0,
        vatIncluded:
          header.VATIncluded === "TRUE" || header.VATIncluded === "true",
        grandTotal: parseFloat(header.GrandTotal) || 0,
        whtPercent: parseFloat(header.WHTPercent) || 0,
        whtAmount: parseFloat(header.WHTAmount) || 0,
        notes: header.Notes || "",
        preparedBy: preparer, // NAME-03: ชื่อบนเอกสารล่าสุดของคนออก
        issuedAt: header.IssuedAt || "",
        voidedAt: header.VoidedAt || "",
        voidReason: header.VoidReason || "",
        // PAY-BOX: บันทึกรับเงินแล้วเท่านั้น
        ...(parseFloat(header.PaidAmount) > 0
          ? {
              paymentMethod: header.PaymentMethod || "",
              paidDate: header.PaidDate || "",
              paidAmount: parseFloat(header.PaidAmount) || 0,
            }
          : {}),
      }}
      lines={lines.map((l) => ({
        lineNumber: parseInt(l.LineNumber, 10) || 0,
        description: l.Description || "",
        expenseNature: (l.ExpenseNature as "goods" | "service") || "service",
        quantity: parseFloat(l.Quantity) || 0,
        unit: l.Unit || "", // UNIT-01
        unitPrice: parseFloat(l.UnitPrice) || 0,
        discountPercent: parseFloat(l.DiscountPercent) || 0,
        lineTotal: parseFloat(l.LineTotal) || 0,
      }))}
    />
  );
}
