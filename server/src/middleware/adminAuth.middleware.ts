import type { NextFunction, Request, RequestHandler, Response } from "express";
import { mayDo, type AdminIdentity, type Permission } from "../config/permissions.js";
import { findAdminIdentity } from "../services/admin/admin-session.service.js";

export const ADMIN_COOKIE = "starsteps_admin_session";

export const adminCookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
});

/** The administrator behind a request that passed requireAdminSession. */
export const currentAdmin = (res: Response) => res.locals.admin as AdminIdentity;

/** The cookie holds only a random value. Whether it is valid is decided by the database. */
export const requireAdminSession = async (req: Request, res: Response, next: NextFunction) => {
  const token = req.cookies?.[ADMIN_COOKIE];
  if (!process.env.ADMIN_SESSION_SECRET || !token) {
    return res.status(401).json({ success: false, message: "Admin login required" });
  }
  try {
    const admin = await findAdminIdentity(token);
    if (!admin) {
      res.clearCookie(ADMIN_COOKIE, adminCookieOptions());
      return res.status(401).json({ success: false, message: "Admin session expired. Please log in again." });
    }
    res.locals.admin = admin;
  } catch (error) {
    console.error("Admin session check failed:", error);
    return res.status(503).json({ success: false, message: "The sign-in could not be checked. Please try again." });
  }
  return next();
};

const refuse = (res: Response) =>
  res.status(403).json({ success: false, message: "Your account is not allowed to do this. Ask a Super Admin." });

/** Allows administrators with at least one of these permissions. Use after requireAdminSession. */
export const requirePermission = (...permissions: Permission[]): RequestHandler<any> => {
  const check: RequestHandler<any> = (_req, res, next) =>
    permissions.some((permission) => mayDo(currentAdmin(res), permission)) ? next() : refuse(res);
  return Object.assign(check, { permissions });
};

export const requireSuperAdmin: RequestHandler<any> = (_req, res, next) =>
  currentAdmin(res).role === "super_admin" ? next() : refuse(res);
