import { Router, type Request } from "express";
import { z } from "zod";
import { ADMIN_ROLES, ALL_PERMISSIONS, PERMISSIONS } from "../config/permissions.js";
import { currentAdmin, requireAdminSession, requireSuperAdmin } from "../middleware/adminAuth.middleware.js";
import { requireAllowedAdminOrigin } from "../middleware/adminOrigin.middleware.js";
import Admin, { type IAdmin } from "../models/Admin.js";
import AdminSession from "../models/AdminSession.js";
import AuditLog from "../models/AuditLog.js";
import {
  AdminAccountError,
  createAdmin,
  sendPasswordLink,
  updateAdmin,
} from "../services/admin/admin-account.service.js";
import { activeSessionFilter, revokeAdminSessions } from "../services/admin/admin-session.service.js";
import { recordAudit } from "../services/admin/audit.service.js";
import { handleAccountErrors as handle } from "./adminAuth.routes.js";

/** SUPER ADMIN: /api/v1/admin/accounts */
const router = Router();
router.use(requireAdminSession);
router.use(requireSuperAdmin);
router.use(requireAllowedAdminOrigin);

const accountSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().max(254).pipe(z.email()),
  role: z.enum(ADMIN_ROLES),
  permissions: z.array(z.enum(ALL_PERMISSIONS)).max(ALL_PERMISSIONS.length).transform((list) => [...new Set(list)]),
}).strict();
const updateSchema = accountSchema.partial().extend({ active: z.boolean().optional() }).strict();

const parse = <T>(schema: z.ZodType<T>, body: unknown): T => {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  const field = String(result.error.issues[0].path[0] ?? "");
  throw new AdminAccountError(400, field ? `The ${field} is missing or not valid.` : "The request is not valid.");
};
const accountId = (req: Request) => {
  const id = String(req.params.accountId);
  if (!/^[a-f0-9]{24}$/i.test(id)) throw new AdminAccountError(400, "Invalid account ID.");
  return id.toLowerCase();
};
const findAccount = async (req: Request) => {
  const admin = await Admin.findById(accountId(req)).select("+passwordHash");
  if (!admin) throw new AdminAccountError(404, "This account no longer exists.");
  return admin;
};

const describe = (admin: IAdmin, hasPassword: boolean, activeSessions: number) => ({
  id: String(admin._id), name: admin.name, email: admin.email, role: admin.role,
  permissions: admin.permissions, active: admin.active, hasPassword, activeSessions,
  lastLoginAt: admin.lastLoginAt ?? null, createdAt: admin.createdAt,
});

router.get("/", handle(async (_req, res) => {
  const [admins, sessions] = await Promise.all([
    Admin.find().select("+passwordHash").sort({ createdAt: 1 }),
    AdminSession.aggregate<{ _id: unknown; count: number }>([
      { $match: activeSessionFilter() }, { $group: { _id: "$admin", count: { $sum: 1 } } },
    ]),
  ]);
  res.set("Cache-Control", "no-store");
  return res.json({
    success: true,
    permissions: PERMISSIONS,
    accounts: admins.map((admin) => describe(
      admin, Boolean(admin.passwordHash), sessions.find((row) => String(row._id) === String(admin._id))?.count ?? 0
    )),
  });
}));

/** No password is typed for someone else: the new administrator chooses it with the emailed link. */
router.post("/", handle(async (req, res) => {
  const admin = await createAdmin(currentAdmin(res), parse(accountSchema, req.body));
  const invited = await sendPasswordLink(admin, "invitation").then(() => true, (error) => {
    console.error("Admin invitation failed:", error);
    return false;
  });
  return res.status(201).json({ success: true, invited, account: describe(admin, false, 0) });
}));

router.patch("/:accountId", handle(async (req, res) => {
  await updateAdmin(currentAdmin(res), accountId(req), parse(updateSchema, req.body));
  return res.json({ success: true });
}));

router.post("/:accountId/send-link", handle(async (req, res) => {
  const admin = await findAccount(req);
  try {
    await sendPasswordLink(admin, admin.passwordHash ? "reset" : "invitation");
  } catch (error) {
    if (error instanceof AdminAccountError) throw error;
    console.error("Admin password link failed:", error);
    return res.status(502).json({ success: false, message: "The email could not be sent. Check the email settings." });
  }
  await recordAudit(currentAdmin(res), { action: "admin.link_sent", targetType: "admin", targetId: admin._id, metadata: { name: admin.name } });
  return res.json({ success: true });
}));

router.post("/:accountId/sign-out", handle(async (req, res) => {
  const admin = await findAccount(req);
  const ended = await revokeAdminSessions({ admin: admin._id }, "signed out by a Super Admin");
  await recordAudit(currentAdmin(res), {
    action: "auth.session_revoked", targetType: "admin", targetId: admin._id, metadata: { name: admin.name, sessions: ended },
  });
  return res.json({ success: true, ended });
}));

/** SUPER ADMIN: /api/v1/admin/audit-log. Read only. */
export const auditLogRouter = Router();
auditLogRouter.use(requireAdminSession);
auditLogRouter.use(requireSuperAdmin);

const PAGE_SIZE = 50;

auditLogRouter.get("/", handle(async (req, res) => {
  const { action, actor, target, before } = req.query;
  const filter: Record<string, unknown> = {};
  // A group such as "admin" matches "admin.created".
  if (typeof action === "string" && /^[a-z_.]{1,60}$/.test(action)) {
    filter.action = action.includes(".") ? action : { $regex: `^${action}\\.` };
  }
  if (typeof actor === "string" && /^[a-f0-9]{24}$/i.test(actor)) filter.actorId = actor;
  if (typeof target === "string" && /^[a-f0-9]{24}$/i.test(target)) filter.targetId = target;
  // Pages by ID: it grows with time, and equal times cannot hide an entry.
  if (typeof before === "string" && /^[a-f0-9]{24}$/i.test(before)) filter._id = { $lt: before };
  const entries = await AuditLog.find(filter).sort({ _id: -1 }).limit(PAGE_SIZE + 1).lean();
  res.set("Cache-Control", "no-store");
  return res.json({
    success: true,
    more: entries.length > PAGE_SIZE,
    entries: entries.slice(0, PAGE_SIZE).map(({ _id, action: name, actorType, actorId, actorName, targetType, targetId, metadata, createdAt }) => ({
      id: String(_id), action: name, actorType, actorId, actorName, targetType, targetId, metadata, createdAt,
    })),
  });
}));

export default router;
