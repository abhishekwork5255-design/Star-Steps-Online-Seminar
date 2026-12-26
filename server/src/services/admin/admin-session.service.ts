import { createHmac, randomBytes } from "node:crypto";
import type { ClientSession, Types } from "mongoose";
import { ALL_PERMISSIONS, type AdminIdentity } from "../../config/permissions.js";
import Admin, { type IAdmin } from "../../models/Admin.js";
import AdminSession from "../../models/AdminSession.js";

export const SESSION_MS = 8 * 60 * 60 * 1000;
/** A copied cookie also stops working when nobody has used it for this long. */
export const IDLE_MS = 2 * 60 * 60 * 1000;
const TOUCH_MS = 60 * 1000;

const hashToken = (token: string) => {
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!secret) throw new Error("ADMIN_SESSION_SECRET is missing");
  return createHmac("sha256", secret).update(token).digest("hex");
};

/** The shared password ends for good as soon as the first Super Admin exists. */
export const superAdminExists = async () => Boolean(await Admin.exists({ role: "super_admin" }));

/** Returns the cookie value. */
export const createAdminSession = async (
  admin: Types.ObjectId | null,
  client: { ip?: string; userAgent?: string } = {},
  session?: ClientSession
) => {
  const token = randomBytes(32).toString("hex");
  const now = Date.now();
  await AdminSession.create([{
    tokenHash: hashToken(token),
    admin,
    expiresAt: new Date(now + SESSION_MS),
    lastUsedAt: new Date(now),
    ip: (client.ip ?? "").slice(0, 64),
    userAgent: (client.userAgent ?? "").slice(0, 300),
  }], session ? { session } : {});
  return token;
};

/** Looked up for every request, so a revoked session ends at once. */
export const findAdminIdentity = async (token: unknown): Promise<AdminIdentity | null> => {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return null;
  const now = new Date();
  const session = await AdminSession.findOne({
    tokenHash: hashToken(token),
    revokedAt: null,
    expiresAt: { $gt: now },
    lastUsedAt: { $gt: new Date(now.getTime() - IDLE_MS) },
  }).lean();
  if (!session) return null;

  let identity: AdminIdentity;
  if (session.admin) {
    const admin = await Admin.findById(session.admin).lean<IAdmin>();
    if (!admin?.active) return null;
    if (admin.passwordChangedAt && session.createdAt < admin.passwordChangedAt) return null;
    identity = {
      id: String(admin._id),
      name: admin.name,
      email: admin.email,
      role: admin.role,
      permissions: admin.role === "super_admin" ? ALL_PERMISSIONS : admin.permissions,
      sessionId: String(session._id),
      shared: false,
    };
  } else {
    if (await superAdminExists()) return null;
    identity = {
      id: null, name: "Shared administrator", email: "", role: "admin",
      permissions: ALL_PERMISSIONS, sessionId: String(session._id), shared: true,
    };
  }

  if (now.getTime() - session.lastUsedAt.getTime() > TOUCH_MS) {
    await AdminSession.updateOne({ _id: session._id }, { $set: { lastUsedAt: now } });
  }
  return identity;
};

export const revokeAdminSessions = async (
  filter: { _id?: unknown; admin?: unknown },
  reason: string,
  { except, session }: { except?: string; session?: ClientSession } = {}
) =>
  (await AdminSession.updateMany(
    { ...filter, revokedAt: null, ...(except ? { $and: [{ _id: { $ne: except } }] } : {}) } as Record<string, unknown>,
    { $set: { revokedAt: new Date(), revokedReason: reason } },
    session ? { session } : {}
  )).modifiedCount;

export const activeSessionFilter = () => ({
  revokedAt: null,
  expiresAt: { $gt: new Date() },
  lastUsedAt: { $gt: new Date(Date.now() - IDLE_MS) },
});
