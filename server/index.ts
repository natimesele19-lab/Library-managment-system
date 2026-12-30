import "dotenv/config";
import { randomInt, randomUUID } from "node:crypto";
import { mkdir, unlink } from "node:fs/promises";
import path from "node:path";
import bcrypt from "bcryptjs";
import cors from "cors";
import { Readable } from "node:stream";
import express, { type NextFunction, type Request, type RequestHandler, type Response } from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import jwt from "jsonwebtoken";
import { sendNotification, setVapidDetails } from "web-push";
import { v2 as cloudinary, type UploadApiResponse } from "cloudinary";
import multer from "multer";
import { PDFDocument } from "pdf-lib";
import { FormEntity, Prisma, VideoReservationStatus, type PatronType } from "@prisma/client";
import { authenticate, requireAdmin, requirePlatformAdmin, requireStaff, type AuthRequest } from "./auth.js";
import { prisma } from "./prisma.js";
import { sendDailyOverdueReminders } from "./reminders.js";
import {
  getOperationsSettings,
  isWithinQuietHours,
  normalizeOperationsSettings,
} from "./operations-settings.js";
import {
  ethiopianPhoneLookupVariants, generateTemporaryPassword, normalizeEthiopianPhone, passwordResetMessage,
  sendSms, smsLanguage, temporaryPasswordMessage,
} from "./sms.js";
import { currentTenantId, runWithTenant } from "./tenant-context.js";

const app = express();
const port = Number(process.env.PORT || 4000);
const configuredSameSite = process.env.COOKIE_SAME_SITE?.trim().toLowerCase();
const sameSite: "lax" | "strict" | "none" = configuredSameSite === "lax" || configuredSameSite === "strict" || configuredSameSite === "none"
  ? configuredSameSite
  : process.env.NODE_ENV === "production" ? "none" : "lax";
const configuredSecure = process.env.COOKIE_SECURE?.trim().toLowerCase();
const secure = configuredSecure === "true" || configuredSecure === "1"
  ? true
  : configuredSecure === "false" || configuredSecure === "0"
    ? false
    : process.env.NODE_ENV === "production";
const cookieOptions = {
  httpOnly: true,
  secure,
  sameSite,
  path: "/",
};
function setAuthCookie(res: Response, token: string, maxAge = 8 * 60 * 60 * 1000) {
  res.cookie("library_auth", token, { ...cookieOptions, maxAge });
}
function setPurposeCookie(res: Response, name: "library_reset" | "library_setup", token: string) {
  res.cookie(name, token, { ...cookieOptions, maxAge: 10 * 60 * 1000 });
}
const uploadDirectory = path.resolve(process.env.UPLOAD_DIR || "uploads");
const cloudinaryConfigured = Boolean(
  process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET,
);
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME || "",
  api_key: process.env.CLOUDINARY_API_KEY || "",
  api_secret: process.env.CLOUDINARY_API_SECRET || "",
  secure: true,
});
const allowedOrigins = new Set([
  "http://localhost:5173",
  "http://localhost:3000",
  "http://127.0.0.1:5173",
  "http://127.0.0.1:3000",
  ...(process.env.CLIENT_ORIGIN || "").split(",").map((origin) => origin.trim()).filter(Boolean),
]);
const defaultFinePerDay = Number(process.env.FINE_PER_DAY || 5);
const platformName = "Libra";
const defaultInstitutionName = "Yeka D/M/K/Mihret School";
const defaultBrandColors = { primary: "#315d49", secondary: "#d2a66a" };
const defaultPlatformCustomization = {
  id: "global",
  palette: "forest",
  fontScale: "normal",
  defaultPlan: "standard",
  maxBooks: 1000,
  maxMembers: 500,
  maxStorageMb: 5120,
};
const platformPaletteIds = new Set([
  "forest", "ocean", "amethyst", "berry", "coral", "cobalt", "teal", "emerald",
  "rose", "amber", "slate", "indigo", "turquoise", "olive", "charcoal",
]);
const asyncRoute = (handler: (req: AuthRequest, res: Response) => Promise<unknown>) =>
  (req: AuthRequest, res: Response, next: NextFunction) => { void handler(req, res).catch(next); };
const vapidConfiguration = () => ({
  publicKey: process.env.VAPID_PUBLIC_KEY?.trim() || "",
  privateKey: process.env.VAPID_PRIVATE_KEY?.trim() || "",
  subject: process.env.VAPID_SUBJECT?.trim() || "",
});
type PushPayload = { title: string; body: string; url?: string };
async function sendSchoolPush(schoolId: string, target: Prisma.PushSubscriptionWhereInput, payload: PushPayload): Promise<void> {
  const operations = await getOperationsSettings(schoolId);
  if (!operations.pushNotifications || isWithinQuietHours(operations)) return;
  const vapid = vapidConfiguration();
  if (!vapid.publicKey || !vapid.privateKey || !vapid.subject) {
    console.warn("Web Push is disabled because VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, or VAPID_SUBJECT is missing.");
    return;
  }
  try {
    setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
    const subscriptions = await prisma.pushSubscription.findMany({ where: { schoolId, ...target } });
    await Promise.all(subscriptions.map(async (subscription) => {
      try {
        await sendNotification({
          endpoint: subscription.endpoint,
          keys: { p256dh: subscription.p256dh, auth: subscription.auth },
        }, JSON.stringify({ ...payload, icon: "/library-icon.svg" }));
      } catch (error) {
        const statusCode = error && typeof error === "object" && "statusCode" in error &&
          typeof error.statusCode === "number" ? error.statusCode : undefined;
        if (statusCode === 404 || statusCode === 410) {
          await prisma.pushSubscription.deleteMany({ where: { id: subscription.id, schoolId } });
        } else {
          console.error("Web Push delivery failed.", { schoolId, statusCode });
        }
      }
    }));
  } catch (error) {
    console.error("Unable to send school Web Push notification.", { schoolId, error });
  }
}
async function notifyNewReservation(schoolId: string, patronId: string, itemKind: string, itemTitle: string): Promise<void> {
  try {
    const [patron, school] = await Promise.all([
      prisma.patron.findUnique({ where: { id: patronId }, select: { name: true } }),
      prisma.tenant.findUnique({ where: { id: schoolId }, select: { name: true } }),
    ]);
    await sendSchoolPush(schoolId, { role: { in: ["ADMIN", "LIBRARIAN"] } }, {
      title: "New reservation request",
      body: `${itemKind} "${itemTitle}" was requested by ${patron?.name || "a borrower"} at ${school?.name || "your school"}.`,
      url: "/",
    });
  } catch (error) {
    console.error("Unable to prepare reservation push notification.", { schoolId, error });
  }
}
async function notifyReservationStatus(
  schoolId: string,
  userId: string | undefined,
  status: "RESERVED" | "CANCELLED",
  itemTitle: string,
): Promise<void> {
  if (!userId) return;
  try {
    const school = await prisma.tenant.findUnique({ where: { id: schoolId }, select: { name: true } });
    const approved = status === "RESERVED";
    await sendSchoolPush(schoolId, { userId }, {
      title: approved ? "Reservation approved" : "Reservation cancelled",
      body: `Your reservation for "${itemTitle}" was ${approved ? "approved" : "cancelled"} at ${school?.name || "your school"}.`,
      url: "/",
    });
  } catch (error) {
    console.error("Unable to prepare reservation status push notification.", { schoolId, error });
  }
}

async function sendOverdueBookPushNotifications(schoolId: string): Promise<number> {
  const operations = await getOperationsSettings(schoolId);
  if (!operations.overdueAlerts || !operations.pushNotifications || isWithinQuietHours(operations)) return 0;
  const vapid = vapidConfiguration();
  if (!vapid.publicKey || !vapid.privateKey || !vapid.subject) return 0;

  const subscriptions = await prisma.pushSubscription.findMany({
    where: { schoolId, userId: { not: null } },
    select: { userId: true },
  });
  const subscribedUserIds = new Set(subscriptions.flatMap(({ userId }) => userId ? [userId] : []));
  if (!subscribedUserIds.size) return 0;

  const now = new Date();
  const reminderDay = now.toISOString().slice(0, 10);
  const reminderCutoff = new Date(now);
  reminderCutoff.setUTCHours(0, 0, 0, 0);
  reminderCutoff.setUTCDate(reminderCutoff.getUTCDate() - operations.gracePeriodDays);
  const items = await prisma.loanItem.findMany({
    where: {
      tenantId: schoolId,
      bookId: { not: null },
      returnedAt: null,
      loan: {
        is: {
          tenantId: schoolId,
          status: "ACTIVE",
          dueDate: { lt: reminderCutoff },
          patron: {
            is: {
              tenantId: schoolId,
              account: { is: { tenantId: schoolId, active: true } },
            },
          },
        },
      },
    },
    select: {
      loanId: true,
      book: { select: { title: true } },
      loan: {
        select: {
          dueDate: true,
          borrowerType: true,
          patron: { select: { account: { select: { id: true } } } },
        },
      },
    },
  });

  const itemsByLoan = new Map<string, typeof items>();
  for (const item of items) {
    const userId = item.loan.patron.account?.id;
    if (!userId || !subscribedUserIds.has(userId)) continue;
    const loanItems = itemsByLoan.get(item.loanId) || [];
    loanItems.push(item);
    itemsByLoan.set(item.loanId, loanItems);
  }

  let sent = 0;
  for (const [loanId, loanItems] of itemsByLoan) {
    const dueDate = loanItems[0].loan.dueDate;
    try {
      await prisma.overduePushNotification.create({
        data: { tenantId: schoolId, loanId, reminderDay, dueDate },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") continue;
      throw error;
    }

    const userId = loanItems[0].loan.patron.account!.id;
    const titles = loanItems.map(({ book }) => book?.title || "Untitled book");
    const due = dueDate.toISOString().slice(0, 10);
    const bookDescription = titles.length === 1
      ? `"${titles[0]}" was due ${due} and is now overdue.`
      : `${titles.length} books are overdue: ${titles.slice(0, 3).map((title) => `"${title}"`).join(", ")}${titles.length > 3 ? ` and ${titles.length - 3} more` : ""}. Due date: ${due}.`;
    await sendSchoolPush(schoolId, { userId }, {
      title: `${loanItems[0].loan.borrowerType === "TEACHER" ? "Teacher borrowing" : "Student borrowing"} overdue`,
      body: bookDescription,
      url: "/?tab=loans",
    });
    sent += 1;
  }
  return sent;
}

async function runDailyOverdueNotifications(schoolId: string) {
  const [email, pushSent] = await Promise.all([
    sendDailyOverdueReminders(schoolId),
    sendOverdueBookPushNotifications(schoolId),
  ]);
  return { ...email, pushSent };
}
const settingsRoute = (handler: (req: AuthRequest, res: Response) => Promise<unknown>) =>
  (req: AuthRequest, res: Response, next: NextFunction) => {
    void handler(req, res).catch((error: unknown) => {
      if (res.headersSent) { next(error); return; }
      if (error instanceof ApiError) {
        res.status(error.status).json({ error: error.message });
        return;
      }
      console.error(`Library settings request failed (${req.method} ${req.path}).`, error);
      res.status(500).json({
        error: error instanceof Error ? error.message : String(error),
      });
    });
  };
type LibrarySettingsRecord = Awaited<ReturnType<typeof prisma.librarySetting.findUnique>>;
function isMissingLibrarySettingColumn(error: unknown): error is Prisma.PrismaClientKnownRequestError {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2022";
}
function logLibrarySettingsSchemaMismatch(error: Prisma.PrismaClientKnownRequestError, tenantId: string): void {
  console.error(
    "LibrarySetting schema mismatch (Prisma P2022). Apply pending migrations with `npx prisma migrate deploy`.",
    { tenantId, column: error.meta?.column },
  );
}
function parseBrandColors(value: string | null | undefined): { primary: string; secondary: string } {
  if (!value) return defaultBrandColors;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaultBrandColors;
    const colors = parsed as Record<string, unknown>;
    const validColor = (color: unknown) =>
      typeof color === "string" && /^#[\da-f]{6}$/i.test(color) ? color.toLowerCase() : null;
    const primary = validColor(colors.primary);
    const secondary = validColor(colors.secondary);
    return primary && secondary ? { primary, secondary } : defaultBrandColors;
  } catch {
    return defaultBrandColors;
  }
}
async function readLibrarySettings(tenantId: string): Promise<{ settings: LibrarySettingsRecord; schemaMismatch: boolean }> {
  try {
    return { settings: await prisma.librarySetting.findUnique({ where: { tenantId } }), schemaMismatch: false };
  } catch (error) {
    if (!isMissingLibrarySettingColumn(error)) throw error;
    logLibrarySettingsSchemaMismatch(error, tenantId);
    return { settings: null, schemaMismatch: true };
  }
}
async function fallbackInstitutionName(tenantId: string): Promise<string> {
  if (tenantId === "default") return defaultInstitutionName;
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } });
  return tenant?.name.trim() || "Libra";
}
const resolveInstitutionName = async (storedName: string | null | undefined, tenantId = currentTenantId()): Promise<string> => {
  const existingName = storedName?.trim();
  if (tenantId && (!existingName || existingName === "Libra")) {
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } });
    const institutionName = tenantId === "default"
      ? defaultInstitutionName
      : tenant?.name.trim();
    if (tenantId === "default" && tenant && tenant.name !== institutionName) {
      await prisma.tenant.update({ where: { id: tenantId }, data: { name: institutionName } });
    }
    if (institutionName) {
      await prisma.librarySetting.upsert({
        where: { tenantId },
        create: { tenantId, libraryName: institutionName },
        update: { libraryName: institutionName },
      });
      return institutionName;
    }
  }
  return existingName || "Libra";
};
const platformRoute = (handler: (req: AuthRequest, res: Response) => Promise<unknown>) =>
  asyncRoute((req, res) => runWithTenant(null, () => handler(req, res)));
const tenantRoute = (tenantId: string, handler: RequestHandler): RequestHandler =>
  (req, res, next) => runWithTenant(tenantId, () => handler(req, res, next));

app.disable("x-powered-by");
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.has(origin)) {
      callback(null, true);
      return;
    }
    callback(new Error(`Origin ${origin} is not allowed by CORS.`));
  },
  credentials: true,
}));
app.use(express.json({ limit: "1mb" }));
app.use("/api/auth/login", rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false }));
app.use("/api/auth/password-reset/request", rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false }));
app.use("/api/auth/password-reset/verify", rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false }));
app.use("/api/auth/password-reset/complete", rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false }));
app.use("/api/auth/first-login-change", rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false }));
app.use("/api/admin/change-password", rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false }));
app.use("/api/portal/change-password", rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false }));
app.use("/api/platform/profile", rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false }));
app.use(["/api/auth", "/api/admin/change-password", "/api/portal/change-password"], (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
app.post("/api/auth/logout", (_req, res) => {
  res.clearCookie("library_auth", cookieOptions);
  res.clearCookie("library_reset", cookieOptions);
  res.clearCookie("library_setup", cookieOptions);
  res.json({ message: "Signed out." });
});
app.use("/api/public", (req: Request, res: Response, next: NextFunction) => {
  const tenantId = req.header("x-tenant-id")?.trim() || "default";
  void prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true, active: true } }).then((tenant) => {
    if (!tenant?.active) {
      res.status(404).json({ error: "The requested school is unavailable." });
      return;
    }
    runWithTenant(tenant.id, next);
  }).catch(next);
});
app.get("/api/public/settings", settingsRoute(async (_req, res) => {
  const tenantId = currentTenantId() ?? "default";
  const { settings, schemaMismatch } = await readLibrarySettings(tenantId);
  const libraryName = schemaMismatch
    ? await fallbackInstitutionName(tenantId)
    : await resolveInstitutionName(settings?.libraryName, tenantId);
  res.json({
    libraryName,
    appTitle: settings?.appTitle || "Library Management",
    logoUrl: settings?.logoUrl || "",
    landingTitle: settings?.landingTitle || "A brighter way to discover your next favorite book.",
    heroSubtitle: settings?.heroSubtitle || "One welcoming place to explore, borrow, and manage your library.",
    aboutTitle: settings?.aboutTitle || "A library that moves with you.",
    aboutText: settings?.aboutText || "Bring your collection, readers, and everyday library work together in one thoughtful digital space.",
    featuresTitle: settings?.featuresTitle || "Everything your library needs.",
    catalogTitle: settings?.catalogTitle || "Find your next read.",
    contactTitle: settings?.contactTitle || "Let’s stay in touch.",
    contactPhone: settings?.contactPhone || "",
    contactEmail: settings?.contactEmail || "",
    announcement: settings?.announcement || "",
    footerCopyright: settings?.footerCopyright || "MADE BY NATNAEL MESELE",
    landingColors: parseBrandColors(settings?.landingColors),
    loginColors: parseBrandColors(settings?.loginColors),
    defaultLanguage: settings?.defaultLanguage || "en",
    finePerDay: settings?.finePerDay ?? defaultFinePerDay,
    englishText: settings ? JSON.parse(settings.englishText) : {},
    amharicText: settings ? JSON.parse(settings.amharicText) : {},
    omText: settings ? JSON.parse(settings.omText) : {},
  });
}));
app.get("/api/public/catalog", asyncRoute(async (_req, res) => {
  const books = await prisma.book.findMany({
    take: 6,
    orderBy: { updatedAt: "desc" },
    select: { id: true, title: true, author: true, category: true, publishedYear: true, availableCopies: true },
  });
  res.json(books);
}));
app.get("/api/public/customization", asyncRoute(async (_req, res) => {
  const customization = await prisma.platformCustomization.findUnique({ where: { id: "global" } });
  res.json(customization ?? defaultPlatformCustomization);
}));
const passwordResetRequestMessage = "If an active account is registered with that phone number, a verification code has been sent.";
async function findMemberUsersForPhone(phone: string) {
  const patrons = await prisma.patron.findMany({
    where: { active: true, phone: { contains: phone.slice(-3) }, account: { isNot: null } },
    include: { account: { include: { patron: { select: { id: true, name: true, type: true, active: true } } } } },
  });
  return [...new Map(patrons.flatMap(({ phone: storedPhone, account }) =>
    account?.active && account.role === "MEMBER" && normalizeEthiopianPhone(storedPhone) === phone
      ? [[account.id, account]]
      : [],
  )).values()];
}

app.post("/api/auth/password-reset/request", asyncRoute(async (req, res) => {
  const phone = normalizeEthiopianPhone(req.body?.phone);
  if (!phone) {
    res.status(400).json({ error: "Enter a valid Ethiopian mobile number." });
    return;
  }
  const users = await findMemberUsersForPhone(phone);
  if (users.length === 1) {
    const user = users[0];
    const existing = await prisma.passwordResetChallenge.findUnique({ where: { userId: user.id } });
    if (!existing || Date.now() - existing.createdAt.getTime() >= 60_000) {
      const code = String(randomInt(100000, 1000000));
      const now = new Date();
      const challenge = await prisma.passwordResetChallenge.upsert({
        where: { userId: user.id },
        create: { userId: user.id, codeHash: await bcrypt.hash(code, 10), expiresAt: new Date(now.getTime() + 10 * 60_000) },
        update: {
          codeHash: await bcrypt.hash(code, 10),
          expiresAt: new Date(now.getTime() + 10 * 60_000),
          attempts: 0,
          verifiedAt: null,
          createdAt: now,
        },
      });
      if (!(await sendSms(phone, passwordResetMessage(code, smsLanguage(req.body?.language))))) {
        await prisma.passwordResetChallenge.deleteMany({ where: { id: challenge.id, userId: user.id } });
      }
    }
  }
  res.status(202).json({ message: passwordResetRequestMessage });
}));

app.post("/api/auth/password-reset/verify", asyncRoute(async (req, res) => {
  const phone = normalizeEthiopianPhone(req.body?.phone);
  const code = req.body?.code;
  if (!phone || typeof code !== "string" || !/^\d{6}$/.test(code)) {
    res.status(400).json({ error: "Enter a valid phone number and six-digit code." });
    return;
  }
  const users = await findMemberUsersForPhone(phone);
  const user = users.length === 1 ? users[0] : undefined;
  const challenge = user
    ? await prisma.passwordResetChallenge.findUnique({ where: { userId: user.id } })
    : null;
  if (!user || !challenge || challenge.expiresAt <= new Date() || challenge.attempts >= 5 ||
      !(await bcrypt.compare(code, challenge.codeHash))) {
    if (user && challenge && challenge.expiresAt > new Date() && challenge.attempts < 5) {
      const attempts = challenge.attempts + 1;
      if (attempts >= 5) {
        await prisma.passwordResetChallenge.deleteMany({ where: { id: challenge.id, userId: user.id } });
      } else {
        await prisma.passwordResetChallenge.update({
          where: { id: challenge.id },
          data: { attempts },
        });
      }
    }
    res.status(400).json({ error: "The verification code is invalid or expired." });
    return;
  }
  await prisma.passwordResetChallenge.update({
    where: { id: challenge.id },
    data: { verifiedAt: new Date() },
  });
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error("JWT_SECRET must contain at least 32 characters.");
  const resetToken = jwt.sign(
    { purpose: "password-reset", challengeId: challenge.id },
    secret,
    { subject: user.id, expiresIn: "10m", issuer: "library-management" },
  );
  setPurposeCookie(res, "library_reset", resetToken);
  res.json({ message: "Verification complete." });
}));

app.post("/api/auth/password-reset/complete", asyncRoute(async (req, res) => {
  const resetToken = req.header("cookie")?.split(";").map((entry) => entry.trim()).find((entry) => entry.startsWith("library_reset="));
  const cookieResetToken = resetToken ? decodeURIComponent(resetToken.slice("library_reset=".length)) : "";
  const { newPassword } = req.body as { newPassword?: unknown };
  if (!cookieResetToken || typeof newPassword !== "string" ||
      newPassword.length < 6 || Buffer.byteLength(newPassword, "utf8") > 72) {
    res.status(400).json({ error: "Choose a password with at least 6 characters and no more than 72 UTF-8 bytes." });
    return;
  }
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error("JWT_SECRET must contain at least 32 characters.");
  let claims: { sub?: string; purpose?: string; challengeId?: string };
  try {
    claims = jwt.verify(cookieResetToken, secret, { issuer: "library-management" }) as typeof claims;
  } catch {
    res.status(400).json({ error: "The password reset session is invalid or expired. Request a new code." });
    return;
  }
  if (claims.purpose !== "password-reset" || !claims.sub || !claims.challengeId) {
    res.status(400).json({ error: "The password reset session is invalid or expired. Request a new code." });
    return;
  }
  const challenge = await prisma.passwordResetChallenge.findUnique({ where: { id: claims.challengeId } });
  if (!challenge || challenge.userId !== claims.sub || !challenge.verifiedAt || challenge.expiresAt <= new Date()) {
    res.status(400).json({ error: "The password reset session is invalid or expired. Request a new code." });
    return;
  }
  const passwordHash = await bcrypt.hash(newPassword, 12);
  await prisma.$transaction(async (transaction) => {
    const consumed = await transaction.passwordResetChallenge.deleteMany({
      where: {
        id: challenge.id,
        userId: claims.sub,
        verifiedAt: { not: null },
        expiresAt: { gt: new Date() },
      },
    });
    if (consumed.count !== 1) throw new ApiError(400, "The password reset session is invalid or expired.");
    const updated = await transaction.user.updateMany({
      where: { id: claims.sub, role: "MEMBER", active: true, patron: { is: { active: true } } },
      data: { passwordHash, mustChangePassword: false },
    });
    if (updated.count !== 1) throw new ApiError(400, "The password reset session is invalid or expired.");
  });
  res.clearCookie("library_reset", cookieOptions);
  res.json({ message: "Password reset successfully. You can now sign in." });
}));

app.post("/api/auth/login", asyncRoute(async (req, res) => {
  const { identifier, email, password, mode } = req.body as { identifier?: unknown; email?: unknown; password?: unknown; mode?: unknown };
  const loginIdentifier = typeof identifier === "string" ? identifier.trim() : typeof email === "string" ? email.trim() : "";
  if (!loginIdentifier || typeof password !== "string" || !password ||
      (mode !== undefined && mode !== "member" && mode !== "staff")) {
    res.status(400).json({ error: "A valid login identifier and password are required." });
    return;
  }
  const normalizedEmail = loginIdentifier.toLowerCase();
  const normalizedPhone = normalizeEthiopianPhone(loginIdentifier);
  const phoneIdentifiers = normalizedPhone ? ethiopianPhoneLookupVariants(normalizedPhone) : [loginIdentifier];
  const memberCandidates = mode !== "staff"
    ? [
      ...(await prisma.patron.findMany({
        where: { active: true, account: { isNot: null }, OR: [
          { memberCode: loginIdentifier },
          { email: normalizedEmail },
          { phone: { in: phoneIdentifiers } },
        ] },
        include: { account: { include: { patron: { select: { id: true, name: true, type: true, active: true } } } } },
      })).flatMap((patron) => patron.account ? [patron.account] : []),
      ...(normalizedPhone ? await findMemberUsersForPhone(normalizedPhone) : []),
    ]
    : [];
  const staffCandidates = mode !== "member"
    ? await prisma.user.findMany({
      where: { OR: [
        { email: normalizedEmail },
        { username: normalizedEmail },
      ] },
      include: { patron: { select: { id: true, name: true, type: true, active: true } } },
    })
    : [];
  const candidates = [...new Map([...staffCandidates, ...memberCandidates]
    .map((candidate) => [candidate.id, candidate])).values()];
  let user: (typeof candidates)[number] | undefined;
  for (const candidate of candidates) {
    if (candidate.active && await bcrypt.compare(password, candidate.passwordHash)) {
      user = candidate;
      break;
    }
  }
  if (!user) {
    res.status(401).json({ error: "Email or password is incorrect." });
    return;
  }
  if ((mode === "member" && user.role !== "MEMBER") || (mode === "staff" && user.role === "MEMBER")) {
    res.status(401).json({ error: "Email or password is incorrect." });
    return;
  }
  if (user.role !== "SUPER_ADMIN") {
    const tenant = user.tenantId
      ? await prisma.tenant.findUnique({ where: { id: user.tenantId }, select: { active: true } })
      : null;
    if (!tenant?.active) {
      res.status(401).json({ error: "Email or password is incorrect." });
      return;
    }
  }
  if (user.role === "MEMBER" && (!user.patron?.active || !user.patronId)) {
    res.status(401).json({ error: "Email or password is incorrect." });
    return;
  }
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error("JWT_SECRET must contain at least 32 characters.");
  if (user.mustChangePassword) {
    const setupToken = jwt.sign({ purpose: "first-login" }, secret, {
      subject: user.id, expiresIn: "15m", issuer: "library-management",
    });
    setPurposeCookie(res, "library_setup", setupToken);
    res.json({ mustChangePassword: true });
    return;
  }
  const token = jwt.sign({ role: user.role }, secret, { subject: user.id, expiresIn: "8h", issuer: "library-management" });
  setAuthCookie(res, token);
  res.json({ user: {
    id: user.id, name: user.patron?.name || user.name, username: user.username || undefined, email: user.email, role: user.role,
    tenantId: user.tenantId, patronId: user.patronId || undefined, patronType: user.patron?.type, mustChangePassword: false,
  } });
}));

app.post("/api/auth/first-login-change", asyncRoute(async (req, res) => {
  const setupCookie = req.header("cookie")?.split(";").map((entry) => entry.trim()).find((entry) => entry.startsWith("library_setup="));
  const setupToken = setupCookie ? decodeURIComponent(setupCookie.slice("library_setup=".length)) : "";
  const { newPassword } = req.body as { newPassword?: unknown };
  if (!setupToken || typeof newPassword !== "string" ||
      newPassword.length < 6 || Buffer.byteLength(newPassword, "utf8") > 72) {
    res.status(400).json({ error: "Choose a password with at least 6 characters and no more than 72 UTF-8 bytes." });
    return;
  }
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error("JWT_SECRET must contain at least 32 characters.");
  let claims: { sub?: string; purpose?: string };
  try {
    claims = jwt.verify(setupToken, secret, { issuer: "library-management" }) as typeof claims;
  } catch {
    res.status(400).json({ error: "The first-login session is invalid or expired. Sign in again." });
    return;
  }
  if (claims.purpose !== "first-login" || !claims.sub) {
    res.status(400).json({ error: "The first-login session is invalid or expired. Sign in again." });
    return;
  }
  const passwordHash = await bcrypt.hash(newPassword, 12);
  const changed = await prisma.user.updateMany({
    where: { id: claims.sub, mustChangePassword: true, active: true },
    data: { passwordHash, mustChangePassword: false },
  });
  if (changed.count !== 1) {
    res.status(400).json({ error: "The first-login session is invalid or expired. Sign in again." });
    return;
  }
  const user = await prisma.user.findUnique({
    where: { id: claims.sub },
    include: { patron: { select: { name: true, type: true } } },
  });
  if (!user) { res.status(404).json({ error: "Account not found." }); return; }
  const token = jwt.sign({ role: user.role }, secret, { subject: user.id, expiresIn: "8h", issuer: "library-management" });
  setAuthCookie(res, token);
  res.clearCookie("library_setup", cookieOptions);
  res.json({
    user: {
      id: user.id, name: user.patron?.name || user.name, username: user.username || undefined, email: user.email,
      role: user.role, tenantId: user.tenantId, patronId: user.patronId || undefined,
      patronType: user.patron?.type, mustChangePassword: false,
    },
  });
}));

app.use("/api", authenticate, (req: AuthRequest, res: Response, next: NextFunction) => {
  const platformRequest = req.path.startsWith("/platform/");
  if (req.user?.role === "SUPER_ADMIN" && !platformRequest && req.path !== "/auth/me" && !req.tenantId) {
    res.status(403).json({ error: "Select a school before opening school management tools." });
    return;
  }
  runWithTenant(req.tenantId ?? null, () => {
    if (req.user?.role !== "MEMBER") { next(); return; }
    const memberRead = req.method === "GET" && (
      ["/books", "/books/categories", "/exam-sheets", "/auth/me", "/portal/me", "/portal/loans", "/portal/reservations", "/portal/video-reservation-notifications", "/media", "/push/vapid-public-key", "/grade-sections", "/video-reservations", "/video-reservations/availability"].includes(req.path) ||
      /^\/(books|exam-sheets)\/[^/]+\/file$/.test(req.path) ||
      /^\/media\/[^/]+\/file$/.test(req.path)
    );
    const memberReservation = req.method === "POST" &&
      (req.path === "/portal/reservations" || /^\/portal\/reservations\/[^/]+\/cancel$/.test(req.path));
    const memberPushSubscription = (req.method === "POST" || req.method === "DELETE") &&
      req.path === "/push/subscriptions";
    const memberPasswordChange = req.method === "POST" && req.path === "/portal/change-password";
    const memberVideoReservation = ["POST", "PATCH", "DELETE"].includes(req.method) &&
      (/^\/video-reservations(?:\/[^/]+(?:\/review)?)?$/.test(req.path));
    if (memberRead || memberReservation || memberPushSubscription || memberPasswordChange || memberVideoReservation) { next(); return; }
    res.status(403).json({ error: "This account cannot access staff library operations." });
  });
});

app.get("/api/push/vapid-public-key", asyncRoute(async (_req, res) => {
  const vapid = vapidConfiguration();
  const configured = Boolean(vapid.publicKey && vapid.privateKey && vapid.subject);
  res.json({ publicKey: configured ? vapid.publicKey : null, configured });
}));

app.post("/api/push/subscriptions", asyncRoute(async (req, res) => {
  const schoolId = req.tenantId;
  const endpoint = typeof req.body.endpoint === "string" ? req.body.endpoint.trim() : "";
  const keys = req.body.keys as Record<string, unknown> | undefined;
  const p256dh = typeof keys?.p256dh === "string" ? keys.p256dh.trim() : "";
  const auth = typeof keys?.auth === "string" ? keys.auth.trim() : "";
  let validEndpoint = false;
  try {
    validEndpoint = new URL(endpoint).protocol === "https:";
  } catch {
    validEndpoint = false;
  }
  if (!schoolId || !req.user || !validEndpoint || endpoint.length > 2048 || !p256dh || !auth) {
    res.status(400).json({ error: "A valid Web Push endpoint and subscription keys are required." });
    return;
  }
  const existing = await prisma.pushSubscription.findUnique({
    where: { endpoint },
    select: { id: true, schoolId: true },
  });
  if (existing && existing.schoolId !== schoolId) {
    res.status(409).json({ error: "This push endpoint is already registered to another school." });
    return;
  }
  const data = { endpoint, p256dh, auth, schoolId, userId: req.user.id, role: req.user.role };
  if (existing) {
    await prisma.pushSubscription.update({ where: { id: existing.id, schoolId }, data });
  } else {
    await prisma.pushSubscription.create({ data });
  }
  res.status(204).end();
}));

app.delete("/api/push/subscriptions", asyncRoute(async (req, res) => {
  const schoolId = req.tenantId;
  const endpoint = typeof req.body.endpoint === "string" ? req.body.endpoint.trim() : "";
  if (!schoolId || !req.user || !endpoint) {
    res.status(400).json({ error: "A push endpoint is required." });
    return;
  }
  await prisma.pushSubscription.deleteMany({ where: { endpoint, schoolId, userId: req.user.id } });
  res.status(204).end();
}));

app.get("/api/auth/me", asyncRoute(async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id }, include: { patron: { select: { name: true, type: true } } },
  });
  if (!user) { res.status(401).json({ error: "Account not found." }); return; }
  res.json({
    id: user.id, name: user.patron?.name || user.name, username: user.username || undefined, email: user.email,
    role: user.role, tenantId: user.tenantId, patronId: user.patronId || undefined,
    patronType: user.patron?.type, mustChangePassword: user.mustChangePassword,
  });
}));

const changeAdminPassword = asyncRoute(async (req, res) => {
  try {
    const body: unknown = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      res.status(400).json({ error: "A valid password change request is required." });
      return;
    }
    const { currentPassword, newPassword } = body as { currentPassword?: unknown; newPassword?: unknown };
    if (typeof currentPassword !== "string" || !currentPassword ||
        typeof newPassword !== "string" || newPassword.length < 6 ||
        Buffer.byteLength(newPassword, "utf8") > 72) {
      res.status(400).json({ error: "Enter your current password and a new password of at least 6 characters and no more than 72 UTF-8 bytes." });
      return;
    }
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: { id: true, passwordHash: true },
    });
    if (!user) {
      res.status(404).json({ error: "Account not found." });
      return;
    }
    if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
      res.status(400).json({ error: "Current password is incorrect." });
      return;
    }
    if (currentPassword === newPassword) {
      res.status(400).json({ error: "The new password must differ from the current password." });
      return;
    }
    const passwordHash = await bcrypt.hash(newPassword, 12);
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash, mustChangePassword: false } });
    await audit(req, "UPDATE", req.user?.role === "MEMBER" ? "MEMBER_PASSWORD" : "ADMIN_PASSWORD", user.id);
    res.json({ message: "Password updated successfully." });
  } catch (error) {
    console.error(`Account password change failed (${req.method} ${req.path}).`, error);
    res.status(500).json({ error: "Unable to change password. Please try again." });
  }
});

app.route("/api/admin/change-password")
  .post(requireAdmin, changeAdminPassword)
  .put(requireAdmin, changeAdminPassword);
app.post("/api/portal/change-password", changeAdminPassword);

app.get("/api/platform/profile", requirePlatformAdmin, asyncRoute(async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: { id: true, username: true, email: true, role: true },
  });
  if (!user || user.role !== "SUPER_ADMIN") { res.status(404).json({ error: "Platform owner account not found." }); return; }
  res.json({ id: user.id, username: user.username || "", email: user.email });
}));

app.put("/api/platform/profile", requirePlatformAdmin, asyncRoute(async (req, res) => {
  const body = req.body as { username?: unknown; email?: unknown; currentPassword?: unknown };
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      typeof body.username !== "string" || !/^[A-Za-z0-9._-]{3,32}$/.test(body.username.trim()) ||
      typeof body.email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim()) || body.email.trim().length > 254 ||
      typeof body.currentPassword !== "string" || !body.currentPassword) {
    res.status(400).json({ error: "Enter a valid username, email address, and current password." });
    return;
  }
  const user = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { id: true, name: true, email: true, passwordHash: true, role: true } });
  if (!user || user.role !== "SUPER_ADMIN") { res.status(404).json({ error: "Platform owner account not found." }); return; }
  if (!(await bcrypt.compare(body.currentPassword, user.passwordHash))) {
    res.status(400).json({ error: "Current password is incorrect." });
    return;
  }
  const username = body.username.trim().toLowerCase();
  const email = body.email.trim().toLowerCase();
  try {
    const updated = await prisma.user.update({ where: { id: user.id }, data: { username, email }, select: { id: true, username: true, email: true } });
    await audit(req, "UPDATE", "PLATFORM_OWNER_PROFILE", user.id);
    res.json({ id: updated.id, username: updated.username, email: updated.email });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      res.status(409).json({ error: "That username or email address is already in use." });
      return;
    }
    throw error;
  }
}));

app.put("/api/platform/profile/password", requirePlatformAdmin, asyncRoute(async (req, res) => {
  const body = req.body as { currentPassword?: unknown; newPassword?: unknown };
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      typeof body.currentPassword !== "string" || !body.currentPassword ||
      typeof body.newPassword !== "string" || body.newPassword.length < 6 || Buffer.byteLength(body.newPassword, "utf8") > 72) {
    res.status(400).json({ error: "Enter your current password and a new password of at least 6 characters and no more than 72 UTF-8 bytes." });
    return;
  }
  const user = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { id: true, passwordHash: true, role: true } });
  if (!user || user.role !== "SUPER_ADMIN") { res.status(404).json({ error: "Platform owner account not found." }); return; }
  if (!(await bcrypt.compare(body.currentPassword, user.passwordHash))) {
    res.status(400).json({ error: "Current password is incorrect." });
    return;
  }
  if (body.currentPassword === body.newPassword) {
    res.status(400).json({ error: "The new password must differ from the current password." });
    return;
  }
  const passwordHash = await bcrypt.hash(body.newPassword, 12);
  await prisma.user.update({ where: { id: user.id }, data: { passwordHash, mustChangePassword: false } });
  await audit(req, "UPDATE", "PLATFORM_OWNER_PASSWORD", user.id);
  res.json({ message: "Password updated successfully." });
}));

const getAdminSettings = settingsRoute(async (req, res) => {
  const tenantId = req.tenantId ?? currentTenantId() ?? "default";
  const { settings, schemaMismatch } = await readLibrarySettings(tenantId);
  const libraryName = req.path === "/api/platform/settings"
    ? platformName
    : schemaMismatch
      ? await fallbackInstitutionName(tenantId)
      : await resolveInstitutionName(settings?.libraryName, tenantId);
  res.json({
    libraryName,
    appTitle: settings?.appTitle || "Library Management",
    logoUrl: settings?.logoUrl || "",
    landingTitle: settings?.landingTitle || "A brighter way to discover your next favorite book.",
    heroSubtitle: settings?.heroSubtitle || "One welcoming place to explore, borrow, and manage your library.",
    aboutTitle: settings?.aboutTitle || "A library that moves with you.",
    aboutText: settings?.aboutText || "Bring your collection, readers, and everyday library work together in one thoughtful digital space.",
    featuresTitle: settings?.featuresTitle || "Everything your library needs.",
    catalogTitle: settings?.catalogTitle || "Find your next read.",
    contactTitle: settings?.contactTitle || "Let’s stay in touch.",
    contactPhone: settings?.contactPhone || "",
    contactEmail: settings?.contactEmail || "",
    announcement: settings?.announcement || "",
    footerCopyright: settings?.footerCopyright || "MADE BY NATNAEL MESELE",
    landingColors: parseBrandColors(settings?.landingColors),
    loginColors: parseBrandColors(settings?.loginColors),
    defaultLanguage: settings?.defaultLanguage || "en",
    finePerDay: settings?.finePerDay ?? defaultFinePerDay,
    englishText: settings ? JSON.parse(settings.englishText) : {},
    amharicText: settings ? JSON.parse(settings.amharicText) : {},
    omText: settings ? JSON.parse(settings.omText) : {},
  });
});

const saveAdminSettings = settingsRoute(async (req, res) => {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    res.status(400).json({ error: "A valid library settings object is required." });
    return;
  }
  const isPlatformAdmin = req.user?.role === "SUPER_ADMIN";
  const { libraryName, appTitle, logoUrl: requestedLogoUrl, finePerDay: requestedFinePerDay } = req.body as { libraryName?: unknown; appTitle?: unknown; logoUrl?: unknown; finePerDay?: unknown };
  const canUpdatePortalName = isPlatformAdmin && req.path === "/api/platform/settings";
  const tenantId = req.tenantId ?? currentTenantId() ?? "default";
  const canUpdateSchoolDisplayName = req.path !== "/api/platform/settings" && Boolean(tenantId) &&
    (req.user?.role === "ADMIN" || isPlatformAdmin);
  const canUpdateLibraryName = canUpdatePortalName || canUpdateSchoolDisplayName;
  if ((canUpdatePortalName && typeof libraryName !== "string") ||
      (libraryName !== undefined && canUpdateLibraryName &&
        (typeof libraryName !== "string" || !libraryName.trim() || libraryName.trim().length > 80))) {
    res.status(400).json({ error: "School or portal name must contain 1–80 characters." });
    return;
  }
  if (canUpdatePortalName && (typeof appTitle !== "string" || !appTitle.trim() || appTitle.trim().length > 80)) {
    res.status(400).json({ error: "Application title must contain 1–80 characters." });
    return;
  }
  const currentRead = await readLibrarySettings(tenantId);
  if (currentRead.schemaMismatch) {
    throw new ApiError(503, "Library settings are temporarily read-only while a database migration is pending. Apply migrations with `npx prisma migrate deploy` and retry.");
  }
  const current = currentRead.settings;
  const currentInstitutionName = await resolveInstitutionName(current?.libraryName, tenantId);
  const defaultLanguage = req.body.defaultLanguage ?? current?.defaultLanguage ?? "en";
  if (defaultLanguage !== "en" && defaultLanguage !== "am" && defaultLanguage !== "om") {
    res.status(400).json({ error: "Default language must be 'en', 'am', or 'om'." });
    return;
  }
  const currentFinePerDay = requestedFinePerDay === undefined
    ? (current?.finePerDay ?? defaultFinePerDay)
    : requestedFinePerDay;
  if (typeof currentFinePerDay !== "number" || !Number.isFinite(currentFinePerDay) || currentFinePerDay < 0 || currentFinePerDay > 1_000_000) {
    res.status(400).json({ error: "Fine amount per day must be between 0 and 1,000,000." });
    return;
  }
  const landingDefaults = {
    logoUrl: "",
    landingTitle: "A brighter way to discover your next favorite book.",
    heroSubtitle: "One welcoming place to explore, borrow, and manage your library.",
    aboutTitle: "A library that moves with you.",
    aboutText: "Bring your collection, readers, and everyday library work together in one thoughtful digital space.",
    featuresTitle: "Everything your library needs.",
    catalogTitle: "Find your next read.",
    contactTitle: "Let’s stay in touch.",
    contactPhone: "",
    contactEmail: "",
    announcement: "",
    footerCopyright: "MADE BY NATNAEL MESELE",
  };
  const settingLimits: Record<keyof typeof landingDefaults, number> = {
    logoUrl: 2048,
    landingTitle: 160,
    heroSubtitle: 400,
    aboutTitle: 120,
    aboutText: 1000,
    featuresTitle: 120,
    catalogTitle: 120,
    contactTitle: 120,
    contactPhone: 40,
    contactEmail: 254,
    announcement: 300,
    footerCopyright: 120,
  };
  const landingSettings = {} as typeof landingDefaults;
  for (const key of Object.keys(landingDefaults) as (keyof typeof landingDefaults)[]) {
    const requested = req.body[key];
    const canUpdateSetting = isPlatformAdmin || (key === "logoUrl" && canUpdateSchoolDisplayName);
    const value = !canUpdateSetting || requested === undefined
      ? current?.[key] ?? landingDefaults[key]
      : key === "logoUrl" ? requestedLogoUrl : requested;
    if (typeof value !== "string" || value.length > settingLimits[key]) {
      res.status(400).json({ error: `${key} must be a string of at most ${settingLimits[key]} characters.` });
      return;
    }
    landingSettings[key] = value.trim();
  }
  if (landingSettings.logoUrl) {
    try {
      if (new URL(landingSettings.logoUrl).protocol !== "https:") throw new Error();
    } catch {
      res.status(400).json({ error: "Logo URL must use HTTPS." });
      return;
    }
  }
  if (landingSettings.contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(landingSettings.contactEmail)) {
    res.status(400).json({ error: "Enter a valid contact email address." });
    return;
  }
  const englishText = validateTranslationMap(req.body.englishText);
  const amharicText = validateTranslationMap(req.body.amharicText);
  const omText = req.body.omText === undefined
    ? current ? JSON.parse(current.omText) as Record<string, string> : {}
    : validateTranslationMap(req.body.omText);
  if (!isPlatformAdmin) {
    const savedEnglishText = current ? JSON.parse(current.englishText) as Record<string, string> : {};
    const savedAmharicText = current ? JSON.parse(current.amharicText) as Record<string, string> : {};
    const savedOromoText = current ? JSON.parse(current.omText) as Record<string, string> : {};
    if (typeof savedEnglishText.footerNotice === "string") englishText.footerNotice = savedEnglishText.footerNotice;
    else delete englishText.footerNotice;
    if (typeof savedAmharicText.footerNotice === "string") amharicText.footerNotice = savedAmharicText.footerNotice;
    else delete amharicText.footerNotice;
    if (typeof savedOromoText.footerNotice === "string") omText.footerNotice = savedOromoText.footerNotice;
    else delete omText.footerNotice;
  }
  const data = {
    libraryName: canUpdateSchoolDisplayName && typeof libraryName === "string" ? libraryName.trim() : currentInstitutionName,
    appTitle: canUpdatePortalName ? (appTitle as string).trim() : current?.appTitle ?? "Library Management",
    defaultLanguage,
    finePerDay: currentFinePerDay, englishText: JSON.stringify(englishText),
    amharicText: JSON.stringify(amharicText), omText: JSON.stringify(omText), ...landingSettings,
    landingColors: current?.landingColors ?? JSON.stringify(defaultBrandColors),
    loginColors: current?.loginColors ?? JSON.stringify(defaultBrandColors),
  };
  if (isPlatformAdmin) {
    for (const key of ["landingColors", "loginColors"] as const) {
      const requested = req.body[key];
      if (requested === undefined) continue;
      if (!requested || typeof requested !== "object" || Array.isArray(requested)) {
        res.status(400).json({ error: `${key} must contain primary and secondary hex colors.` });
        return;
      }
      const colors = requested as Record<string, unknown>;
      if (typeof colors.primary !== "string" || !/^#[\da-f]{6}$/i.test(colors.primary) ||
          typeof colors.secondary !== "string" || !/^#[\da-f]{6}$/i.test(colors.secondary)) {
        res.status(400).json({ error: `${key} colors must be valid six-digit hex values.` });
        return;
      }
      data[key] = JSON.stringify({ primary: colors.primary.toLowerCase(), secondary: colors.secondary.toLowerCase() });
    }
  }
  const settings = await prisma.librarySetting.upsert({
    where: { tenantId },
    create: { ...data, tenantId },
    update: data,
  });
  await audit(req, "UPDATE", "LIBRARY_SETTINGS", settings.id);
  res.json({ libraryName: canUpdatePortalName ? platformName : settings.libraryName, appTitle: settings.appTitle, ...landingSettings, landingColors: parseBrandColors(settings.landingColors), loginColors: parseBrandColors(settings.loginColors), defaultLanguage: settings.defaultLanguage, finePerDay: settings.finePerDay, englishText, amharicText, omText });
});

app.route("/api/admin/settings")
  .get(requireAdmin, getAdminSettings)
  .post(requireAdmin, saveAdminSettings)
  .put(requireAdmin, saveAdminSettings);
app.put("/api/settings", requireAdmin, saveAdminSettings);
app.route("/api/admin/operations-settings")
  .get(requireAdmin, asyncRoute(async (req, res) => {
    const tenantId = req.tenantId ?? currentTenantId() ?? "default";
    const setting = await prisma.librarySetting.findUnique({
      where: { tenantId },
      select: { operationsSettings: true },
    });
    let stored: unknown;
    try {
      stored = setting?.operationsSettings ? JSON.parse(setting.operationsSettings) as unknown : {};
    } catch {
      stored = {};
    }
    const configured = Boolean(stored && typeof stored === "object" && Object.keys(stored).length);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ...normalizeOperationsSettings(stored), configured });
  }))
  .put(requireAdmin, asyncRoute(async (req, res) => {
    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        !Number.isInteger(body.defaultLoanDays) || (body.defaultLoanDays as number) < 1 || (body.defaultLoanDays as number) > 365 ||
        !Number.isInteger(body.maxActiveLoans) || (body.maxActiveLoans as number) < 1 || (body.maxActiveLoans as number) > 100 ||
        !Number.isInteger(body.gracePeriodDays) || (body.gracePeriodDays as number) < 0 || (body.gracePeriodDays as number) > 365 ||
        (body.reservationApproval !== "manual" && body.reservationApproval !== "automatic") ||
        ["overdueAlerts", "pushNotifications", "smsNotifications", "emailNotifications", "ethiopianCalendar"].some((key) => typeof body[key] !== "boolean") ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.quietHoursStart)) ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.quietHoursEnd)) ||
        (body.currencyFormat !== "ETB" && body.currencyFormat !== "BIRR") ||
        (body.timezone !== "UTC" && body.timezone !== "Africa/Addis_Ababa")) {
      res.status(400).json({ error: "Review the borrowing and notification settings and try again." });
      return;
    }
    const normalized = normalizeOperationsSettings(body);
    const tenantId = req.tenantId ?? currentTenantId() ?? "default";
    const saved = await prisma.librarySetting.upsert({
      where: { tenantId },
      create: { tenantId, operationsSettings: JSON.stringify(normalized) },
      update: { operationsSettings: JSON.stringify(normalized) },
      select: { operationsSettings: true },
    });
    const result = normalizeOperationsSettings(JSON.parse(saved.operationsSettings) as unknown);
    await audit(req, "UPDATE", "OPERATIONS_SETTINGS", tenantId);
    res.setHeader("Cache-Control", "no-store");
    res.json(result);
  }));
app.route("/api/platform/settings")
  .get(requirePlatformAdmin, tenantRoute("default", getAdminSettings))
  .put(requirePlatformAdmin, tenantRoute("default", saveAdminSettings));

app.get("/api/platform/overview", requirePlatformAdmin, platformRoute(async (_req, res) => {
  const [totalSchools, totalBooks, activeMembers] = await Promise.all([
    prisma.tenant.count(),
    prisma.book.count(),
    prisma.patron.count({ where: { active: true } }),
  ]);
  res.json({ totalSchools, totalBooks, activeMembers });
}));

app.put("/api/platform/customization", requirePlatformAdmin, platformRoute(async (req, res) => {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    res.status(400).json({ error: "A valid platform customization object is required." });
    return;
  }
  const current = await prisma.platformCustomization.findUnique({ where: { id: "global" } });
  const body = req.body as Record<string, unknown>;
  const palette = body.palette ?? current?.palette ?? defaultPlatformCustomization.palette;
  const fontScale = body.fontScale ?? current?.fontScale ?? defaultPlatformCustomization.fontScale;
  const defaultPlan = body.defaultPlan ?? current?.defaultPlan ?? defaultPlatformCustomization.defaultPlan;
  const maxBooks = body.maxBooks ?? current?.maxBooks ?? defaultPlatformCustomization.maxBooks;
  const maxMembers = body.maxMembers ?? current?.maxMembers ?? defaultPlatformCustomization.maxMembers;
  const maxStorageMb = body.maxStorageMb ?? current?.maxStorageMb ?? defaultPlatformCustomization.maxStorageMb;
  if (typeof palette !== "string" || !platformPaletteIds.has(palette)) {
    res.status(400).json({ error: "Choose one of the supported platform palettes." });
    return;
  }
  if (fontScale !== "compact" && fontScale !== "normal" && fontScale !== "large") {
    res.status(400).json({ error: "Font scale must be compact, normal, or large." });
    return;
  }
  if (defaultPlan !== "starter" && defaultPlan !== "standard" && defaultPlan !== "plus") {
    res.status(400).json({ error: "Choose a supported default plan." });
    return;
  }
  const validQuota = (value: unknown, minimum: number, maximum: number): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
  if (!validQuota(maxBooks, 1, 1_000_000) || !validQuota(maxMembers, 1, 1_000_000) ||
      !validQuota(maxStorageMb, 64, 1_048_576)) {
    res.status(400).json({ error: "Plan quotas must be whole numbers within the supported ranges." });
    return;
  }
  const data = { palette, fontScale, defaultPlan, maxBooks, maxMembers, maxStorageMb };
  const customization = await prisma.platformCustomization.upsert({
    where: { id: "global" },
    create: { id: "global", ...data },
    update: data,
  });
  await audit(req, "UPDATE", "PLATFORM_CUSTOMIZATION", customization.id);
  res.json(customization);
}));

app.get("/api/platform/tenants", requirePlatformAdmin, platformRoute(async (_req, res) => {
  const tenants = await prisma.tenant.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      _count: { select: { books: true, patrons: true, users: true } },
      users: { where: { role: "ADMIN" }, orderBy: { createdAt: "asc" }, take: 1, select: { email: true } },
      settings: { select: { logoUrl: true } },
    },
  });
  res.json(tenants.map(({ users, settings, ...tenant }) => ({
    ...tenant, adminEmail: users[0]?.email || "", logoUrl: settings?.logoUrl || "",
  })));
}));

app.post("/api/platform/tenants", requirePlatformAdmin, platformRoute(async (req, res) => {
  const body = req.body as Record<string, unknown>;
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const requestedSlug = typeof body.slug === "string" ? body.slug.trim().toLowerCase() : "";
  const slug = requestedSlug || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!name || name.length > 120 || !slug || slug.length > 63 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    res.status(400).json({ error: "Enter a school name (up to 120 characters) and a valid URL-safe slug." });
    return;
  }
  const initialAdminName = typeof body.initialAdminName === "string" ? body.initialAdminName.trim() : "";
  const initialAdminEmail = typeof body.initialAdminEmail === "string" ? body.initialAdminEmail.trim().toLowerCase() : "";
  const initialAdminPassword = typeof body.initialAdminPassword === "string" ? body.initialAdminPassword : "";
  if (!initialAdminName || initialAdminName.length > 120 ||
      initialAdminEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(initialAdminEmail) ||
      initialAdminPassword.length < 6 || Buffer.byteLength(initialAdminPassword, "utf8") > 72) {
    res.status(400).json({ error: "Provide an administrator name, valid email, and password between 6 and 72 UTF-8 bytes." });
    return;
  }
  const adminPasswordHash = await bcrypt.hash(initialAdminPassword, 12);
  const fields = ["city", "region", "contactEmail", "contactPhone"] as const;
  const profile: Record<string, string> = {};
  for (const field of fields) {
    const value = typeof body[field] === "string" ? body[field].trim() : "";
    if (value.length > (field === "contactEmail" ? 254 : 120)) {
      res.status(400).json({ error: `${field} is too long.` });
      return;
    }
    profile[field] = value;
  }
  if (profile.contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.contactEmail)) {
    res.status(400).json({ error: "Enter a valid contact email address." });
    return;
  }
  const platformDefaults = await prisma.platformCustomization.findUnique({ where: { id: "global" } })
    ?? defaultPlatformCustomization;
  try {
    const tenant = await prisma.$transaction(async (transaction) => {
      const created = await transaction.tenant.create({
        data: {
          name,
          slug,
          ...profile,
          plan: platformDefaults.defaultPlan,
          bookQuota: platformDefaults.maxBooks,
          memberQuota: platformDefaults.maxMembers,
          storageQuotaMb: platformDefaults.maxStorageMb,
        },
      });
      await transaction.librarySetting.create({
        data: { tenantId: created.id, libraryName: created.name, appTitle: `${created.name} Library` },
      });
      await transaction.user.create({
        data: {
          tenantId: created.id, name: initialAdminName, email: initialAdminEmail,
          passwordHash: adminPasswordHash, role: "ADMIN",
        },
      });
      return created;
    });
    await audit(req, "CREATE", "TENANT", tenant.id, { slug: tenant.slug });
    res.status(201).json(tenant);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new ApiError(409, "That school slug or administrator email is already in use.");
    }
    throw error;
  }
}));

app.put("/api/platform/tenants/:id", requirePlatformAdmin, platformRoute(async (req, res) => {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    res.status(400).json({ error: "A valid school update is required." });
    return;
  }
  const body = req.body as Record<string, unknown>;
  const data: Prisma.TenantUpdateInput = {};
  if (body.name !== undefined) {
    if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 120) {
      res.status(400).json({ error: "School name must contain 1–120 characters." });
      return;
    }
    data.name = body.name.trim();
  }
  if (body.slug !== undefined) {
    if (typeof body.slug !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(body.slug.trim().toLowerCase()) || body.slug.trim().length > 63) {
      res.status(400).json({ error: "Enter a valid URL-safe school slug." });
      return;
    }
    data.slug = body.slug.trim().toLowerCase();
  }
  for (const field of ["city", "region", "contactEmail", "contactPhone"] as const) {
    if (body[field] === undefined) continue;
    const value = body[field];
    if (typeof value !== "string" || value.trim().length > (field === "contactEmail" ? 254 : 120)) {
      res.status(400).json({ error: `${field} must be a valid string within the allowed length.` });
      return;
    }
    data[field] = value.trim();
  }
  if (body.active !== undefined) {
    if (typeof body.active !== "boolean") {
      res.status(400).json({ error: "School status must be active or suspended." });
      return;
    }
    data.active = body.active;
  }
  if (typeof data.contactEmail === "string" && data.contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.contactEmail)) {
    res.status(400).json({ error: "Enter a valid contact email address." });
    return;
  }
  const adminEmail = body.adminEmail === undefined || body.adminEmail === ""
    ? undefined
    : typeof body.adminEmail === "string" ? body.adminEmail.trim().toLowerCase() : null;
  const adminPassword = body.adminPassword === undefined || body.adminPassword === ""
    ? undefined
    : typeof body.adminPassword === "string" ? body.adminPassword : null;
  if (adminEmail === null || (adminEmail !== undefined &&
      (adminEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)))) {
    res.status(400).json({ error: "Enter a valid school administrator login email address." });
    return;
  }
  if (adminPassword === null || (adminPassword !== undefined &&
      (adminPassword.length < 6 || Buffer.byteLength(adminPassword, "utf8") > 72))) {
    res.status(400).json({ error: "A new administrator password must contain at least 6 characters and no more than 72 UTF-8 bytes." });
    return;
  }
  const logoUrl = body.logoUrl === undefined
    ? undefined
    : typeof body.logoUrl === "string" ? body.logoUrl.trim() : null;
  if (logoUrl === null || (logoUrl && logoUrl.length > 2048)) {
    res.status(400).json({ error: "School logo URL must be a valid secure URL of at most 2048 characters." });
    return;
  }
  if (logoUrl) {
    try {
      if (new URL(logoUrl).protocol !== "https:") throw new Error();
    } catch {
      res.status(400).json({ error: "School logo URL must use HTTPS." });
      return;
    }
  }
  try {
    const tenant = await prisma.$transaction(async (transaction) => {
      const updatedTenant = await transaction.tenant.update({ where: { id: req.params.id }, data });
      if (logoUrl !== undefined) {
        await transaction.librarySetting.upsert({
          where: { tenantId: updatedTenant.id },
          create: { tenantId: updatedTenant.id, libraryName: updatedTenant.name, logoUrl },
          update: { logoUrl },
        });
      }
      if (adminEmail !== undefined || adminPassword !== undefined) {
        const administrator = await transaction.user.findFirst({
          where: { tenantId: updatedTenant.id, role: "ADMIN" },
          orderBy: { createdAt: "asc" },
          select: { id: true },
        });
        if (!administrator) throw new ApiError(404, "School administrator account not found.");
        const accountUpdate: Prisma.UserUpdateInput = {};
        if (adminEmail !== undefined) accountUpdate.email = adminEmail;
        if (adminPassword !== undefined) {
          accountUpdate.passwordHash = await bcrypt.hash(adminPassword, 12);
          accountUpdate.mustChangePassword = false;
        }
        await transaction.user.update({ where: { id: administrator.id }, data: accountUpdate });
      }
      return updatedTenant;
    });
    await audit(req, "UPDATE", "TENANT", tenant.id, {
      active: tenant.active,
      administratorCredentialsUpdated: adminEmail !== undefined || adminPassword !== undefined,
      schoolLogoUpdated: logoUrl !== undefined,
    });
    res.json(tenant);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new ApiError(409, "That school slug or administrator email is already in use.");
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      throw new ApiError(404, "School not found.");
    }
    throw error;
  }
}));

app.delete("/api/platform/tenants/:id", requirePlatformAdmin, platformRoute(async (req, res) => {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body) ||
      typeof (req.body as Record<string, unknown>).confirmName !== "string") {
    res.status(400).json({ error: "Type the exact school name to confirm deletion." });
    return;
  }
  const tenant = await prisma.tenant.findUnique({
    where: { id: req.params.id },
    select: { id: true, name: true },
  });
  if (!tenant) throw new ApiError(404, "School not found.");
  if (tenant.id === "default") {
    throw new ApiError(400, "The default school cannot be deleted.");
  }
  if ((req.body as Record<string, unknown>).confirmName !== tenant.name) {
    throw new ApiError(400, "The confirmation must exactly match the school name.");
  }

  const deleted = await prisma.$transaction(async (transaction) => {
    const currentTenant = await transaction.tenant.findUnique({
      where: { id: tenant.id },
      select: { id: true, name: true },
    });
    if (!currentTenant) throw new ApiError(404, "School not found.");
    if (currentTenant.id === "default") {
      throw new ApiError(400, "The default school cannot be deleted.");
    }
    if ((req.body as Record<string, unknown>).confirmName !== currentTenant.name) {
      throw new ApiError(400, "The confirmation must exactly match the school name.");
    }

    const counts = {
      pushSubscriptions: (await transaction.pushSubscription.deleteMany({ where: { schoolId: tenant.id } })).count,
      videoReservations: (await transaction.videoReservation.deleteMany({ where: { tenantId: tenant.id } })).count,
      reservations: (await transaction.bookReservation.deleteMany({ where: { tenantId: tenant.id } })).count,
      finePayments: (await transaction.finePayment.deleteMany({ where: { tenantId: tenant.id } })).count,
      reminders: (await transaction.overdueReminder.deleteMany({ where: { tenantId: tenant.id } })).count,
      overduePushes: (await transaction.overduePushNotification.deleteMany({ where: { tenantId: tenant.id } })).count,
      loanItems: (await transaction.loanItem.deleteMany({ where: { tenantId: tenant.id } })).count,
      loans: (await transaction.loan.deleteMany({ where: { tenantId: tenant.id } })).count,
      patrons: (await transaction.patron.deleteMany({ where: { tenantId: tenant.id } })).count,
      users: (await transaction.user.deleteMany({ where: { tenantId: tenant.id } })).count,
      settings: (await transaction.librarySetting.deleteMany({ where: { tenantId: tenant.id } })).count,
      customFields: (await transaction.customField.deleteMany({ where: { tenantId: tenant.id } })).count,
      auditLogs: (await transaction.auditLog.deleteMany({ where: { tenantId: tenant.id } })).count,
      inventory: (await transaction.inventoryAsset.deleteMany({ where: { tenantId: tenant.id } })).count,
      media: (await transaction.mediaAsset.deleteMany({ where: { tenantId: tenant.id } })).count,
      gradeSections: (await transaction.gradeSection.deleteMany({ where: { tenantId: tenant.id } })).count,
      examSheets: (await transaction.examSheet.deleteMany({ where: { tenantId: tenant.id } })).count,
      books: (await transaction.book.deleteMany({ where: { tenantId: tenant.id } })).count,
    };
    await transaction.auditLog.create({
      data: {
        tenantId: "default",
        userId: req.user?.id,
        action: "DELETE",
        entity: "TENANT",
        entityId: tenant.id,
        details: JSON.stringify({ name: tenant.name, deletedCounts: counts }),
        ipAddress: req.ip,
      },
    });
    await transaction.tenant.delete({ where: { id: tenant.id } });
    return counts;
  });
  res.json({ id: tenant.id, name: tenant.name, deletedCounts: deleted });
}));

app.get("/api/portal/me", asyncRoute(async (req, res) => {
  if (!req.user?.patronId) { res.status(403).json({ error: "A linked patron account is required." }); return; }
  const patron = await prisma.patron.findUnique({
    where: { id: req.user.patronId },
    select: { id: true, name: true, email: true, memberCode: true, type: true, grade: true, department: true },
  });
  if (!patron) { res.status(404).json({ error: "Patron record not found." }); return; }
  res.json(patron);
}));

app.get("/api/dashboard", requireStaff, asyncRoute(async (req, res) => {
  const now = new Date();
  const today = new Date(now);
  today.setUTCHours(0, 0, 0, 0);
  const startMonth = new Date(now.getFullYear(), now.getMonth() - 5, 1);
  const requestedMonth = typeof req.query.month === "string" ? req.query.month : undefined;
  if (requestedMonth !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth)) {
    res.status(400).json({ error: "Select a valid report month." });
    return;
  }
  const reportStart = requestedMonth
    ? new Date(Number(requestedMonth.slice(0, 4)), Number(requestedMonth.slice(5, 7)) - 1, 1)
    : new Date(now.getFullYear(), now.getMonth(), 1);
  const reportEnd = new Date(reportStart.getFullYear(), reportStart.getMonth() + 1, 1);
  const trendStart = requestedMonth ? reportStart : startMonth;
  const [totalBooks, totalExamSheets, available, activeStudents, borrowersThisMonth, activeItems, overdueItems, overdueStudentItems, overdueTeacherItems, recent, popularItems, returnedRecent, paidFine, bookCategoryGroups] = await Promise.all([
    prisma.book.aggregate({ _sum: { copies: true } }),
    prisma.examSheet.aggregate({ _sum: { copies: true } }),
    prisma.book.aggregate({ _sum: { availableCopies: true } }),
    prisma.patron.count({ where: { type: "STUDENT", active: true } }),
    prisma.loan.groupBy({ by: ["patronId"], where: { issuedAt: { gte: reportStart, lt: reportEnd } } }),
    prisma.loanItem.count({ where: { bookId: { not: null }, returnedAt: null } }),
    prisma.loanItem.count({ where: { bookId: { not: null }, returnedAt: null, loan: { dueDate: { lt: today } } } }),
    prisma.loanItem.count({ where: { bookId: { not: null }, returnedAt: null, loan: { dueDate: { lt: today }, borrowerType: "STUDENT" } } }),
    prisma.loanItem.count({ where: { bookId: { not: null }, returnedAt: null, loan: { dueDate: { lt: today }, borrowerType: "TEACHER" } } }),
    prisma.loanItem.findMany({
      take: 6, orderBy: { loan: { issuedAt: "desc" } },
      include: { book: { select: { title: true, author: true } }, examSheet: { select: { title: true, subject: true } }, loan: { include: { patron: { select: { name: true } } } } },
    }),
    prisma.loanItem.groupBy({
      by: ["bookId"], _count: { bookId: true }, where: { bookId: { not: null }, loan: { issuedAt: { gte: startMonth } } },
      orderBy: { _count: { bookId: "desc" } }, take: 500,
    }),
    prisma.loanItem.findMany({ where: { bookId: { not: null }, loan: { issuedAt: { gte: trendStart, ...(requestedMonth ? { lt: reportEnd } : {}) } } }, select: { loan: { select: { issuedAt: true } }, returnedAt: true } }),
    prisma.finePayment.aggregate({ where: requestedMonth ? { paidAt: { gte: reportStart, lt: reportEnd } } : undefined, _sum: { amount: true } }),
    prisma.book.groupBy({ by: ["category"], _sum: { copies: true } }),
  ]);
  const months = requestedMonth
    ? [{ date: reportStart, month: reportStart.toLocaleString("en", { month: "short" }), borrowed: 0, returned: 0 }]
    : Array.from({ length: 6 }, (_, offset) => {
    const date = new Date(now.getFullYear(), now.getMonth() - 5 + offset, 1);
    return { date, month: date.toLocaleString("en", { month: "short" }), borrowed: 0, returned: 0 };
  });
  for (const item of returnedRecent) {
    const month = months.find((entry) => entry.date.getFullYear() === item.loan.issuedAt.getFullYear() && entry.date.getMonth() === item.loan.issuedAt.getMonth());
    if (month) {
      month.borrowed += 1;
      if (item.returnedAt) month.returned += 1;
    }
  }
  const popularBookIds = popularItems.flatMap((item) => item.bookId ? [item.bookId] : []);
  const popularBooks = await prisma.book.findMany({ where: { id: { in: popularBookIds } }, select: { id: true, category: true } });
  const categoryTotals = new Map<string, number>();
  for (const item of popularItems) {
    const category = popularBooks.find((book) => book.id === item.bookId)?.category || "Other";
    categoryTotals.set(category, (categoryTotals.get(category) || 0) + item._count.bookId);
  }
  const allCategoryLoans = [...categoryTotals.values()].reduce((sum, count) => sum + count, 0) || 1;
  const categories = [...categoryTotals.entries()].map(([name, count]) => ({ name, value: Math.round((count / allCategoryLoans) * 100) })).slice(0, 5);
  const bookCategoryTotals = new Map<string, number>();
  for (const group of bookCategoryGroups) {
    const name = group.category?.trim() || "Other";
    bookCategoryTotals.set(name, (bookCategoryTotals.get(name) || 0) + (group._sum.copies || 0));
  }
  const bookCategories = [...bookCategoryTotals.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  res.json({
    totalBooks: totalBooks._sum.copies || 0,
    totalExamSheets: totalExamSheets._sum.copies || 0,
    availableBooks: available._sum.availableCopies || 0,
    borrowedBooks: activeItems,
    activeStudents,
    borrowersThisMonth: borrowersThisMonth.length,
    overdueBooks: overdueItems,
    overdueStudentBooks: overdueStudentItems,
    overdueTeacherBooks: overdueTeacherItems,
    finesCollected: Number(paidFine._sum.amount || 0),
    borrowingTrends: months.map(({ month, borrowed, returned }) => ({ month, borrowed, returned })),
    categories,
    bookCategories,
    recentLoans: recent.map((item) => ({
      id: item.id, title: item.book?.title ?? item.examSheet?.title ?? "Unknown item", author: item.book?.author ?? item.examSheet?.subject ?? "", borrowerName: item.loan.patron?.name ?? "Unknown borrower",
      dueDate: item.loan.dueDate.toISOString(), status: item.returnedAt ? "RETURNED" : item.loan.dueDate < today ? "OVERDUE" : "CHECKED_OUT",
    })),
  });
}));

app.get("/api/books", asyncRoute(async (req, res) => {
  const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
  const category = typeof req.query.category === "string" ? req.query.category.trim() : "";
  const where: Prisma.BookWhereInput = {
    ...(search ? { OR: [
      { title: { contains: search } }, { author: { contains: search } },
      { isbn: { contains: search } }, { category: { contains: search } },
    ] } : {}),
    ...(category ? { category: { contains: category } } : {}),
  };
  if (req.user?.role === "MEMBER") {
    const books = await prisma.book.findMany({
      where, orderBy: { title: "asc" },
      select: { id: true, title: true, author: true, category: true, isbn: true, description: true, publisher: true, publishedYear: true, shelfLocation: true, filePath: true, availableCopies: true },
    });
    res.json(books);
    return;
  }
  res.json(await prisma.book.findMany({ where, orderBy: { title: "asc" } }));
}));

app.get("/api/books/categories", asyncRoute(async (_req, res) => {
  const groups = await prisma.book.groupBy({ by: ["category"] });
  const categories = [...new Set(groups.flatMap(({ category }) => category?.trim() ? [category.trim()] : []))]
    .sort((left, right) => left.localeCompare(right));
  res.json(categories);
}));

app.post("/api/books", requireStaff, asyncRoute(async (req, res) => {
  const body = req.body as Record<string, unknown>;
  if (!requiredText(body.title) || !requiredText(body.author)) { res.status(400).json({ error: "Title and author are required." }); return; }
  const copies = body.copies === undefined ? 1 : positiveInteger(body.copies, NaN);
  if (!Number.isInteger(copies)) { res.status(400).json({ error: "Copies must be a positive whole number." }); return; }
  const publishedYear = optionalYear(body.publishedYear);
  if (body.filePath !== undefined && body.filePath !== null && body.filePath !== "" && !isSecureFileUrl(body.filePath)) {
    res.status(400).json({ error: "File URL must be a valid HTTPS URL." });
    return;
  }
  const customFields = await validateCustomFields(FormEntity.BOOK, body.customFields, true);
  const book = await prisma.book.create({ data: {
    title: String(body.title).trim(), author: String(body.author).trim(), isbn: optionalText(body.isbn),
    category: optionalText(body.category), description: optionalText(body.description), publisher: optionalText(body.publisher), publishedYear,
    shelfLocation: optionalText(body.shelfLocation), filePath: optionalText(body.filePath) || null, copies, availableCopies: copies,
    customFields,
  } });
  await audit(req, "CREATE", "BOOK", book.id);
  res.status(201).json(book);
}));

app.put("/api/books/:id", requireStaff, asyncRoute(async (req, res) => {
  const body = req.body as Record<string, unknown>;
  const current = await prisma.book.findUnique({ where: { id: req.params.id } });
  if (!current) { res.status(404).json({ error: "Book not found." }); return; }
  const data: Prisma.BookUpdateInput = {};
  for (const key of ["title", "author", "isbn", "category", "description", "publisher", "shelfLocation"] as const) {
    if (key in body) Object.assign(data, { [key]: optionalText(body[key]) });
  }
  if ("filePath" in body) {
    if (body.filePath !== null && body.filePath !== "" && !isSecureFileUrl(body.filePath)) {
      res.status(400).json({ error: "File URL must be a valid HTTPS URL." });
      return;
    }
    data.filePath = optionalText(body.filePath) || null;
  }
  if ("publishedYear" in body) data.publishedYear = optionalYear(body.publishedYear);
  if ("copies" in body) {
    const copies = positiveInteger(body.copies, NaN);
    if (!Number.isInteger(copies) || copies < current.copies - current.availableCopies) {
      res.status(400).json({ error: "Total copies cannot be lower than the number currently on loan." });
      return;
    }
    data.copies = copies;
    data.availableCopies = current.availableCopies + copies - current.copies;
  }
  if ("customFields" in body) data.customFields = await validateCustomFields(FormEntity.BOOK, body.customFields, false);
  const book = await prisma.book.update({ where: { id: current.id }, data });
  await audit(req, "UPDATE", "BOOK", book.id);
  res.json(book);
}));

app.delete("/api/books/:id", requireStaff, asyncRoute(async (req, res) => {
  const book = await prisma.book.findUnique({ where: { id: req.params.id } });
  if (!book) { res.status(404).json({ error: "Book not found." }); return; }
  if (book.availableCopies !== book.copies) { res.status(409).json({ error: "A book with active loans cannot be deleted." }); return; }
  if (await prisma.loanItem.count({ where: { bookId: book.id } })) { res.status(409).json({ error: "A book with circulation history cannot be deleted." }); return; }
  await prisma.book.delete({ where: { id: book.id } });
  await audit(req, "DELETE", "BOOK", book.id);
  res.status(204).end();
}));

app.get("/api/exam-sheets", asyncRoute(async (req, res) => {
  if (req.user?.role !== "MEMBER" && req.user?.role !== "LIBRARIAN" && req.user?.role !== "ADMIN") {
    res.status(403).json({ error: "Library staff access is required." });
    return;
  }
  const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
  const where: Prisma.ExamSheetWhereInput = search ? { OR: [
    { title: { contains: search } }, { subject: { contains: search } }, { category: { contains: search } }, { grade: { contains: search } },
  ] } : {};
  if (req.user.role === "MEMBER") {
    const examSheets = await prisma.examSheet.findMany({
      where, orderBy: { title: "asc" },
      select: { id: true, title: true, subject: true, category: true, grade: true, examYear: true, description: true, filePath: true, availableCopies: true },
    });
    res.json(examSheets);
    return;
  }
  res.json(await prisma.examSheet.findMany({ where, orderBy: { title: "asc" } }));
}));

app.post("/api/exam-sheets", requireStaff, asyncRoute(async (req, res) => {
  const body = req.body as Record<string, unknown>;
  if (!requiredText(body.title)) { res.status(400).json({ error: "Exam sheet title is required." }); return; }
  const copies = body.copies === undefined ? 1 : positiveInteger(body.copies, NaN);
  if (!Number.isInteger(copies)) { res.status(400).json({ error: "Copies must be a positive whole number." }); return; }
  if (body.filePath !== undefined && body.filePath !== null && body.filePath !== "" && !isSecureFileUrl(body.filePath)) {
    res.status(400).json({ error: "File URL must be a valid HTTPS URL." });
    return;
  }
  const examSheet = await prisma.examSheet.create({ data: {
    title: body.title.trim(), subject: optionalText(body.subject), category: optionalText(body.category), grade: optionalText(body.grade),
    examYear: optionalYear(body.examYear), description: optionalText(body.description), filePath: optionalText(body.filePath) || null, copies, availableCopies: copies,
  } });
  await audit(req, "CREATE", "EXAM_SHEET", examSheet.id);
  res.status(201).json(examSheet);
}));

app.put("/api/exam-sheets/:id", requireStaff, asyncRoute(async (req, res) => {
  const body = req.body as Record<string, unknown>;
  const current = await prisma.examSheet.findUnique({ where: { id: req.params.id } });
  if (!current) { res.status(404).json({ error: "Exam sheet not found." }); return; }
  const data: Prisma.ExamSheetUpdateInput = {};
  for (const key of ["title", "subject", "category", "grade", "description"] as const) {
    if (key in body) {
      if (key === "title" && !requiredText(body[key])) { res.status(400).json({ error: "Exam sheet title is required." }); return; }
      Object.assign(data, { [key]: optionalText(body[key]) });
    }
  }
  if ("filePath" in body) {
    if (body.filePath !== null && body.filePath !== "" && !isSecureFileUrl(body.filePath)) {
      res.status(400).json({ error: "File URL must be a valid HTTPS URL." });
      return;
    }
    data.filePath = optionalText(body.filePath) || null;
  }
  if ("examYear" in body) data.examYear = optionalYear(body.examYear);
  if ("copies" in body) {
    const copies = positiveInteger(body.copies, NaN);
    if (!Number.isInteger(copies) || copies < current.copies - current.availableCopies) {
      res.status(400).json({ error: "Total copies cannot be lower than the number currently on loan." });
      return;
    }
    data.copies = copies;
    data.availableCopies = current.availableCopies + copies - current.copies;
  }
  const examSheet = await prisma.examSheet.update({ where: { id: current.id }, data });
  await audit(req, "UPDATE", "EXAM_SHEET", examSheet.id);
  res.json(examSheet);
}));

app.delete("/api/exam-sheets/:id", requireStaff, asyncRoute(async (req, res) => {
  const examSheet = await prisma.examSheet.findUnique({ where: { id: req.params.id } });
  if (!examSheet) { res.status(404).json({ error: "Exam sheet not found." }); return; }
  if (examSheet.availableCopies !== examSheet.copies) { res.status(409).json({ error: "An exam sheet with active loans cannot be deleted." }); return; }
  if (await prisma.loanItem.count({ where: { examSheetId: examSheet.id } })) { res.status(409).json({ error: "An exam sheet with circulation history cannot be deleted." }); return; }
  await prisma.examSheet.delete({ where: { id: examSheet.id } });
  await audit(req, "DELETE", "EXAM_SHEET", examSheet.id);
  res.status(204).end();
}));

const videoActiveStatuses = [VideoReservationStatus.PENDING, VideoReservationStatus.APPROVED];
const isVideoManager = (req: AuthRequest) =>
  req.user?.role === "ADMIN" || req.user?.role === "LIBRARIAN" ||
  (req.user?.role === "SUPER_ADMIN" && Boolean(req.tenantId));
const validVideoGrade = (value: unknown): number | null => {
  const grade = typeof value === "number" ? value : typeof value === "string" && /^\d{1,2}$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(grade) && grade >= 1 && grade <= 12 ? grade : null;
};
const validVideoDate = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const daysInMonth = month === 13 ? (year % 4 === 3 ? 6 : 5) : 30;
  return year > 0 && month >= 1 && month <= 13 && day >= 1 && day <= daysInMonth ? value.trim() : null;
};
const videoRequestBody = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
function validVideoUrls(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 3) return null;
  const urls: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    const url = item.trim();
    if (!url) continue;
    if (!isSecureFileUrl(url)) return null;
    urls.push(url);
  }
  return urls;
}
async function activeVideoSection(tenantId: string, sectionId: unknown, grade: number) {
  if (sectionId === null || sectionId === undefined || sectionId === "") return null;
  if (typeof sectionId !== "string") return undefined;
  const section = await prisma.gradeSection.findFirst({
    where: { id: sectionId, tenantId, grade, isActive: true },
    select: { id: true, name: true },
  });
  return section || undefined;
}
type VideoReservationTransaction = Pick<typeof prisma, "$queryRaw" | "videoReservation">;
async function lockVideoSlot(tx: VideoReservationTransaction, tenantId: string, date: string, grade: number, period: number) {
  const lockKey = `${date}:${grade}:${period}`;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${lockKey})) IS NULL`;
}
async function videoSlotIsTaken(
  tx: VideoReservationTransaction,
  slot: { tenantId: string; date: string; grade: number; period: number; sectionId: string | null; excludeId?: string },
): Promise<boolean> {
  await lockVideoSlot(tx, slot.tenantId, slot.date, slot.grade, slot.period);
  return Boolean(await tx.videoReservation.findFirst({
    where: {
      tenantId: slot.tenantId, ethiopianDate: slot.date, grade: slot.grade, period: slot.period,
      status: { in: videoActiveStatuses },
      ...(slot.excludeId ? { id: { not: slot.excludeId } } : {}),
      ...(slot.sectionId ? { OR: [{ sectionId: null }, { sectionId: slot.sectionId }] } : {}),
    },
    select: { id: true },
  }));
}

app.get("/api/grade-sections", asyncRoute(async (req, res) => {
  const tenantId = req.tenantId;
  if (!tenantId) { res.status(403).json({ error: "Select a school before managing sections." }); return; }
  const isTeacher = req.user?.role === "MEMBER" &&
    Boolean(req.user.patronId) &&
    Boolean(await prisma.patron.findFirst({ where: { id: req.user!.patronId, type: "TEACHER", active: true, tenantId }, select: { id: true } }));
  if (!isVideoManager(req) && !isTeacher) { res.status(403).json({ error: "Teacher or library staff access is required." }); return; }
  const grade = req.query.grade === undefined ? undefined : validVideoGrade(req.query.grade);
  if (req.query.grade !== undefined && grade === null) { res.status(400).json({ error: "Grade must be between 1 and 12." }); return; }
  const includeInactive = isVideoManager(req) && req.query.includeInactive === "true";
  res.json(await prisma.gradeSection.findMany({
    where: { tenantId, ...(grade ? { grade } : {}), ...(!includeInactive ? { isActive: true } : {}) },
    orderBy: [{ grade: "asc" }, { name: "asc" }],
  }));
}));

app.post("/api/grade-sections", asyncRoute(async (req, res) => {
  if (!isVideoManager(req)) { res.status(403).json({ error: "Library administrator access is required." }); return; }
  const tenantId = req.tenantId;
  const body = videoRequestBody(req.body);
  if (!body) { res.status(400).json({ error: "A valid section request is required." }); return; }
  const grade = validVideoGrade(body.grade);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!tenantId || !grade || !name || name.length > 32) {
    res.status(400).json({ error: "Enter a grade from 1 to 12 and a section name of up to 32 characters." });
    return;
  }
  if (await prisma.gradeSection.findFirst({ where: { tenantId, grade, name }, select: { id: true } })) {
    res.status(409).json({ error: "That section already exists for this grade." }); return;
  }
  const section = await prisma.gradeSection.create({ data: { tenantId, grade, name } });
  await audit(req, "CREATE", "GRADE_SECTION", section.id);
  res.status(201).json(section);
}));

app.patch("/api/grade-sections/:id", asyncRoute(async (req, res) => {
  if (!isVideoManager(req)) { res.status(403).json({ error: "Library administrator access is required." }); return; }
  const tenantId = req.tenantId;
  const current = tenantId ? await prisma.gradeSection.findFirst({ where: { id: req.params.id, tenantId } }) : null;
  if (!current) { res.status(404).json({ error: "Section not found." }); return; }
  const body = videoRequestBody(req.body);
  if (!body) { res.status(400).json({ error: "A valid section update is required." }); return; }
  const data: Prisma.GradeSectionUpdateInput = {};
  if ("name" in body) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 32) { res.status(400).json({ error: "Section name must contain 1 to 32 characters." }); return; }
    if (await prisma.gradeSection.findFirst({ where: { tenantId: tenantId!, grade: current.grade, name, id: { not: current.id } }, select: { id: true } })) {
      res.status(409).json({ error: "That section already exists for this grade." }); return;
    }
    data.name = name;
  }
  if ("isActive" in body) {
    if (typeof body.isActive !== "boolean") { res.status(400).json({ error: "Section active status must be true or false." }); return; }
    data.isActive = body.isActive;
  }
  if (!Object.keys(data).length) { res.status(400).json({ error: "Provide a section name or active status to update." }); return; }
  const section = await prisma.gradeSection.update({ where: { id: current.id }, data });
  await audit(req, "UPDATE", "GRADE_SECTION", section.id);
  res.json(section);
}));

app.delete("/api/grade-sections/:id", asyncRoute(async (req, res) => {
  if (!isVideoManager(req)) { res.status(403).json({ error: "Library administrator access is required." }); return; }
  const tenantId = req.tenantId;
  const current = tenantId ? await prisma.gradeSection.findFirst({ where: { id: req.params.id, tenantId } }) : null;
  if (!current) { res.status(404).json({ error: "Section not found." }); return; }
  const referenced = await prisma.videoReservation.count({ where: { tenantId: tenantId!, sectionId: current.id } });
  if (referenced) {
    const section = await prisma.gradeSection.update({ where: { id: current.id }, data: { isActive: false } });
    await audit(req, "UPDATE", "GRADE_SECTION", section.id, { deactivated: true });
    res.json(section);
    return;
  }
  await prisma.gradeSection.delete({ where: { id: current.id } });
  await audit(req, "DELETE", "GRADE_SECTION", current.id);
  res.status(204).end();
}));

app.get("/api/video-reservations/teachers", asyncRoute(async (req, res) => {
  if (!isVideoManager(req)) { res.status(403).json({ error: "Library staff access is required." }); return; }
  const teachers = await prisma.patron.findMany({
    where: { tenantId: req.tenantId!, type: "TEACHER", active: true },
    orderBy: { name: "asc" }, select: { id: true, name: true, memberCode: true },
  });
  res.json(teachers);
}));

app.get("/api/video-reservations", asyncRoute(async (req, res) => {
  const tenantId = req.tenantId;
  if (!tenantId) { res.status(403).json({ error: "Select a school before viewing reservations." }); return; }
  const isTeacher = req.user?.role === "MEMBER" &&
    Boolean(req.user.patronId) &&
    Boolean(await prisma.patron.findFirst({ where: { id: req.user!.patronId, type: "TEACHER", active: true, tenantId }, select: { id: true } }));
  if (!isVideoManager(req) && !isTeacher) { res.status(403).json({ error: "Teacher or library staff access is required." }); return; }
  const where: Prisma.VideoReservationWhereInput = { tenantId };
  if (req.query.ethiopianDate !== undefined) {
    const date = validVideoDate(req.query.ethiopianDate);
    if (!date) { res.status(400).json({ error: "Enter a valid Ethiopian date in YYYY-MM-DD format." }); return; }
    where.ethiopianDate = date;
  }
  if (req.query.grade !== undefined && req.query.grade !== "ALL") {
    const grade = validVideoGrade(req.query.grade);
    if (!grade) { res.status(400).json({ error: "Grade must be between 1 and 12." }); return; }
    where.grade = grade;
  }
  if (req.query.section !== undefined && req.query.section !== "ALL") {
    where.sectionId = req.query.section === "WHOLE" ? null : String(req.query.section);
  }
  if (req.query.period !== undefined && req.query.period !== "ALL") {
    const period = Number(req.query.period);
    if (!Number.isInteger(period) || period < 1 || period > 7) { res.status(400).json({ error: "Period must be between 1 and 7." }); return; }
    where.period = period;
  }
  if (isVideoManager(req) && req.query.teacherId && req.query.teacherId !== "ALL") where.teacherId = String(req.query.teacherId);
  if (req.query.status && req.query.status !== "ALL") {
    if (!Object.values(VideoReservationStatus).includes(req.query.status as VideoReservationStatus)) {
      res.status(400).json({ error: "Invalid video reservation status." }); return;
    }
    where.status = req.query.status as VideoReservationStatus;
  }
  res.json(await prisma.videoReservation.findMany({
    where, include: {
      teacher: { select: { id: true, name: true, memberCode: true } },
      section: { select: { id: true, name: true } },
      reviewedBy: { select: { id: true, name: true } },
    }, orderBy: [{ ethiopianDate: "asc" }, { period: "asc" }, { createdAt: "desc" }],
  }));
}));

app.get("/api/video-reservations/availability", asyncRoute(async (req, res) => {
  const tenantId = req.tenantId;
  const date = validVideoDate(req.query.ethiopianDate);
  const grade = validVideoGrade(req.query.grade);
  if (!tenantId || !date || !grade) {
    res.status(400).json({ error: "A valid Ethiopian date and grade (1-12) are required." });
    return;
  }
  const isTeacher = req.user?.role === "MEMBER" && Boolean(req.user.patronId) &&
    Boolean(await prisma.patron.findFirst({ where: { id: req.user!.patronId, type: "TEACHER", active: true, tenantId }, select: { id: true } }));
  if (!isVideoManager(req) && !isTeacher) { res.status(403).json({ error: "Teacher or library staff access is required." }); return; }
  const reservations = await prisma.videoReservation.findMany({
    where: { tenantId, ethiopianDate: date, grade, status: { in: videoActiveStatuses } },
    select: { period: true, sectionId: true },
  });
  res.json(reservations);
}));

app.post("/api/video-reservations", asyncRoute(async (req, res) => {
  const tenantId = req.tenantId;
  if (!tenantId) { res.status(403).json({ error: "Select a school before creating reservations." }); return; }
  const isManager = isVideoManager(req);
  const teacherPatron = req.user?.role === "MEMBER" && req.user.patronId
    ? await prisma.patron.findFirst({ where: { id: req.user.patronId, tenantId, type: "TEACHER", active: true }, select: { id: true } })
    : null;
  if (!isManager && !teacherPatron) { res.status(403).json({ error: "Only teachers and library staff can create video reservations." }); return; }
  const body = videoRequestBody(req.body);
  if (!body) { res.status(400).json({ error: "A valid reservation request is required." }); return; }
  const teacherId = isManager ? body.teacherId : teacherPatron?.id;
  const videoTitle = typeof body.videoTitle === "string" ? body.videoTitle.trim() : "";
  const grade = validVideoGrade(body.grade);
  const date = validVideoDate(body.ethiopianDate);
  const period = Number(body.period);
  if (!requiredText(teacherId) || !videoTitle || videoTitle.length > 200 || !grade || !date ||
      !Number.isInteger(period) || period < 1 || period > 7) {
    res.status(400).json({ error: "Teacher, video title, grade (1-12), Ethiopian date (YYYY-MM-DD), and period (1-7) are required." });
    return;
  }
  const teacher = await prisma.patron.findFirst({ where: { id: teacherId, tenantId, type: "TEACHER", active: true }, select: { id: true } });
  if (!teacher) { res.status(400).json({ error: "Select an active teacher from this school." }); return; }
  const section = await activeVideoSection(tenantId, body.sectionId, grade);
  if (section === undefined) { res.status(400).json({ error: "Select an active section for the selected grade." }); return; }
  const videoUrls = "videoUrls" in body
    ? validVideoUrls(body.videoUrls)
    : body.videoUrl === undefined || body.videoUrl === null || body.videoUrl === ""
      ? []
      : validVideoUrls([body.videoUrl]);
  if (!videoUrls) { res.status(400).json({ error: "Provide up to 3 valid HTTPS video URLs." }); return; }
  const slot = { tenantId, date, grade, period, sectionId: section?.id || null };
  const created = await prisma.$transaction(async (tx) => {
    if (await videoSlotIsTaken(tx, slot)) return null;
    return tx.videoReservation.create({ data: {
      tenantId, teacherId: teacher.id, videoTitle, videoUrl: videoUrls[0] || null, videoUrls, grade,
      sectionId: section?.id || null, sectionName: section?.name || null, ethiopianDate: date, period,
      status: VideoReservationStatus.PENDING, notes: optionalText(body.notes),
    }, include: { teacher: { select: { id: true, name: true, memberCode: true } }, section: { select: { id: true, name: true } } } });
  });
  if (!created) { res.status(409).json({ error: "That date, period, grade, and section overlaps an existing pending or approved reservation." }); return; }
  const details = videoReservationNotificationDetails(created, VideoReservationStatus.PENDING);
  await audit(req, "CREATE", "VIDEO_RESERVATION", created.id, details);
  dispatchVideoReservationNotification(tenantId, created.teacherId, created.videoTitle, details);
  res.status(201).json(created);
}));

app.patch("/api/video-reservations/:id/review", asyncRoute(async (req, res) => {
  if (!isVideoManager(req)) { res.status(403).json({ error: "Library administrator access is required to review reservations." }); return; }
  const tenantId = req.tenantId!;
  const body = videoRequestBody(req.body);
  if (!body) { res.status(400).json({ error: "A valid review request is required." }); return; }
  const status = body.status;
  if (status !== VideoReservationStatus.APPROVED && status !== VideoReservationStatus.REJECTED) {
    res.status(400).json({ error: "Review status must be APPROVED or REJECTED." }); return;
  }
  if (status === VideoReservationStatus.REJECTED && typeof body.rejectionReason === "string" && body.rejectionReason.trim().length > 500) {
    res.status(400).json({ error: "Rejection reason must be 500 characters or fewer." }); return;
  }
  const current = await prisma.videoReservation.findFirst({ where: { id: req.params.id, tenantId } });
  if (!current) { res.status(404).json({ error: "Video reservation not found." }); return; }
  if (current.status !== VideoReservationStatus.PENDING) { res.status(409).json({ error: "Only pending reservations can be reviewed." }); return; }
  const updated = await prisma.$transaction(async (tx) => {
    if (status === VideoReservationStatus.APPROVED && await videoSlotIsTaken(tx, {
      tenantId, date: current.ethiopianDate, grade: current.grade, period: current.period,
      sectionId: current.sectionId, excludeId: current.id,
    })) return null;
    return tx.videoReservation.update({ where: { id: current.id }, data: {
      status, rejectionReason: status === VideoReservationStatus.REJECTED ? optionalText(body.rejectionReason) || null : null,
      reviewedById: req.user!.id, reviewedAt: new Date(),
    }, include: { teacher: { select: { id: true, name: true, memberCode: true } }, section: { select: { id: true, name: true } }, reviewedBy: { select: { id: true, name: true } } } });
  });
  if (!updated) { res.status(409).json({ error: "The slot is now occupied by another pending or approved reservation." }); return; }
  const details = videoReservationNotificationDetails(updated, status, optionalText(body.rejectionReason));
  await audit(req, status === VideoReservationStatus.APPROVED ? "APPROVE" : "REJECT", "VIDEO_RESERVATION", updated.id, details);
  dispatchVideoReservationNotification(tenantId, updated.teacherId, updated.videoTitle, details);
  res.json(updated);
}));

app.patch("/api/video-reservations/:id", asyncRoute(async (req, res) => {
  const tenantId = req.tenantId;
  if (!tenantId) { res.status(403).json({ error: "Select a school before updating reservations." }); return; }
  const isManager = isVideoManager(req);
  const current = await prisma.videoReservation.findFirst({ where: { id: req.params.id, tenantId } });
  if (!current) { res.status(404).json({ error: "Video reservation not found." }); return; }
  const isTeacherOwner = req.user?.role === "MEMBER" && req.user.patronId === current.teacherId &&
    Boolean(await prisma.patron.findFirst({ where: { id: current.teacherId, tenantId, type: "TEACHER", active: true }, select: { id: true } }));
  if (!isManager && !isTeacherOwner) { res.status(403).json({ error: "You can only update your own teacher reservations." }); return; }
  const body = videoRequestBody(req.body);
  if (!body) { res.status(400).json({ error: "A valid reservation update is required." }); return; }
  const requestedStatus = body.status;
  const teacherCanCancel = isTeacherOwner && (current.status === VideoReservationStatus.PENDING || current.status === VideoReservationStatus.APPROVED) &&
    requestedStatus === VideoReservationStatus.CANCELLED;
  if (isTeacherOwner && !teacherCanCancel && current.status !== VideoReservationStatus.PENDING && current.status !== VideoReservationStatus.APPROVED) {
    res.status(409).json({ error: "Only pending or approved reservations can be edited or cancelled." }); return;
  }
  if (teacherCanCancel) {
    const cancelled = await prisma.videoReservation.update({ where: { id: current.id }, data: { status: VideoReservationStatus.CANCELLED } });
    const details = videoReservationNotificationDetails(current, VideoReservationStatus.CANCELLED);
    await audit(req, "CANCEL", "VIDEO_RESERVATION", cancelled.id, details);
    dispatchVideoReservationNotification(tenantId, current.teacherId, current.videoTitle, details);
    res.json(cancelled);
    return;
  }
  if (requestedStatus !== undefined && (!isManager ||
      (requestedStatus !== VideoReservationStatus.CANCELLED && requestedStatus !== VideoReservationStatus.COMPLETED))) {
    res.status(400).json({ error: "Status must be CANCELLED or COMPLETED. Use the review action to approve or reject." }); return;
  }
  const data: Prisma.VideoReservationUpdateInput = {};
  if ("videoTitle" in body) {
    if (!requiredText(body.videoTitle) || body.videoTitle.trim().length > 200) { res.status(400).json({ error: "Video title is required and must be 200 characters or fewer." }); return; }
    data.videoTitle = body.videoTitle.trim();
  }
  const grade = "grade" in body ? validVideoGrade(body.grade) : current.grade;
  const date = "ethiopianDate" in body ? validVideoDate(body.ethiopianDate) : current.ethiopianDate;
  const period = "period" in body ? Number(body.period) : current.period;
  if (!grade || !date || !Number.isInteger(period) || period < 1 || period > 7) {
    res.status(400).json({ error: "Grade, Ethiopian date, or period is invalid." }); return;
  }
  if ("grade" in body) data.grade = grade;
  if ("ethiopianDate" in body) data.ethiopianDate = date;
  if ("period" in body) data.period = period;
  if ("videoUrls" in body || "videoUrl" in body) {
    const videoUrls = "videoUrls" in body
      ? validVideoUrls(body.videoUrls)
      : body.videoUrl === undefined || body.videoUrl === null || body.videoUrl === ""
        ? []
        : validVideoUrls([body.videoUrl]);
    if (!videoUrls) { res.status(400).json({ error: "Provide up to 3 valid HTTPS video URLs." }); return; }
    data.videoUrls = videoUrls;
    data.videoUrl = videoUrls[0] || null;
  }
  if ("notes" in body) data.notes = optionalText(body.notes) || null;
  const sectionChanged = "sectionId" in body && body.sectionId !== current.sectionId;
  if (sectionChanged || grade !== current.grade) {
    const section = await activeVideoSection(tenantId, "sectionId" in body ? body.sectionId : current.sectionId, grade);
    if (section === undefined) { res.status(400).json({ error: "Select an active section for the selected grade." }); return; }
    data.section = section ? { connect: { id: section.id } } : { disconnect: true };
    data.sectionName = section?.name || null;
  }
  if (requestedStatus !== undefined) data.status = requestedStatus as VideoReservationStatus;
  else if (isTeacherOwner && Object.keys(data).length && current.status === VideoReservationStatus.APPROVED) {
    data.status = VideoReservationStatus.PENDING;
    data.reviewedBy = { disconnect: true };
    data.reviewedAt = null;
    data.rejectionReason = null;
  }
  if (!Object.keys(data).length) { res.status(400).json({ error: "Provide reservation details to update." }); return; }
  const nextStatus = data.status || current.status;
  const nextSectionId = sectionChanged || grade !== current.grade
    ? (await activeVideoSection(tenantId, "sectionId" in body ? body.sectionId : current.sectionId, grade))?.id || null
    : current.sectionId;
  const updated = await prisma.$transaction(async (tx) => {
    if (videoActiveStatuses.includes(nextStatus as typeof videoActiveStatuses[number]) && await videoSlotIsTaken(tx, {
      tenantId, date, grade, period, sectionId: nextSectionId, excludeId: current.id,
    })) return null;
    return tx.videoReservation.update({ where: { id: current.id }, data, include: {
      teacher: { select: { id: true, name: true, memberCode: true } },
      section: { select: { id: true, name: true } }, reviewedBy: { select: { id: true, name: true } },
    } });
  });
  if (!updated) { res.status(409).json({ error: "That date, period, grade, and section overlaps an existing pending or approved reservation." }); return; }
  const statusChanged = updated.status !== current.status;
  const eventDetails = videoReservationNotificationDetails(updated, updated.status);
  await audit(req, statusChanged
    ? updated.status === VideoReservationStatus.CANCELLED ? "CANCEL"
      : updated.status === VideoReservationStatus.COMPLETED ? "COMPLETE" : "RESUBMIT"
    : "UPDATE", "VIDEO_RESERVATION", updated.id, statusChanged ? eventDetails : undefined);
  if (statusChanged) dispatchVideoReservationNotification(tenantId, updated.teacherId, updated.videoTitle, eventDetails);
  res.json(updated);
}));

app.delete("/api/video-reservations/:id", asyncRoute(async (req, res) => {
  if (!isVideoManager(req)) { res.status(403).json({ error: "Only library administrators can delete video reservation history." }); return; }
  const current = await prisma.videoReservation.findFirst({ where: { id: req.params.id, tenantId: req.tenantId! }, select: { id: true } });
  if (!current) { res.status(404).json({ error: "Video reservation not found." }); return; }
  await prisma.videoReservation.delete({ where: { id: current.id } });
  await audit(req, "DELETE", "VIDEO_RESERVATION", current.id);
  res.status(204).end();
}));

app.get("/api/patrons", asyncRoute(async (req, res) => {
  const type = typeof req.query.type === "string" ? req.query.type : "";
  const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
  if (type && !Object.hasOwn({ STUDENT: 1, TEACHER: 1 }, type)) { res.status(400).json({ error: "Invalid patron type." }); return; }
  const patrons = await prisma.patron.findMany({
    where: { ...(type ? { type: type as "STUDENT" | "TEACHER" } : {}), ...(search ? { OR: [
      { name: { contains: search } }, { memberCode: { contains: search } },
      { email: { contains: search } },
    ] } : {}) }, orderBy: { name: "asc" }, take: 500,
    include: { account: { select: { id: true } } },
  });
  res.json(patrons.map(({ account, ...patron }) => ({ ...patron, hasPortalAccount: Boolean(account) })));
}));

app.post("/api/patrons", asyncRoute(async (req, res) => {
  const body = req.body as Record<string, unknown>;
  if (!requiredText(body.name) || !requiredText(body.email) ||
      !["STUDENT", "TEACHER"].includes(String(body.type))) {
    res.status(400).json({ error: "Name, email, and a valid patron type are required." });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.email))) { res.status(400).json({ error: "Enter a valid email address." }); return; }
  const type = body.type as "STUDENT" | "TEACHER";
  const gender = patronGender(body.gender);
  const memberCode = optionalText(body.memberCode) || generateMemberCode(type);
  const suppliedPhone = optionalText(body.phone);
  const normalizedPhone = suppliedPhone ? normalizeEthiopianPhone(suppliedPhone) : null;
  if (suppliedPhone && !normalizedPhone) {
    res.status(400).json({ error: "Enter a valid Ethiopian mobile number." });
    return;
  }
  const temporaryPassword = normalizedPhone ? generateTemporaryPassword() : undefined;
  const password = temporaryPassword ? undefined : patronPortalPassword(body.password);
  const passwordHash = temporaryPassword
    ? await bcrypt.hash(temporaryPassword, 12)
    : password ? await bcrypt.hash(password, 12) : undefined;
  const customFields = await validateCustomFields(FormEntity.PATRON, body.customFields, true);
  try {
    const patron = await prisma.$transaction(async (transaction) => {
      const created = await transaction.patron.create({ data: {
        name: String(body.name).trim(), email: String(body.email).trim().toLowerCase(), memberCode,
        type, gender, phone: normalizedPhone ? `+${normalizedPhone}` : undefined, grade: optionalText(body.grade),
        department: optionalText(body.department), customFields,
      } });
      if (passwordHash) {
        await transaction.user.create({
          data: {
            name: created.name, email: created.email, passwordHash, role: "MEMBER", patronId: created.id,
            mustChangePassword: Boolean(temporaryPassword),
          },
        });
      }
      return created;
    });
    const onboardingSmsSent = temporaryPassword && normalizedPhone
      ? await sendSms(normalizedPhone, temporaryPasswordMessage(temporaryPassword, smsLanguage(body.language)))
      : undefined;
    await audit(req, "CREATE", "PATRON", patron.id);
    res.status(201).json({ ...patron, ...(temporaryPassword ? { onboardingSmsSent } : {}) });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new ApiError(409, "The email address or member code is already in use.");
    }
    throw error;
  }
}));

app.put("/api/patrons/:id", asyncRoute(async (req, res) => {
  const body = req.body as Record<string, unknown>;
  if ("email" in body && (!requiredText(body.email) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email))) {
    res.status(400).json({ error: "Enter a valid email address." });
    return;
  }
  if ("memberCode" in body && !requiredText(body.memberCode)) {
    res.status(400).json({ error: "Member code cannot be empty." });
    return;
  }
  const gender = "gender" in body ? patronGender(body.gender) : undefined;
  const data: Prisma.PatronUpdateInput = {};
  for (const key of ["name", "email", "memberCode", "phone", "grade", "department"] as const) {
    if (key in body) Object.assign(data, { [key]: key === "email" || key === "memberCode" ? String(body[key]).trim() : optionalText(body[key]) });
  }
  if ("gender" in body) data.gender = gender ?? null;
  if ("type" in body && ["STUDENT", "TEACHER"].includes(String(body.type))) data.type = body.type as "STUDENT" | "TEACHER";
  if ("customFields" in body) data.customFields = await validateCustomFields(FormEntity.PATRON, body.customFields, false);
  try {
    const patron = await prisma.$transaction(async (transaction) => {
      const current = await transaction.patron.findUnique({ where: { id: req.params.id }, include: { account: true } });
      if (!current) throw new ApiError(404, "Patron not found.");
      const password = patronPortalPassword(body.password);
      const passwordHash = password ? await bcrypt.hash(password, 12) : undefined;
      const updated = await transaction.patron.update({ where: { id: current.id }, data });
      if (current.account) {
        await transaction.user.update({
          where: { id: current.account.id },
          data: {
            name: updated.name,
            email: updated.email,
            ...(passwordHash ? { passwordHash, mustChangePassword: false, active: true, role: "MEMBER" as const } : {}),
          },
        });
      } else if (passwordHash) {
        const existing = await transaction.user.findFirst({ where: { email: updated.email } });
        if (existing) throw new ApiError(409, "This email address is already used by another account.");
        await transaction.user.create({
          data: {
            name: updated.name, email: updated.email, passwordHash, role: "MEMBER", patronId: updated.id,
            mustChangePassword: false,
          },
        });
      }
      return updated;
    });
    await audit(req, "UPDATE", "PATRON", patron.id);
    res.json(patron);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") { res.status(404).json({ error: "Patron not found." }); return; }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new ApiError(409, "The email address or member code is already in use.");
    }
    throw error;
  }
}));

app.post("/api/patrons/:id/account", asyncRoute(async (req, res) => {
  const password = req.body.password;
  if (typeof password !== "string" || password.length < 6 || Buffer.byteLength(password, "utf8") > 72) {
    res.status(400).json({ error: "Portal passwords must contain at least 6 characters and no more than 72 UTF-8 bytes." });
    return;
  }
  const patron = await prisma.patron.findUnique({ where: { id: req.params.id }, include: { account: true } });
  if (!patron?.active) { res.status(404).json({ error: "Active patron not found." }); return; }
  if (patron.account && patron.account.email !== patron.email) {
    res.status(409).json({ error: "Resolve the account email conflict before resetting this password." });
    return;
  }
  const passwordHash = await bcrypt.hash(password, 12);
  const account = await prisma.$transaction(async (transaction) => {
    if (patron.account) {
      return transaction.user.update({
        where: { id: patron.account.id },
        data: { passwordHash, mustChangePassword: false, active: true, role: "MEMBER" },
        select: { id: true, email: true },
      });
    }
    const existing = await transaction.user.findFirst({ where: { email: patron.email } });
    if (existing) throw new ApiError(409, "This email address is already used by a staff account.");
    return transaction.user.create({
      data: { name: patron.name, email: patron.email, passwordHash, role: "MEMBER", patronId: patron.id, mustChangePassword: false },
      select: { id: true, email: true },
    });
  });
  await audit(req, patron.account ? "RESET_PORTAL_PASSWORD" : "CREATE_PORTAL_ACCOUNT", "PATRON", patron.id);
  res.status(patron.account ? 200 : 201).json({ id: account.id, email: account.email });
}));

app.delete("/api/patrons/:id", asyncRoute(async (req, res) => {
  const patron = await prisma.patron.findUnique({ where: { id: req.params.id } });
  if (!patron) { res.status(404).json({ error: "Patron not found." }); return; }
  if (await prisma.loan.count({ where: { patronId: patron.id } })) { res.status(409).json({ error: "A patron with circulation history cannot be deleted." }); return; }
  await prisma.patron.delete({ where: { id: patron.id } });
  await audit(req, "DELETE", "PATRON", patron.id);
  res.status(204).end();
}));

function getBorrowerTypeFilter(value: unknown): PatronType | "ALL" | null {
  if (value === undefined) return "STUDENT";
  return value === "STUDENT" || value === "TEACHER" || value === "ALL" ? value : null;
}

const LEGACY_BORROW_DATE = new Date("2026-09-15T00:00:00.000Z");

function parseDateOnly(value: unknown): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
}

function addUtcDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

app.get("/api/loans", asyncRoute(async (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : "ALL";
  if (!["ALL", "ACTIVE", "OVERDUE", "RETURNED"].includes(status)) { res.status(400).json({ error: "Invalid loan status filter." }); return; }
  const typeFilter = getBorrowerTypeFilter(req.query.type);
  if (!typeFilter) {
    res.status(400).json({ error: "Invalid patron type filter." });
    return;
  }
  const patronId = req.query.patronId === undefined ? undefined :
    typeof req.query.patronId === "string" ? req.query.patronId.trim() : "";
  if (req.query.patronId !== undefined && (!patronId || patronId.length > 128)) {
    res.status(400).json({ error: "A valid patron ID is required." });
    return;
  }
  const patronType: PatronType | undefined = typeFilter === "ALL" ? undefined : typeFilter;
  const borrowerWhere = patronType ? {
    borrowerType: patronType,
    patron: {
      is: {
        type: patronType,
        ...(patronType === "TEACHER" ? {
          memberCode: { not: { startsWith: "STU" } },
          id: { not: { startsWith: "STU" } },
        } : {}),
      },
    },
  } : {};
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const [finePerDay, operations] = await Promise.all([getFinePerDay(), getOperationsSettings(req.tenantId ?? currentTenantId() ?? "default")]);
  const loans = await prisma.loan.findMany({
    where: {
      ...borrowerWhere,
      ...(patronId ? { patronId } : {}),
      ...(status === "OVERDUE" ? { status: "ACTIVE", dueDate: { lt: today } } :
        status === "ACTIVE" ? { status: "ACTIVE" } : {}),
    },
    include: { patron: { select: { name: true, memberCode: true } }, loanItems: { include: { book: { select: { title: true, author: true } }, examSheet: { select: { title: true, subject: true } }, payments: true } } },
    orderBy: { issuedAt: "desc" }, take: 500,
  });
  const items = loans.flatMap((loan) => loan.loanItems.map((item) => {
    const paid = item.payments.reduce((sum, payment) => sum + Number(payment.amount), 0);
    const fine = calculateCurrentFine(Number(item.fine), loan.dueDate, item.returnedAt, finePerDay, today, operations.gracePeriodDays);
    return {
      id: item.id, loanItemId: item.id, loanId: loan.id, itemType: item.bookId ? "BOOK" : "EXAM_SHEET",
      title: item.book?.title ?? item.examSheet?.title ?? "Unknown item", author: item.book?.author ?? item.examSheet?.subject ?? "",
      borrowerName: loan.patron?.name ?? "Unknown borrower", memberCode: loan.patron?.memberCode ?? "", borrowerType: loan.borrowerType,
      borrowDate: (loan.borrowDate ?? LEGACY_BORROW_DATE).toISOString(), dueDate: loan.dueDate.toISOString(),
      returnedAt: item.returnedAt?.toISOString() || null, status: item.returnedAt ? "RETURNED" : loan.dueDate < today ? "OVERDUE" : "CHECKED_OUT",
      fine, finePaid: paid, fineRemaining: Math.max(0, fine - paid),
    };
  }));
  res.json(status === "RETURNED" ? items.filter((item) => item.status === "RETURNED") :
    status === "ACTIVE" || status === "OVERDUE" ? items.filter((item) => item.status !== "RETURNED") : items);
}));

app.get("/api/borrower-summary", requireAdmin, asyncRoute(async (req, res) => {
  const monthFilter = req.query.month === undefined ? "ALL" :
    typeof req.query.month === "string" ? req.query.month : "";
  if (monthFilter !== "ALL" && !/^\d{4}-(0[1-9]|1[0-2])$/.test(monthFilter)) {
    res.status(400).json({ error: "Select a valid borrowing month." });
    return;
  }
  const loans = await prisma.loan.findMany({
    where: { loanItems: { some: { bookId: { not: null } } } },
    select: {
      borrowerType: true,
      borrowDate: true,
      issuedAt: true,
      patron: { select: { id: true, name: true, memberCode: true, grade: true, department: true } },
      loanItems: { where: { bookId: { not: null } }, select: { returnedAt: true } },
    },
  });
  const months = new Set<string>();
  const summaries = new Map<string, {
    id: string; borrowerName: string; memberCode: string; borrowerType: string; grade: string; department: string;
    totalBorrowed: number; unreturned: number; returned: number;
  }>();
  for (const loan of loans) {
    const activityDate = loan.borrowDate ?? loan.issuedAt;
    const activityMonth = activityDate.toISOString().slice(0, 7);
    months.add(activityMonth);
    if (monthFilter !== "ALL" && activityMonth !== monthFilter) continue;
    const borrower = summaries.get(loan.patron.id) ?? {
      id: loan.patron.id,
      borrowerName: loan.patron.name,
      memberCode: loan.patron.memberCode,
      borrowerType: loan.borrowerType,
      grade: loan.patron.grade ?? "",
      department: loan.patron.department ?? "",
      totalBorrowed: 0,
      unreturned: 0,
      returned: 0,
    };
    for (const item of loan.loanItems) {
      borrower.totalBorrowed += 1;
      if (item.returnedAt) borrower.returned += 1;
      else borrower.unreturned += 1;
    }
    summaries.set(loan.patron.id, borrower);
  }
  const rows = [...summaries.values()].sort((left, right) => left.borrowerName.localeCompare(right.borrowerName));
  res.json({ rows, months: [...months].sort((left, right) => right.localeCompare(left)) });
}));

app.put("/api/loans/items/:id", requireStaff, asyncRoute(async (req, res) => {
  const typeFilter = getBorrowerTypeFilter(req.query.type);
  if (!typeFilter || typeFilter === "ALL") { res.status(400).json({ error: "A valid patron type is required." }); return; }
  const { borrowDate, dueDate } = req.body as { borrowDate?: unknown; dueDate?: unknown };
  const parsedDueDate = parseDateOnly(dueDate);
  const parsedBorrowDate = borrowDate === undefined ? undefined : parseDateOnly(borrowDate);
  if (!parsedDueDate) {
    res.status(400).json({ error: "Enter a valid due date." });
    return;
  }
  if (borrowDate !== undefined && !parsedBorrowDate) {
    res.status(400).json({ error: "Enter a valid borrow date." });
    return;
  }
  const operations = await getOperationsSettings(req.tenantId ?? currentTenantId() ?? "default");
  const renewalLimit = new Date();
  renewalLimit.setUTCHours(0, 0, 0, 0);
  if (parsedDueDate > addUtcDays(renewalLimit, operations.defaultLoanDays)) {
    throw new ApiError(400, "The due date exceeds the library's maximum loan period.", "LOAN_TERM_EXCEEDED");
  }
  const loan = await prisma.$transaction(async (transaction) => {
    const item = await transaction.loanItem.findFirst({
      where: { id: req.params.id, loan: { borrowerType: typeFilter } },
      select: { id: true, loanId: true },
    });
    if (!item) throw new ApiError(404, "Borrowing record not found.");
    return transaction.loan.update({
      where: { id: item.loanId },
      data: { borrowDate: parsedBorrowDate ?? LEGACY_BORROW_DATE, dueDate: parsedDueDate },
      select: { id: true, borrowDate: true, dueDate: true, borrowerType: true },
    });
  });
  await audit(req, "UPDATE", "LOAN_ITEM", req.params.id, {
    loanId: loan.id,
    borrowerType: loan.borrowerType,
    borrowDate: (loan.borrowDate ?? LEGACY_BORROW_DATE).toISOString(),
    dueDate: loan.dueDate.toISOString(),
  });
  res.json({ borrowDate: (loan.borrowDate ?? LEGACY_BORROW_DATE).toISOString(), dueDate: loan.dueDate.toISOString() });
}));

const clearResolvedBorrowings = asyncRoute(async (req, res) => {
  const typeFilter = getBorrowerTypeFilter(req.query.type);
  if (!typeFilter) { res.status(400).json({ error: "Invalid patron type filter." }); return; }
  const deletedCount = await prisma.$transaction(async (transaction) => {
    const candidates = await transaction.loanItem.findMany({
      where: {
        returnedAt: { not: null }, fine: { lte: 0 }, payments: { none: {} },
        ...(typeFilter === "ALL" ? {} : { loan: { borrowerType: typeFilter } }),
      },
      select: { id: true, loanId: true },
    });
    if (!candidates.length) return 0;
    await transaction.loanItem.deleteMany({ where: { id: { in: candidates.map((item) => item.id) } } });
    await transaction.loan.deleteMany({
      where: { id: { in: [...new Set(candidates.map((item) => item.loanId))] }, loanItems: { none: {} } },
    });
    return candidates.length;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  await audit(req, "CLEAR_HISTORY", "LOAN_ITEM", undefined, { deletedCount });
  res.json({ deletedCount });
});

app.delete("/api/borrowings/clear", requireStaff, clearResolvedBorrowings);
app.delete("/api/loans/clear", requireStaff, clearResolvedBorrowings);

const deleteResolvedBorrowing = asyncRoute(async (req, res) => {
  const typeFilter = getBorrowerTypeFilter(req.query.type);
  if (!typeFilter) { res.status(400).json({ error: "Invalid patron type filter." }); return; }
  const item = await prisma.$transaction(async (transaction) => {
    const current = await transaction.loanItem.findFirst({
      where: {
        id: req.params.id,
        ...(typeFilter === "ALL" ? {} : { loan: { borrowerType: typeFilter } }),
      },
      include: { payments: { select: { id: true } }, loan: { select: { borrowerType: true } } },
    });
    if (!current) throw new ApiError(404, "Borrowing record not found.");
    if (Number(current.fine) > 0 || current.payments.length) {
      throw new ApiError(409, "Records with outstanding fines or payment history cannot be deleted.");
    }
    if (!current.returnedAt) {
      if (current.bookId) {
        await transaction.book.update({ where: { id: current.bookId }, data: { availableCopies: { increment: 1 } } });
      } else if (current.examSheetId) {
        await transaction.examSheet.update({ where: { id: current.examSheetId }, data: { availableCopies: { increment: 1 } } });
      }
    }
    await transaction.loanItem.delete({ where: { id: current.id } });
    if (!(await transaction.loanItem.count({ where: { loanId: current.loanId } }))) {
      await transaction.loan.delete({ where: { id: current.loanId } });
    }
    return current;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  await audit(req, "DELETE", "LOAN_ITEM", item.id, { loanId: item.loanId, borrowerType: item.loan.borrowerType });
  res.status(204).end();
});

app.delete("/api/borrowings/:id", requireStaff, deleteResolvedBorrowing);
app.delete("/api/loans/items/:id", requireStaff, deleteResolvedBorrowing);

app.get("/api/portal/loans", asyncRoute(async (req, res) => {
  const patronId = req.user?.patronId;
  if (!patronId) { res.status(403).json({ error: "A linked patron account is required." }); return; }
  const loans = await prisma.loan.findMany({
    where: { patronId },
    include: { loanItems: { include: { book: { select: { title: true, author: true } }, examSheet: { select: { title: true, subject: true } }, payments: true } } },
    orderBy: { issuedAt: "desc" },
    take: 200,
  });
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const [finePerDay, operations] = await Promise.all([getFinePerDay(), getOperationsSettings(req.tenantId ?? currentTenantId() ?? "default")]);
  res.json(loans.flatMap((loan) => loan.loanItems.map((item) => {
    const fine = calculateCurrentFine(Number(item.fine), loan.dueDate, item.returnedAt, finePerDay, today, operations.gracePeriodDays);
    const paid = item.payments.reduce((sum, payment) => sum + Number(payment.amount), 0);
    return {
      id: item.id,
      loanId: loan.id,
      itemType: item.bookId ? "BOOK" : "EXAM_SHEET",
      title: item.book?.title ?? item.examSheet?.title ?? "Unknown item",
      author: item.book?.author ?? item.examSheet?.subject ?? "",
      issuedAt: loan.issuedAt.toISOString(),
      borrowDate: (loan.borrowDate ?? LEGACY_BORROW_DATE).toISOString(),
      dueDate: loan.dueDate.toISOString(),
      returnedAt: item.returnedAt?.toISOString() || null,
      status: item.returnedAt ? "RETURNED" : loan.dueDate < today ? "OVERDUE" : "CHECKED_OUT",
      fine,
      fineRemaining: Math.max(0, roundMoney(fine - paid)),
    };
  })));
}));

app.get("/api/portal/reservations", asyncRoute(async (req, res) => {
  const patronId = req.user?.patronId;
  if (!patronId) { res.status(403).json({ error: "A linked patron account is required." }); return; }
  const reservations = await prisma.bookReservation.findMany({
    where: { patronId },
    include: {
      book: { select: { id: true, title: true, author: true, availableCopies: true, category: true } },
      examSheet: { select: { id: true, title: true, subject: true, grade: true, examYear: true, availableCopies: true } },
    },
    orderBy: { requestedAt: "desc" },
    take: 200,
  });
  res.json(reservations);
}));

app.get("/api/portal/video-reservation-notifications", asyncRoute(async (req, res) => {
  const tenantId = req.tenantId;
  const patronId = req.user?.patronId;
  if (!tenantId || req.user?.role !== "MEMBER" || !patronId ||
      !await prisma.patron.findFirst({ where: { id: patronId, tenantId, type: "TEACHER", active: true }, select: { id: true } })) {
    res.status(403).json({ error: "An active teacher account is required to view reservation notifications." });
    return;
  }
  const reservations = await prisma.videoReservation.findMany({
    where: { tenantId, teacherId: patronId },
    select: { id: true },
  });
  if (!reservations.length) { res.json([]); return; }
  const notifications = await prisma.auditLog.findMany({
    where: {
      tenantId,
      entity: "VIDEO_RESERVATION",
      entityId: { in: reservations.map(({ id }) => id) },
      action: { in: ["CREATE", "APPROVE", "REJECT", "CANCEL", "COMPLETE", "RESUBMIT"] },
    },
    select: {
      id: true, action: true, entity: true, entityId: true, details: true, createdAt: true,
      user: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  res.json(notifications);
}));

app.post("/api/portal/reservations", asyncRoute(async (req, res) => {
  const patronId = req.user?.patronId;
  const bookId = typeof req.body.bookId === "string" ? req.body.bookId.trim() : "";
  const examSheetId = typeof req.body.examSheetId === "string" ? req.body.examSheetId.trim() : "";
  if (!patronId) { res.status(403).json({ error: "A linked patron account is required." }); return; }
  if (Boolean(bookId) === Boolean(examSheetId)) {
    res.status(400).json({ error: "Choose one book or exam sheet to place a reservation request." });
    return;
  }
  const isBook = Boolean(bookId);
  const itemId = bookId || examSheetId;
  const [item, previousRequest] = isBook
    ? await Promise.all([
      prisma.book.findUnique({ where: { id: itemId }, select: { id: true } }),
      prisma.bookReservation.findFirst({
        where: { patronId, bookId: itemId, status: { in: ["REQUESTED", "RESERVED"] } },
        select: { id: true },
      }),
    ])
    : await Promise.all([
      prisma.examSheet.findUnique({ where: { id: itemId }, select: { id: true } }),
      prisma.bookReservation.findFirst({
        where: { patronId, examSheetId: itemId, status: { in: ["REQUESTED", "RESERVED"] } },
        select: { id: true },
      }),
    ]);
  if (!item) { res.status(404).json({ error: isBook ? "Book not found." : "Exam sheet not found." }); return; }
  if (previousRequest) { res.status(409).json({ error: "You already have an active request for this item." }); return; }
  const approvalPolicy = await getOperationsSettings(req.tenantId ?? currentTenantId() ?? "default");
  const reservation = await prisma.bookReservation.create({
    data: {
      patronId,
      status: approvalPolicy.reservationApproval === "automatic" ? "RESERVED" : "REQUESTED",
      ...(isBook ? { bookId } : { examSheetId }),
    },
    include: {
      book: { select: { id: true, title: true, author: true } },
      examSheet: { select: { id: true, title: true, subject: true } },
    },
  });
  if (req.tenantId && reservation.status === "REQUESTED") {
    const item = reservation.book || reservation.examSheet;
    await notifyNewReservation(
      req.tenantId,
      patronId,
      isBook ? "Book" : "Exam sheet",
      item?.title || "an item",
    );
  }
  if (req.tenantId && reservation.status === "RESERVED") {
    await notifyReservationStatus(req.tenantId, req.user?.id, "RESERVED", reservation.book?.title || reservation.examSheet?.title || "your item");
  }
  res.status(201).json(reservation);
}));

app.post("/api/portal/reservations/:id/cancel", asyncRoute(async (req, res) => {
  const patronId = req.user?.patronId;
  if (!patronId) { res.status(403).json({ error: "A linked patron account is required." }); return; }
  const result = await prisma.bookReservation.updateMany({
    where: { id: req.params.id, patronId, status: { in: ["REQUESTED", "RESERVED"] } },
    data: { status: "CANCELLED" },
  });
  if (!result.count) { res.status(404).json({ error: "Active reservation not found." }); return; }
  const reservation = await prisma.bookReservation.findUnique({
    where: { id: req.params.id },
    select: { book: { select: { title: true } }, examSheet: { select: { title: true } } },
  });
  if (req.tenantId) {
    await notifyReservationStatus(
      req.tenantId,
      req.user?.id,
      "CANCELLED",
      reservation?.book?.title || reservation?.examSheet?.title || "your item",
    );
  }
  res.json({ id: req.params.id, status: "CANCELLED" });
}));

app.get("/api/reservations", requireStaff, asyncRoute(async (_req, res) => {
  res.json(await prisma.bookReservation.findMany({
    include: {
      patron: { select: { name: true, memberCode: true, email: true } },
      book: { select: { id: true, title: true, author: true } },
      examSheet: { select: { id: true, title: true, subject: true } },
    },
    orderBy: { requestedAt: "asc" },
    take: 500,
  }));
}));

app.delete("/api/reservations/clear", requireStaff, asyncRoute(async (req, res) => {
  const result = await prisma.bookReservation.deleteMany({
    where: { status: { in: ["FULFILLED", "CANCELLED"] } },
  });
  await audit(req, "CLEAR_HISTORY", "BOOK_RESERVATION", undefined, { deletedCount: result.count });
  res.json({ deletedCount: result.count });
}));

app.delete("/api/reservations/:id", requireStaff, asyncRoute(async (req, res) => {
  const reservation = await prisma.bookReservation.findUnique({
    where: { id: req.params.id },
    select: { id: true, status: true },
  });
  if (!reservation) { res.status(404).json({ error: "Reservation not found." }); return; }
  await prisma.bookReservation.delete({ where: { id: reservation.id } });
  await audit(req, "DELETE", "BOOK_RESERVATION", reservation.id, { status: reservation.status });
  res.status(204).end();
}));

app.put("/api/reservations/:id", requireStaff, asyncRoute(async (req, res) => {
  const allowedStatuses = ["RESERVED", "FULFILLED", "CANCELLED"] as const;
  const status = typeof req.body.status === "string"
    ? allowedStatuses.find((candidate) => candidate === req.body.status)
    : undefined;
  if (!status) {
    res.status(400).json({ error: "Reservation status must be RESERVED, FULFILLED, or CANCELLED." });
    return;
  }
  if (status === "FULFILLED") {
    const operations = await getOperationsSettings(req.tenantId ?? currentTenantId() ?? "default");
    const requestedDueDate = req.body.dueDate;
    const dueDate = requestedDueDate === undefined
      ? addUtcDays(new Date(), operations.defaultLoanDays)
      : typeof requestedDueDate === "string" && !Number.isNaN(Date.parse(requestedDueDate))
        ? new Date(requestedDueDate)
        : null;
    const earliestDueDate = new Date();
    earliestDueDate.setUTCHours(0, 0, 0, 0);
    if (!dueDate || dueDate.getTime() < earliestDueDate.getTime()) {
      res.status(400).json({ error: "A valid due date on or after today is required to issue a reservation." });
      return;
    }
    if (dueDate > addUtcDays(earliestDueDate, operations.defaultLoanDays)) {
      throw new ApiError(400, "The due date exceeds the library's maximum loan period.", "LOAN_TERM_EXCEEDED");
    }
    const result = await prisma.$transaction(async (transaction) => {
      const existing = await transaction.bookReservation.findUnique({
        where: { id: req.params.id },
        include: {
          patron: { select: { id: true, name: true, memberCode: true, type: true, active: true } },
          book: { select: { id: true, title: true } },
          examSheet: { select: { id: true, title: true } },
        },
      });
      if (!existing) throw new ApiError(404, "Reservation not found.");
      if (existing.status !== "REQUESTED" && existing.status !== "RESERVED") {
        throw new ApiError(409, `Reservation cannot be issued from ${existing.status}.`);
      }
      if (!existing.patron.active) throw new ApiError(409, "An inactive patron cannot receive a loan.");
      const tenantId = currentTenantId() ?? "default";
      const currentItems = await transaction.loanItem.count({
        where: { tenantId, returnedAt: null, loan: { tenantId, patronId: existing.patronId, status: "ACTIVE" } },
      });
      if (currentItems + 1 > operations.maxActiveLoans) {
        throw new ApiError(409, "This borrower has reached the maximum number of active loans.", "LOAN_LIMIT_REACHED");
      }
      const itemId = existing.bookId || existing.examSheetId;
      if (!itemId) throw new ApiError(409, "The reserved item is missing.");
      const isBook = Boolean(existing.bookId);
      const inventoryUpdate = isBook
        ? await transaction.book.updateMany({
          where: { id: itemId, availableCopies: { gt: 0 } },
          data: { availableCopies: { decrement: 1 } },
        })
        : await transaction.examSheet.updateMany({
          where: { id: itemId, availableCopies: { gt: 0 } },
          data: { availableCopies: { decrement: 1 } },
        });
      if (!inventoryUpdate.count) throw new ApiError(409, "This item is no longer available to issue.");
      const reservationUpdate = await transaction.bookReservation.updateMany({
        where: { id: existing.id, status: existing.status },
        data: { status: "FULFILLED" },
      });
      if (!reservationUpdate.count) throw new ApiError(409, "Reservation status changed; reload and try again.");
      const loan = await transaction.loan.create({
        data: {
          patronId: existing.patronId, borrowerType: existing.patron.type, dueDate,
          loanItems: { create: [isBook ? { bookId: itemId } : { examSheetId: itemId }] },
        },
        include: { loanItems: true },
      });
      return { reservation: existing, loan };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    await audit(req, "FULFILL_BOOK_RESERVATION", "BOOK_RESERVATION", result.reservation.id, { loanId: result.loan.id });
    await audit(req, "CREATE", "LOAN", result.loan.id, {
      reservationId: result.reservation.id, bookCount: 1, borrowerType: result.loan.borrowerType,
    });
    res.json({ id: result.reservation.id, status: "FULFILLED", loanId: result.loan.id });
    return;
  }
  const existing = await prisma.bookReservation.findUnique({ where: { id: req.params.id } });
  if (!existing) { res.status(404).json({ error: "Reservation not found." }); return; }
  const validTransition =
    (existing.status === "REQUESTED" && (status === "RESERVED" || status === "CANCELLED")) ||
    (existing.status === "RESERVED" && status === "CANCELLED");
  if (!validTransition) {
    res.status(409).json({ error: `Reservation cannot transition from ${existing.status} to ${status}.` });
    return;
  }
  const update = await prisma.bookReservation.updateMany({
    where: { id: existing.id, status: existing.status },
    data: { status },
  });
  if (!update.count) { res.status(409).json({ error: "Reservation status changed; reload and try again." }); return; }
  const reservation = await prisma.bookReservation.findUniqueOrThrow({
    where: { id: existing.id },
    include: {
      patron: { select: { name: true, memberCode: true } },
      book: { select: { id: true, title: true, author: true } },
      examSheet: { select: { id: true, title: true, subject: true } },
    },
  });
  await audit(req, "UPDATE", "BOOK_RESERVATION", reservation.id, { status });
  if ((status === "RESERVED" || status === "CANCELLED") && req.tenantId) {
    const reservingUser = await prisma.user.findFirst({
      where: { patronId: reservation.patronId },
      select: { id: true },
    });
    await notifyReservationStatus(
      req.tenantId,
      reservingUser?.id,
      status,
      reservation.book?.title || reservation.examSheet?.title || "your item",
    );
  }
  res.json(reservation);
}));

app.post("/api/notifications/overdue/run", requireAdmin, asyncRoute(async (req, res) => {
  if (!req.tenantId) { res.status(400).json({ error: "A school context is required." }); return; }
  res.json(await runDailyOverdueNotifications(req.tenantId));
}));

app.post("/api/loans", asyncRoute(async (req, res) => {
  const { patronId, patronType, bookIds, borrowDate, dueDate } = req.body as { patronId?: unknown; patronType?: unknown; bookIds?: unknown; borrowDate?: unknown; dueDate?: unknown; items?: unknown };
  const rawItems: unknown = req.body.items;
  const requestedItems: { type: unknown; id: unknown }[] = Array.isArray(rawItems)
    ? rawItems.flatMap((rawItem: unknown) => {
      if (!rawItem || typeof rawItem !== "object") return [];
      const item = rawItem as Record<string, unknown>;
      return [{ type: item.type, id: item.id }];
    })
    : Array.isArray(bookIds) ? bookIds.map((id: unknown) => ({ type: "BOOK", id })) : [];
  if (typeof patronId !== "string" || !patronId || requestedItems.length < 1 || requestedItems.length > 20) {
    res.status(400).json({ error: "A borrower and 1–20 items are required." });
    return;
  }
  const parsedBorrowDate = borrowDate === undefined ? new Date() : parseDateOnly(borrowDate);
  if (!parsedBorrowDate) {
    res.status(400).json({ error: "Enter a valid borrow date." });
    return;
  }
  const operations = await getOperationsSettings(req.tenantId ?? currentTenantId() ?? "default");
  const requestedDueDate = dueDate === undefined ? null : parseDateOnly(dueDate);
  if (dueDate !== undefined && !requestedDueDate) {
    res.status(400).json({ error: "Enter a valid due date." });
    return;
  }
  const parsedDueDate = requestedDueDate ?? addUtcDays(parsedBorrowDate, operations.defaultLoanDays);
  const earliestDueDate = new Date();
  earliestDueDate.setUTCHours(0, 0, 0, 0);
  if (parsedDueDate < earliestDueDate) {
    res.status(400).json({ error: "A valid due date on or after today is required." });
    return;
  }
  if (parsedDueDate > addUtcDays(parsedBorrowDate, operations.defaultLoanDays)) {
    throw new ApiError(400, "The due date exceeds the library's maximum loan period.", "LOAN_TERM_EXCEEDED");
  }
  if (patronType !== "STUDENT" && patronType !== "TEACHER") {
    res.status(400).json({ error: "Invalid patron type." });
    return;
  }
  if (requestedItems.some((item) => (item.type !== "BOOK" && item.type !== "EXAM_SHEET") || typeof item.id !== "string" || !item.id)) {
    res.status(400).json({ error: "Each loan item must identify a valid book or exam sheet." });
    return;
  }
  const uniqueKeys = requestedItems.map((item) => `${item.type}:${item.id}`);
  if (new Set(uniqueKeys).size !== uniqueKeys.length) { res.status(400).json({ error: "An item may only be selected once per transaction." }); return; }
  const loan = await prisma.$transaction(async (transaction) => {
    const patron = await transaction.patron.findFirst({ where: { id: patronId, active: true } });
    if (!patron) throw new ApiError(404, "Active patron not found.");
    if (patron.type !== patronType) throw new ApiError(409, `This borrowing is restricted to ${patronType.toLowerCase()} patrons.`);
    const tenantId = currentTenantId() ?? "default";
    const currentItems = await transaction.loanItem.count({
      where: { tenantId, returnedAt: null, loan: { tenantId, patronId, status: "ACTIVE" } },
    });
    if (currentItems + requestedItems.length > operations.maxActiveLoans) {
      throw new ApiError(409, "This borrower has reached the maximum number of active loans.", "LOAN_LIMIT_REACHED");
    }
    for (const item of requestedItems) {
      if (item.type === "BOOK") {
        const updated = await transaction.book.updateMany({ where: { id: item.id as string, availableCopies: { gt: 0 } }, data: { availableCopies: { decrement: 1 } } });
        if (!updated.count) throw new ApiError(409, `Book ${item.id} is unavailable.`);
      } else {
        const updated = await transaction.examSheet.updateMany({ where: { id: item.id as string, availableCopies: { gt: 0 } }, data: { availableCopies: { decrement: 1 } } });
        if (!updated.count) throw new ApiError(409, `Exam sheet ${item.id} is unavailable.`);
      }
    }
    return transaction.loan.create({
      data: {
        patronId, borrowerType: patron.type, borrowDate: parsedBorrowDate, dueDate: parsedDueDate,
        loanItems: { create: requestedItems.map((item) => item.type === "BOOK" ? { bookId: item.id as string } : { examSheetId: item.id as string }) },
      }, include: { loanItems: true },
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  await audit(req, "CREATE", "LOAN", loan.id, { itemCount: requestedItems.length, borrowerType: patronType });
  res.status(201).json(loan);
}));

app.post("/api/loans/items/:id/return", asyncRoute(async (req, res) => {
  const item = await returnLoanItem(req.params.id);
  const loan = await prisma.loan.findUnique({ where: { id: item.loanId }, select: { borrowerType: true } });
  await audit(req, "RETURN", "LOAN_ITEM", item.id, { fine: Number(item.fine), borrowerType: loan?.borrowerType });
  res.json(item);
}));

app.post("/api/loans/return", asyncRoute(async (req, res) => {
  const itemIds = req.body.itemIds;
  if (!Array.isArray(itemIds) || itemIds.length < 1 || itemIds.length > 100 ||
      itemIds.some((id: unknown) => typeof id !== "string" || !id) ||
      new Set(itemIds).size !== itemIds.length) {
    res.status(400).json({ error: "Provide 1–100 unique loan item IDs to return." });
    return;
  }
  const returned = await returnLoanItems(itemIds);
  const returnedItems = await prisma.loanItem.findMany({
    where: { id: { in: returned.map((item) => item.id) } },
    select: { id: true, loan: { select: { borrowerType: true } } },
  });
  const borrowerTypes = new Map(returnedItems.map((item) => [item.id, item.loan.borrowerType]));
  await Promise.all(returned.map((item) => audit(req, "RETURN", "LOAN_ITEM", item.id, {
    fine: Number(item.fine), borrowerType: borrowerTypes.get(item.id),
  })));
  res.json(returned);
}));

app.post("/api/loans/scan/return", asyncRoute(async (req, res) => {
  const code = typeof req.body.code === "string" ? req.body.code.trim() : "";
  if (!code || code.length > 128) { res.status(400).json({ error: "A valid book barcode or ISBN is required." }); return; }
  const book = await prisma.book.findFirst({
    where: { OR: [{ id: code }, { isbn: code }] },
    select: { id: true, title: true },
  });
  if (!book) { res.status(404).json({ error: "No book matches that barcode." }); return; }
  const loanItem = await prisma.loanItem.findFirst({
    where: { bookId: book.id, returnedAt: null, loan: { status: "ACTIVE" } },
    include: { loan: { include: { patron: { select: { name: true, memberCode: true } } } } },
    orderBy: { loan: { issuedAt: "asc" } },
  });
  if (!loanItem) { res.status(409).json({ error: "No active checkout was found for this book." }); return; }
  const returned = await returnLoanItem(loanItem.id);
  await audit(req, "SCAN_RETURN", "LOAN_ITEM", returned.id, {
    bookId: book.id, borrowerId: loanItem.loan.patronId, borrowerType: loanItem.loan.borrowerType,
  });
  res.json({ id: returned.id, title: book.title, borrowerName: loanItem.loan.patron.name, memberCode: loanItem.loan.patron.memberCode, fine: Number(returned.fine) });
}));

app.post("/api/loans/items/:id/fines/pay", asyncRoute(async (req, res) => {
  const amount = roundMoney(Number(req.body.amount));
  if (!Number.isFinite(amount) || amount <= 0) { res.status(400).json({ error: "Payment must be a positive amount." }); return; }
  const [finePerDay, operations] = await Promise.all([
    getFinePerDay(),
    getOperationsSettings(req.tenantId ?? currentTenantId() ?? "default"),
  ]);
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const { payment, borrowerType } = await prisma.$transaction(async (transaction) => {
    const item = await transaction.loanItem.findUnique({ where: { id: req.params.id }, include: { payments: true, loan: true } });
    if (!item) throw new ApiError(404, "Loan item not found.");
    const fine = calculateCurrentFine(Number(item.fine), item.loan.dueDate, item.returnedAt, finePerDay, today, operations.gracePeriodDays);
    if (fine > Number(item.fine)) await transaction.loanItem.update({ where: { id: item.id }, data: { fine } });
    const balance = fine - item.payments.reduce((sum, entry) => sum + Number(entry.amount), 0);
    if (amount > balance) throw new ApiError(409, "Payment cannot exceed the outstanding fine.");
    return {
      payment: await transaction.finePayment.create({ data: { loanItemId: item.id, amount: roundMoney(amount), receivedById: req.user!.id } }),
      borrowerType: item.loan.borrowerType,
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  await audit(req, "FINE_PAYMENT", "LOAN_ITEM", req.params.id, { amount, borrowerType });
  res.status(201).json(payment);
}));

app.get("/api/inventory", asyncRoute(async (req, res) => {
  const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
  res.json(await prisma.inventoryAsset.findMany({
    where: search ? { OR: [{ name: { contains: search } }, { category: { contains: search } }] } : {},
    orderBy: { name: "asc" }, take: 500,
  }));
}));

app.post("/api/inventory", asyncRoute(async (req, res) => {
  const body = req.body as Record<string, unknown>;
  if (!requiredText(body.name) || !requiredText(body.category)) { res.status(400).json({ error: "Asset name and category are required." }); return; }
  const quantity = body.quantity === undefined ? 1 : positiveInteger(body.quantity, NaN);
  if (!Number.isInteger(quantity)) { res.status(400).json({ error: "Quantity must be a positive whole number." }); return; }
  const condition = optionalText(body.condition) || "GOOD";
  if (!["NEW", "GOOD", "NEEDS_REPAIR", "WRITTEN_OFF"].includes(condition)) { res.status(400).json({ error: "Invalid asset condition." }); return; }
  const customFields = await validateCustomFields(FormEntity.INVENTORY, body.customFields, true);
  const asset = await prisma.inventoryAsset.create({ data: {
    name: String(body.name).trim(), category: String(body.category).trim(), quantity,
    location: optionalText(body.location), condition, notes: optionalText(body.notes),
    value: optionalMoney(body.value), purchaseDate: optionalDate(body.purchaseDate),
    customFields,
  } });
  await audit(req, "CREATE", "INVENTORY", asset.id);
  res.status(201).json(asset);
}));

app.put("/api/inventory/:id", asyncRoute(async (req, res) => {
  const body = req.body as Record<string, unknown>;
  const data: Prisma.InventoryAssetUpdateInput = {};
  for (const key of ["name", "category", "location", "condition", "notes"] as const) {
    if (key in body) Object.assign(data, { [key]: optionalText(body[key]) });
  }
  if ("quantity" in body) {
    const quantity = positiveInteger(body.quantity, NaN);
    if (!Number.isInteger(quantity)) { res.status(400).json({ error: "Quantity must be a positive whole number." }); return; }
    data.quantity = quantity;
  }
  if ("value" in body) data.value = optionalMoney(body.value);
  if ("purchaseDate" in body) data.purchaseDate = optionalDate(body.purchaseDate);
  if ("condition" in body && !["NEW", "GOOD", "NEEDS_REPAIR", "WRITTEN_OFF"].includes(String(body.condition))) {
    res.status(400).json({ error: "Invalid asset condition." });
    return;
  }
  if ("customFields" in body) data.customFields = await validateCustomFields(FormEntity.INVENTORY, body.customFields, false);
  const asset = await prisma.inventoryAsset.update({ where: { id: req.params.id }, data });
  await audit(req, "UPDATE", "INVENTORY", asset.id);
  res.json(asset);
}));

app.delete("/api/inventory/:id", asyncRoute(async (req, res) => {
  await prisma.inventoryAsset.delete({ where: { id: req.params.id } });
  await audit(req, "DELETE", "INVENTORY", req.params.id);
  res.status(204).end();
}));

const cloudinaryFileTypes: Record<string, string[]> = {
  ".jpg": ["image/jpeg"],
  ".jpeg": ["image/jpeg"],
  ".png": ["image/png"],
  ".gif": ["image/gif"],
  ".webp": ["image/webp"],
  ".pdf": ["application/pdf"],
  ".mp3": ["audio/mpeg", "audio/mp3"],
  ".wav": ["audio/wav", "audio/x-wav"],
  ".m4a": ["audio/mp4", "audio/x-m4a"],
  ".ogg": ["audio/ogg", "application/ogg"],
};
const cloudinaryUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    if (!cloudinaryFileTypes[extension]?.includes(file.mimetype.toLowerCase())) {
      callback(new ApiError(400, "Only supported image, PDF, and audio files can be uploaded."));
      return;
    }
    callback(null, true);
  },
});

function uploadToCloudinary(file: Express.Multer.File): Promise<UploadApiResponse> {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream({
      resource_type: file.mimetype.toLowerCase() === "application/pdf" ? "image" : "auto",
      type: "upload",
      access_mode: "public",
    }, (error, result) => {
      if (error) {
        reject(error);
        return;
      }
      if (!result) {
        reject(new Error("Cloudinary did not return an upload result."));
        return;
      }
      resolve(result);
    });
    Readable.from([file.buffer]).pipe(stream);
  });
}

const uploadLibraryFile = asyncRoute(async (req, res) => {
  if (!req.file) { res.status(400).json({ error: "A file is required." }); return; }
  const recordType = req.body.recordType;
  const recordId = optionalText(req.body.recordId);
  if ((recordType === undefined) !== (recordId === undefined) ||
      (recordType !== undefined && recordType !== "BOOK" && recordType !== "EXAM_SHEET")) {
    res.status(400).json({ error: "Provide a valid recordType and recordId together to attach the file." });
    return;
  }
  if (recordId && recordType === "BOOK" && !await prisma.book.findUnique({ where: { id: recordId }, select: { id: true } })) {
    res.status(404).json({ error: "Book not found." });
    return;
  }
  if (recordId && recordType === "EXAM_SHEET" && !await prisma.examSheet.findUnique({ where: { id: recordId }, select: { id: true } })) {
    res.status(404).json({ error: "Exam sheet not found." });
    return;
  }
  if (!cloudinaryConfigured) {
    throw new ApiError(503, "Cloudinary uploads are not configured. Set the Cloudinary environment variables.");
  }
  const uploaded = await uploadToCloudinary(req.file);
  if (!isSecureFileUrl(uploaded.secure_url)) {
    throw new Error("Cloudinary did not return a valid secure file URL.");
  }
  if (recordId && recordType === "BOOK") {
    await prisma.book.update({ where: { id: recordId }, data: { filePath: uploaded.secure_url } });
  } else if (recordId && recordType === "EXAM_SHEET") {
    await prisma.examSheet.update({ where: { id: recordId }, data: { filePath: uploaded.secure_url } });
  }
  res.status(201).json({
    secure_url: uploaded.secure_url,
    filePath: uploaded.secure_url,
    public_id: uploaded.public_id,
    resource_type: uploaded.resource_type,
  });
});
app.post("/api/upload", requireStaff, cloudinaryUpload.single("file"), uploadLibraryFile);
app.post("/api/platform/upload", requirePlatformAdmin, cloudinaryUpload.single("file"), tenantRoute("default", uploadLibraryFile));

app.get("/api/books/:id/file", asyncRoute(async (req, res) => {
  const book = await prisma.book.findUnique({ where: { id: req.params.id }, select: { filePath: true } });
  if (!book?.filePath) { res.status(404).json({ error: "Book file not found." }); return; }
  const fileUrl = normalizeCloudinaryUrl(book.filePath) || (isSecureFileUrl(book.filePath) && !isBackendFileUrl(book.filePath) ? book.filePath : "");
  if (fileUrl) { res.redirect(302, fileUrl); return; }
  res.status(404).json({ error: "Book file is unavailable." });
}));

app.get("/api/exam-sheets/:id/file", asyncRoute(async (req, res) => {
  const examSheet = await prisma.examSheet.findUnique({ where: { id: req.params.id }, select: { filePath: true } });
  if (!examSheet?.filePath) { res.status(404).json({ error: "Exam sheet file not found." }); return; }
  const fileUrl = normalizeCloudinaryUrl(examSheet.filePath) || (isSecureFileUrl(examSheet.filePath) && !isBackendFileUrl(examSheet.filePath) ? examSheet.filePath : "");
  if (fileUrl) { res.redirect(302, fileUrl); return; }
  res.status(404).json({ error: "Exam sheet file is unavailable." });
}));

app.get("/api/media", asyncRoute(async (req, res) => {
  const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
  const records = await prisma.mediaAsset.findMany({
    where: search ? { OR: [
      { title: { contains: search, mode: "insensitive" } },
      { author: { contains: search, mode: "insensitive" } },
      { fileName: { contains: search, mode: "insensitive" } },
      { mediaType: { contains: search, mode: "insensitive" } },
      { category: { contains: search, mode: "insensitive" } },
    ] } : {},
    select: { id: true, title: true, author: true, mediaType: true, category: true, fileName: true, mimeType: true, filePath: true, fileSize: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  });
  res.json(records.map((record) => {
    const filePath = normalizeCloudinaryUrl(record.filePath) ||
      (isSecureFileUrl(record.filePath) && !isBackendFileUrl(record.filePath) ? record.filePath : null);
    const isPdf = record.mediaType.toUpperCase() === "PDF" ||
      record.mimeType.toLowerCase() === "application/pdf" || record.fileName.toLowerCase().endsWith(".pdf");
    return {
      ...record,
      filePath,
      url: filePath || (isPdf ? null : `/api/media/${record.id}/file`),
    };
  }));
}));

app.post("/api/media/youtube", requireStaff, asyncRoute(async (req, res) => {
  const title = optionalText(req.body.title);
  if (!title) throw new ApiError(400, "A video title is required.");
  let url: URL;
  try {
    url = new URL(typeof req.body.url === "string" ? req.body.url : "");
  } catch {
    throw new ApiError(400, "Enter a valid YouTube video URL.");
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  let videoId = "";
  let playlistId = "";
  const validYoutubeHost = host === "youtu.be" || ["youtube.com", "m.youtube.com", "youtube-nocookie.com"].includes(host);
  if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password && validYoutubeHost) {
    const playlistPath = url.pathname.match(/^\/playlist(?:\/([^/?]+))?\/?$/);
    const playlistPathId = playlistPath?.[1] || "";
    if (url.searchParams.has("list") || playlistPath) {
      playlistId = url.searchParams.get("list") || playlistPathId;
    } else if (host === "youtu.be") {
      videoId = url.pathname.split("/").filter(Boolean)[0] || "";
    } else {
      videoId = url.searchParams.get("v") || url.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/?]+)/)?.[1] || "";
    }
  }
  if (playlistId ? !/^[A-Za-z0-9_-]+$/.test(playlistId) : !/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    throw new ApiError(400, "Enter a valid YouTube video or playlist URL.");
  }
  url.protocol = "https:";
  const allowedCategories = ["Textbooks", "Course Materials", "Exam Sheets", "Fiction", "Others", "Reference", "Research Papers", "Course Material", "Other", ...Array.from({ length: 12 }, (_, index) => `Grade ${index + 1}`)];
  const category = typeof req.body.category === "string" ? req.body.category.trim() : "Other";
  if (!allowedCategories.includes(category)) throw new ApiError(400, "Choose a valid media category.");
  const media = await prisma.mediaAsset.create({ data: {
    title,
    mediaType: "VIDEO",
    category,
    fileName: `YouTube-${playlistId ? `Playlist-${playlistId}` : videoId}`,
    mimeType: "video/youtube",
    filePath: url.href,
    fileSize: 0,
  } });
  await audit(req, "CREATE", "MEDIA", media.id);
  res.status(201).json(media);
}));

app.post("/api/media/upload", cloudinaryUpload.single("file"), asyncRoute(async (req, res) => {
  if (!req.file) { res.status(400).json({ error: "A media file is required." }); return; }
  const extension = path.extname(req.file.originalname).toLowerCase();
  if (extension === ".pdf") {
    try {
      const pdf = await PDFDocument.load(req.file.buffer);
      if (pdf.getPageCount() > 2000) throw new ApiError(400, "PDFs are limited to 2,000 pages.");
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(400, "The uploaded file is not a valid PDF.");
    }
  } else if (!req.file.mimetype.startsWith("audio/")) {
    throw new ApiError(400, "The uploaded file is not a supported audio file.");
  }
  const allowedCategories = ["Textbooks", "Course Materials", "Exam Sheets", "Fiction", "Others", "Reference", "Research Papers", "Course Material", "Other"];
  const category = typeof req.body.category === "string" ? req.body.category.trim() : "";
  if (category && !allowedCategories.includes(category)) {
    throw new ApiError(400, "Choose a valid media category.");
  }
  if (!cloudinaryConfigured) {
    throw new ApiError(503, "Cloudinary uploads are not configured. Set the Cloudinary environment variables.");
  }
  const uploaded = await uploadToCloudinary(req.file);
  if (!isSecureFileUrl(uploaded.secure_url)) {
    throw new Error("Cloudinary did not return a valid secure file URL.");
  }
  const media = await prisma.mediaAsset.create({ data: {
    title: optionalText(req.body.title) || req.file.originalname,
    mediaType: extension === ".pdf" ? "PDF" : "AUDIO",
    category: category || "Other",
    fileName: path.basename(req.file.originalname), mimeType: req.file.mimetype,
    filePath: uploaded.secure_url, fileSize: req.file.size,
  } });
  await audit(req, "UPLOAD", "MEDIA", media.id);
  res.status(201).json({ ...media, url: uploaded.secure_url });
}));

app.delete("/api/media/:id", requireStaff, asyncRoute(async (req, res) => {
  const media = await prisma.mediaAsset.findUnique({ where: { id: req.params.id } });
  if (!media) { res.status(404).json({ error: "Media file not found." }); return; }
  await prisma.mediaAsset.delete({ where: { id: media.id } });
  if (!isSecureFileUrl(media.filePath)) {
    try {
      await unlink(path.resolve(uploadDirectory, path.basename(media.filePath)));
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }
  await audit(req, "DELETE", "MEDIA", media.id);
  res.status(204).end();
}));

app.get("/api/media/:id/file", (req: AuthRequest, res: Response, next: NextFunction) => {
  void prisma.mediaAsset.findUnique({ where: { id: req.params.id } }).then((media) => {
    if (!media) { res.status(404).json({ error: "Media file not found." }); return; }
    const isPdf = media.mediaType.toUpperCase() === "PDF" || media.mimeType.toLowerCase() === "application/pdf" || media.fileName.toLowerCase().endsWith(".pdf");
    const fileUrl = normalizeCloudinaryUrl(media.filePath) || (isSecureFileUrl(media.filePath) && !isBackendFileUrl(media.filePath) ? media.filePath : "");
    if (fileUrl) { res.redirect(302, fileUrl); return; }
    if (isPdf) { res.status(404).json({ error: "A direct PDF URL is unavailable." }); return; }
    const fileName = path.basename(media.filePath);
    if (!fileName) { res.status(404).json({ error: "Media file is unavailable." }); return; }
    res.type(media.mimeType).sendFile(path.resolve(uploadDirectory, fileName), (error) => {
      if (!error || res.headersSent) return;
      if ("code" in error && error.code === "ENOENT") {
        res.status(404).json({ error: "Media file is unavailable." });
        return;
      }
      next(error);
    });
  }).catch(next);
});

app.get("/api/custom-fields", asyncRoute(async (req, res) => {
  const entity = typeof req.query.entity === "string" ? req.query.entity : "";
  if (entity && !Object.values(FormEntity).includes(entity as FormEntity)) { res.status(400).json({ error: "Invalid custom field entity." }); return; }
  const fields = await prisma.customField.findMany({ where: entity ? { entity: entity as FormEntity } : {}, orderBy: { createdAt: "asc" } });
  res.json(fields.map((field) => ({ id: field.id, key: field.key, label: field.label, labelAm: field.labelAm, type: field.type, required: field.required, entity: field.entity })));
}));

app.post("/api/custom-fields", requireAdmin, asyncRoute(async (req, res) => {
  const { key, label, labelAm, type, entity, required } = req.body as { key?: string; label?: string; labelAm?: string; type?: string; entity?: FormEntity; required?: boolean };
  if (!requiredText(key) || !requiredText(label) || !entity || !Object.values(FormEntity).includes(entity) || !/^[a-z][a-z0-9_]{0,49}$/.test(key)) {
    res.status(400).json({ error: "A label, valid field key, and valid entity are required." });
    return;
  }
  if (!["text", "number", "date", "select", "email"].includes(type || "text")) { res.status(400).json({ error: "Invalid custom field type." }); return; }
  const field = await prisma.customField.create({ data: { key, label, labelAm: optionalText(labelAm), type: type || "text", entity, required: Boolean(required) } });
  res.status(201).json(field);
}));

app.put("/api/custom-fields/:id", requireAdmin, asyncRoute(async (req, res) => {
  const { label, labelAm, type, required } = req.body as { label?: string; labelAm?: string | null; type?: string; required?: boolean };
  if (!requiredText(label)) { res.status(400).json({ error: "A field label is required." }); return; }
  if (type && !["text", "number", "date", "select", "email"].includes(type)) { res.status(400).json({ error: "Invalid custom field type." }); return; }
  if (required !== undefined && typeof required !== "boolean") { res.status(400).json({ error: "Required must be a boolean." }); return; }
  const field = await prisma.customField.update({
    where: { id: req.params.id },
    data: { label: label.trim(), labelAm: labelAm === null ? null : optionalText(labelAm), type, required },
  });
  await audit(req, "UPDATE", "CUSTOM_FIELD", field.id);
  res.json(field);
}));

app.delete("/api/custom-fields/:id", requireAdmin, asyncRoute(async (req, res) => {
  await prisma.customField.delete({ where: { id: req.params.id } });
  res.status(204).end();
}));

app.get("/api/audit-logs", requireAdmin, asyncRoute(async (_req, res) => {
  const logs = await prisma.auditLog.findMany({ include: { user: { select: { name: true, email: true } } }, orderBy: { createdAt: "desc" }, take: 200 });
  res.json(logs);
}));

app.get("/api/notifications", requireStaff, asyncRoute(async (_req, res) => {
  const notifications = await prisma.auditLog.findMany({
    where: { entity: { in: ["BOOK", "EXAM_SHEET", "LOAN", "LOAN_ITEM", "BOOK_RESERVATION", "VIDEO_RESERVATION", "MEDIA", "INVENTORY"] } },
    select: {
      id: true, action: true, entity: true, entityId: true, details: true, createdAt: true,
      user: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  res.json(notifications);
}));

async function audit(req: AuthRequest, action: string, entity: string, entityId?: string, details?: Record<string, unknown>) {
  await prisma.auditLog.create({ data: {
    userId: req.user?.id, action, entity, entityId, details: details ? JSON.stringify(details) : undefined,
    ipAddress: req.ip,
  } });
}

function videoReservationNotificationDetails(
  reservation: {
    teacherId: string; videoTitle: string; grade: number; sectionName?: string | null;
    ethiopianDate: string; period: number;
  },
  status: VideoReservationStatus,
  rejectionReason?: string,
): Record<string, unknown> {
  return {
    teacherId: reservation.teacherId,
    videoTitle: reservation.videoTitle,
    grade: reservation.grade,
    sectionName: reservation.sectionName || null,
    ethiopianDate: reservation.ethiopianDate,
    period: reservation.period,
    status,
    ...(status === VideoReservationStatus.REJECTED && rejectionReason ? { rejectionReason } : {}),
  };
}

function dispatchVideoReservationNotification(
  schoolId: string,
  teacherId: string,
  videoTitle: string,
  details: Record<string, unknown>,
): void {
  void (async () => {
    try {
      const [teacher, teacherUser] = await Promise.all([
        prisma.patron.findFirst({ where: { id: teacherId, tenantId: schoolId }, select: { name: true } }),
        prisma.user.findFirst({ where: { tenantId: schoolId, patronId: teacherId, active: true }, select: { id: true } }),
      ]);
      const status = String(details.status || "PENDING");
      const eventLabel: Record<string, string> = {
        PENDING: "submitted for approval",
        APPROVED: "approved",
        REJECTED: "rejected",
        CANCELLED: "cancelled",
        COMPLETED: "marked completed",
      };
      const slot = `Grade ${details.grade}, ${details.ethiopianDate}, period ${details.period}`;
      const reason = typeof details.rejectionReason === "string" ? ` Reason: ${details.rejectionReason}` : "";
      const body = `${videoTitle} (${slot}) was ${eventLabel[status] || "updated"}.${reason}`;
      await Promise.all([
        sendSchoolPush(schoolId, { role: { in: ["ADMIN", "LIBRARIAN"] } }, {
          title: `Video reservation ${status.toLowerCase()}${teacher?.name ? ` · ${teacher.name}` : ""}`,
          body,
          url: "/",
        }),
        teacherUser ? sendSchoolPush(schoolId, { userId: teacherUser.id }, {
          title: `Video reservation ${status.toLowerCase()}`,
          body,
          url: "/?tab=videoReservations",
        }) : Promise.resolve(),
      ]);
    } catch (error) {
      console.error("Unable to deliver video reservation notification.", { schoolId, error });
    }
  })();
}

function requiredText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
function isSecureFileUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}
function isBackendFileUrl(value: string): boolean {
  try {
    const url = new URL(value, "https://local.invalid");
    return /^\/(?:api\/)?(?:books|exam-sheets|media)\/[^/]+\/file\/?$/i.test(url.pathname);
  } catch {
    return false;
  }
}
function normalizeCloudinaryUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const raw = value.trim();
  const candidate = raw.startsWith("//res.cloudinary.com/")
    ? `https:${raw}`
    : /^res\.cloudinary\.com\//i.test(raw)
      ? `https://${raw}`
      : /^\/?[^/]+\/(?:image|raw|auto)\/upload\//i.test(raw)
        ? `https://res.cloudinary.com/${raw.replace(/^\/+/, "")}`
        : raw;
  try {
    const url = new URL(candidate);
    if ((url.protocol !== "http:" && url.protocol !== "https:") ||
        url.hostname.toLowerCase() !== "res.cloudinary.com" || url.username || url.password ||
        !/^\/[^/]+\/(?:image|raw|auto)\/upload\//i.test(url.pathname)) return null;
    url.protocol = "https:";
    return url.href;
  } catch {
    return null;
  }
}
function patronGender(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (value !== "Male" && value !== "Female") {
    throw new ApiError(400, "Gender must be either 'Male' or 'Female'.");
  }
  return value;
}
function patronPortalPassword(value: unknown): string | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || value.length < 6 || Buffer.byteLength(value, "utf8") > 72) {
    throw new ApiError(400, "Portal passwords must contain at least 6 characters and no more than 72 UTF-8 bytes.");
  }
  return value;
}
function generateMemberCode(type: "STUDENT" | "TEACHER"): string {
  return `${type === "STUDENT" ? "STU" : "TCH"}-${randomUUID().slice(0, 8).toUpperCase()}`;
}
function positiveInteger(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}
function optionalYear(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const year = Number(value);
  if (!Number.isInteger(year) || year < 1000 || year > new Date().getFullYear() + 1) throw new ApiError(400, "Enter a valid publication year.");
  return year;
}
function optionalMoney(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) throw new ApiError(400, "Asset value must be a non-negative amount.");
  return roundMoney(amount);
}
function roundMoney(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}
async function getFinePerDay(): Promise<number> {
  try {
    const settings = await prisma.librarySetting.findUnique({
      where: { tenantId: currentTenantId() ?? "default" },
      select: { finePerDay: true },
    });
    return settings?.finePerDay ?? defaultFinePerDay;
  } catch (error) {
    if (!isMissingLibrarySettingColumn(error)) throw error;
    logLibrarySettingsSchemaMismatch(error, currentTenantId() ?? "default");
    return defaultFinePerDay;
  }
}
function calculateCurrentFine(recordedFine: number, dueDate: Date, returnedAt: Date | null, finePerDay: number, today: Date, gracePeriodDays = 0): number {
  if (returnedAt) return recordedFine;
  const dueDay = new Date(dueDate);
  dueDay.setUTCHours(0, 0, 0, 0);
  const overdueDays = Math.max(0, Math.floor((today.getTime() - dueDay.getTime()) / 86_400_000) - gracePeriodDays);
  return Math.max(recordedFine, roundMoney(overdueDays * finePerDay));
}
async function returnLoanItem(id: string) {
  const [returned] = await returnLoanItems([id]);
  return returned;
}
async function returnLoanItems(ids: string[]) {
  const tenantId = currentTenantId() ?? "default";
  const [finePerDay, operations] = await Promise.all([getFinePerDay(), getOperationsSettings(tenantId)]);
  return prisma.$transaction(async (transaction) => {
    const returned = [];
    for (const id of ids) {
      const current = await transaction.loanItem.findUnique({ where: { id }, include: { loan: true } });
      if (!current) throw new ApiError(404, "Loan item not found.");
      if (current.returnedAt) throw new ApiError(409, "This item has already been returned.");
      const returnedAt = new Date();
      const today = new Date(returnedAt);
      const dueDay = new Date(current.loan.dueDate);
      today.setUTCHours(0, 0, 0, 0);
      dueDay.setUTCHours(0, 0, 0, 0);
      const daysLate = Math.max(0, Math.floor((today.getTime() - dueDay.getTime()) / 86_400_000) - operations.gracePeriodDays);
      const updated = await transaction.loanItem.update({
        where: { id: current.id },
        data: { returnedAt, fine: roundMoney(daysLate * finePerDay) },
      });
      if (current.bookId) {
        await transaction.book.update({ where: { id: current.bookId }, data: { availableCopies: { increment: 1 } } });
      } else if (current.examSheetId) {
        await transaction.examSheet.update({ where: { id: current.examSheetId }, data: { availableCopies: { increment: 1 } } });
      }
      const remaining = await transaction.loanItem.count({ where: { loanId: current.loanId, returnedAt: null } });
      if (!remaining) await transaction.loan.update({ where: { id: current.loanId }, data: { status: "RETURNED" } });
      returned.push(updated);
    }
    return returned;
  });
}
function validateTranslationMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(400, "Interface text must be provided as a key/value object.");
  }
  const entries = Object.entries(value);
  if (entries.length > 300) throw new ApiError(400, "No more than 300 interface text overrides are allowed per language.");
  const translations: Record<string, string> = {};
  for (const [key, text] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(key) || typeof text !== "string" || text.length > 500) {
      throw new ApiError(400, "Interface text keys must be valid identifiers and values must be at most 500 characters.");
    }
    translations[key] = text;
  }
  return translations;
}
function optionalDate(value: unknown): Date | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) throw new ApiError(400, "Enter a valid date.");
  return new Date(value);
}
function jsonObject(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null || value === "") return {};
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      throw new ApiError(400, "Custom fields must contain valid JSON.");
    }
  }
  if (typeof parsed !== "object" || Array.isArray(parsed) || parsed === null) {
    throw new ApiError(400, "Custom fields must be a JSON object.");
  }
  try {
    return JSON.parse(JSON.stringify(parsed)) as Record<string, unknown>;
  } catch {
    throw new ApiError(400, "Custom fields contain unsupported values.");
  }
}

async function validateCustomFields(entity: FormEntity, value: unknown, create: boolean): Promise<string> {
  const supplied = jsonObject(value);
  const fields = await prisma.customField.findMany({ where: { entity } });
  const permitted = new Set(fields.map((field) => field.key));
  const unknownKeys = Object.keys(supplied).filter((key) => !permitted.has(key));
  if (unknownKeys.length) throw new ApiError(400, `Unknown custom field: ${unknownKeys.join(", ")}.`);
  if (create) {
    const missing = fields.filter((field) => field.required && (supplied[field.key] === undefined || supplied[field.key] === null || supplied[field.key] === ""));
    if (missing.length) throw new ApiError(400, `Required custom field missing: ${missing.map((field) => field.label).join(", ")}.`);
  }
  return JSON.stringify(supplied);
}

class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof ApiError) {
    res.status(error.status).json({ error: error.message, ...(error.code ? { errorCode: error.code } : {}) });
    return;
  }
  if (error instanceof multer.MulterError) { res.status(400).json({ error: error.code === "LIMIT_FILE_SIZE" ? "File exceeds the 50 MB upload limit." : error.message }); return; }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002") { res.status(409).json({ error: "A record with this unique value already exists." }); return; }
    if (error.code === "P2025") { res.status(404).json({ error: "Record not found." }); return; }
    if (error.code === "P2022") {
      console.error(`Database schema is behind the application (${req.method} ${req.path}).`, error);
      res.status(503).json({ error: "The database schema is not up to date. Apply pending database migrations and try again." });
      return;
    }
    if (error.code === "P2034") {
      res.status(409).json({ error: "The record changed during this operation. Reload and try again." });
      return;
    }
  }
  if (error instanceof Prisma.PrismaClientInitializationError) {
    console.error(`Database is unavailable (${req.method} ${req.path}).`, error);
    res.status(503).json({ error: "The database is currently unavailable. Please try again shortly." });
    return;
  }
  console.error(`API request failed (${req.method} ${req.path}).`, error);
  res.status(500).json({ error: "An unexpected server error occurred." });
});

async function start() {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error("Set JWT_SECRET to a random secret of at least 32 characters.");
  if (!Number.isFinite(defaultFinePerDay) || defaultFinePerDay < 0) throw new Error("FINE_PER_DAY must be a non-negative number.");
  await mkdir(uploadDirectory, { recursive: true });
  app.listen(port, () => {
    console.log(`Library API listening on http://localhost:${port}`);
    const runReminders = () => {
      void (async () => {
        const tenants = await prisma.tenant.findMany({ where: { active: true }, select: { id: true } });
        for (const tenant of tenants) {
          try {
            await runWithTenant(tenant.id, () => runDailyOverdueNotifications(tenant.id));
          } catch (error) {
            console.error(`Overdue reminder job failed for school ${tenant.id}:`, error);
          }
        }
      })().catch((error) => console.error("Overdue reminder job failed:", error));
    };
    const startupTimer = setTimeout(runReminders, 15_000);
    startupTimer.unref();
    const reminderTimer = setInterval(runReminders, 60 * 60 * 1000);
    reminderTimer.unref();
  });
}

void start().catch((error) => {
  console.error("Unable to start library API:", error);
  process.exitCode = 1;
});
