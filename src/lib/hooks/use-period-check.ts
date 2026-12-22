"use client";

// ===========================================
// R2-03: ตรวจงวดปิดบนหน้าจอ ก่อนอัปโหลดไฟล์ / บันทึก — ใช้ร่วมทุกหน้าต่างรับชำระ
// server (`assertPeriodOpen`) ยังเป็นด่านจริงเสมอ · ที่นี่กันไม่ให้สลิปถูกอัปโหลดแล้วค่อยถูกปฏิเสธ
// ข้อความเดียวกับ server (`closedPeriodMessage`)
// ===========================================

import { useCallback } from "react";
import { trpc } from "@/lib/trpc/client";
import { closedPeriodMessage } from "@/lib/period-close";

type Dates = string | undefined | null | (string | undefined | null)[];

export function usePeriodCheck() {
  const utils = trpc.useUtils();
  const q = trpc.periodClose.status.useQuery(undefined, { staleTime: 60_000 });
  const closedThrough = q.data?.closedThrough ?? "";

  /** เตือนทันทีขณะเลือกวันที่ (จากค่าที่โหลดไว้) · null = ไม่มีปัญหา / ยังโหลดไม่เสร็จ */
  const warn = useCallback(
    (dates: Dates, what: string) => closedPeriodMessage(dates, closedThrough, what),
    [closedThrough],
  );

  /** ตรวจสดก่อนอัปโหลด/บันทึก (มีคนเพิ่งปิดงวดก็เห็น) · อ่านไม่ได้ = ไม่บล็อก (server ตรวจซ้ำ) */
  const check = useCallback(
    async (dates: Dates, what: string): Promise<string | null> => {
      try {
        const fresh = await utils.periodClose.status.fetch(undefined, { staleTime: 0 });
        return closedPeriodMessage(dates, fresh.closedThrough, what);
      } catch {
        return null;
      }
    },
    [utils],
  );

  return { warn, check };
}

export type PeriodCheck = ReturnType<typeof usePeriodCheck>;
