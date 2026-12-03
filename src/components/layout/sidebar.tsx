"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Permissions, PermissionKey } from "@/types/permissions";
import { trpc } from "@/lib/trpc/client";
import { hasFeature, minPlanFor, PLAN_LABELS, type FeatureKey } from "@/lib/plans";

// ===== Navigation Structure (All Thai) =====
interface NavItem {
  label: string;
  href: string;
  icon: string;
  permission?: PermissionKey | PermissionKey[];
  adminOnly?: boolean; // แสดงเฉพาะ role=admin (สำหรับเมนู settings/billing/google)
  companyOnly?: boolean; // ซ่อนสำหรับบุคคลธรรมดา (ใบกำกับภาษี, ภพ.30 — VAT/นิติบุคคลเท่านั้น)
  personalLabel?: string; // ชื่อเมนูทางเลือกเมื่อ org เป็นบุคคลธรรมดา
  hideForPersonal?: boolean; // ซ่อนสำหรับบุคคลธรรมดา (ไม่ขึ้นกับสถานะจด VAT)
  backofficeOnly?: boolean; // เฉพาะ admin ของบริษัทหลังบ้าน (ทีมงาน Aim Expense) — ไม่ขึ้นกับบริษัทที่เลือก
  exact?: boolean; // active เฉพาะ path ตรงกัน (เมนูแม่ที่มีเมนูลูกใต้ path เดียวกัน)
  feature?: FeatureKey; // BIL-07: ฟีเจอร์ตามแพ็กเกจ (plans.ts) — แพ็กเกจต่ำกว่าเห็นเมนูพร้อม 🔒 "Pro ขึ้นไป" แทนหายไปเฉย ๆ
}

interface NavGroup {
  label: string;
  items: NavItem[];
  personalLabel?: string; // ชื่อกลุ่มทางเลือกเมื่อ org เป็นบุคคลธรรมดา
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: "ภาพรวม",
    items: [
      {
        label: "แดชบอร์ด",
        href: "/dashboard",
        icon: "📊",
      },
    ],
  },
  {
    label: "โปรเจกต์",
    items: [
      {
        label: "จัดการโปรเจกต์",
        href: "/events",
        icon: "📋",
        permission: "manageEvents",
      },
    ],
  },
  {
    label: "รายจ่าย",
    items: [
      {
        label: "ตั้งเบิก",
        href: "/payments",
        icon: "💸",
        permission: "updatePayments",
      },
      {
        label: "บันทึกค่าใช้จ่าย",
        href: "/expenses",
        icon: "🧾",
      },
      {
        label: "อนุมัติรายการ",
        href: "/approvals",
        icon: "✅",
        permission: "approvePayments",
      },
      {
        label: "เตรียมการจ่าย",
        href: "/payment-prep",
        icon: "💰",
        permission: "approvePayments",
      },
      {
        label: "เคลียร์งบ",
        href: "/reports/clearance",
        icon: "📑",
        permission: "viewReports",
      },
      {
        label: "เอกสาร / ใบเสร็จ",
        href: "/documents",
        icon: "📄",
      },
    ],
  },
  {
    label: "รายได้",
    personalLabel: "รายรับ",
    items: [
      {
        label: "ใบเสนอราคา",
        feature: "revenueModule",
        href: "/quotations",
        icon: "📜",
        permission: "manageQuotations",
      },
      {
        label: "ใบวางบิล",
        feature: "revenueModule",
        href: "/billings",
        icon: "🧾",
        permission: "manageBillings",
        personalLabel: "รายรับ",
      },
      {
        label: "ใบเสร็จรับเงิน",
        feature: "revenueModule",
        href: "/receipts",
        icon: "💵",
        permission: "manageBillings",
        hideForPersonal: true,
      },
      {
        label: "ใบกำกับภาษี",
        feature: "revenueModule",
        href: "/tax-invoices",
        icon: "🧮",
        permission: "manageTaxInvoices",
        companyOnly: true,
      },
      {
        // SALE-02: ใบลดหนี้/ใบเพิ่มหนี้ (ม.86/9-10)
        label: "ใบลดหนี้ / ใบเพิ่มหนี้",
        feature: "revenueModule",
        href: "/credit-notes",
        icon: "↩️",
        permission: "manageTaxInvoices",
        companyOnly: true,
      },
    ],
  },
  {
    label: "ข้อมูลหลัก",
    items: [
      {
        label: "ผู้รับเงิน",
        href: "/payees",
        icon: "👤",
        permission: "managePayees",
      },
      {
        label: "ลูกค้า",
        feature: "revenueModule",
        href: "/customers",
        icon: "🏢",
        permission: "manageCustomers",
      },
      {
        label: "รายชื่อธนาคาร",
        href: "/banks",
        icon: "🏦",
        permission: "manageBanks",
      },
    ],
  },
  {
    label: "รายงาน",
    items: [
      {
        label: "ภาพรวมรายจ่าย",
        href: "/reports",
        icon: "📊",
        permission: "viewReports",
      },
      {
        label: "รายงาน ภ.พ.30 (รวม)",
        href: "/reports/vat30",
        icon: "📈",
        permission: "viewReports",
        companyOnly: true,
      },
      {
        label: "รายงานภาษีซื้อ (ภ.พ.30)",
        href: "/reports/vat",
        icon: "🛒",
        permission: "viewReports",
        companyOnly: true,
      },
      {
        label: "รายงาน ภงด.3",
        href: "/reports/wht?tab=pnd3",
        icon: "📊",
        permission: "viewReports",
      },
      {
        label: "รายงาน ภงด.53",
        href: "/reports/wht?tab=pnd53",
        icon: "📊",
        permission: "viewReports",
      },
      {
        label: "Statement ธนาคาร",
        href: "/statements",
        icon: "🏦",
        permission: "viewReports",
      },
    ],
  },
  {
    label: "บริหารจัดการ",
    items: [
      {
        label: "จัดการผู้ใช้",
        href: "/users",
        icon: "👥",
        permission: "manageUsers",
      },
      {
        label: "จัดการสิทธิ์",
        href: "/permissions",
        icon: "🔐",
        permission: "managePermissions",
      },
      {
        // ทุกคน: ชื่อที่แสดงในระบบ / ชื่อบนเอกสาร (แทนชื่อ LINE)
        label: "โปรไฟล์ของฉัน",
        href: "/account/profile",
        icon: "👤",
      },
      {
        label: "ตั้งค่าองค์กร",
        href: "/settings/org",
        icon: "⚙️",
        adminOnly: true,
      },
      {
        label: "แพ็คเกจ + การใช้งาน",
        href: "/account/billing",
        icon: "💳",
        adminOnly: true,
      },
      {
        // Affiliate เป็น per-user (ไม่ผูก org/permission) — ทุกคนสมัครได้
        label: "โปรแกรมพันธมิตร",
        href: "/affiliate",
        icon: "🤝",
      },
      {
        label: "เชื่อมต่อ Google",
        href: "/settings/google",
        icon: "🔗",
        // ทุก member จัดการ Google connection ของตัวเองได้ (ไม่ใช่ org-level)
      },
      {
        label: "LINE กลุ่ม",
        href: "/line-groups",
        icon: "💬",
        adminOnly: true,
      },
      {
        label: "สลับพื้นที่ทำงาน",
        href: "/select-org",
        icon: "🔄",
      },
    ],
  },
  {
    label: "หลังบ้านทีมงาน",
    items: [
      {
        label: "ภาพรวมลูกค้า",
        href: "/backoffice",
        icon: "📊",
        backofficeOnly: true,
        exact: true,
      },
      {
        label: "ลูกค้าทั้งหมด",
        href: "/backoffice/customers",
        icon: "👥",
        backofficeOnly: true,
      },
    ],
  },
];

interface SidebarProps {
  permissions: Permissions | null;
  orgName?: string;
  entityType?: string;
  userName?: string;
  userAvatar?: string;
  isAdmin?: boolean;
  /** ผู้ใช้เป็น admin ของบริษัทหลังบ้าน (ตามสมาชิกภาพ ไม่ใช่บริษัทที่เลือก) */
  isBackofficeAdmin?: boolean;
  vatRegistered?: boolean;
}

export function Sidebar({
  permissions,
  orgName = "Aim Expense",
  entityType = "company",
  userName = "",
  userAvatar,
  isAdmin = false,
  isBackofficeAdmin = false,
  vatRegistered = true,
}: SidebarProps) {
  const pathname = usePathname();
  const [isCollapsed, setIsCollapsed] = useState(false);
  const isPersonal = entityType === "personal";

  // BIL-07: แพ็กเกจที่ใช้ได้จริง (trial/lifetime รวมแล้ว) จาก subscription.current
  // undefined = ยังโหลด → ไม่แสดงล็อก (กันกระพริบ) · null = ไม่มี subscription row → free
  const subQuery = trpc.subscription.current.useQuery(undefined, { staleTime: 60_000 });
  const plan: string | undefined = subQuery.isSuccess ? (subQuery.data?.plan ?? "free") : undefined;

  function lockedHint(item: NavItem): string | null {
    if (!item.feature || plan === undefined) return null;
    if (hasFeature(plan, item.feature)) return null;
    const min = minPlanFor(item.feature);
    return min ? `${PLAN_LABELS[min]} ขึ้นไป` : "ไม่รองรับในแพ็กเกจนี้";
  }

  function isVisible(item: NavItem): boolean {
    // companyOnly: ซ่อนเมนู VAT/นิติบุคคลสำหรับบุคคลธรรมดา (ยังไม่จด VAT)
    if (item.backofficeOnly) return isBackofficeAdmin;
    if (item.hideForPersonal && isPersonal) return false;
    // และซ่อนเมื่อธุรกิจไม่จดทะเบียน VAT (ออกได้แต่ใบเสร็จรับเงิน ไม่มี ภ.พ.30)
    if (item.companyOnly && (isPersonal || !vatRegistered)) return false;
    // adminOnly: ซ่อนเมนูถ้าไม่ใช่ admin (settings องค์กร, billing, google)
    if (item.adminOnly && !isAdmin) return false;
    if (!item.permission) return true;
    if (isAdmin) return true;
    if (!permissions) return false;
    if (Array.isArray(item.permission)) {
      return item.permission.some((p) => permissions[p]);
    }
    return permissions[item.permission];
  }

  function isGroupVisible(group: NavGroup): boolean {
    return group.items.some(isVisible);
  }

  return (
    <aside className={isCollapsed ? "sidebar sidebar-collapsed" : "sidebar"}>
      {/* Header */}
      <div className="sidebar-header">
        {!isCollapsed && (
          <div className="sidebar-brand">
            <div className="sidebar-logo">A</div>
            <div className="sidebar-org" title={orgName}>
              {orgName}
            </div>
          </div>
        )}
        <button
          onClick={() => setIsCollapsed(!isCollapsed)}
          className="sidebar-toggle"
          title={isCollapsed ? "ขยาย" : "ย่อ"}
          aria-label="toggle sidebar"
        >
          {isCollapsed ? "→" : "←"}
        </button>
      </div>

      {/* Navigation */}
      <nav className="sidebar-nav">
        {NAV_GROUPS.filter(isGroupVisible).map((group) => (
          <div key={group.label} className="sidebar-group">
            {!isCollapsed && (
              <p className="sidebar-group-label">
                {isPersonal && group.personalLabel ? group.personalLabel : group.label}
              </p>
            )}
            {group.items.filter(isVisible).map((item) => {
              const isActive =
                pathname === item.href ||
                (!item.exact && pathname.startsWith(item.href + "/"));
              const label =
                isPersonal && item.personalLabel ? item.personalLabel : item.label;
              const hint = lockedHint(item);
              return (
                <Link
                  key={item.href + item.label}
                  href={item.href}
                  className={isActive ? "sidebar-link sidebar-link-active" : "sidebar-link"}
                  title={hint ? `${label} — ${hint}` : isCollapsed ? label : undefined}
                  style={hint ? { opacity: 0.6 } : undefined}
                >
                  <span className="sidebar-link-icon">{hint ? "🔒" : item.icon}</span>
                  {!isCollapsed && (
                    <span className="sidebar-link-label">
                      {label}
                      {hint && (
                        <span style={{ marginLeft: "0.4rem", fontSize: "0.7em", opacity: 0.8 }}>
                          {hint}
                        </span>
                      )}
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      {/* User section */}
      <div className="sidebar-footer">
        <div className="sidebar-user">
          <div className="sidebar-avatar">
            {userAvatar ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={userAvatar} alt="" />
            ) : (
              userName?.charAt(0)?.toUpperCase() || "U"
            )}
          </div>
          {!isCollapsed && (
            <div className="sidebar-user-info">
              <Link href="/account/profile" className="sidebar-user-name" title="แก้ชื่อที่แสดงในระบบและบนเอกสาร" style={{ display: "block", color: "inherit", textDecoration: "none" }}>
                {userName || "User"}
              </Link>
              <p className="sidebar-user-role">
                {isAdmin ? "ผู้ดูแล" : "สมาชิก"}
              </p>
            </div>
          )}
        </div>
        {!isCollapsed && (
          <form action="/api/auth/logout" method="POST">
            <button type="submit" className="sidebar-logout">
              ออกจากระบบ
            </button>
          </form>
        )}
        {!isCollapsed && (
          <div className="sidebar-legal">
            <Link href="/account/data" className="sidebar-legal-link">
              ข้อมูลส่วนบุคคล
            </Link>
            <span aria-hidden>·</span>
            <Link href="/privacy" className="sidebar-legal-link" target="_blank" rel="noopener">
              ความเป็นส่วนตัว
            </Link>
            <span aria-hidden>·</span>
            <Link href="/terms" className="sidebar-legal-link" target="_blank" rel="noopener">
              ข้อกำหนด
            </Link>
          </div>
        )}
      </div>
    </aside>
  );
}
