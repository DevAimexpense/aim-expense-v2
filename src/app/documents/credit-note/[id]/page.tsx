// ===========================================
// /documents/credit-note/[id] — ใบลดหนี้ / ใบเพิ่มหนี้ พิมพ์ได้ (SALE-02 · ม.86/9-10)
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
import { noteReasonLabel } from "@/lib/credit-note";
import { CreditNoteDocument } from "./document";

export const metadata = {
  title: "ใบลดหนี้ / ใบเพิ่มหนี้ | Aim Expense",
};

const num = (v: string | undefined) => {
  const n = parseFloat(v || "");
  return Number.isFinite(n) ? n : 0;
};

export default async function CreditNoteDocumentPage({ params }: { params: { id: string } }) {
  const session = await getSession();
  if (!session) redirect("/login");
  await requireCompanyOrg();
  const orgCtx = await getOrgContext(session.userId, session.activeOrgId);
  if (!orgCtx) redirect("/");

  const sheets = await getSheetsService(orgCtx.orgId);
  await ensureTabsCached(sheets, orgCtx.orgId);
  const [note, org] = await Promise.all([
    sheets.getById(SHEET_TABS.CREDIT_NOTES, "NoteID", params.id),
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
  if (!note) {
    return (
      <div style={{ padding: "2rem", fontFamily: "system-ui, sans-serif" }}>
        <h1>ไม่พบเอกสาร</h1>
        <a href="/credit-notes">← กลับ</a>
      </div>
    );
  }
  if (!isDocInScope(orgCtx, session.userId, note.EventID, note.PreparedByUserId)) notFound();
  const preparer = await printedPreparerName(note); // NAME-03
  if (!org) redirect("/");

  const kind = note.Kind === "debit" ? "debit" : "credit";
  return (
    <CreditNoteDocument
      driveSave={{
        kind: "credit-note",
        id: params.id,
        version: printedVersion(note.UpdatedAt || "", preparer, note.PreparedBy || ""), // NAME-03
        savedFor: note.PdfFor || "",
        savedUrl: note.PdfUrl || "",
        savedContentFor: note.PdfContentFor || "",
        enabled: true,
      }}
      org={{
        name: org.name,
        taxId: org.taxId,
        address: note.IssuerAddressSnapshot || org.address || "",
        phone: org.phone || "",
        // BRANCH-NAME: "(สำนักงานใหญ่)" / "(สาขาที่ 00001 คลองเตย)" ต่อท้ายชื่อ · บุคคลธรรมดาไม่มีสาขา
        branchInfo:
          org.entityType === "personal"
            ? ""
            : issuerBranchText(note.IssuerBranchSnapshot) || orgBranchFallback(org),
        logoUrl: org.logoUrl,
        signatureUrl: org.signatureUrl,
        signatoryName: org.signatoryName,
        docColor: readDocColor(org.settings), // DOC-COLOR
      }}
      note={{
        kind,
        docNumber: note.DocNumber || "",
        docDate: note.DocDate || "",
        status: note.Status === "void" ? "void" : "issued",
        sourceDocNumber: note.SourceDocNumber || "",
        sourceDocDate: note.SourceDocDate || "",
        originalSubtotal: num(note.OriginalSubtotal),
        priorAdjustment: num(note.PriorAdjustment),
        correctSubtotal: num(note.CorrectSubtotal),
        diffAmount: num(note.DiffAmount),
        vatAmount: num(note.VATAmount),
        grandTotal: num(note.GrandTotal),
        reasonLabel: noteReasonLabel(kind, note.ReasonCode || ""),
        reason: note.Reason || "",
        description: note.Description || "",
        customerName: note.CustomerNameSnapshot || "",
        customerTaxId: note.CustomerTaxIdSnapshot || "",
        customerBranch: customerBranchText(note.CustomerTaxIdSnapshot, note.CustomerBranchSnapshot, note.CustomerBranchNameSnapshot), // BRANCH-NAME: ข้อความพร้อมพิมพ์
        customerAddress: note.CustomerAddressSnapshot || "",
        preparedBy: preparer, // NAME-03: ชื่อบนเอกสารล่าสุดของคนออก
      }}
    />
  );
}
