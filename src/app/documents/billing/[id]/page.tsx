// ===========================================
// /documents/billing/[id] — Printable view
// ใช้ window.print() ของ browser
// ===========================================

import { readDocColor } from "@/lib/doc-color";
import { printedPreparerName } from "@/server/lib/preparer-name";
import { printedVersion } from "@/lib/pdf-version";
import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { getOrgContext } from "@/lib/auth/middleware";
import { getSheetsService, ensureTabsCached } from "@/server/lib/sheets-context";
import { SHEET_TABS } from "@/server/services/google-sheets.service";
import { prisma } from "@/lib/prisma";
import { customerBranchText, issuerBranchText, orgBranchFallback } from "@/lib/branch-label";
import { isDocInScope } from "@/server/lib/doc-scope";
import { BillingDocument } from "./document";

export const metadata = {
  title: "ใบวางบิล | Aim Expense",
};

export default async function BillingDocumentPage({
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
    sheets.getAllBatch([SHEET_TABS.BILLINGS, SHEET_TABS.BILLING_LINES, SHEET_TABS.COMPANY_BANKS]),
    prisma.organization.findUnique({
      where: { id: orgCtx.orgId },
      select: {
        settings: true, // DOC-COLOR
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
      },
    }),
  ]);

  const header = (batch[SHEET_TABS.BILLINGS] || []).find(
    (r) => r.BillingID === id
  );
  if (!header) {
    return (
      <div style={{ padding: "2rem", fontFamily: "system-ui, sans-serif" }}>
        <h1>ไม่พบใบวางบิล</h1>
        <a href="/billings">← กลับ</a>
      </div>
    );
  }

  // CO-07b: project_manager เห็นเฉพาะเอกสารในขอบเขต หรือที่ตัวเองสร้าง — นอกนั้น = ไม่พบ (กฎเดียวกับ tRPC getById)
  if (!isDocInScope(orgCtx, session.userId, header.EventID, header.PreparedByUserId)) notFound();
  const preparer = await printedPreparerName(header); // NAME-03

  const lines = (batch[SHEET_TABS.BILLING_LINES] || [])
    .filter((r) => r.BillingID === id)
    .sort(
      (a, b) =>
        (parseInt(a.LineNumber, 10) || 0) - (parseInt(b.LineNumber, 10) || 0)
    );

  if (!org) redirect("/");

  return (
    <BillingDocument
      billingId={id}
      driveSave={{
        kind: "billing",
        id,
        version: printedVersion(header.UpdatedAt || "", preparer, header.PreparedBy || ""), // NAME-03
        savedFor: header.PdfFor || "",
        savedUrl: header.PdfUrl || "",
        savedContentFor: header.PdfContentFor || "", // CTRL-12
        // ใบเสร็จออกตรง (DocKind=receipt) เปิดผ่าน /documents/receipt เท่านั้น
        enabled: (header.Status || "draft") !== "draft" && header.DocKind !== "receipt",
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
      }}
      header={{
        docNumber: header.DocNumber,
        docDate: header.DocDate,
        dueDate: header.DueDate,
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
        isVat: header.IsVAT !== "FALSE", // legacy rows (ว่าง) = มี VAT
        whtPercent: parseFloat(header.WHTPercent) || 0,
        whtAmount: parseFloat(header.WHTAmount) || 0,
        grandTotal: parseFloat(header.GrandTotal) || 0,
        amountReceivable: parseFloat(header.AmountReceivable) || 0,
        paidAmount: parseFloat(header.PaidAmount) || 0,
        notes: header.Notes || "",
        terms: header.Terms || "",
        preparedBy: preparer, // NAME-03: ชื่อบนเอกสารล่าสุดของคนออก
      }}
      banks={(batch[SHEET_TABS.COMPANY_BANKS] || [])
        .filter(
          (b) =>
            b.AccountNumber &&
            b.UseForBilling !== "FALSE" &&
            b.UseForBilling !== "false"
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
        unit: l.Unit || "", // UNIT-01
        unitPrice: parseFloat(l.UnitPrice) || 0,
        discountPercent: parseFloat(l.DiscountPercent) || 0,
        lineTotal: parseFloat(l.LineTotal) || 0,
      }))}
    />
  );
}
