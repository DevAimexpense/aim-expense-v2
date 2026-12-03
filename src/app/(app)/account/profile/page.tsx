// ===========================================
// /account/profile — โปรไฟล์ของฉัน: ชื่อที่แสดงในระบบ + ชื่อบนเอกสาร
// (เดิมใช้ชื่อ LINE ซึ่งมักเป็นชื่อเล่น/อีโมจิ — ไม่น่าเชื่อถือบนใบเสนอราคา/ใบวางบิล)
// ===========================================

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { COMPANY_NAME } from "@/lib/legal/version";
import { ProfileForm } from "./profile-form";

export const metadata: Metadata = {
  title: `โปรไฟล์ของฉัน · ${COMPANY_NAME}`,
};

export default async function ProfilePage() {
  const session = await getSession();
  if (!session) redirect("/login");
  return (
    <div className="app-page" style={{ maxWidth: 720 }}>
      <div className="app-page-header">
        <div>
          <h1 className="app-page-title">👤 โปรไฟล์ของฉัน</h1>
          <p className="app-page-subtitle">ตั้งชื่อที่ใช้ในระบบและบนเอกสาร แทนชื่อจาก LINE</p>
        </div>
      </div>
      <ProfileForm />
    </div>
  );
}
