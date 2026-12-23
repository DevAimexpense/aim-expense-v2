"use client";

// ===========================================
// DOC-COLOR (Pim 23/12/2569): ตั้งค่า → สีเอกสาร
//   เลือกสีเดียวใช้กับเอกสารขายทุกแบบ · "สีเดิม" = แต่ละเอกสารใช้สีประจำของตัวเอง
//   สีแดงสงวนให้ตรา "ยกเลิก" — ไม่มีในตัวเลือก · เลือกเองเป็นโทนแดง → เตือน (ไม่บล็อก)
// ===========================================

import { useEffect, useState } from "react";
import { trpc } from "@/lib/trpc/client";
import { DOC_COLOR_PRESETS, docAccentSoft, docColorError, isReddish } from "@/lib/doc-color";

const DEFAULT_KINDS = [
  { label: "ใบเสนอราคา", hex: "#1e40af" },
  { label: "ใบวางบิล / ใบเสร็จ", hex: "#7c3aed" },
  { label: "ใบกำกับภาษี", hex: "#0f766e" },
  { label: "ใบลด/เพิ่มหนี้", hex: "#334155" },
];

export function DocColorSection({ isAdmin }: { isAdmin: boolean }) {
  const utils = trpc.useUtils();
  const { data, isLoading } = trpc.org.get.useQuery();
  const updateMut = trpc.org.update.useMutation();

  const saved = data?.docColor ?? null;
  // null = สีเดิมตามประเภทเอกสาร
  const [choice, setChoice] = useState<string | null>(null);
  const [custom, setCustom] = useState("#1e40af");
  const [ready, setReady] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!data || ready) return;
    setChoice(saved);
    if (saved && !DOC_COLOR_PRESETS.some((p) => p.hex === saved)) setCustom(saved);
    setReady(true);
  }, [data, saved, ready]);

  const isCustom = choice !== null && !DOC_COLOR_PRESETS.some((p) => p.hex === choice);
  const invalid = choice ? docColorError(choice) : null;
  const reddish = choice ? isReddish(choice) : false;
  const dirty = ready && choice !== saved;
  const previewColor = choice || DEFAULT_KINDS[0].hex;

  const pick = (hex: string | null) => {
    setChoice(hex);
    setDone(false);
    setError(null);
  };

  const save = async () => {
    if (invalid) return;
    setError(null);
    setDone(false);
    try {
      await updateMut.mutateAsync({ docColor: choice });
      await utils.org.get.invalidate();
      setDone(true);
      setTimeout(() => setDone(false), 3000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");
    }
  };

  const swatch = (hex: string, active: boolean): React.CSSProperties => ({
    width: "2.25rem",
    height: "2.25rem",
    borderRadius: "999px",
    background: hex,
    border: "3px solid white",
    boxShadow: active ? `0 0 0 2px ${hex}` : "0 0 0 1px #cbd5e1",
    cursor: isAdmin ? "pointer" : "default",
    padding: 0,
  });

  return (
    <div className="app-card">
      <div className="app-card-header">
        <div>
          <h2 className="app-card-title">🎨 สีเอกสาร</h2>
          <p style={{ fontSize: "0.8125rem", color: "#64748b", marginTop: "0.25rem" }}>
            สีหัวเอกสาร เส้นตาราง และยอดรวม — ใช้กับใบเสนอราคา ใบวางบิล ใบเสร็จ ใบกำกับภาษี และใบลด/เพิ่มหนี้
          </p>
        </div>
      </div>

      {isLoading || !ready ? (
        <div style={{ padding: "1rem", color: "#64748b", fontSize: "0.875rem" }}>กำลังโหลด...</div>
      ) : (
        <div style={{ display: "grid", gap: "1.25rem", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", padding: "0.25rem 0" }}>
          <div>
            <label
              style={{
                display: "flex",
                gap: "0.625rem",
                alignItems: "flex-start",
                padding: "0.75rem",
                borderRadius: "0.5rem",
                border: `2px solid ${choice === null ? "#2563eb" : "#e2e8f0"}`,
                background: choice === null ? "#eff6ff" : "white",
                cursor: isAdmin ? "pointer" : "default",
              }}
            >
              <input type="radio" name="docColorMode" checked={choice === null} disabled={!isAdmin} onChange={() => pick(null)} style={{ marginTop: "0.2rem" }} />
              <span>
                <span style={{ fontWeight: 600, fontSize: "0.875rem" }}>สีเดิมตามประเภทเอกสาร</span>
                <span style={{ display: "flex", flexWrap: "wrap", gap: "0.375rem 0.75rem", marginTop: "0.375rem" }}>
                  {DEFAULT_KINDS.map((k) => (
                    <span key={k.label} style={{ display: "inline-flex", alignItems: "center", gap: "0.3rem", fontSize: "0.75rem", color: "#475569" }}>
                      <span style={{ width: "0.7rem", height: "0.7rem", borderRadius: "999px", background: k.hex }} />
                      {k.label}
                    </span>
                  ))}
                </span>
              </span>
            </label>

            <div style={{ marginTop: "1rem", fontSize: "0.875rem", fontWeight: 600 }}>หรือใช้สีเดียวกันทุกเอกสาร</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", marginTop: "0.5rem" }}>
              {DOC_COLOR_PRESETS.map((p) => (
                <button
                  key={p.hex}
                  type="button"
                  title={p.label}
                  aria-label={p.label}
                  aria-pressed={choice === p.hex}
                  disabled={!isAdmin}
                  onClick={() => pick(p.hex)}
                  style={swatch(p.hex, choice === p.hex)}
                />
              ))}
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginTop: "0.75rem", fontSize: "0.875rem" }}>
              <span>เลือกสีเอง</span>
              <input
                type="color"
                value={custom}
                disabled={!isAdmin}
                aria-label="เลือกสีเอง"
                onChange={(e) => {
                  setCustom(e.target.value);
                  pick(e.target.value);
                }}
                style={{ width: "2.5rem", height: "2rem", border: isCustom ? "2px solid #2563eb" : "1px solid #cbd5e1", borderRadius: "0.375rem", padding: "0.125rem", background: "white" }}
              />
              {isCustom && <code style={{ fontSize: "0.8125rem", color: "#475569" }}>{choice}</code>}
            </div>

            {invalid && <div style={{ marginTop: "0.5rem", fontSize: "0.8125rem", color: "#b91c1c" }}>⚠️ {invalid}</div>}
            {!invalid && reddish && (
              <div style={{ marginTop: "0.5rem", fontSize: "0.8125rem", color: "#b45309" }}>
                ⚠️ สีโทนแดงใกล้กับตรา &quot;ยกเลิก&quot; ของเอกสาร — ลูกค้าอาจสับสน แนะนำสีอื่น
              </div>
            )}
          </div>

          {/* ตัวอย่างหัวเอกสาร */}
          <div aria-hidden style={{ border: "1px solid #e2e8f0", borderRadius: "0.5rem", padding: "1rem 1.125rem", background: "white", fontSize: "0.75rem", color: "#0f172a" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", paddingBottom: "0.625rem", borderBottom: `2px solid ${previewColor}` }}>
              <div>
                <div style={{ fontWeight: 700, fontSize: "0.8125rem" }}>{data?.name || "ชื่อบริษัท"}</div>
                <div style={{ color: "#64748b" }}>เลขประจำตัวผู้เสียภาษี</div>
              </div>
              <div style={{ textAlign: "right" }}>
                <div style={{ fontWeight: 800, fontSize: "1rem", color: previewColor }}>{choice === null ? "ใบเสนอราคา" : "ใบเสร็จรับเงิน"}</div>
                <span style={{ display: "inline-block", marginTop: "0.25rem", padding: "0.05rem 0.5rem", border: `2px solid ${previewColor}`, borderRadius: "0.25rem", color: previewColor, background: docAccentSoft(previewColor), fontWeight: 700 }}>
                  ต้นฉบับ
                </span>
              </div>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", marginTop: "0.75rem", padding: "0.3rem 0", borderTop: `1.5px solid ${previewColor}`, borderBottom: "1px solid #cbd5e1", fontWeight: 600 }}>
              <span>รายละเอียด</span>
              <span>ยอดรวม</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", padding: "0.3rem 0", borderBottom: "1px solid #cbd5e1" }}>
              <span>ค่าบริการ</span>
              <span>10,000.00</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", marginTop: "0.625rem", marginLeft: "45%", paddingTop: "0.3rem", borderTop: `2px solid ${previewColor}`, fontWeight: 700, color: previewColor }}>
              <span>ยอดรวมสุทธิ</span>
              <span>10,700.00</span>
            </div>
          </div>
        </div>
      )}

      {isAdmin ? (
        <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginTop: "1rem", flexWrap: "wrap" }}>
          <button type="button" className="app-btn app-btn-primary" disabled={!dirty || !!invalid || updateMut.isPending} onClick={save}>
            {updateMut.isPending ? "กำลังบันทึก..." : "บันทึกสีเอกสาร"}
          </button>
          {done && <span style={{ fontSize: "0.8125rem", color: "#15803d" }}>✓ บันทึกแล้ว</span>}
          {error && <span style={{ fontSize: "0.8125rem", color: "#b91c1c" }}>{error}</span>}
        </div>
      ) : (
        <div style={{ marginTop: "0.75rem", fontSize: "0.8125rem", color: "#64748b" }}>เฉพาะ Admin เปลี่ยนสีเอกสารได้</div>
      )}
      <p style={{ marginTop: "0.75rem", fontSize: "0.75rem", color: "#64748b" }}>
        สีใหม่ใช้กับเอกสารที่เปิดดู ดาวน์โหลด หรือพิมพ์หลังจากนี้ — ไฟล์ PDF ที่บันทึกลง Google Drive ไปแล้วไม่เปลี่ยน
      </p>
    </div>
  );
}
