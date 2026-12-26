import { Router, type Request, type Response } from "express";
import bcrypt from "bcryptjs";
import rateLimit, { ipKeyGenerator, type Options } from "express-rate-limit";
import { z } from "zod";
import {
  ADMIN_COOKIE,
  adminCookieOptions,
  currentAdmin,
  requireAdminSession,
} from "../middleware/adminAuth.middleware.js";
import { requireAllowedAdminOrigin } from "../middleware/adminOrigin.middleware.js";
import Admin from "../models/Admin.js";
import AdminSession from "../models/AdminSession.js";
import {
  AdminAccountError,
  changePassword,
  checkLogin,
  normalizeEmail,
  resetPassword,
  sendPasswordLink,
} from "../services/admin/admin-account.service.js";
import {
  SESSION_MS,
  activeSessionFilter,
  createAdminSession,
  findAdminIdentity,
  revokeAdminSessions,
  superAdminExists,
} from "../services/admin/admin-session.service.js";
import { recordAudit } from "../services/admin/audit.service.js";

const router = Router();
router.use(requireAllowedAdminOrigin);

const limiter = (limit: number, message: string, options: Partial<Options> = {}) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { success: false, message },
    ...options,
  });

// Colleagues share an address, so successful sign-ins do not count.
const loginLimiter = limiter(5, "Too many login attempts. Try again after 15 minutes.", { skipSuccessfulRequests: true });
const passwordLimiter = limiter(10, "Too many attempts. Try again after 15 minutes.", { skipSuccessfulRequests: true });

const RESET_MESSAGE = "Too many requests. Try again after 15 minutes.";
const emailOf = (req: Request) =>
  typeof req.body?.email === "string" ? normalizeEmail(req.body.email).slice(0, 254) : "";
const resetLimiters = [
  limiter(20, RESET_MESSAGE),
  limiter(3, RESET_MESSAGE, { keyGenerator: (req) => `${ipKeyGenerator(req.ip ?? "")}|${emailOf(req)}` }),
  // From all visitors together, against unwanted emails.
  limiter(10, RESET_MESSAGE, { keyGenerator: emailOf }),
];

const clientOf = (req: Request) => ({ ip: req.ip, userAgent: req.get("user-agent") });
const setCookie = (res: Response, token: string) =>
  res.cookie(ADMIN_COOKIE, token, { ...adminCookieOptions(), maxAge: SESSION_MS });

export const handleAccountErrors = (action: (req: Request, res: Response) => Promise<unknown>) =>
  async (req: Request, res: Response) => {
    try {
      await action(req, res);
    } catch (error) {
      if (error instanceof AdminAccountError) {
        res.status(error.status).json({ success: false, message: error.message });
        return;
      }
      console.error("Admin account request failed:", error);
      res.status(500).json({ success: false, message: "The request could not be completed." });
    }
  };

const isPassword = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 200;

/** The former shared password. Works only until the first Super Admin exists. */
const loginWithSharedPassword = async (req: Request, res: Response, password: string) => {
  if (await superAdminExists()) {
    return res.status(400).json({ success: false, message: "Enter your email address and password." });
  }
  const passwordHash = process.env.ADMIN_PASSWORD_HASH;
  if (!passwordHash) {
    return res.status(500).json({ success: false, message: "Admin authentication is not configured." });
  }
  if (!(await bcrypt.compare(password, passwordHash))) {
    await recordAudit("visitor", { action: "auth.login_failed", metadata: { method: "shared", ip: req.ip } });
    return res.status(401).json({ success: false, message: "Incorrect password." });
  }
  setCookie(res, await createAdminSession(null, clientOf(req)));
  await recordAudit({ id: null, name: "Shared administrator", shared: true }, { action: "auth.login", metadata: { ip: req.ip } });
  return res.json({ success: true, message: "Admin login successful." });
};

router.post("/login", loginLimiter, handleAccountErrors(async (req, res) => {
  const password: unknown = req.body?.password;
  if (!process.env.ADMIN_SESSION_SECRET) {
    return res.status(500).json({ success: false, message: "Admin authentication is not configured." });
  }
  if (!isPassword(password)) {
    return res.status(400).json({ success: false, message: "Please enter a valid password." });
  }
  const email = emailOf(req);
  if (!email) return loginWithSharedPassword(req, res, password);

  const { admin, valid } = await checkLogin(email, password);
  if (!admin || !valid) {
    // The typed address is not stored: it may be a password in the wrong field.
    await recordAudit("visitor", {
      action: "auth.login_failed",
      ...(admin ? { targetType: "admin", targetId: admin._id } : {}),
      metadata: { reason: !admin ? "unknown account" : !admin.active ? "deactivated account" : "wrong password", ip: req.ip },
    });
    return res.status(401).json({ success: false, message: "Incorrect email address or password." });
  }
  // A browser that signs in again does not leave its earlier session behind.
  const previous = await findAdminIdentity(req.cookies?.[ADMIN_COOKIE]);
  if (previous) await revokeAdminSessions({ _id: previous.sessionId }, "signed in again");

  setCookie(res, await createAdminSession(admin._id as never, clientOf(req)));
  await Admin.updateOne({ _id: admin._id }, { $set: { lastLoginAt: new Date() } }, { timestamps: false });
  await recordAudit({ id: String(admin._id), name: admin.name, shared: false }, { action: "auth.login", metadata: { ip: req.ip } });
  return res.json({ success: true, message: "Admin login successful." });
}));

router.get("/me", requireAdminSession, (_req, res) => {
  const { id, name, email, role, permissions, shared } = currentAdmin(res);
  res.set("Cache-Control", "no-store");
  res.json({ success: true, authenticated: true, admin: { id, name, email, role, permissions, shared } });
});

/** Ends the session in the database, so a copy of the cookie is useless afterwards. */
router.post("/logout", handleAccountErrors(async (req, res) => {
  const admin = await findAdminIdentity(req.cookies?.[ADMIN_COOKIE]);
  if (admin) {
    await revokeAdminSessions({ _id: admin.sessionId }, "logout");
    await recordAudit(admin, { action: "auth.logout" });
  }
  res.clearCookie(ADMIN_COOKIE, adminCookieOptions());
  return res.json({ success: true, message: "Logged out successfully." });
}));

router.post("/change-password", requireAdminSession, passwordLimiter, handleAccountErrors(async (req, res) => {
  const { currentPassword, newPassword } = req.body ?? {};
  if (!isPassword(currentPassword) || !isPassword(newPassword)) {
    throw new AdminAccountError(400, "Enter your current and your new password.");
  }
  const id = await changePassword(currentAdmin(res), currentPassword, newPassword);
  setCookie(res, await createAdminSession(id, clientOf(req)));
  return res.json({ success: true, message: "Password changed. All other sessions were signed out." });
}));

/** The answer is the same for every address and does not wait for the email. */
router.post("/request-reset", resetLimiters, handleAccountErrors(async (req, res) => {
  const email = emailOf(req);
  if (!z.email().safeParse(email).success) throw new AdminAccountError(400, "Enter a valid email address.");
  void (async () => {
    const admin = await Admin.findOne({ email, active: true });
    if (!admin) return;
    await recordAudit("visitor", { action: "auth.password_reset_requested", targetType: "admin", targetId: admin._id, metadata: { ip: req.ip } });
    await sendPasswordLink(admin, "reset");
  })().catch((error) => console.error("Admin password reset email failed:", error));
  return res.json({ success: true, message: "If an account exists for this address, a link to choose a new password was sent." });
}));

router.post("/reset-password", passwordLimiter, handleAccountErrors(async (req, res) => {
  const { token, password } = req.body ?? {};
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) {
    throw new AdminAccountError(400, "This link is not valid or has expired. Request a new one.");
  }
  await resetPassword(token, password);
  res.clearCookie(ADMIN_COOKIE, adminCookieOptions());
  return res.json({ success: true, message: "Your password was saved. Please sign in." });
}));

router.patch("/profile", requireAdminSession, handleAccountErrors(async (req, res) => {
  const admin = currentAdmin(res);
  const name = z.string().trim().min(1).max(120).safeParse(req.body?.name);
  if (!name.success) throw new AdminAccountError(400, "Enter your name.");
  if (!admin.id) throw new AdminAccountError(409, "The shared login has no profile.");
  await Admin.updateOne({ _id: admin.id }, { $set: { name: name.data } });
  await recordAudit(admin, { action: "admin.updated", targetType: "admin", targetId: admin.id, metadata: { name: name.data, changed: ["name"] } });
  return res.json({ success: true });
}));

const ownSessions = (res: Response) => ({ admin: currentAdmin(res).id });

router.get("/sessions", requireAdminSession, handleAccountErrors(async (_req, res) => {
  const sessions = await AdminSession.find({ ...ownSessions(res), ...activeSessionFilter() })
    .select("createdAt lastUsedAt expiresAt ip userAgent").sort({ lastUsedAt: -1 }).limit(50).lean();
  return res.json({
    success: true,
    sessions: sessions.map(({ _id, createdAt, lastUsedAt, expiresAt, ip, userAgent }) => ({
      id: String(_id), createdAt, lastUsedAt, expiresAt, ip, userAgent, current: String(_id) === currentAdmin(res).sessionId,
    })),
  });
}));

/** Signs out one other browser, or all others with "others". */
router.delete("/sessions/:sessionId", requireAdminSession, handleAccountErrors(async (req, res) => {
  const admin = currentAdmin(res);
  const id = String(req.params.sessionId);
  if (id !== "others" && !/^[a-f0-9]{24}$/i.test(id)) throw new AdminAccountError(400, "Invalid session ID.");
  const ended = await revokeAdminSessions(
    { ...ownSessions(res), ...(id === "others" ? {} : { _id: id }) }, "signed out by the owner", { except: admin.sessionId }
  );
  if (ended) await recordAudit(admin, { action: "auth.session_revoked", targetType: "admin", targetId: admin.id, metadata: { sessions: ended } });
  return res.json({ success: true, ended });
}));

export default router;
