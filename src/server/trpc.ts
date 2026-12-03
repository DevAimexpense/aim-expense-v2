// ===========================================
// Aim Expense — tRPC Core Setup
// Context, router, middleware — เชื่อมต่อ DB จริง
// ===========================================

import { pickSessionNames } from "@/lib/user-names";
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import { getSession } from "@/lib/auth/session";
import { getOrgContext } from "@/lib/auth/middleware";
import { prisma } from "@/lib/prisma";
import { isAffiliateAdmin } from "@/lib/affiliate";
import { isBackofficeAdmin } from "@/lib/auth/backoffice";
import type { Permissions, PermissionKey } from "@/types/permissions";
import { hasFeature, PLAN_LABELS, type FeatureKey, type PlanTier } from "@/lib/plans";

/**
 * tRPC Context — ทุก request จะมี context นี้
 */
export interface TRPCContext {
  session: {
    userId: string;
    lineUserId: string;
    displayName: string;
    /** ชื่อบนเอกสาร (ผู้จัดทำ/ผู้ขอเบิก/ผู้อนุมัติ) — ตั้งเองได้ที่ โปรไฟล์ของฉัน */
    documentName: string;
    avatarUrl: string | null;
    onboardingStep: string;
    activeOrgId: string | null;
  } | null;

  org: {
    orgId: string;
    orgName: string;
    entityType: string;
    role: string;
    permissions: Permissions;
    eventScope: string[];
    googleSpreadsheetId: string | null;
    googleDriveFolderId: string | null;
    isBackoffice: boolean;
    /** BIL-35/CO-31: แพ็กเกจที่มีผลจริง (effectivePlan) โหลดครั้งเดียวใน getOrgContext */
    plan: PlanTier;
    features: FeatureKey[];
  } | null;
}

/**
 * Create context for each request — อ่านจาก cookie + DB จริง
 */
export async function createTRPCContext(): Promise<TRPCContext> {
  const session = await getSession();

  if (!session) {
    return { session: null, org: null };
  }

  // Load org context from DB (respect activeOrgId for multi-org support)
  const org = await getOrgContext(session.userId, session.activeOrgId);

  return {
    session: {
      userId: session.userId,
      lineUserId: session.lineUserId,
      // NAME-02: ชื่อจาก DB (มากับ org context) ก่อนชื่อใน JWT — ตั้งชื่อในเครื่องหนึ่ง เครื่องอื่นใช้ทันที
      ...pickSessionNames(session, org?.userNames),
      avatarUrl: session.avatarUrl,
      onboardingStep: session.onboardingStep,
      activeOrgId: session.activeOrgId ?? null,
    },
    org: org
      ? {
          orgId: org.orgId,
          orgName: org.orgName,
          entityType: org.entityType,
          role: org.role,
          permissions: org.permissions,
          eventScope: org.eventScope,
          googleSpreadsheetId: org.googleSpreadsheetId,
          googleDriveFolderId: org.googleDriveFolderId,
          isBackoffice: org.isBackoffice,
          plan: org.plan,
          features: org.features,
        }
      : null,
  };
}

/**
 * Initialize tRPC with superjson transformer
 */
const t = initTRPC.context<TRPCContext>().create({
  transformer: superjson,
  errorFormatter({ shape }) {
    return shape;
  },
});

/**
 * Export reusable parts
 */
export const router = t.router;
/** เรียก procedure ของ router อื่นจากฝั่ง server ด้วย ctx เดิม (สิทธิ์/แพ็กเกจถูกตรวจซ้ำตามปกติ) */
export const createCallerFactory = t.createCallerFactory;
export const publicProcedure = t.procedure;

// ===== Middleware =====

/**
 * Auth middleware — ต้อง login แล้ว
 */
const isAuthenticated = t.middleware(({ ctx, next }) => {
  if (!ctx.session) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "กรุณาเข้าสู่ระบบ",
    });
  }
  return next({
    ctx: { ...ctx, session: ctx.session },
  });
});

/**
 * Org middleware — ต้องมี org context
 */
const hasOrgContext = t.middleware(({ ctx, next }) => {
  if (!ctx.session) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "กรุณาเข้าสู่ระบบ",
    });
  }
  if (!ctx.org) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "กรุณาเลือกองค์กร",
    });
  }
  return next({
    ctx: { ...ctx, session: ctx.session, org: ctx.org },
  });
});

/**
 * Permission middleware factory
 */
function requirePermission(...requiredPermissions: PermissionKey[]) {
  return t.middleware(({ ctx, next }) => {
    if (!ctx.session) {
      throw new TRPCError({ code: "UNAUTHORIZED", message: "กรุณาเข้าสู่ระบบ" });
    }
    if (!ctx.org) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "กรุณาเลือกองค์กร" });
    }

    // Admin bypasses
    if (ctx.org.role === "admin") {
      return next({ ctx: { ...ctx, session: ctx.session, org: ctx.org } });
    }

    const missing = requiredPermissions.filter(
      (perm) => !ctx.org!.permissions[perm]
    );
    if (missing.length > 0) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `ไม่มีสิทธิ์: ${missing.join(", ")}`,
      });
    }

    return next({ ctx: { ...ctx, session: ctx.session, org: ctx.org } });
  });
}

/**
 * Protected procedures
 */
export const protectedProcedure = t.procedure.use(isAuthenticated);
export const orgProcedure = t.procedure.use(hasOrgContext);

export function permissionProcedure(...permissions: PermissionKey[]) {
  return t.procedure.use(requirePermission(...permissions));
}

/**
 * BIL-07: กั้นฟีเจอร์ตามแพ็กเกจที่ชั้น tRPC (เดิมกั้นแค่หน้าเว็บด้วย requireFeature → ยิง API ตรงข้ามได้)
 * - ใช้ ctx.org.plan (= effectivePlan, trial/lifetime รวมแล้ว) ที่ getOrgContext โหลดไว้แล้ว
 *   ชุดเดียวกับ require-plan.ts — ไม่ query Subscription ซ้ำต่อ procedure (BIL-35/CO-31)
 * - admin ข้าม "สิทธิ์" ได้ แต่ข้าม "แพ็กเกจ" ไม่ได้
 */
function requireFeature(feature: FeatureKey) {
  return t.middleware(({ ctx, next }) => {
    if (!ctx.session) {
      throw new TRPCError({ code: "UNAUTHORIZED", message: "กรุณาเข้าสู่ระบบ" });
    }
    if (!ctx.org) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "กรุณาเลือกองค์กร" });
    }
    const plan = ctx.org.plan;
    if (!hasFeature(plan, feature)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `แพ็กเกจ ${PLAN_LABELS[plan]} ยังไม่รองรับฟีเจอร์นี้ — อัปเกรดแพ็กเกจเพื่อใช้งาน`,
      });
    }
    return next({ ctx: { ...ctx, session: ctx.session, org: ctx.org } });
  });
}

/** org + ฟีเจอร์ตามแพ็กเกจ + (ถ้าระบุ) สิทธิ์ — ใช้แทน permissionProcedure/orgProcedure ใน router ที่เป็นฟีเจอร์ Pro ขึ้นไป */
export function featureProcedure(feature: FeatureKey, ...permissions: PermissionKey[]) {
  const base = permissions.length > 0 ? t.procedure.use(requirePermission(...permissions)) : t.procedure.use(hasOrgContext);
  return base.use(requireFeature(feature));
}

/**
 * Affiliate-admin middleware — there is no global-admin role in the schema, so
 * access to the affiliate payout dashboard is gated by the AFFILIATE_ADMIN_EMAILS
 * allowlist compared against the (unique) User.email.
 */
const isAffiliateAdminMw = t.middleware(async ({ ctx, next }) => {
  if (!ctx.session) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "กรุณาเข้าสู่ระบบ" });
  }
  const user = await prisma.user.findUnique({
    where: { id: ctx.session.userId },
    select: { email: true },
  });
  if (!isAffiliateAdmin(user?.email)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "ไม่มีสิทธิ์เข้าถึง" });
  }
  return next({ ctx: { ...ctx, session: ctx.session } });
});

/**
 * Backoffice middleware — เฉพาะ admin ของ "บริษัทหลังบ้าน" (org ที่มี
 * settings.backoffice = true) **ไม่ว่าจะกำลังเลือกบริษัทไหนอยู่** (กฎใน lib/auth/backoffice.ts)
 * ⚠️ procedure ที่ใช้ตัวนี้อ่าน/เขียนข้อมูล **ข้าม org** ได้
 */
const isBackofficeMw = t.middleware(async ({ ctx, next }) => {
  if (!ctx.session) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "กรุณาเข้าสู่ระบบ" });
  }
  // ทางลัด: เลือกบริษัทหลังบ้านอยู่และเป็น admin → ไม่ต้องถาม DB เพิ่ม
  const viaActiveOrg = !!ctx.org && ctx.org.isBackoffice && ctx.org.role === "admin";
  if (!viaActiveOrg && !(await isBackofficeAdmin(ctx.session.userId))) {
    throw new TRPCError({ code: "FORBIDDEN", message: "ไม่มีสิทธิ์เข้าถึง" });
  }
  return next({ ctx: { ...ctx, session: ctx.session } });
});

/** Procedure สำหรับหลังบ้านทีมงาน (จัดการลูกค้าข้ามบริษัท) */
export const backofficeProcedure = t.procedure.use(isBackofficeMw);

/** Procedure restricted to affiliate admins (AFFILIATE_ADMIN_EMAILS). */
export const adminProcedure = t.procedure.use(isAffiliateAdminMw);
