"use client";


import { appConfirm, appAlert } from "@/components/ui/app-dialog";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { trpc } from "@/lib/trpc/client";
import { ensureSalesDocSaved } from "@/lib/utils/auto-gen-doc";
import { TaxInvoiceStatusBadge } from "../tax-invoices-client";
import { RecordTaxInvoicePaymentModal } from "./payment-modal";
import { useResetToEdit } from "@/components/documents/reset-to-edit";
import { taxInvoiceResetSummaryText } from "@/lib/doc-reset-text";
import { formatDate, formatDateTime } from "@/lib/utils/date";

const formatTHB = (n: number) =>
  n.toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

export function TaxInvoiceDetailClient({
  taxInvoiceId,
}: {
  taxInvoiceId: string;
}) {
  const router = useRouter();
  const utils = trpc.useUtils();
  const detail = trpc.taxInvoice.getById.useQuery({ taxInvoiceId });

  // spec: บันทึก PDF ลง Drive อัตโนมัติ — ยังไม่มี/เก่ากว่าข้อมูล → บันทึกเบื้องหลัง (ไม่บันทึกฉบับร่าง)
  const th = detail.data?.header;
  useEffect(() => {
    if (!th || th.status === "draft") return;
    ensureSalesDocSaved({
      kind: "tax-invoice",
      id: taxInvoiceId,
      version: th.updatedAt,
      savedFor: th.pdfFor,
      savedUrl: th.pdfUrl,
      onDone: () => utils.taxInvoice.getById.invalidate({ taxInvoiceId }),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [th?.status, th?.updatedAt, th?.pdfFor, th?.pdfUrl, taxInvoiceId]);
  const issueMut = trpc.taxInvoice.issue.useMutation();
  const voidMut = trpc.taxInvoice.void.useMutation();
  const deleteMut = trpc.taxInvoice.delete.useMutation();

  const [error, setError] = useState<string | null>(null);
  const [showVoidModal, setShowVoidModal] = useState(false);
  const [voidReason, setVoidReason] = useState("");
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const resetToEdit = useResetToEdit(); // RESET-POPUP: กรอกเหตุผลใน popup แล้วไปหน้าแก้ไข

  const refresh = () => {
    utils.taxInvoice.getById.invalidate({ taxInvoiceId });
    utils.taxInvoice.list.invalidate();
  };

  const handleIssue = async () => {
    const again = !!detail.data?.header.docNumber;
    if (
      !await appConfirm(
        again
          ? `ออกใบกำกับภาษี ${detail.data?.header.docNumber} อีกครั้ง (ใช้เลขเดิม)? เอกสารจะถูก lock และกลับไปนับในรายงานภาษีขาย`
          : "ออกเลขใบกำกับภาษี? เลขจะเรียงต่อเนื่องตาม RD requirement และเอกสารจะถูก lock (แก้ภายหลังได้ด้วยการรีเซ็ต)",
      )
    )
      return;
    setError(null);
    try {
      const r = await issueMut.mutateAsync({ taxInvoiceId });
      refresh();
      // CTRL-13: ลงวันที่ในงวด ภ.พ.30 ที่เลยกำหนดยื่นแล้ว → แจ้งให้ยื่นเพิ่มเติม
      // DLG-01: สำเร็จเฉย ๆ ไม่ต้องเด้งหน้าต่าง (หน้าแสดงเลข/สถานะใหม่อยู่แล้ว) — เด้งเฉพาะมีคำเตือน
      if (r.warning) void appAlert(`ออกใบกำกับภาษี ${r.docNumber} แล้ว\n\n⚠️ ${r.warning}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "เกิดข้อผิดพลาด");
    }
  };

  const handleVoid = async () => {
    if (!voidReason.trim() || voidReason.trim().length < 3) {
      setError("กรุณาระบุเหตุผลในการยกเลิก (อย่างน้อย 3 ตัวอักษร)");
      return;
    }
    setError(null);
    try {
      await voidMut.mutateAsync({ taxInvoiceId, reason: voidReason.trim() });
      setShowVoidModal(false);
      setVoidReason("");
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "เกิดข้อผิดพลาด");
    }
  };

  const handleDelete = async () => {
    if (!await appConfirm("ลบ draft ใบกำกับภาษีนี้?")) return;
    setError(null);
    try {
      await deleteMut.mutateAsync({ taxInvoiceId });
      utils.taxInvoice.list.invalidate();
      router.push("/tax-invoices");
    } catch (e) {
      setError(e instanceof Error ? e.message : "เกิดข้อผิดพลาด");
    }
  };

  if (detail.isLoading) {
    return <div className="app-page">กำลังโหลด...</div>;
  }
  if (!detail.data) {
    return (
      <div className="app-page">
        <div className="app-card">
          <div className="app-empty">
            <div className="app-empty-icon">❓</div>
            <p className="app-empty-title">ไม่พบใบกำกับภาษี</p>
            <Link href="/tax-invoices" className="app-btn app-btn-primary">
              ← กลับ
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const { header, lines } = detail.data;
  const isLoading =
    issueMut.isPending || voidMut.isPending || deleteMut.isPending;
  /** TI-RESET: ร่างที่รีเซ็ตมา — เลขยังเป็นของใบนี้ (ลบไม่ได้ ยกเลิกได้) */
  const isResetDraft = header.status === "draft" && !!header.docNumber;
  const isLocked = header.status !== "draft";
  const canIssue =
    header.status === "draft" &&
    !!header.customerTaxIdSnapshot &&
    !!header.customerBranchSnapshot;

  return (
    <div className="app-page">
      <div className="app-page-header">
        <div>
          <h1 className="app-page-title">
            🧮{" "}
            {header.docNumber || (
              <span style={{ color: "#94a3b8", fontWeight: 500 }}>
                (draft — ยังไม่ออกเลข)
              </span>
            )}{" "}
            <TaxInvoiceStatusBadge status={header.status} />
          </h1>
          <p className="app-page-subtitle">
            วันที่เอกสาร {formatDate(header.docDate)}
            {header.sourceBillingId && (
              <>
                {" • "}
                จาก{" "}
                <Link
                  href={`/billings/${header.sourceBillingId}`}
                  style={{ color: "#2563eb" }}
                >
                  ใบวางบิล
                </Link>
              </>
            )}
            {header.sourceQuotationId && !header.sourceBillingId && (
              <>
                {" • "}
                จาก{" "}
                <Link
                  href={`/quotations/${header.sourceQuotationId}`}
                  style={{ color: "#2563eb" }}
                >
                  ใบเสนอราคา
                </Link>
              </>
            )}
          </p>
          {header.pdfUrl && (
            <a
              href={header.pdfUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{ fontSize: "0.8125rem", color: "#166534", marginRight: "0.75rem" }}
            >
              ☁️ PDF ใบกำกับภาษีใน Drive
            </a>
          )}
        </div>
        <Link href="/tax-invoices" className="app-btn app-btn-secondary">
          ← กลับ
        </Link>
      </div>

      {error && <div className="app-error-msg">{error}</div>}

      {/* Action bar */}
      <div
        style={{
          display: "flex",
          gap: "0.5rem",
          marginBottom: "1rem",
          flexWrap: "wrap",
        }}
      >
        {header.status === "draft" && (
          <>
            <button
              onClick={handleIssue}
              disabled={isLoading || !canIssue}
              className="app-btn app-btn-primary"
              title={
                !canIssue
                  ? "ลูกค้าขาดเลขผู้เสียภาษี/ข้อมูลสาขา"
                  : "ออกเลข + lock เอกสาร"
              }
            >
              {isResetDraft ? `✅ ออกใบอีกครั้ง (เลขเดิม ${header.docNumber})` : "✅ ออกเลข (issue)"}
            </button>
            <Link
              href={`/tax-invoices/${taxInvoiceId}/edit`}
              className="app-btn app-btn-secondary"
            >
              ✏️ แก้ไข
            </Link>
            {isResetDraft ? (
              <button
                onClick={() => setShowVoidModal(true)}
                disabled={isLoading}
                className="app-btn app-btn-ghost"
                style={{ color: "#dc2626" }}
              >
                ❌ ยกเลิก (void)
              </button>
            ) : (
              <button
                onClick={handleDelete}
                disabled={isLoading}
                className="app-btn app-btn-ghost"
                style={{ color: "#dc2626" }}
              >
                🗑️ ลบ draft
              </button>
            )}
          </>
        )}
        {header.status === "issued" && (
          <>
            <button
              onClick={() => setShowPaymentModal(true)}
              disabled={isLoading}
              className="app-btn app-btn-primary"
            >
              💰 {header.isPaid ? "แก้ไขการชำระเงิน" : "บันทึกการชำระเงิน"}
            </button>
            {/* TI-RESET: แก้ในหน้าแก้ไขแล้วบันทึก = ออกใหม่ด้วยเลขเดิมทันที (ไม่ผ่านร่าง) */}
            {isLoading || header.isPaid || header.resetBlockReason ? (
              <button
                disabled
                className="app-btn app-btn-secondary"
                title={header.resetBlockReason || (header.isPaid ? "รับเงินแล้ว — ใช้ใบลดหนี้/เพิ่มหนี้แทน" : undefined)}
              >
                🔄 รีเซ็ตเพื่อแก้ไข
              </button>
            ) : (
              <button
                type="button"
                onClick={() =>
                  resetToEdit.open({
                    docLabel: `ใบกำกับภาษี ${header.docNumber}`,
                    summary: taxInvoiceResetSummaryText(header.docNumber),
                    editHref: `/tax-invoices/${taxInvoiceId}/edit`,
                  })
                }
                className="app-btn app-btn-secondary"
                title="แก้แล้วบันทึก = ออกใหม่ด้วยเลขเดิม"
              >
                🔄 รีเซ็ตเพื่อแก้ไข
              </button>
            )}
            <a
              href={`/documents/tax-invoice/${taxInvoiceId}`}
              target="_blank"
              rel="noopener noreferrer"
              className="app-btn app-btn-secondary"
            >
              📄 พิมพ์เอกสาร (PDF)
            </a>
            {/* SALE-02: แก้มูลค่าหลังออกใบกำกับ → ใบลด/เพิ่มหนี้ (ไม่ใช่ยกเลิกแล้วออกใหม่) */}
            <a
              href={`/credit-notes/new?kind=credit&sourceType=tax_invoice&sourceId=${taxInvoiceId}`}
              className="app-btn app-btn-secondary"
            >
              ↩️ ออกใบลดหนี้
            </a>
            <a
              href={`/credit-notes/new?kind=debit&sourceType=tax_invoice&sourceId=${taxInvoiceId}`}
              className="app-btn app-btn-secondary"
            >
              ↪️ ออกใบเพิ่มหนี้
            </a>
            <button
              onClick={() => setShowVoidModal(true)}
              disabled={isLoading}
              className="app-btn app-btn-ghost"
              style={{ color: "#dc2626" }}
            >
              ❌ ยกเลิก (void)
            </button>
          </>
        )}
        {header.status === "void" && (
          <a
            href={`/documents/tax-invoice/${taxInvoiceId}`}
            target="_blank"
            rel="noopener noreferrer"
            className="app-btn app-btn-secondary"
          >
            📄 พิมพ์เอกสาร (มี watermark VOID)
          </a>
        )}
      </div>

      {/* Locked banner */}
      {isLocked && (
        <div
          style={{
            background: header.status === "void" ? "#fef2f2" : "#f0fdf4",
            border: `1px solid ${header.status === "void" ? "#fecaca" : "#bbf7d0"}`,
            color: header.status === "void" ? "#7f1d1d" : "#14532d",
            padding: "0.75rem 1rem",
            borderRadius: "0.5rem",
            marginBottom: "1rem",
            fontSize: "0.875rem",
          }}
        >
          {header.status === "issued" ? (
            <>
              🔒 <strong>เอกสารถูก lock</strong> — ออกเมื่อ{" "}
              {header.issuedAt && formatDateTime(header.issuedAt)}{" "}
              · เลขใบกำกับภาษี{" "}
              <span className="mono" style={{ fontWeight: 700 }}>
                {header.docNumber}
              </span>{" "}
              ต้องการแก้ไข กด “รีเซ็ตเพื่อแก้ไข” (ใช้เลขเดิม) หรือยกเลิก
            </>
          ) : (
            <>
              ❌ <strong>ใบกำกับภาษีถูกยกเลิก</strong> — เมื่อ{" "}
              {header.voidedAt && formatDateTime(header.voidedAt)}{" "}
              · เหตุผล: {header.voidReason || "—"}
            </>
          )}
        </div>
      )}

      {isResetDraft && (
        <div
          style={{
            background: "#faf5ff",
            border: "1px solid #e9d5ff",
            color: "#581c87",
            padding: "0.75rem 1rem",
            borderRadius: "0.5rem",
            marginBottom: "1rem",
            fontSize: "0.875rem",
          }}
        >
          🔄 <strong>รีเซ็ตเป็นร่างค้างไว้</strong> — ใบนี้ยังถือเลข{" "}
          <span className="mono" style={{ fontWeight: 700 }}>{header.docNumber}</span> ไว้ · ระหว่างนี้ยังไม่ถูกนับในรายงานภาษีขาย
          แก้เสร็จแล้วกด “ออกใบอีกครั้ง”
        </div>
      )}

      {/* Customer + Document info */}
      <div className="app-section cols-2">
        <div className="app-card">
          <div className="app-card-header">
            <h2 className="app-card-title">ลูกค้า</h2>
          </div>
          <div style={{ fontSize: "0.875rem", lineHeight: 1.6 }}>
            <div style={{ fontWeight: 600 }}>
              {header.customerNameSnapshot}
            </div>
            <div>
              เลขผู้เสียภาษี:{" "}
              <span style={{ fontFamily: "ui-monospace" }}>
                {header.customerTaxIdSnapshot || "—"}
              </span>
            </div>
            <div>
              สาขา:{" "}
              <span style={{ fontFamily: "ui-monospace" }}>
                {header.customerBranchSnapshot === "00000"
                  ? "00000 (สำนักงานใหญ่)"
                  : header.customerBranchSnapshot || "—"}
              </span>
            </div>
            {header.customerAddressSnapshot && (
              <div style={{ marginTop: "0.25rem" }}>
                ที่อยู่: {header.customerAddressSnapshot}
              </div>
            )}
          </div>
        </div>

        <div className="app-card">
          <div className="app-card-header">
            <h2 className="app-card-title">ข้อมูลเอกสาร</h2>
          </div>
          <div style={{ fontSize: "0.875rem", lineHeight: 1.8 }}>
            <div>
              <strong>เลขใบกำกับภาษี:</strong>{" "}
              {header.docNumber || (
                <span style={{ color: "#94a3b8" }}>(ออกเมื่อ issue)</span>
              )}
            </div>
            <div>
              <strong>โครงการ:</strong> {header.projectName || "-"}
            </div>
            <div>
              <strong>วันที่ส่งมอบ/ให้บริการ:</strong> {formatDate(header.docDate)}
            </div>
            <div>
              <strong>ผู้จัดทำ:</strong> {header.preparedBy || "-"}
            </div>
          </div>
        </div>
      </div>

      {/* Lines */}
      <div className="app-card" style={{ marginTop: "1rem" }}>
        <div className="app-card-header">
          <h2 className="app-card-title">รายการ</h2>
        </div>
        <div style={{ overflowX: "auto" }}>
          <table className="app-table" style={{ minWidth: "720px" }}>
            <thead>
              <tr>
                <th style={{ width: "40px" }}>#</th>
                <th>รายละเอียด</th>
                <th style={{ width: "80px" }}>ประเภท</th>
                <th className="text-right" style={{ width: "80px" }}>
                  จำนวน
                </th>
                <th className="text-right" style={{ width: "120px" }}>
                  ราคา/หน่วย
                </th>
                <th className="text-right" style={{ width: "80px" }}>
                  ส่วนลด %
                </th>
                <th className="text-right" style={{ width: "120px" }}>
                  ยอดรวม
                </th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.lineId}>
                  <td className="text-center">{l.lineNumber}</td>
                  <td>{l.description}</td>
                  <td className="text-center" style={{ fontSize: "0.75rem" }}>
                    {l.expenseNature === "goods" ? "สินค้า" : "บริการ"}
                  </td>
                  <td className="text-right num">{l.quantity}</td>
                  <td className="text-right num">{formatTHB(l.unitPrice)}</td>
                  <td className="text-right num">
                    {l.discountPercent > 0 ? `${l.discountPercent}%` : "-"}
                  </td>
                  <td className="text-right num">{formatTHB(l.lineTotal)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div
          style={{
            marginTop: "1rem",
            padding: "1rem",
            background: "#f8fafc",
            borderRadius: "0.5rem",
            maxWidth: "360px",
            marginLeft: "auto",
            fontSize: "0.875rem",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              marginBottom: "0.5rem",
            }}
          >
            <span>ฐานภาษี (ก่อน VAT):</span>
            <span className="num">{formatTHB(header.subtotal)}</span>
          </div>
          {header.discountAmount > 0 && (
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                marginBottom: "0.5rem",
                color: "#64748b",
              }}
            >
              <span>ส่วนลดท้ายบิล:</span>
              <span className="num">−{formatTHB(header.discountAmount)}</span>
            </div>
          )}
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              marginBottom: "0.5rem",
            }}
          >
            <span>
              ภาษีมูลค่าเพิ่ม 7%
              {header.vatIncluded ? " (included)" : ""}:
            </span>
            <span className="num">{formatTHB(header.vatAmount)}</span>
          </div>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              borderTop: "1px solid #cbd5e1",
              paddingTop: "0.5rem",
              fontWeight: 700,
            }}
          >
            <span>ยอดรวมสุทธิ:</span>
            <span className="num">{formatTHB(header.grandTotal)}</span>
          </div>
          {header.whtPercent > 0 && (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", marginTop: "0.5rem", color: "#b91c1c" }}>
                <span>หัก ณ ที่จ่าย {header.whtPercent}%:</span>
                <span className="num">−{formatTHB(header.whtAmount)}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", marginTop: "0.25rem", fontWeight: 700, color: "#15803d" }}>
                <span>ยอดชำระ:</span>
                <span className="num">{formatTHB(header.grandTotal - header.whtAmount)}</span>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Payment recorded card */}
      {header.isPaid && (
        <div
          className="app-card"
          style={{
            marginTop: "1rem",
            borderLeft: "6px solid #16a34a",
          }}
        >
          <div className="app-card-header">
            <h2 className="app-card-title">💰 บันทึกการชำระเงิน</h2>
          </div>
          <div className="app-form-grid cols-2" style={{ fontSize: "0.875rem" }}>
            <div>
              <div>
                <strong>วันที่รับชำระ:</strong> {header.paidDate || "—"}
              </div>
              <div>
                <strong>วิธีชำระ:</strong>{" "}
                {header.paymentMethod === "cash"
                  ? "เงินสด"
                  : header.paymentMethod === "transfer"
                    ? "เงินโอน"
                    : header.paymentMethod === "cheque"
                      ? "เช็ค"
                      : "—"}
              </div>
              {header.paymentWHTPercent > 0 && (
                <div>
                  <strong>หัก ณ ที่จ่าย:</strong> {header.paymentWHTPercent}% ={" "}
                  {formatTHB(header.paymentWHTAmount)} บาท
                </div>
              )}
              {header.paymentAdjustmentAmount !== 0 && (
                <div>
                  <strong>ปรับ {header.paymentAdjustmentAmount > 0 ? "+" : ""}:</strong>{" "}
                  {formatTHB(Math.abs(header.paymentAdjustmentAmount))} บาท
                  {header.paymentAdjustmentNote && (
                    <span style={{ color: "#64748b" }}>
                      {" "}
                      ({header.paymentAdjustmentNote})
                    </span>
                  )}
                </div>
              )}
              <div
                style={{
                  fontSize: "1rem",
                  fontWeight: 700,
                  color: "#15803d",
                  marginTop: "0.5rem",
                }}
              >
                ยอดรับสุทธิ: {formatTHB(header.paidAmount)} บาท
              </div>
            </div>
            <div>
              {header.paymentEvidenceUrl ? (
                <div style={{ marginBottom: "0.5rem" }}>
                  📎{" "}
                  <a
                    href={header.paymentEvidenceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ color: "#0369a1" }}
                  >
                    หลักฐานการโอน
                  </a>
                </div>
              ) : (
                <div style={{ color: "#94a3b8" }}>
                  📎 ยังไม่ได้แนบหลักฐานการโอน
                </div>
              )}
              {header.paymentWHTPercent > 0 &&
                (header.whtCertUrl ? (
                  <div>
                    📎{" "}
                    <a
                      href={header.whtCertUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ color: "#0369a1" }}
                    >
                      ใบหัก ณ ที่จ่าย
                    </a>
                  </div>
                ) : (
                  <div style={{ color: "#94a3b8" }}>
                    📎 ยังไม่ได้แนบใบหัก ณ ที่จ่าย
                  </div>
                ))}
            </div>
          </div>
          {header.paymentRecordedAt && (
            <div
              style={{
                fontSize: "0.6875rem",
                color: "#94a3b8",
                marginTop: "0.5rem",
                textAlign: "right",
              }}
            >
              บันทึกเมื่อ {formatDateTime(header.paymentRecordedAt)}
            </div>
          )}
        </div>
      )}

      {header.notes && (
        <div className="app-card" style={{ marginTop: "1rem" }}>
          <div className="app-card-header">
            <h2 className="app-card-title">หมายเหตุ</h2>
          </div>
          <div style={{ whiteSpace: "pre-wrap", fontSize: "0.875rem" }}>
            {header.notes}
          </div>
        </div>
      )}

      {/* Void modal */}
      {showVoidModal && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.5)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 50,
          }}
          onClick={() => !isLoading && setShowVoidModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: "white",
              borderRadius: "0.75rem",
              padding: "1.5rem",
              maxWidth: "440px",
              width: "90%",
            }}
          >
            <h3
              style={{
                fontSize: "1rem",
                fontWeight: 700,
                marginBottom: "0.75rem",
              }}
            >
              ยกเลิกใบกำกับภาษี {header.docNumber}
            </h3>
            <p
              style={{
                fontSize: "0.8125rem",
                color: "#64748b",
                marginBottom: "0.75rem",
              }}
            >
              เลขใบที่ยกเลิกจะคงในลำดับ — ห้ามนำกลับมาใช้ใหม่
              (ตามประมวลรัษฎากร). กรุณาระบุเหตุผลให้ชัดเจน
            </p>
            <textarea
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              rows={3}
              maxLength={500}
              placeholder="เช่น พิมพ์ผิด, ลูกค้าคืนสินค้า, ออก credit note ทดแทน"
              className="app-textarea"
              style={{ marginBottom: "1rem" }}
            />
            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                gap: "0.5rem",
              }}
            >
              <button
                type="button"
                onClick={() => setShowVoidModal(false)}
                disabled={isLoading}
                className="app-btn app-btn-secondary"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                onClick={handleVoid}
                disabled={isLoading || voidReason.trim().length < 3}
                className="app-btn app-btn-primary"
                style={{ background: "#dc2626" }}
              >
                {isLoading ? "กำลังประมวลผล..." : "ยืนยันยกเลิก"}
              </button>
            </div>
          </div>
        </div>
      )}

      {resetToEdit.dialog}

      {/* Payment modal */}
      {showPaymentModal && (
        <RecordTaxInvoicePaymentModal
          taxInvoiceId={taxInvoiceId}
          docNumber={header.docNumber}
          subtotal={header.subtotal}
          grandTotal={header.grandTotal}
          initial={
            header.isPaid
              ? {
                  paidDate: header.paidDate,
                  paymentMethod: header.paymentMethod,
                  paidAmount: header.paidAmount,
                  whtPercent: header.paymentWHTPercent,
                  whtAmount: header.paymentWHTAmount,
                  adjustmentAmount: header.paymentAdjustmentAmount,
                  adjustmentNote: header.paymentAdjustmentNote,
                  paymentEvidenceUrl: header.paymentEvidenceUrl,
                  whtCertUrl: header.whtCertUrl,
                }
              : undefined
          }
          docWhtPercent={header.whtPercent}
          onClose={() => setShowPaymentModal(false)}
          onSuccess={() => {
            setShowPaymentModal(false);
            refresh();
          }}
        />
      )}
    </div>
  );
}
