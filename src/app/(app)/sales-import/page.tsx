// ===========================================
// /sales-import — BULK-IMPORT: สร้างใบเสร็จรับเงิน / ใบกำกับภาษีหลายใบจากไฟล์ template (Pim 23/12/2569)
// ===========================================

import { Suspense } from "react";
import { SalesImportClient } from "./sales-import-client";
import { requireFeature } from "@/lib/auth/require-plan";

export const metadata = {
  title: "นำเข้าเอกสารจากไฟล์ | Aim Expense",
};

export default async function SalesImportPage() {
  await requireFeature("revenueModule");
  return (
    <Suspense fallback={<div className="app-page">กำลังโหลด...</div>}>
      <SalesImportClient />
    </Suspense>
  );
}
