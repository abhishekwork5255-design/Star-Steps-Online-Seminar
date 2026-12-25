import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";

export const ADMIN_COOKIE = "starsteps_admin_session";

export const requireAdminSession = (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  const secret = process.env.ADMIN_SESSION_SECRET;
  const token = req.cookies?.[ADMIN_COOKIE];

  if (!secret || !token) {
    return res.status(401).json({
      success: false,
      message: "Admin login required",
    });
  }

  try {
    const payload = jwt.verify(token, secret);

    if (
      typeof payload !== "object" ||
      payload === null ||
      payload.role !== "admin"
    ) {
      throw new Error("Invalid admin session role");
    }

    next();
  } catch {
    res.clearCookie(ADMIN_COOKIE);
    return res.status(401).json({
      success: false,
      message: "Admin session expired. Please log in again.",
    });
  }
};
