// ===========================================
// /documents/quotation/[id] — Printable view
// ใช้ window.print() ของ browser (save as PDF เอง)
// ===========================================

import { printedPreparerName } from "@/server/lib/preparer-name";
import { printedVersion } from "@/lib/pdf-version";
import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { getOrgContext } from "@/lib/auth/middleware";
import { getSheetsService, ensureTabsCached } from "@/server/lib/sheets-context";
import { SHEET_TABS } from "@/server/services/google-sheets.service";
import { prisma } from "@/lib/prisma";
import { isDocInScope } from "@/server/lib/doc-scope";
import { QuotationDocument } from "./document";

export const metadata = {
  title: "ใบเสนอราคา | Aim Expense",
};

export default async function QuotationDocumentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  const orgCtx = await getOrgContext(session.userId, session.activeOrgId); // multi-org: ต้องส่ง activeOrgId ไม่งั้นได้ org เก่าสุด
  if (!orgCtx) redirect("/");

  const { id } = await params;
  const sheets = await getSheetsService(orgCtx.orgId);
  await ensureTabsCached(sheets, orgCtx.orgId);

  // batchGet (header + lines in 1 HTTP call) parallel with prisma org lookup
  const [batch, org] = await Promise.all([
    sheets.getAllBatch([SHEET_TABS.QUOTATIONS, SHEET_TABS.QUOTATION_LINES, SHEET_TABS.COMPANY_BANKS]),
    prisma.organization.findUnique({
      where: { id: orgCtx.orgId },
      select: {
        name: true,
        taxId: true,
        address: true,
        phone: true,
        branchType: true,
        branchNumber: true,
        logoUrl: true,
        signatureUrl: true,
        signatoryName: true,
      },
    }),
  ]);

  const header = (batch[SHEET_TABS.QUOTATIONS] || []).find(
    (r) => r.QuotationID === id
  );
  if (!header) {
    return (
      <div style={{ padding: "2rem", fontFamily: "system-ui, sans-serif" }}>
        <h1>ไม่พบใบเสนอราคา</h1>
        <a href="/quotations">← กลับ</a>
      </div>
    );
  }

  // CO-07b: project_manager เห็นเฉพาะเอกสารในขอบเขต หรือที่ตัวเองสร้าง — นอกนั้น = ไม่พบ (กฎเดียวกับ tRPC getById)
  if (!isDocInScope(orgCtx, session.userId, header.EventID, header.PreparedByUserId)) notFound();
  const preparer = await printedPreparerName(header); // NAME-03

  const lines = (batch[SHEET_TABS.QUOTATION_LINES] || [])
    .filter((r) => r.QuotationID === id)
    .sort(
      (a, b) =>
        (parseInt(a.LineNumber, 10) || 0) - (parseInt(b.LineNumber, 10) || 0)
    );

  if (!org) redirect("/");

  return (
    <QuotationDocument
      quotationId={id}
      driveSave={{
        kind: "quotation",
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
        branchInfo:
          header.IssuerBranchSnapshot ||
          (org.branchType === "Branch" && org.branchNumber
            ? `สาขา ${org.branchNumber}`
            : "สำนักงานใหญ่"),
        logoUrl: org.logoUrl,
        signatureUrl: org.signatureUrl,
        signatoryName: org.signatoryName,
      }}
      header={{
        docNumber: header.DocNumber,
        docDate: header.DocDate,
        validUntil: header.ValidUntil,
        status: header.Status || "draft",
        customerName: header.CustomerNameSnapshot,
        customerTaxId: header.CustomerTaxIdSnapshot,
        customerAddress: header.CustomerAddressSnapshot,
        projectName: header.ProjectName || "",
        subtotal: parseFloat(header.Subtotal) || 0,
        discountAmount: parseFloat(header.DiscountAmount) || 0,
        vatAmount: parseFloat(header.VATAmount) || 0,
        vatIncluded:
          header.VATIncluded === "TRUE" || header.VATIncluded === "true",
        isVat: header.IsVAT !== "FALSE", // legacy rows (ว่าง) = มี VAT
        grandTotal: parseFloat(header.GrandTotal) || 0,
        notes: header.Notes || "",
        terms: header.Terms || "",
        preparedBy: preparer, // NAME-03: ชื่อบนเอกสารล่าสุดของคนออก
      }}
      banks={(batch[SHEET_TABS.COMPANY_BANKS] || [])
        .filter(
          (b) =>
            b.AccountNumber &&
            b.UseForQuotation !== "FALSE" &&
            b.UseForQuotation !== "false"
        )
        .sort((a, b) => (b.IsDefault === "TRUE" ? 1 : 0) - (a.IsDefault === "TRUE" ? 1 : 0))
        .map((b) => ({
          bankName: b.BankName || "",
          accountNumber: b.AccountNumber || "",
          accountName: b.AccountName || "",
          branch: b.Branch || "",
        }))}
      lines={lines.map((l) => ({
        lineNumber: parseInt(l.LineNumber, 10) || 0,
        description: l.Description || "",
        quantity: parseFloat(l.Quantity) || 0,
        unitPrice: parseFloat(l.UnitPrice) || 0,
        discountPercent: parseFloat(l.DiscountPercent) || 0,
        lineTotal: parseFloat(l.LineTotal) || 0,
      }))}
    />
  );
}
