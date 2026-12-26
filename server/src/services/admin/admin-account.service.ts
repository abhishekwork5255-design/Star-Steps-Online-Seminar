import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import type { ClientSession, Types } from "mongoose";
import { websiteUrl } from "../../config/env.js";
import type { AdminIdentity, AdminRole, Permission } from "../../config/permissions.js";
import Admin, { type IAdmin } from "../../models/Admin.js";
import { sendEmail } from "../notifications/email.service.js";
import { renderHtmlTemplate } from "../notifications/template.service.js";
import { inTransaction, isDuplicateKey } from "../transaction.js";
import { recordAudit } from "./audit.service.js";
import { revokeAdminSessions } from "./admin-session.service.js";

const BCRYPT_ROUNDS = 12;
const RESET_MS = 30 * 60 * 1000;
const INVITATION_MS = 24 * 60 * 60 * 1000;

/** An expected refusal whose message is safe to show. */
export class AdminAccountError extends Error {
  constructor(readonly status: 400 | 401 | 403 | 404 | 409, message: string) {
    super(message);
    this.name = "AdminAccountError";
  }
}

export const normalizeEmail = (value: string) => value.trim().toLowerCase();

/** Why this password cannot be used, or null. bcrypt reads only the first 72 bytes. */
export const passwordProblem = (password: unknown, email = ""): string | null => {
  if (typeof password !== "string" || password.length < 12) return "The password needs at least 12 characters.";
  if (Buffer.byteLength(password) > 72) return "The password is too long. Use at most 72 characters.";
  if (new Set(password).size < 5) return "Use more different characters in the password.";
  if (email && password.toLowerCase().includes(email.split("@")[0]) && email.split("@")[0].length >= 4) {
    return "The password must not contain the email address.";
  }
  return null;
};

const hashPassword = (password: string) => bcrypt.hash(password, BCRYPT_ROUNDS);
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

// Unknown addresses take as long as known ones.
let unknownAccountHash: Promise<string> | null = null;
const comparePassword = async (password: string, hash?: string) => {
  unknownAccountHash ??= hashPassword(randomBytes(16).toString("hex"));
  const matches = await bcrypt.compare(password, hash || (await unknownAccountHash));
  return Boolean(hash) && matches;
};

export const checkLogin = async (email: string, password: string) => {
  const admin = await Admin.findOne({ email: normalizeEmail(email) }).select("+passwordHash");
  const valid = await comparePassword(password, admin?.passwordHash);
  return { admin, valid: valid && Boolean(admin?.active) };
};

/**
 * Must be the first operation of a transaction that changes accounts. It
 * writes every active Super Admin, so two changes cannot remove the last one.
 */
const lockSuperAdmins = (session: ClientSession) =>
  Admin.updateMany({ role: "super_admin", active: true }, { $inc: { revision: 1 } }, { session, timestamps: false });

const requireSuperAdminLeft = async (session: ClientSession) => {
  if (!(await Admin.exists({ role: "super_admin", active: true }).session(session))) {
    throw new AdminAccountError(409, "At least one active Super Admin must remain.");
  }
};

/** Creates the first Super Admin, or repairs an account. Only for the server's command line. */
export const setUpSuperAdmin = async (input: { name: string; email: string; password: string }) => {
  const email = normalizeEmail(input.email);
  const problem = passwordProblem(input.password, email);
  if (problem) throw new AdminAccountError(400, problem);
  const passwordHash = await hashPassword(input.password);
  return inTransaction(async (session) => {
    await lockSuperAdmins(session);
    const existing = await Admin.findOne({ email }).session(session);
    const admin = existing ?? new Admin({ email });
    admin.set({
      name: input.name.trim() || admin.name, role: "super_admin", active: true, passwordHash,
      passwordChangedAt: new Date(), resetTokenHash: undefined, resetTokenExpiresAt: null,
    });
    await admin.save({ session });
    await revokeAdminSessions({ admin: admin._id }, "account set up on the server", { session });
    // The shared password no longer works, so its sessions end as well.
    await revokeAdminSessions({ admin: null }, "personal accounts introduced", { session });
    await recordAudit("system", {
      action: existing ? "admin.recovered" : "admin.created",
      targetType: "admin", targetId: admin._id,
      metadata: { name: admin.name, role: "super_admin", source: "command line" },
    }, session);
    return { admin, created: !existing };
  });
};

export interface AdminInput {
  name: string;
  email: string;
  role: AdminRole;
  permissions: Permission[];
}

export const createAdmin = async (actor: AdminIdentity, input: AdminInput) => {
  try {
    return await inTransaction(async (session) => {
      const [admin] = await Admin.create([{ ...input, email: normalizeEmail(input.email) }], { session });
      await recordAudit(actor, {
        action: "admin.created", targetType: "admin", targetId: admin._id,
        metadata: { name: admin.name, role: admin.role, permissions: input.permissions },
      }, session);
      return admin;
    });
  } catch (error) {
    if (isDuplicateKey(error)) throw new AdminAccountError(409, "An account with this email address already exists.");
    throw error;
  }
};

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((item) => b.includes(item));

export const updateAdmin = async (
  actor: AdminIdentity,
  id: string,
  changes: Partial<AdminInput> & { active?: boolean }
) => {
  try {
    return await inTransaction(async (session) => {
      await lockSuperAdmins(session);
      const admin = await Admin.findById(id).session(session);
      if (!admin) throw new AdminAccountError(404, "This account no longer exists.");
      const before = {
        name: admin.name, email: admin.email, role: admin.role, active: admin.active,
        permissions: [...admin.permissions] as Permission[],
      };
      if (actor.id === id && ((changes.role && changes.role !== before.role) || changes.active === false)) {
        throw new AdminAccountError(409, "Another Super Admin must change your role or deactivate you.");
      }
      admin.set({ ...changes, ...(changes.email ? { email: normalizeEmail(changes.email) } : {}) });
      const emailChanged = admin.email !== before.email;
      const activeChanged = admin.active !== before.active;
      // An open link was sent to the old address or before the deactivation.
      if (emailChanged || activeChanged) admin.set({ resetTokenHash: undefined, resetTokenExpiresAt: null });
      await admin.save({ session });
      await requireSuperAdminLeft(session);

      if (activeChanged || emailChanged) {
        await revokeAdminSessions({ admin: admin._id }, activeChanged ? "account status changed" : "email changed", { session });
      }
      const target = { targetType: "admin", targetId: admin._id };
      if (admin.role !== before.role) {
        await recordAudit(actor, { action: "admin.role_changed", ...target, metadata: { name: admin.name, from: before.role, to: admin.role } }, session);
      }
      if (!sameList(admin.permissions, before.permissions)) {
        await recordAudit(actor, {
          action: "admin.permissions_changed", ...target,
          metadata: { name: admin.name, from: before.permissions, to: [...admin.permissions] },
        }, session);
      }
      if (activeChanged) {
        await recordAudit(actor, { action: admin.active ? "admin.activated" : "admin.deactivated", ...target, metadata: { name: admin.name } }, session);
      }
      if (emailChanged || admin.name !== before.name) {
        await recordAudit(actor, {
          action: "admin.updated", ...target,
          metadata: { name: admin.name, changed: [emailChanged && "email", admin.name !== before.name && "name"].filter(Boolean) },
        }, session);
      }
      return admin;
    });
  } catch (error) {
    if (isDuplicateKey(error)) throw new AdminAccountError(409, "An account with this email address already exists.");
    throw error;
  }
};

const LINK_EMAIL = `
<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:24px;color:#222">
  <h2>Star Steps administration</h2>
  <p>Hello {{name}},</p>
  <p>{{reason}}</p>
  <p><a href="{{link}}" style="display:inline-block;padding:12px 20px;background:#1677d2;color:#fff;text-decoration:none;border-radius:8px">Choose a password</a></p>
  <p>The link works once and expires in {{duration}}. {{ignore}}</p>
</div>`;

/** Replaces any earlier link of this account and emails the new one. */
export const sendPasswordLink = async (admin: IAdmin, purpose: "invitation" | "reset") => {
  const token = randomBytes(32).toString("hex");
  const invitation = purpose === "invitation";
  const saved = await Admin.updateOne(
    { _id: admin._id, active: true },
    { $set: { resetTokenHash: hashToken(token), resetTokenExpiresAt: new Date(Date.now() + (invitation ? INVITATION_MS : RESET_MS)) } },
    { timestamps: false }
  );
  if (!saved.matchedCount) throw new AdminAccountError(409, "Activate this account first.");
  await sendEmail({
    to: admin.email,
    subject: invitation ? "Your Star Steps administrator account" : "Reset your Star Steps administrator password",
    html: renderHtmlTemplate(LINK_EMAIL, {
      name: admin.name,
      reason: invitation ? "An administrator account was created for you." : "A new password was requested for your administrator account.",
      // After the "#", so that no web server or proxy records the token.
      link: `${websiteUrl()}/admin/reset-password#${token}`,
      duration: invitation ? "24 hours" : "30 minutes",
      ignore: invitation ? "If you did not expect it, please ignore this email." : "If you did not request it, ignore this email. Your password stays as it is.",
    }),
  });
};

export const resetPassword = async (token: string, password: string) => {
  const usable = { resetTokenHash: hashToken(token), resetTokenExpiresAt: { $gt: new Date() }, active: true };
  const refused = () => new AdminAccountError(400, "This link is not valid or has expired. Request a new one.");
  const owner = await Admin.findOne(usable).select("email").lean();
  if (!owner) throw refused();
  const problem = passwordProblem(password, owner.email);
  if (problem) throw new AdminAccountError(400, problem);
  const passwordHash = await hashPassword(password);
  await inTransaction(async (session) => {
    const admin = await Admin.findOneAndUpdate(
      usable,
      { $set: { passwordHash, passwordChangedAt: new Date(), resetTokenExpiresAt: null }, $unset: { resetTokenHash: "" } },
      { session, returnDocument: "after" }
    );
    if (!admin) throw refused();
    await revokeAdminSessions({ admin: admin._id }, "password reset", { session });
    await recordAudit(
      { id: String(admin._id), name: admin.name, shared: false },
      { action: "auth.password_reset", targetType: "admin", targetId: admin._id }, session
    );
  });
};

/** Ends every session of the account. The caller then signs this browser in again. */
export const changePassword = async (actor: AdminIdentity, currentPassword: string, password: string) => {
  const admin = actor.id ? await Admin.findById(actor.id).select("+passwordHash") : null;
  if (!admin) throw new AdminAccountError(409, "The shared password cannot be changed here. Set up a personal account.");
  if (!(await comparePassword(currentPassword, admin.passwordHash))) {
    throw new AdminAccountError(401, "The current password is not correct.");
  }
  const problem = passwordProblem(password, admin.email);
  if (problem) throw new AdminAccountError(400, problem);
  if (password === currentPassword) throw new AdminAccountError(400, "Choose a password you have not used before.");
  const passwordHash = await hashPassword(password);
  await inTransaction(async (session) => {
    const saved = await Admin.updateOne(
      { _id: admin._id, active: true, passwordHash: admin.passwordHash },
      { $set: { passwordHash, passwordChangedAt: new Date(), resetTokenExpiresAt: null }, $unset: { resetTokenHash: "" } },
      { session }
    );
    if (!saved.modifiedCount) throw new AdminAccountError(409, "The account was changed meanwhile. Sign in again.");
    await revokeAdminSessions({ admin: admin._id }, "password changed", { session });
    await recordAudit(actor, { action: "auth.password_changed", targetType: "admin", targetId: admin._id }, session);
  });
  return admin._id as Types.ObjectId;
};
