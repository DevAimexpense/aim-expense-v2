"use client";

// ===========================================
// ROW-01: คลิกตรงไหนก็ได้ของแถวในตาราง = เปิดรายละเอียด (Pim 22/12/2569) — ไม่ต้องเล็งคำว่า "ดู"
//
// 2 แบบ ใช้ร่วมกันทุกหน้ารายการ:
//   • ไปหน้ารายละเอียด: <tr data-row-href="/billings/123">  (+ data-row-target="_blank" = เปิดแท็บใหม่)
//     <RowLinkHost /> วางที่ root layout ครั้งเดียว ดักคลิกทั้งเว็บ · Ctrl/⌘+คลิก = แท็บใหม่
//   • เปิดหน้าต่างแก้ไข/ดู: <tr {...rowOpen(() => openModal(id))}>
// ไม่ทำงานเมื่อคลิกโดนปุ่ม/ลิงก์/ช่องติ๊ก/เมนู หรือช่อง (td) ที่มีปุ่ม/ช่องกรอก (กดพลาดข้างปุ่มไม่พาออกหน้า)
// และเมื่อกำลังลากเลือกข้อความ (คัดลอกเลขเอกสาร/ชื่อลูกค้าได้ตามปกติ)
// คีย์บอร์ด: ลิงก์เลขเอกสาร/ปุ่มในแถวยังกด Tab ไปถึงได้เหมือนเดิม
// ===========================================

import { useEffect, type MouseEvent as ReactMouseEvent } from "react";
import { useRouter } from "next/navigation";

const INTERACTIVE =
  'a, button, input, select, textarea, label, summary, [role="button"], [role="menu"], [role="menuitem"], [role="checkbox"], [role="dialog"], [contenteditable="true"], [data-row-ignore]';
const CONTROLS = 'button, input, select, textarea, [role="button"], [role="checkbox"]';

/** คลิกนี้ควรเปิดรายละเอียดของแถวหรือไม่ (row = แถวที่ผูกคำสั่งไว้) */
export function isRowOpenClick(target: EventTarget | null, row: Element): boolean {
  if (!(target instanceof Element) || !row.contains(target)) return false;
  const hit = target.closest(INTERACTIVE);
  if (hit && row.contains(hit)) return false;
  const cell = target.closest("td, th");
  if (cell && row.contains(cell) && cell.querySelector(CONTROLS)) return false;
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  if (sel && !sel.isCollapsed && sel.toString().trim() && sel.anchorNode && row.contains(sel.anchorNode)) return false;
  return true;
}

/** แถวที่คลิกแล้วเปิดหน้าต่าง (แก้ไข/ดูรายละเอียด) */
export function rowOpen(open: () => void) {
  return {
    "data-row-open": "",
    onClick: (e: ReactMouseEvent<HTMLElement>) => {
      if (e.defaultPrevented || e.button !== 0) return;
      if (!isRowOpenClick(e.target, e.currentTarget)) return;
      open();
    },
  };
}

/** ดักคลิกแถว [data-row-href] ทั้งเว็บ — วางที่ root layout */
export function RowLinkHost() {
  const router = useRouter();
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      const row = (e.target as Element | null)?.closest?.("[data-row-href]");
      if (!row || !isRowOpenClick(e.target, row)) return;
      const href = row.getAttribute("data-row-href");
      if (!href) return;
      if (row.getAttribute("data-row-target") === "_blank" || e.metaKey || e.ctrlKey) {
        window.open(href, "_blank", "noopener");
        return;
      }
      // ผ่าน <a> ชั่วคราว — ให้ตัวเตือน "ยังไม่ได้บันทึก" (LEAVE-01) และ next/link ทำงานเหมือนคลิกลิงก์จริง
      const a = document.createElement("a");
      a.href = href;
      a.style.display = "none";
      a.addEventListener("click", (ev) => {
        if (ev.defaultPrevented) return;
        ev.preventDefault();
        router.push(href);
      });
      document.body.appendChild(a);
      a.click();
      a.remove();
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [router]);
  return null;
}
