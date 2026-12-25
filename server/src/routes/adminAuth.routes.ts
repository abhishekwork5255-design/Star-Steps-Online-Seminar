import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import rateLimit from "express-rate-limit";
import { ADMIN_COOKIE, requireAdminSession } from "../middleware/adminAuth.middleware.js";
import { requireAllowedAdminOrigin } from "../middleware/adminOrigin.middleware.js";

const router = Router();

router.use(requireAllowedAdminOrigin);

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many login attempts. Try again after 15 minutes.",
  },
});

const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: 8 * 60 * 60 * 1000,
};

router.post("/login", loginLimiter, async (req, res) => {
  try {
    const password = req.body?.password;
    const passwordHash = process.env.ADMIN_PASSWORD_HASH;
    const secret = process.env.ADMIN_SESSION_SECRET;

    if (!passwordHash || !secret) {
      return res.status(500).json({
        success: false,
        message: "Admin authentication is not configured.",
      });
    }

    if (typeof password !== "string" || !password || password.length > 200) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid password.",
      });
    }

    const validPassword = await bcrypt.compare(password, passwordHash);

    if (!validPassword) {
      return res.status(401).json({
        success: false,
        message: "Incorrect password.",
      });
    }

    const token = jwt.sign(
      { role: "admin" },
      secret,
      { expiresIn: "8h" }
    );

    res.cookie(ADMIN_COOKIE, token, cookieOptions);

    return res.json({
      success: true,
      message: "Admin login successful.",
    });
  } catch (error) {
    console.error("Admin login error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to log in.",
    });
  }
});

router.get("/me", requireAdminSession, (_req, res) => {
  res.json({ success: true, authenticated: true });
});

router.post("/logout", (_req, res) => {
  res.clearCookie(ADMIN_COOKIE, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
  });

  res.json({ success: true, message: "Logged out successfully." });
});

export default router;
