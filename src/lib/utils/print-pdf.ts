"use client";

// ===========================================
// PRINT-01 (Pim 23/12/2569): พิมพ์ = พิมพ์จากไฟล์ PDF ชุดเดียวกับที่บันทึก/ดาวน์โหลด
// (เดิมปุ่มพิมพ์ใช้ระบบพิมพ์ของเบราว์เซอร์ → สีหัวตาราง/ระยะ/ขอบกระดาษไม่เหมือนไฟล์ PDF)
// เปิด PDF ใน iframe ซ่อนแล้วสั่งพิมพ์ · บางเบราว์เซอร์พิมพ์จาก iframe ไม่ได้ → ผู้เรียกแสดงลิงก์เปิดไฟล์แทน
// ===========================================

let frame: HTMLIFrameElement | null = null;
let lastUrl = "";

/** สั่งพิมพ์ PDF · คืน url ของไฟล์ (ใช้ทำลิงก์ "เปิดไฟล์เพื่อพิมพ์" เผื่อหน้าต่างพิมพ์ไม่ขึ้น) */
export function printPdfBytes(bytes: Uint8Array | Blob): Promise<{ ok: boolean; url: string }> {
  const blob = bytes instanceof Blob ? bytes : new Blob([bytes as BlobPart], { type: "application/pdf" });
  if (lastUrl) URL.revokeObjectURL(lastUrl);
  frame?.remove();
  const url = URL.createObjectURL(blob);
  lastUrl = url;
  return new Promise((resolve) => {
    const iframe = document.createElement("iframe");
    // ต้องมีขนาดจริง (ไม่ใช่ display:none) ให้ตัวแสดง PDF ของเบราว์เซอร์โหลดได้
    iframe.style.cssText = "position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none;";
    iframe.setAttribute("aria-hidden", "true");
    iframe.title = "พิมพ์เอกสาร";
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve({ ok, url });
    };
    iframe.onload = () => {
      // ให้ตัวแสดง PDF วาดหน้าแรกก่อน ไม่งั้นบางเครื่องพิมพ์หน้าว่าง
      setTimeout(() => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
          done(true);
        } catch {
          done(false);
        }
      }, 400);
    };
    setTimeout(() => done(false), 15000);
    iframe.src = url;
    document.body.appendChild(iframe);
    frame = iframe;
  });
}
