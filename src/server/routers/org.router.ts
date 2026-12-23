// ===========================================
// Aim Expense — Organization Router
// สร้าง org + Google Sheets + Drive + set permissions
// ===========================================

import { docColorError, readDocColor } from "@/lib/doc-color";
import { sessionNames } from "@/lib/user-names";
import { z } from "zod";
import { router, protectedProcedure, orgProcedure } from "../trpc";
import { prisma } from "@/lib/prisma";
import { canWriteGoogleTokens } from "@/lib/google/token-write-guard";
import { GoogleSheetsService } from "../services/google-sheets.service";
import { GoogleDriveService } from "../services/google-drive.service";
import { decryptToken } from "@/lib/google/token-encryption";
import { refreshAccessToken } from "@/lib/google/oauth";
import { encryptToken } from "@/lib/google/token-encryption";
import { getDefaultPermissions } from "@/lib/permissions";
import {
  getSheetsService,
  ensureTabsCached,
  markGoogleConnectionRevoked,
} from "../lib/sheets-context";
import {
  googleNotConnectedError,
  googleRevokedError,
  isGoogleAuthError,
} from "@/lib/google/errors";
import { getAllDocPrefixes, isValidDocPrefix } from "../lib/doc-number";
import { checkBusinessQuota } from "../lib/business-quota";
import { PLAN_LABELS } from "@/lib/plans";
import { TRPCError } from "@trpc/server";
import { isBrandingImageValue } from "@/lib/security/upload-types";

import type { Prisma } from "@prisma/client";
import { readVatRegistered, readReceiptMode, hasSpecialFeature } from "@/lib/org-settings";
import { safeAuditLog } from "@/server/lib/audit";

/**
 * UP-05: โลโก้/ลายเซ็น = รูป PNG/JPG แบบ data URL เท่านั้น (หน้าจอแปลงผ่าน canvas เป็น PNG เสมอ) · "" = ล้าง
 * กันคนเรียก API ตรงใส่ข้อความ/ชนิดอื่น (เช่น SVG) ลงเอกสาร
 */
const brandingImage = z
  .string()
  .max(900_000)
  .refine(isBrandingImageValue, "รูปต้องเป็น PNG หรือ JPG เท่านั้น");

/**
 * Helper: Get valid access token for a user (refresh if expired)
 * ใช้ตอนสร้าง workspace ใหม่ (token ของผู้ใช้เอง — ยังไม่มี org/owner)
 * CO-08: กฎ revoke เดียวกับ sheets-context.getOrgAccessToken —
 *   - เคยเชื่อมต่อแต่ isActive=false → googleRevokedError (ข้อความไทยเดียวกัน)
 *   - refresh แล้ว Google ตอบ invalid_grant → mark revoked + googleRevokedError
 */
async function getValidAccessToken(userId: string): Promise<string> {
  const conn = await prisma.googleConnection.findUnique({
    where: { userId },
  });

  if (!conn) throw googleNotConnectedError();
  if (!conn.isActive) throw googleRevokedError();

  // Check if token is expired (with 5 min buffer)
  const isExpired =
    conn.tokenExpiry &&
    new Date(conn.tokenExpiry).getTime() < Date.now() + 5 * 60 * 1000;

  if (isExpired && conn.refreshToken) {
    try {
      const refreshToken = decryptToken(conn.refreshToken);
      const { accessToken, expiryDate } =
        await refreshAccessToken(refreshToken);

      // Update DB with new token (DEV-01: เครื่อง dev ไม่เขียนทับของเว็บจริง)
      if (canWriteGoogleTokens()) {
        await prisma.googleConnection.update({
          where: { userId },
          data: {
            accessToken: encryptToken(accessToken),
            tokenExpiry: expiryDate ? new Date(expiryDate) : null,
          },
        });
      }

      return accessToken;
    } catch (err) {
      if (isGoogleAuthError(err)) {
        await markGoogleConnectionRevoked(userId, err);
        throw googleRevokedError(err);
      }
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Token หมดอายุ กรุณาเชื่อมต่อ Google ใหม่",
        cause: err,
      });
    }
  }

  return decryptToken(conn.accessToken);
}

export const orgRouter = router({
  /**
   * List all orgs that current user belongs to (for /select-org picker)
   */
  mine: protectedProcedure.query(async ({ ctx }) => {
    const memberships = await prisma.orgMember.findMany({
      where: {
        userId: ctx.session.userId,
        status: "active",
      },
      include: {
        org: {
          select: {
            id: true,
            name: true,
            logoUrl: true,
            slug: true,
            entityType: true,
          },
        },
      },
      orderBy: { createdAt: "asc" },
    });
    return memberships.map((m) => ({
      orgId: m.orgId,
      orgName: m.org.name,
      logoUrl: m.org.logoUrl,
      slug: m.org.slug,
      entityType: m.org.entityType,
      role: m.role,
      joinedAt: m.joinedAt,
    }));
  }),

  /**
   * Set active org (called from /select-org picker)
   * Updates session cookie with new activeOrgId
   */
  setActive: protectedProcedure
    .input(z.object({ orgId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const membership = await prisma.orgMember.findUnique({
        where: {
          orgId_userId: { orgId: input.orgId, userId: ctx.session.userId },
        },
      });
      if (!membership || membership.status !== "active") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "คุณไม่ใช่สมาชิกขององค์กรนี้",
        });
      }

      const { setSessionCookie } = await import("@/lib/auth/session");
      const user = await prisma.user.findUnique({ where: { id: ctx.session.userId } });
      if (!user) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      await setSessionCookie({
        userId: user.id,
        lineUserId: user.lineUserId,
        ...sessionNames(user),
        avatarUrl: user.avatarUrl,
        onboardingStep: user.onboardingStep,
        activeOrgId: input.orgId,
      });

      // Persist to DB too so the LINE webhook (no session cookie) saves to the
      // same active company the user picked on web.
      await prisma.user.update({
        where: { id: user.id },
        data: { activeOrgId: input.orgId },
      });

      return { success: true, orgId: input.orgId };
    }),

  /**
   * Get current org info
   */
  current: orgProcedure.query(async ({ ctx }) => {
    const org = await prisma.organization.findUnique({
      where: { id: ctx.org.orgId },
      include: {
        subscription: true,
        _count: { select: { members: true } },
      },
    });
    return org;
  }),

  /**
   * Get organization details (name, taxId, address, branch)
   * Used by receipt modal to verify buyer info against org data
   */
  get: orgProcedure.query(async ({ ctx }) => {
    const org = await prisma.organization.findUnique({
      where: { id: ctx.org.orgId },
      select: {
        id: true,
        name: true,
        entityType: true,
        taxId: true,
        address: true,
        phone: true,
        branchType: true,
        branchNumber: true,
        settings: true,
      },
    });
    if (!org) {
      throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบองค์กร" });
    }
    const { settings, ...rest } = org;
    return {
      ...rest,
      // ธุรกิจจดทะเบียน VAT หรือไม่ — default true (org เดิมทั้งหมด = มี VAT)
      vatRegistered: readVatRegistered(settings),
      // จด VAT: ออกใบเสร็จรับเงินแยกจากใบกำกับภาษี หรือรวมใบเดียว
      receiptMode: readReceiptMode(settings),
      // DOC-COLOR: สีเอกสารที่เลือก · null = สีเดิม
      docColor: readDocColor(settings),
      // ฟังก์ชันพิเศษที่ทีมงานเปิดให้ผู้ใช้คนนี้ (หลังบ้าน) — ซ่อนปุ่มถ้าไม่ได้สิทธิ์
      canEditReceiptDate: hasSpecialFeature(settings, "receiptDateEdit", ctx.session.userId),
    };
  }),

  /**
   * Get current user's role + permissions in this org
   * Used by frontend to gate UI (e.g. show edit button or readonly view)
   */
  me: orgProcedure.query(({ ctx }) => {
    return {
      userId: ctx.session.userId,
      displayName: ctx.session.displayName,
      documentName: ctx.session.documentName, // ชื่อบนเอกสาร — ค่าเริ่มต้นช่อง "ผู้ขอเบิก"
      orgId: ctx.org.orgId,
      entityType: ctx.org.entityType,
      role: ctx.org.role,
      permissions: ctx.org.permissions,
      eventScope: ctx.org.eventScope,
    };
  }),

  /**
   * Create new organization
   * → สร้าง Google Sheets master template + Drive folder
   * → สร้าง OrgMember (admin) + UserPermission (full access)
   * → สร้าง Subscription (free plan)
   */
  create: protectedProcedure
    .input(
      z.object({
        name: z.string().trim().min(1, "กรุณากรอกชื่อองค์กร").max(200),
        entityType: z.enum(["company", "personal"]).default("company"),
        taxId: z
          .string()
          .trim()
          .regex(/^\d{13}$/, "เลขผู้เสียภาษีต้องเป็นตัวเลข 13 หลัก"),
        branchType: z.enum(["HQ", "Branch"]).default("HQ"),
        branchNumber: z
          .string()
          .trim()
          .regex(/^\d{5}$/, "เลขสาขาต้องเป็นตัวเลข 5 หลัก")
          .default("00000"),
        address: z.string().trim().min(1, "กรุณากรอกที่อยู่").max(500),
        phone: z.string().trim().max(30).nullable().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.userId;

      // Multi-business gate — enforce the per-account business allowance
      const quota = await checkBusinessQuota(userId);
      if (!quota.ok) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            quota.limit === 1
              ? `แผน ${PLAN_LABELS[quota.plan]} สร้างได้ 1 บริษัท — อัปเกรดเป็น Pro เพื่อสร้างบริษัทเพิ่ม`
              : `แผน ${PLAN_LABELS[quota.plan]} สร้างได้สูงสุด ${quota.limit} บริษัท (สร้างไปแล้ว ${quota.current}) — อัปเกรดแผนเพื่อสร้างเพิ่ม`,
        });
      }

      // Individuals (บุคคลธรรมดา) are never juristic branches → always HQ/00000.
      const isPersonal = input.entityType === "personal";
      const branchType = isPersonal ? "HQ" : input.branchType;
      const branchNumber =
        branchType === "HQ" ? "00000" : input.branchNumber;

      // Generate a unique slug from the org name
      const baseSlug =
        input.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 50) || `org-${Date.now()}`;
      let slug = baseSlug;
      for (let attempt = 0; attempt < 5; attempt++) {
        const clash = await prisma.organization.findUnique({
          where: { slug },
        });
        if (!clash) break;
        slug = `${baseSlug.slice(0, 44)}-${Math.random().toString(36).slice(2, 6)}`;
      }

      // Get access token
      const accessToken = await getValidAccessToken(userId);

      // 1. Create Google Sheets master template
      const { spreadsheetId } =
        await GoogleSheetsService.createMasterSheet(accessToken, input.name);

      // 2. Create Google Drive folder
      const driveService = new GoogleDriveService(accessToken);
      const driveFolders = await driveService.createOrgFolder(input.name);
      const driveFolderId = driveFolders.rootId;

      // 3. Seed default banks
      const sheetsService = new GoogleSheetsService(
        accessToken,
        spreadsheetId
      );
      await sheetsService.seedDefaultBanks();

      // 4. Create org + member + permissions + subscription in one transaction
      const org = await prisma.$transaction(async (tx) => {
        // Create organization
        const newOrg = await tx.organization.create({
          data: {
            name: input.name,
            slug,
            ownerId: userId,
            entityType: input.entityType,
            taxId: input.taxId,
            address: input.address,
            phone: input.phone || null,
            branchType,
            branchNumber,
            googleSpreadsheetId: spreadsheetId,
            googleDriveFolderId: driveFolderId,
            driveReceiptsFolderId: driveFolders.receiptsId,
            driveDocumentsFolderId: driveFolders.documentsId,
            driveReportsFolderId: driveFolders.reportsId,
          },
        });

        // Create owner as admin member
        await tx.orgMember.create({
          data: {
            orgId: newOrg.id,
            userId,
            role: "admin",
            status: "active",
            joinedAt: new Date(),
          },
        });

        // Set full permissions for admin
        const adminPerms = getDefaultPermissions("admin");
        await tx.userPermission.create({
          data: {
            orgId: newOrg.id,
            userId,
            ...adminPerms,
          },
        });

        // Auto-enrol in 30-day Pro trial (S26)
        const trialEnds = new Date();
        trialEnds.setDate(trialEnds.getDate() + 30);
        await tx.subscription.create({
          data: {
            orgId: newOrg.id,
            plan: "free",
            status: "active",
            trialPlan: "pro",
            trialStartedAt: new Date(),
            trialEndsAt: trialEnds,
            maxMembers: 5,
            maxEvents: 20,
            scanCredits: 300,
          },
        });

        // Make the new org the user's active org (web + LINE).
        await tx.user.update({
          where: { id: userId },
          data: { activeOrgId: newOrg.id },
        });

        // Audit log
        await tx.auditLog.create({
          data: {
            orgId: newOrg.id,
            userId,
            action: "create",
            entityType: "organization",
            entityRef: newOrg.id,
            summary: `สร้างองค์กร "${input.name}"`,
          },
        });

        return newOrg;
      });

      return {
        success: true,
        orgId: org.id,
        slug: org.slug,
        spreadsheetId,
        driveFolderId,
      };
    }),

  /**
   * Update org settings
   */
  update: orgProcedure
    .input(
      z.object({
        name: z.string().min(1).optional(),
        taxId: z.string().regex(/^\d{13}$/, "เลขผู้เสียภาษีต้องเป็นตัวเลข 13 หลัก").optional(),
        branchType: z.enum(["HQ", "Branch"]).optional(),
        branchNumber: z.string().regex(/^\d{5}$/, "เลขสาขาต้องเป็นตัวเลข 5 หลัก").optional(),
        address: z.string().optional(),
        phone: z.string().optional(),
        // Branding — data-URL images (empty string clears the field).
        logoUrl: brandingImage.nullable().optional(),
        signatureUrl: brandingImage.nullable().optional(),
        signatoryName: z.string().max(120).nullable().optional(),
        // ธุรกิจจดทะเบียน VAT หรือไม่ (เก็บใน settings JSON — ไม่ต้อง migrate)
        vatRegistered: z.boolean().optional(),
        // จด VAT: ออกใบเสร็จรับเงินแยก (separate) หรือรวมกับใบกำกับภาษี (combined)
        receiptMode: z.enum(["separate", "combined"]).optional(),
        // DOC-COLOR: สีเอกสารขาย "#rrggbb" · null = กลับไปใช้สีเดิมของแต่ละเอกสาร
        docColor: z
          .string()
          .refine((v) => !docColorError(v), { message: "สีนี้ใช้กับเอกสารไม่ได้ (อ่อนเกินไปหรือรูปแบบไม่ถูกต้อง)" })
          .nullable()
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Only admin can update
      if (ctx.org.role !== "admin") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "เฉพาะ Admin เท่านั้น",
        });
      }

      // If branchType=HQ, force branchNumber to "00000"
      const { vatRegistered, receiptMode, docColor, ...data } = input;
      if (data.branchType === "HQ") {
        data.branchNumber = "00000";
      }

      // settings JSON: merge เฉพาะ key ที่ส่งมา (ไม่ทับ key อื่น)
      let settings: Prisma.InputJsonObject | undefined;
      if (vatRegistered !== undefined || receiptMode !== undefined || docColor !== undefined) {
        const current = await prisma.organization.findUnique({
          where: { id: ctx.org.orgId },
          select: { settings: true },
        });
        const existing =
          current?.settings && typeof current.settings === "object" && !Array.isArray(current.settings)
            ? (current.settings as Prisma.JsonObject)
            : {};
        // docColor = null → ลบ key (กลับไปใช้สีเดิมของแต่ละเอกสาร)
        const base: Prisma.JsonObject = { ...existing };
        if (docColor === null) delete base.docColor;
        settings = {
          ...base,
          ...(docColor ? { docColor: docColor.toLowerCase() } : {}),
          ...(vatRegistered !== undefined ? { vatRegistered } : {}),
          ...(receiptMode !== undefined ? { receiptMode } : {}),
        } as Prisma.InputJsonObject;
      }

      await prisma.organization.update({
        where: { id: ctx.org.orgId },
        data: { ...data, ...(settings ? { settings } : {}) },
      });

      return { success: true };
    }),

  /**
   * Get current DocNumber prefixes (Customizable from MVP — S22 Q7)
   * Returns { QT, BIL, TI } from Config tab (default = type literal)
   */
  getDocPrefixes: orgProcedure.query(async ({ ctx }) => {
    const sheets = await getSheetsService(ctx.org.orgId);
    return getAllDocPrefixes(sheets);
  }),

  /**
   * Update DocNumber prefixes (admin only)
   * - Validates each prefix: max 8 chars, no spaces, [A-Z0-9/-]
   * - Upserts 3 keys in Config tab
   * - AuditLog entry
   *
   * Note: ห้ามใช้ permissionProcedure — DocPrefix เป็น org-level config
   * ใช้ pattern เดียวกับ org.update (ctx.org.role === "admin" check)
   */
  updateDocPrefixes: orgProcedure
    .input(
      z.object({
        QT: z.string().min(1).max(8),
        BIL: z.string().min(1).max(8),
        TI: z.string().min(1).max(8),
        RC: z.string().min(1).max(8).default("RC"), // ใบเสร็จรับเงิน
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (ctx.org.role !== "admin") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "เฉพาะ Admin เท่านั้น",
        });
      }

      // Validate format
      for (const [key, value] of Object.entries(input)) {
        if (!isValidDocPrefix(value)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `prefix "${key}" ไม่ถูกต้อง (อนุญาตเฉพาะ A-Z 0-9 / - และ max 8 ตัว, ห้ามมี space)`,
          });
        }
      }

      const sheets = await getSheetsService(ctx.org.orgId);

      // Ensure Config tab exists (auto-migrate)
      await ensureTabsCached(sheets, ctx.org.orgId);

      // Upsert 3 keys
      await sheets.setConfig("DOC_PREFIX_QT", input.QT);
      await sheets.setConfig("DOC_PREFIX_BIL", input.BIL);
      await sheets.setConfig("DOC_PREFIX_TI", input.TI);
      await sheets.setConfig("DOC_PREFIX_RC", input.RC);

      await safeAuditLog({
        data: {
          orgId: ctx.org.orgId,
          userId: ctx.session.userId,
          action: "update",
          entityType: "org",
          entityRef: ctx.org.orgId,
          summary: `อัปเดต prefix เลขเอกสาร (QT=${input.QT}, BIL=${input.BIL}, TI=${input.TI}, RC=${input.RC})`,
        },
      });

      return { success: true };
    }),

  /**
   * Delete an organization (owner-only, irreversible).
   * - Only the org owner may delete (not just any admin).
   * - Caller must echo the exact org name to confirm.
   * - All org-scoped rows cascade via schema (members, branches, permissions,
   *   subscription, invitations, audit logs). Google Sheet/Drive are the user's
   *   own files and are intentionally left untouched.
   * - If the deleted org was the active one, the session is repointed to another
   *   membership (or cleared) so the user lands somewhere valid.
   */
  delete: protectedProcedure
    .input(
      z.object({
        orgId: z.string(),
        confirmName: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.userId;

      const org = await prisma.organization.findUnique({
        where: { id: input.orgId },
        select: { id: true, name: true, ownerId: true },
      });
      if (!org) {
        throw new TRPCError({ code: "NOT_FOUND", message: "ไม่พบองค์กร" });
      }
      if (org.ownerId !== userId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "เฉพาะเจ้าของบริษัทเท่านั้นที่ลบได้",
        });
      }
      if (input.confirmName.trim() !== org.name) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "ชื่อยืนยันไม่ตรงกับชื่อบริษัท",
        });
      }

      await prisma.organization.delete({ where: { id: org.id } });

      // If we just deleted the active org, repoint the session to another
      // membership (or clear it) so the next request doesn't 404 on a dead org.
      let nextOrgId: string | null = ctx.session.activeOrgId ?? null;
      if (ctx.session.activeOrgId === org.id) {
        const fallback = await prisma.orgMember.findFirst({
          where: { userId, status: "active" },
          orderBy: { createdAt: "asc" },
          select: { orgId: true },
        });
        nextOrgId = fallback?.orgId ?? null;

        const { setSessionCookie } = await import("@/lib/auth/session");
        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (user) {
          await setSessionCookie({
            userId: user.id,
            lineUserId: user.lineUserId,
            ...sessionNames(user),
            avatarUrl: user.avatarUrl,
            onboardingStep: user.onboardingStep,
            activeOrgId: nextOrgId,
          });
          await prisma.user.update({
            where: { id: user.id },
            data: { activeOrgId: nextOrgId },
          });
        }
      }

      return { success: true, activeOrgId: nextOrgId };
    }),

  /**
   * List org members
   */
  members: orgProcedure.query(async ({ ctx }) => {
    const members = await prisma.orgMember.findMany({
      where: { orgId: ctx.org.orgId },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            fullName: true,
            avatarUrl: true,
          },
        },
      },
      orderBy: { createdAt: "asc" },
    });

    return members;
  }),
});
