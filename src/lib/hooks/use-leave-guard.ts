"use client";

// ===========================================
// LEAVE-01: เตือนก่อนออกจากฟอร์มที่ยังไม่ได้บันทึก (Pim 22/12/2569) — ใช้ร่วมกันทุกฟอร์มเอกสาร
//
// "ยังไม่ได้บันทึก" = ผู้ใช้แตะฟอร์มแล้ว และค่าในฟอร์มต่างจากตอนก่อนแตะครั้งแรก
//   (ค่าที่ระบบเติมให้เอง เช่น ดึงจากใบวางบิล/ตั้งค่า VAT ขององค์กร ไม่นับ · แก้แล้วแก้กลับ = ไม่เตือน)
// ครอบคลุม 3 ทางออก:
//   1) คลิกลิงก์ในแอป (ปิดหน้าต่าง · เมนูข้าง · ลิงก์ใด ๆ) → หน้าต่าง อยู่ต่อ / ออกโดยไม่บันทึก / บันทึกแล้วออก
//   2) ปุ่มย้อนกลับของเบราว์เซอร์ → หน้าต่างเดียวกัน (วาง history กันไว้ 1 ชั้นขณะมีข้อมูลค้าง)
//   3) ปิดแท็บ / รีเฟรช / พิมพ์ URL ใหม่ → กล่องของเบราว์เซอร์ (beforeunload — ข้อความกำหนดเองไม่ได้)
// "บันทึกแล้วออก" = กดบันทึกของฟอร์มเอง (ตรวจข้อมูลชุดเดียวกัน) — ไม่ผ่าน = อยู่หน้าเดิมพร้อมข้อความผิดพลาด
//
// ใช้:
//   const formRef = useRef<HTMLFormElement>(null);
//   const guard = useLeaveGuard({ formRef, value: form, saveLabel: "บันทึกแล้วออก" });
//   handleSubmit: const leaveTo = guard.takeLeaveTarget();  ← บรรทัดแรก (ก่อน await)
//                 สำเร็จ → guard.finish(`/docs/${id}`, leaveTo)   (แทน router.push)
// ===========================================

import { useCallback, useEffect, useRef, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { appLeaveConfirm } from "@/components/ui/app-dialog";

export type LeaveTarget = { kind: "href"; href: string } | { kind: "back" };

function serialize(v: unknown): string {
  try {
    return JSON.stringify(v, (_k, x) => (typeof File !== "undefined" && x instanceof File ? `file:${x.name}:${x.size}` : x));
  } catch {
    return String(Math.random()); // ค่าที่ serialize ไม่ได้ → ถือว่าเปลี่ยนเสมอ (เตือนเกินดีกว่าข้อมูลหาย)
  }
}

/** ตัดสินว่าคลิกนี้คือ "ออกจากหน้า" ไปที่อื่นในแอปหรือไม่ (pure — ทดสอบได้) */
export function leaveHrefFromClick(
  e: Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "defaultPrevented">,
  anchor: { href: string; target: string; hasDownload: boolean } | null,
  here: { origin: string; pathname: string; search: string },
): string | null {
  if (!anchor || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  if (anchor.target && anchor.target !== "_self") return null; // แท็บใหม่ — หน้านี้ยังอยู่
  if (anchor.hasDownload) return null;
  let url: URL;
  try {
    url = new URL(anchor.href, here.origin + here.pathname + here.search);
  } catch {
    return null;
  }
  if (url.origin !== here.origin) return null; // ออกนอกเว็บ = beforeunload ดูแล
  if (url.pathname === here.pathname && url.search === here.search) return null; // #anchor ในหน้าเดิม
  return url.pathname + url.search + url.hash;
}

export function useLeaveGuard({
  formRef,
  value,
  saveLabel = "บันทึกแล้วออก",
  note,
  enabled = true,
  ready = true,
  backFallback,
}: {
  /** ฟอร์ม (หรือกล่องที่ครอบช่องกรอก) — ต้องเป็น <form> จึงมีปุ่ม "บันทึกแล้วออก" */
  formRef: RefObject<HTMLElement | null>;
  /** ค่าทั้งหมดในฟอร์ม (serialize ได้) — ใช้เทียบว่ามีอะไรเปลี่ยน */
  value: unknown;
  /** ปุ่มบันทึกในหน้าต่างเตือน · null = ไม่มีปุ่มบันทึก */
  saveLabel?: string | null;
  /** บรรทัดเสริมใต้ข้อความ เช่น "บันทึก = ออกเลขเอกสารทันที" */
  note?: string;
  enabled?: boolean;
  /**
   * ค่าตั้งต้นที่ระบบเติมเองโหลดครบหรือยัง (เช่น ตั้งค่า VAT ขององค์กร) — ยังไม่ครบ = ไม่เริ่มนับ
   * กันเตือนทั้งที่ผู้ใช้ไม่ได้แก้ เมื่อคลิกฟอร์มก่อนข้อมูลองค์กรมาถึง (LEAVE-04)
   */
  ready?: boolean;
  /**
   * ปุ่มย้อนกลับแล้วเลือกออก แต่ไม่มีหน้าก่อนหน้าในแท็บนี้ (เปิดฟอร์มในแท็บใหม่) → ไปหน้านี้แทน (LEAVE-03)
   * เช่น หน้ารายการของเอกสาร
   */
  backFallback?: string;
}) {
  const router = useRouter();
  const serialized = serialize(value);
  const latestRef = useRef(serialized);
  latestRef.current = serialized;
  const baselineRef = useRef<string | null>(null);
  const dirty = enabled && baselineRef.current !== null && serialized !== baselineRef.current;

  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const optsRef = useRef({ saveLabel, note, backFallback });
  optsRef.current = { saveLabel, note, backFallback };
  const readyRef = useRef(ready);
  readyRef.current = ready;

  const releasedRef = useRef(false);
  const sentinelRef = useRef(false);
  const ignorePopRef = useRef(false);
  const askingRef = useRef(false);
  const pendingRef = useRef<LeaveTarget | null>(null);

  const pushSentinel = useCallback(() => {
    // ซ้ำรายการปัจจุบัน (state เดิมของ Next) — กดย้อนกลับครั้งแรกจะมาหยุดที่หน้าเดิม แล้วเราถามก่อน
    window.history.pushState(window.history.state, "", window.location.href);
    sentinelRef.current = true;
  }, []);

  const leave = useCallback(
    (target: LeaveTarget) => {
      releasedRef.current = true;
      if (target.kind === "back") {
        window.history.go(sentinelRef.current ? -2 : -1);
        // LEAVE-03: ฟอร์มเป็นหน้าแรกของแท็บ → go() เกินต้น history = ไม่มีอะไรเกิด → ไปหน้ารายการแทน
        // (ย้อนได้จริง = popstate ในหน้าเดียวกัน · ออกนอกแอป = beforeunload ทันทีที่เริ่ม (ก่อนรอเน็ต) / pagehide)
        const fallback = optsRef.current.backFallback;
        if (fallback) {
          let moved = false;
          const onMove = () => {
            moved = true;
          };
          const evs = ["popstate", "beforeunload", "pagehide"] as const;
          evs.forEach((ev) => window.addEventListener(ev, onMove, { once: true }));
          window.setTimeout(() => {
            evs.forEach((ev) => window.removeEventListener(ev, onMove));
            if (!moved) router.replace(fallback);
          }, 600);
        }
        return;
      }
      // แทนที่ชั้นกันไว้ — กดย้อนกลับจากหน้าปลายทางแล้วกลับมาที่ฟอร์มครั้งเดียว (ไม่ค้าง 2 ชั้น)
      if (sentinelRef.current) router.replace(target.href);
      else router.push(target.href);
    },
    [router],
  );

  const ask = useCallback(
    async (target: LeaveTarget) => {
      if (askingRef.current) return;
      askingRef.current = true;
      try {
        const { saveLabel: sl, note: nt } = optsRef.current;
        const form = formRef.current instanceof HTMLFormElement ? formRef.current : null;
        const choice = await appLeaveConfirm({ note: nt, saveLabel: sl && form ? sl : undefined });
        if (choice === "discard") leave(target);
        else if (choice === "save" && form) {
          // ส่งฟอร์มตามปกติ — handleSubmit อ่านปลายทางด้วย takeLeaveTarget() แบบ sync ก่อน await แรก
          pendingRef.current = target;
          try {
            form.requestSubmit();
          } finally {
            pendingRef.current = null;
          }
        }
      } finally {
        askingRef.current = false;
      }
    },
    [formRef, leave],
  );

  // จุดเริ่มนับ: ครั้งแรกที่ผู้ใช้แตะ/กดแป้นในฟอร์ม — จับค่าก่อน React อัปเดต
  // (pointerdown/keydown มาก่อน click/input เสมอ · ช่องติ๊กของ React เปลี่ยนค่าตั้งแต่ click จึงต้องจับก่อนหน้านั้น)
  useEffect(() => {
    const mark = (e: Event) => {
      if (baselineRef.current !== null || !readyRef.current) return;
      const form = formRef.current;
      const t = e.target as Node | null;
      if (!form || !t || !form.contains(t)) return;
      baselineRef.current = latestRef.current;
    };
    const types = ["pointerdown", "keydown", "input", "change"] as const;
    types.forEach((t) => document.addEventListener(t, mark, true));
    return () => types.forEach((t) => document.removeEventListener(t, mark, true));
  }, [formRef]);

  // 3) ปิดแท็บ / รีเฟรช
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!dirtyRef.current || releasedRef.current) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  // 1) คลิกลิงก์ในแอป — ดักก่อนถึง next/link (window capture)
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (!dirtyRef.current || releasedRef.current) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      const href = leaveHrefFromClick(
        e,
        a ? { href: a.href, target: a.target, hasDownload: a.hasAttribute("download") } : null,
        window.location,
      );
      if (!href) return;
      e.preventDefault();
      e.stopPropagation();
      void ask({ kind: "href", href });
    };
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, [ask]);

  // 2) ปุ่มย้อนกลับ — มีข้อมูลค้าง = วางชั้นกันไว้ 1 ชั้น · กลับมาเหมือนเดิม = ถอดชั้นกันออก
  useEffect(() => {
    if (releasedRef.current) return;
    if (dirty && !sentinelRef.current) pushSentinel();
    else if (!dirty && sentinelRef.current) {
      sentinelRef.current = false;
      ignorePopRef.current = true;
      window.history.back();
    }
  }, [dirty, pushSentinel]);

  useEffect(() => {
    const onPop = () => {
      if (ignorePopRef.current) {
        ignorePopRef.current = false;
        return;
      }
      if (!sentinelRef.current || releasedRef.current) return;
      sentinelRef.current = false; // ชั้นกันถูกใช้ไปแล้ว (ตอนนี้อยู่ที่หน้าฟอร์มรายการเดิม)
      if (!dirtyRef.current) return;
      pushSentinel(); // วางกลับก่อน — ระหว่างถาม กดย้อนกลับซ้ำก็ยังไม่หลุด
      void ask({ kind: "back" });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [ask, pushSentinel]);

  return {
    dirty,
    /** เรียกบรรทัดแรกของ handleSubmit (ก่อน await) — มีค่า = ส่งจากปุ่ม "บันทึกแล้วออก" */
    takeLeaveTarget: (): LeaveTarget | null => pendingRef.current,
    /** บันทึกสำเร็จ → ไปปลายทางที่ผู้ใช้ตั้งใจ (ถ้ามา จากหน้าต่างเตือน) ไม่งั้นไป fallback */
    finish: (fallbackHref: string, target: LeaveTarget | null) => leave(target ?? { kind: "href", href: fallbackHref }),
    /** ปิดการเตือน (เช่น ระบบพาไปหน้าอื่นเอง) */
    release: () => {
      releasedRef.current = true;
    },
  };
}
