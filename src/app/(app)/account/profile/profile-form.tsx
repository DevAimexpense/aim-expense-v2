"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { trpc } from "@/lib/trpc/client";

export function ProfileForm() {
  const router = useRouter();
  const utils = trpc.useUtils();
  const q = trpc.user.myProfile.useQuery();
  const mut = trpc.user.updateProfile.useMutation();
  const [displayName, setDisplayName] = useState("");
  const [documentName, setDocumentName] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (q.data && !loaded) {
      setDisplayName(q.data.displayName);
      setDocumentName(q.data.documentName);
      setLoaded(true);
    }
  }, [q.data, loaded]);

  const lineName = q.data?.lineDisplayName || "";
  const previewSystem = displayName.trim() || lineName;
  const previewDocument = documentName.trim() || previewSystem;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await mut.mutateAsync({ displayName, documentName });
      await Promise.all([utils.user.myProfile.invalidate(), utils.org.me.invalidate()]);
      router.refresh(); // ชื่อในแถบเมนูมาจาก session (server) — โหลดใหม่ให้เห็นทันที
      setNotice("บันทึกแล้ว — เอกสารที่สร้างจากนี้ไปจะใช้ชื่อใหม่ (เอกสารที่ออกไปแล้วไม่เปลี่ยน)");
    } catch (err) {
      setError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
    }
  };

  if (q.isLoading) {
    return (
      <div className="app-card">
        <div className="app-skeleton" style={{ height: 160 }} />
      </div>
    );
  }
  if (q.error) return <div className="app-error-msg">{q.error.message}</div>;

  return (
    <form className="app-card" onSubmit={save} style={{ display: "grid", gap: "1.25rem" }}>
      <div className="app-form-group" style={{ margin: 0 }}>
        <label className="app-label" htmlFor="pf-display">
          ชื่อที่แสดงในระบบ
        </label>
        <input
          id="pf-display"
          className="app-input"
          value={displayName}
          maxLength={80}
          placeholder={lineName ? `เว้นว่าง = ใช้ชื่อ LINE (${lineName})` : "ชื่อ-นามสกุล"}
          onChange={(e) => setDisplayName(e.target.value)}
          autoComplete="name"
        />
        <p className="app-hint">แสดงในเมนู รายชื่อสมาชิก หน้าอนุมัติ และประวัติการทำรายการ</p>
      </div>

      <div className="app-form-group" style={{ margin: 0 }}>
        <label className="app-label" htmlFor="pf-document">
          ชื่อบนเอกสาร
        </label>
        <input
          id="pf-document"
          className="app-input"
          value={documentName}
          maxLength={120}
          placeholder="เว้นว่าง = ใช้ชื่อที่แสดงในระบบ · เช่น นายสมชาย ใจดี (ผู้จัดการฝ่ายขาย)"
          onChange={(e) => setDocumentName(e.target.value)}
        />
        <p className="app-hint">
          พิมพ์เป็นผู้จัดทำบนใบเสนอราคา ใบวางบิล/ใบแจ้งหนี้ ใบกำกับภาษี ใบเสร็จ และเป็นผู้ขอเบิก/ผู้อนุมัติบนเอกสารจ่ายเงิน
          (ถ้าองค์กรตั้ง &ldquo;ชื่อผู้มีอำนาจลงนาม&rdquo; ไว้ในตั้งค่าองค์กร เอกสารขายจะพิมพ์ชื่อนั้นแทน)
        </p>
      </div>

      <div
        style={{
          background: "#f8fafc",
          border: "1px solid #e2e8f0",
          borderRadius: "0.5rem",
          padding: "0.75rem 1rem",
          fontSize: "0.875rem",
          display: "grid",
          gap: "0.25rem",
        }}
        aria-live="polite"
      >
        <div>
          <span style={{ color: "#64748b" }}>ในระบบจะเห็นเป็น: </span>
          <strong>{previewSystem || "—"}</strong>
        </div>
        <div>
          <span style={{ color: "#64748b" }}>บนเอกสารจะพิมพ์เป็น: </span>
          <strong>{previewDocument || "—"}</strong>
        </div>
        {lineName && (
          <div style={{ color: "#94a3b8", fontSize: "0.8125rem" }}>ชื่อ LINE ของคุณ: {lineName}</div>
        )}
      </div>

      {error && <div className="app-error-msg">{error}</div>}
      {notice && <div style={{ color: "#166534", fontSize: "0.875rem" }}>{notice}</div>}

      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <button type="submit" className="app-btn app-btn-primary" disabled={mut.isPending}>
          {mut.isPending ? "กำลังบันทึก…" : "บันทึก"}
        </button>
      </div>
    </form>
  );
}
