"use client";

import { useEffect, useState } from "react";
import { DriveSaveStatus, type DriveSaveProps } from "@/components/documents/drive-save-status";
import { formatDate as formatThaiDate } from "@/lib/utils/date";
import { FitLine } from "@/components/shared/fit-line";

interface DocData {
  org: {
    name: string;
    taxId: string;
    address: string;
    phone: string;
    branchInfo: string;
    logoUrl?: string | null;
    signatureUrl?: string | null;
    signatoryName?: string | null;
    /** ตั้งค่าองค์กร "รวมเป็นใบเดียว" → หัวเอกสาร ใบเสร็จรับเงิน / ใบกำกับภาษี */
    combinedReceipt?: boolean;
  };
  header: {
    docNumber: string;
    docDate: string;
    status: string;
    customerName: string;
    customerTaxId: string;
    customerBranch: string;
    customerAddress: string;
    projectName: string;
    subtotal: number;
    discountAmount: number;
    vatAmount: number;
    vatIncluded: boolean;
    grandTotal: number;
    /** TI-WHT: ลูกค้าหัก ณ ที่จ่ายเรา */
    whtPercent?: number;
    whtAmount?: number;
    notes: string;
    preparedBy: string;
    issuedAt: string;
    voidedAt: string;
    voidReason: string;
  };
  lines: {
    lineNumber: number;
    description: string;
    expenseNature: "goods" | "service";
    quantity: number;
    unitPrice: number;
    discountPercent: number;
    lineTotal: number;
  }[];
}

interface Props extends DocData {
  taxInvoiceId: string;
  /** บันทึก PDF ลง Drive อัตโนมัติ (ไม่ส่ง = ไม่บันทึก) */
  driveSave?: DriveSaveProps;
}

const formatMoney = (n: number) =>
  n.toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

function formatTaxId(taxId: string): string {
  if (!taxId) return "—";
  return taxId.replace(/(\d)(\d{4})(\d{5})(\d{2})(\d)/, "$1-$2-$3-$4-$5");
}

async function generateAndDownloadPdf(
  filename: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    if ("fonts" in document) {
      await (
        document as Document & { fonts: { ready: Promise<unknown> } }
      ).fonts.ready;
    }
    await new Promise<void>((r) =>
      requestAnimationFrame(() => requestAnimationFrame(() => r())),
    );
    await new Promise<void>((r) => setTimeout(r, 200));

    const [{ default: html2canvas }, { default: jsPDF }] = await Promise.all([
      import("html2canvas"),
      import("jspdf"),
    ]);

    const pdf = new jsPDF({
      orientation: "portrait",
      unit: "mm",
      format: "a4",
    });
    const pageWidth = 210;
    const pageHeight = 297;

    const pages = Array.from(document.querySelectorAll(".doc-page"));
    if (pages.length === 0) throw new Error("ไม่พบเอกสารใน DOM");

    for (let i = 0; i < pages.length; i++) {
      const el = pages[i] as HTMLElement;
      const canvas = await html2canvas(el, {
        scale: 2,
        useCORS: true,
        backgroundColor: "#ffffff",
        logging: false,
      });
      const imgData = canvas.toDataURL("image/jpeg", 0.92);
      const imgHeight = (canvas.height * pageWidth) / canvas.width;
      if (i > 0) pdf.addPage();
      const finalHeight = Math.min(imgHeight, pageHeight);
      pdf.addImage(imgData, "JPEG", 0, 0, pageWidth, finalHeight);
    }

    pdf.save(filename);
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : "ดาวน์โหลดไม่สำเร็จ",
    };
  }
}

export function TaxInvoiceDocument({
  taxInvoiceId,
  org,
  header,
  lines,
  driveSave,
}: Props) {
  const [downloadState, setDownloadState] = useState<
    "idle" | "downloading" | "done" | "error"
  >("idle");
  const [errorMsg, setErrorMsg] = useState("");

  const filename = `${header.docNumber || "tax-invoice"}.pdf`;

  const handleDownload = async () => {
    setDownloadState("downloading");
    setErrorMsg("");
    const result = await generateAndDownloadPdf(filename);
    if (result.ok) {
      setDownloadState("done");
      setTimeout(() => setDownloadState("idle"), 2000);
    } else {
      setErrorMsg(result.error || "ดาวน์โหลดไม่สำเร็จ");
      setDownloadState("error");
    }
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    const search = new URLSearchParams(window.location.search);
    if (search.get("download") !== "1") return;

    let closed = false;
    const run = async () => {
      setDownloadState("downloading");
      const result = await generateAndDownloadPdf(filename);
      if (result.ok) {
        setTimeout(() => {
          if (!closed) {
            window.close();
          }
        }, 500);
      } else {
        setErrorMsg(result.error || "ดาวน์โหลดไม่สำเร็จ");
        setDownloadState("error");
      }
    };
    run();
    return () => {
      closed = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      <div
        className="no-print"
        style={{
          position: "fixed",
          top: "1rem",
          right: "1rem",
          display: "flex",
          gap: "0.5rem",
          zIndex: 10,
        }}
      >
        {driveSave && <DriveSaveStatus {...driveSave} />}
        <button
          onClick={() => window.close()}
          className="app-btn app-btn-secondary"
        >
          ✕ ปิด
        </button>
        <button
          onClick={() => window.print()}
          className="app-btn app-btn-secondary"
        >
          🖨️ พิมพ์
        </button>
        <button
          onClick={handleDownload}
          disabled={downloadState === "downloading"}
          className="app-btn app-btn-primary"
        >
          {downloadState === "downloading" && (
            <>
              <span className="app-spinner" /> กำลังสร้าง PDF...
            </>
          )}
          {downloadState === "done" && "✅ ดาวน์โหลดแล้ว"}
          {downloadState === "idle" && "💾 ดาวน์โหลด PDF"}
          {downloadState === "error" && "💾 ลองอีกครั้ง"}
        </button>
      </div>
      {errorMsg && (
        <div
          className="no-print"
          style={{
            position: "fixed",
            top: "4rem",
            right: "1rem",
            background: "#fef2f2",
            border: "1px solid #fecaca",
            color: "#991b1b",
            padding: "0.5rem 0.875rem",
            borderRadius: "0.375rem",
            fontSize: "0.8125rem",
            zIndex: 10,
            maxWidth: "300px",
          }}
        >
          ⚠️ {errorMsg}
        </div>
      )}

      <input type="hidden" data-tax-invoice-id={taxInvoiceId} />

      <DocPage copyType="original" org={org} header={header} lines={lines} />
      <DocPage copyType="copy" org={org} header={header} lines={lines} />

      <style jsx global>{`
        .doc-page {
          max-width: 210mm;
          margin: 1rem auto;
          background: white;
          padding: 2rem;
          box-shadow: 0 4px 24px rgba(0, 0, 0, 0.08);
          font-family: "IBM Plex Sans Thai", "Sarabun", sans-serif;
          color: #0f172a;
          font-size: 0.875rem;
          position: relative;
        }
        .void-watermark {
          position: absolute;
          top: 50%;
          left: 50%;
          transform: translate(-50%, -50%) rotate(-30deg);
          font-size: 7rem;
          font-weight: 800;
          color: rgba(220, 38, 38, 0.18);
          letter-spacing: 0.1em;
          pointer-events: none;
          z-index: 1;
          white-space: nowrap;
        }
        .copy-stamp {
          /* จัดกึ่งกลางด้วย flex + ความสูงคงที่ — ฟอนต์ไทยมี ascent สูง ทำให้ inline-block
             + padding เท่ากันแล้วตัวหนังสือดูจมลงล่างตอนพิมพ์ */
          display: inline-flex;
          align-items: center;
          justify-content: center;
          height: 2rem;
          /* ฟอนต์ไทยเผื่อที่สระ/วรรณยุกต์ด้านบนไว้ใน ascent → ตัวอักษรดูจมลงล่าง: ดันขึ้นด้วย padding-bottom
             letter-spacing ทิ้งช่องว่างท้ายตัวสุดท้าย → ชดเชยด้วย text-indent ให้กึ่งกลางจริง */
          padding: 0 1rem 0.12em;
          text-indent: 0.15em;
          line-height: 1;
          font-size: 0.875rem;
          font-weight: 700;
          letter-spacing: 0.15em;
          border: 2px solid currentColor;
          border-radius: 0.25rem;
        }
        .copy-original {
          color: #b91c1c;
          background: #fef2f2;
        }
        .copy-copy {
          color: #b45309;
          background: #fef3c7;
        }
        .doc-header {
          display: grid;
          grid-template-columns: minmax(0, 1fr) auto;
          gap: 1.25rem;
          align-items: start;
          margin-bottom: 1.5rem;
          padding-bottom: 1rem;
          border-bottom: 2px solid #b91c1c;
        }
        .company-logo {
          max-height: 56px;
          max-width: 200px;
          object-fit: contain;
          margin-bottom: 0.5rem;
        }
        .company-name {
          font-size: 1.125rem;
          font-weight: 700;
          margin-bottom: 0.25rem;
        }
        .company-line {
          font-size: 0.8125rem;
          color: #475569;
          line-height: 1.4;
        }
        .doc-meta {
          text-align: right;
        }
        .doc-title {
          font-size: 1.625rem;
          font-weight: 800;
          color: #b91c1c;
        }
        .doc-title-sub {
          font-size: 0.75rem;
          color: #64748b;
          letter-spacing: 0.1em;
        }
        .info-grid {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 2rem;
          margin-bottom: 1.5rem;
        }
        .info-block {
          font-size: 0.875rem;
        }
        .info-label {
          font-size: 0.75rem;
          color: #64748b;
          margin-bottom: 0.25rem;
        }
        .info-name {
          font-weight: 600;
          margin-bottom: 0.25rem;
        }
        .info-line {
          font-size: 0.8125rem;
          color: #475569;
          line-height: 1.4;
        }
        .info-block.right {
          text-align: right;
        }
        .info-row {
          display: flex;
          justify-content: space-between;
          gap: 1rem;
          margin-bottom: 0.25rem;
        }
        .info-row span {
          color: #64748b;
        }
        .doc-table {
          width: 100%;
          border-collapse: collapse;
          margin-bottom: 1.5rem;
          position: relative;
          z-index: 2;
        }
        .doc-table th {
          background: #b91c1c;
          color: white;
          padding: 0.5rem 0.625rem;
          border: 1px solid #991b1b;
          font-size: 0.875rem;
          font-weight: 600;
          text-align: center;
        }
        .doc-table td {
          padding: 0.4rem 0.625rem;
          border: 1px solid #cbd5e1;
          font-size: 0.875rem;
          vertical-align: top;
          background: white;
        }
        .doc-table th.text-right,
        .doc-table td.text-right {
          text-align: right;
        }
        .doc-table .text-center {
          text-align: center;
        }
        .doc-table .num {
          font-variant-numeric: tabular-nums;
        }
        .empty-row td {
          height: 1.5rem;
          background: #fafafa;
        }
        .totals-row {
          display: grid;
          grid-template-columns: 1fr auto;
          gap: 2rem;
          margin-bottom: 2rem;
          position: relative;
          z-index: 2;
        }
        .terms-block {
          font-size: 0.8125rem;
        }
        .terms-title {
          font-weight: 600;
          color: #b91c1c;
          margin-bottom: 0.25rem;
        }
        .terms-text {
          white-space: pre-wrap;
          color: #475569;
          line-height: 1.5;
        }
        .totals-block {
          min-width: 280px;
          font-size: 0.875rem;
        }
        .totals-row-line {
          display: flex;
          justify-content: space-between;
          gap: 1rem;
          padding: 0.25rem 0;
        }
        .totals-row-line.wht {
          color: #dc2626;
          margin-top: 0.5rem;
        }
        .totals-row-line.receive {
          font-weight: 700;
          color: #15803d;
          border-top: 1px solid #cbd5e1;
          padding-top: 0.5rem;
          margin-top: 0.25rem;
        }
        .totals-row-line.grand {
          border-top: 2px solid #b91c1c;
          margin-top: 0.5rem;
          padding-top: 0.5rem;
          font-weight: 700;
          font-size: 1rem;
          color: #b91c1c;
        }
        .signatures {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 4rem;
          margin-top: 3rem;
          position: relative;
          z-index: 2;
        }
        .sig-col {
          text-align: center;
        }
        .sig-img {
          display: block;
          margin: 0 auto -0.5rem;
          height: 48px;
          object-fit: contain;
        }
        .sig-line {
          margin-bottom: 0.375rem;
        }
        .sig-label {
          font-size: 0.875rem;
          color: #475569;
        }
        .sig-name {
          font-size: 0.75rem;
          color: #64748b;
          margin-top: 0.25rem;
        }
        .sig-date {
          font-size: 0.8125rem;
          color: #475569;
          margin-top: 0.5rem;
        }
        .mono {
          font-family: ui-monospace, monospace;
        }
        .void-banner {
          background: #fef2f2;
          border: 1px solid #fca5a5;
          color: #991b1b;
          padding: 0.5rem 0.75rem;
          border-radius: 0.375rem;
          font-size: 0.8125rem;
          margin-bottom: 1rem;
        }

        @media print {
          .no-print {
            display: none !important;
          }
          /* พิมพ์: ให้ 1 ฉบับ (ต้นฉบับ/สำเนา) อยู่ใน 1 หน้า A4 — ขอบกระดาษใช้ @page แล้ว
             จึงไม่ต้องมี padding ซ้ำ และบีบระยะห่าง/แถวว่างลง ไม่ให้ช่องลงชื่อล้นไปหน้าใหม่ */
          .doc-page {
            box-shadow: none;
            margin: 0;
            padding: 0;
            max-width: none;
          }
          .doc-page + .doc-page {
            page-break-before: always;
          }
          .doc-header {
            margin-bottom: 0.75rem;
            padding-bottom: 0.625rem;
          }
          .info-grid,
          .doc-table {
            margin-bottom: 0.75rem;
          }
          .doc-table td {
            padding-top: 0.25rem;
            padding-bottom: 0.25rem;
          }
          .empty-row td {
            height: 1.125rem;
            padding-top: 0;
            padding-bottom: 0;
            line-height: 1;
          }
          .doc-table tr {
            break-inside: avoid;
          }
          .totals-row {
            margin-bottom: 0.75rem;
            break-inside: avoid;
          }
          .signatures {
            margin-top: 1.5rem;
            break-inside: avoid;
          }
          @page {
            size: A4;
            margin: 1cm;
          }
        }
      `}</style>
    </>
  );
}

function DocPage({
  copyType,
  org,
  header,
  lines,
}: {
  copyType: "original" | "copy";
} & DocData) {
  const isVoid = header.status === "void";
  const isDraft = header.status === "draft";
  const branchLabel =
    header.customerBranch === "00000"
      ? "สำนักงานใหญ่ (00000)"
      : header.customerBranch
        ? `สาขา ${header.customerBranch}`
        : "—";

  return (
    <div className={`doc-page doc-page-${copyType}`}>
      {isVoid && <div className="void-watermark">VOID / ยกเลิก</div>}

      <div className="doc-header">
        <div className="company">
          {org.logoUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={org.logoUrl} alt="" className="company-logo" />
          )}
          <div className="company-name">{org.name}</div>
          <div className="company-line">
            เลขประจำตัวผู้เสียภาษี: {formatTaxId(org.taxId)} • {org.branchInfo}
          </div>
          {org.address && (
            // ที่อยู่ยาว → ย่อตัวอักษรให้อยู่บรรทัดเดียว (รหัสไปรษณีย์ไม่ตกบรรทัด)
            <FitLine className="company-line">{org.address}</FitLine>
          )}
          {org.phone && <div className="company-line">โทร: {org.phone}</div>}
        </div>
        <div className="doc-meta">
          <div className="doc-title">
            {org.combinedReceipt ? "ใบเสร็จรับเงิน / ใบกำกับภาษี" : "ใบกำกับภาษี"}
          </div>
          <div className="doc-title-sub">
            {org.combinedReceipt ? "RECEIPT / TAX INVOICE" : "TAX INVOICE"}
          </div>
          <div
            className={`copy-stamp copy-${copyType}`}
            style={{ marginTop: "0.5rem" }}
          >
            {copyType === "copy" ? "สำเนา" : "ต้นฉบับ"}
          </div>
        </div>
      </div>

      {isVoid && (
        <div className="void-banner">
          ❌ <strong>ใบกำกับภาษีนี้ถูกยกเลิก</strong>
          {header.voidedAt && (
            <>
              {" "}
              เมื่อ {formatThaiDate(header.voidedAt.slice(0, 10))}
            </>
          )}
          {header.voidReason && <> · เหตุผล: {header.voidReason}</>}
        </div>
      )}

      {isDraft && (
        <div className="void-banner" style={{ background: "#fef9c3", borderColor: "#fde68a", color: "#854d0e" }}>
          ⚠️ <strong>เอกสารนี้เป็น Draft</strong> ยังไม่ใช่ใบกำกับภาษีที่สมบูรณ์
          (ต้อง issue เพื่อกำหนดเลขที่)
        </div>
      )}

      <div className="info-grid">
        <div className="info-block">
          <div className="info-label">ลูกค้า / Customer</div>
          <div className="info-name">{header.customerName || "—"}</div>
          <div className="info-line">
            <strong>เลขประจำตัวผู้เสียภาษี:</strong>{" "}
            {formatTaxId(header.customerTaxId)} · <strong>{branchLabel}</strong>
          </div>
          {header.customerAddress && (
            <div className="info-line">{header.customerAddress}</div>
          )}
        </div>
        <div className="info-block right">
          <div className="info-row">
            <span>เลขที่ใบกำกับภาษี:</span>
            <strong className="mono">{header.docNumber || "—"}</strong>
          </div>
          <div className="info-row">
            <span>วันที่:</span>
            <strong>{formatThaiDate(header.docDate)}</strong>
          </div>
          {header.projectName && (
            <div className="info-row">
              <span>โครงการ:</span>
              <strong>{header.projectName}</strong>
            </div>
          )}
        </div>
      </div>

      <table className="doc-table">
        <thead>
          <tr>
            <th style={{ width: "40px" }}>ลำดับ</th>
            <th>รายละเอียด</th>
            <th style={{ width: "60px" }}>ประเภท</th>
            <th style={{ width: "70px" }} className="text-right">
              จำนวน
            </th>
            <th style={{ width: "100px" }} className="text-right">
              ราคา/หน่วย
            </th>
            <th style={{ width: "60px" }} className="text-right">
              ส่วนลด %
            </th>
            <th style={{ width: "120px" }} className="text-right">
              ยอดรวม
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.lineNumber}>
              <td className="text-center">{l.lineNumber}</td>
              <td>{l.description}</td>
              <td className="text-center" style={{ fontSize: "0.75rem" }}>
                {l.expenseNature === "goods" ? "สินค้า" : "บริการ"}
              </td>
              <td className="text-right num">{formatMoney(l.quantity)}</td>
              <td className="text-right num">{formatMoney(l.unitPrice)}</td>
              <td className="text-right num">
                {l.discountPercent > 0 ? `${l.discountPercent}%` : "-"}
              </td>
              <td className="text-right num">{formatMoney(l.lineTotal)}</td>
            </tr>
          ))}
          {Array.from({ length: Math.max(0, 8 - lines.length) }).map((_, i) => (
            <tr key={`empty-${i}`} className="empty-row">
              <td>&nbsp;</td>
              <td>&nbsp;</td>
              <td>&nbsp;</td>
              <td>&nbsp;</td>
              <td>&nbsp;</td>
              <td>&nbsp;</td>
              <td>&nbsp;</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="totals-row">
        <div className="terms-block">
          {header.notes && (
            <>
              <div className="terms-title">หมายเหตุ</div>
              <div className="terms-text">{header.notes}</div>
            </>
          )}
        </div>
        <div className="totals-block">
          <div className="totals-row-line">
            <span>ฐานภาษี (มูลค่าก่อน VAT):</span>
            <span className="num">{formatMoney(header.subtotal)}</span>
          </div>
          {header.discountAmount > 0 && (
            <div className="totals-row-line">
              <span>ส่วนลด:</span>
              <span className="num">−{formatMoney(header.discountAmount)}</span>
            </div>
          )}
          <div className="totals-row-line">
            <span>
              ภาษีมูลค่าเพิ่ม 7%
              {header.vatIncluded && " (included)"}:
            </span>
            <span className="num">{formatMoney(header.vatAmount)}</span>
          </div>
          <div className="totals-row-line grand">
            <span>ยอดรวมสุทธิ:</span>
            <span className="num">{formatMoney(header.grandTotal)}</span>
          </div>
          {(header.whtPercent ?? 0) > 0 && (
            <>
              <div className="totals-row-line wht">
                <span>หัก ณ ที่จ่าย {header.whtPercent}%:</span>
                <span className="num">−{formatMoney(header.whtAmount ?? 0)}</span>
              </div>
              <div className="totals-row-line receive">
                <span>ยอดชำระ:</span>
                <span className="num">{formatMoney(header.grandTotal - (header.whtAmount ?? 0))}</span>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="signatures">
        <div className="sig-col">
          {org.signatureUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={org.signatureUrl} alt="" className="sig-img" />
          )}
          <div className="sig-line">
            ลงชื่อ ...................................................
          </div>
          <div className="sig-label">
            {org.combinedReceipt ? "ผู้รับเงิน / ผู้ออกใบกำกับภาษี" : "ผู้ออกใบกำกับภาษี"}
          </div>
          {(org.signatoryName || header.preparedBy) && (
            <div className="sig-name">
              ({org.signatoryName || header.preparedBy})
            </div>
          )}
        </div>
        <div className="sig-col">
          <div className="sig-line">
            ลงชื่อ ...................................................
          </div>
          <div className="sig-label">
            {org.combinedReceipt ? "ผู้จ่ายเงิน / ผู้รับใบกำกับภาษี" : "ผู้รับใบกำกับภาษี"}
          </div>
          <div className="sig-date">วันที่ ........../........../..........</div>
        </div>
      </div>
    </div>
  );
}
