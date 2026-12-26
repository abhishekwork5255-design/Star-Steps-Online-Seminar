import { Router, type Request, type Response } from "express";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import rateLimit, { ipKeyGenerator, type Options } from "express-rate-limit";
import Registration, { SEATLESS_STATUSES } from "../models/Registration.js";
import { accessRefusal, getSeminarAccess, mayJoin, seminarAccessOf } from "../services/access/seminar-access.service.js";
import SeminarPortalOTP from "../models/SeminarPortalOTP.js";
import { sendEmail } from "../services/notifications/email.service.js";
import {
  requireSeminarStudent,
  SEMINAR_STUDENT_COOKIE,
} from "../middleware/seminarPortalAuth.middleware.js";

const router = Router();

const normalizeEmail = (value: string) => value.trim().toLowerCase();

/** Returns the normalized address, or null if it is not a usable email. */
function parseEmail(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 254) return null;
  const email = normalizeEmail(value);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

// A whole class can share one school address, so the limits per address are wide and
// the strict limits also depend on the email. Each code allows five guesses in total.
const WINDOW_MS = 15 * 60 * 1000;
const OTP_MESSAGE = "Too many OTP requests. Please try again later.";
const VERIFY_MESSAGE = "Too many verification attempts. Please try again later.";

const limiter = (limit: number, message: string, options: Partial<Options> = {}) =>
  rateLimit({
    windowMs: WINDOW_MS,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { success: false, message },
    ...options,
  });

const hasNoEmail = (req: Request) => parseEmail(req.body?.email) === null;
const emailKey = (req: Request) => parseEmail(req.body?.email) ?? "";
const visitorEmailKey = (req: Request) =>
  `${ipKeyGenerator(req.ip ?? "")}|${emailKey(req)}`;

// If the email could not be sent, the student may try again at once.
const perVisitorAndEmail = { keyGenerator: visitorEmailKey, skip: hasNoEmail };
const otpLimiters = [
  limiter(200, OTP_MESSAGE),
  limiter(1, "A code was just requested. Please wait 30 seconds before requesting another.", {
    ...perVisitorAndEmail,
    windowMs: 30 * 1000,
    skipFailedRequests: true,
  }),
  limiter(5, OTP_MESSAGE, { ...perVisitorAndEmail, skipFailedRequests: true }),
  // From all visitors together: limits unwanted emails and the number of codes to guess.
  limiter(10, OTP_MESSAGE, {
    keyGenerator: emailKey,
    skip: hasNoEmail,
    skipFailedRequests: true,
  }),
];

// No limit per email alone: it would let a stranger block a student's sign-in.
const verifyLimiters = [
  limiter(300, VERIFY_MESSAGE),
  limiter(10, VERIFY_MESSAGE, perVisitorAndEmail),
];

function hashOTP(email: string, otp: string): string {
  const secret = process.env.SEMINAR_OTP_SECRET;
  if (!secret) throw new Error("Seminar OTP configuration is missing");

  return crypto
    .createHmac("sha256", secret)
    .update(`${email}:${otp}`)
    .digest("hex");
}

function safeCompare(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");

  return (
    left.length === right.length &&
    left.length > 0 &&
    crypto.timingSafeEqual(left, right)
  );
}

const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: 30 * 60 * 1000,
};

// POST /api/v1/seminar-portal/auth/request-otp
router.post("/request-otp", otpLimiters, async (req: Request, res: Response) => {
  try {
    const normalizedEmail = parseEmail(req.body?.email);

    if (!normalizedEmail) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid email address.",
      });
    }

    const [sessionSecret, otpSecret] = [
      process.env.SEMINAR_STUDENT_SESSION_SECRET,
      process.env.SEMINAR_OTP_SECRET,
    ];

    if (!sessionSecret || !otpSecret) {
      return res.status(503).json({
        success: false,
        message: "Seminar portal authentication is not configured.",
      });
    }

    // Only registered students can receive a portal OTP.
    const registration = await Registration.findOne({
      email: normalizedEmail,
      status: { $ne: "cancelled" },
    }).select("_id");

    // Generic response avoids revealing registered email addresses.
    if (registration) {
      const otp = crypto.randomInt(100000, 1000000).toString();
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

      await SeminarPortalOTP.findOneAndUpdate(
        { emailNormalized: normalizedEmail },
        {
          $set: {
            otpHash: hashOTP(normalizedEmail, otp),
            expiresAt,
            attempts: 0,
            consumedAt: null,
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );

      try {
        await sendEmail({
          to: normalizedEmail,
          subject: "Your Star Steps seminar portal verification code",
          html: `
            <div style="font-family:Arial,sans-serif;max-width:520px;margin:auto">
              <h2>Star Steps Seminar Portal</h2>
              <p>Your verification code is:</p>
              <h1 style="letter-spacing:8px">${otp}</h1>
              <p>This code expires in 5 minutes and can only be used once.</p>
              <p>If you did not request this code, you can ignore this email.</p>
            </div>
          `,
        });
      } catch (emailError) {
        await SeminarPortalOTP.deleteOne({
          emailNormalized: normalizedEmail,
        });
        throw emailError;
      }
    }

    return res.json({
      success: true,
      message: "If this email is eligible, a verification code will be sent.",
    });
  } catch (error) {
    console.error("Seminar portal OTP request failed:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to process the request. Please try again.",
    });
  }
});

// POST /api/v1/seminar-portal/auth/verify-otp
router.post("/verify-otp", verifyLimiters, async (req: Request, res: Response) => {
  try {
    const { email, otp } = req.body ?? {};
    const normalizedEmail = parseEmail(email);

    if (
      !normalizedEmail ||
      typeof otp !== "string" ||
      !/^\d{6}$/.test(otp)
    ) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid six-digit verification code.",
      });
    }

    // Count the attempt before comparing, so simultaneous guesses cannot exceed five.
    const record = await SeminarPortalOTP.findOneAndUpdate(
      {
        emailNormalized: normalizedEmail,
        expiresAt: { $gt: new Date() },
        consumedAt: null,
        attempts: { $lt: 5 },
      },
      { $inc: { attempts: 1 } }
    );

    if (!record) {
      return res.status(401).json({
        success: false,
        message: "Invalid or expired verification code.",
      });
    }

    const submittedHash = hashOTP(normalizedEmail, otp);

    if (!safeCompare(record.otpHash, submittedHash)) {
      return res.status(401).json({
        success: false,
        message: "Invalid or expired verification code.",
      });
    }

    const consumed = await SeminarPortalOTP.findOneAndUpdate(
      {
        _id: record._id,
        otpHash: submittedHash,
        consumedAt: null,
        expiresAt: { $gt: new Date() },
      },
      { $set: { consumedAt: new Date() } },
      { new: true }
    );

    if (!consumed) {
      return res.status(401).json({
        success: false,
        message: "Invalid or expired verification code.",
      });
    }

    const secret = process.env.SEMINAR_STUDENT_SESSION_SECRET;
    if (!secret) {
      return res.status(503).json({
        success: false,
        message: "Seminar portal authentication is not configured.",
      });
    }

    const token = jwt.sign(
      { role: "seminar_student", email: normalizedEmail },
      secret,
      { expiresIn: "30m" }
    );

    res.cookie(SEMINAR_STUDENT_COOKIE, token, cookieOptions);

    return res.json({
      success: true,
      message: "Seminar portal verification successful.",
    });
  } catch (error) {
    console.error("Seminar portal OTP verification failed:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to verify the code. Please try again.",
    });
  }
});

// POST /api/v1/seminar-portal/auth/select-registration
// Re-check ownership, registration status and payment on every selection.
router.post("/select-registration", requireSeminarStudent, async (req, res) => {
  try {
    const registrationId = req.body?.registrationId;
    const email = res.locals.studentPortalEmail as string;

    if (
      typeof registrationId !== "string" ||
      !/^[a-fA-F0-9]{24}$/.test(registrationId)
    ) {
      return res.status(400).json({
        success: false,
        message: "A valid registration must be selected.",
      });
    }

    const registration = await Registration.findOne({
      _id: registrationId,
      email,
      status: { $nin: SEATLESS_STATUSES },
    })
      .select("_id studentId studentName seminarName seminarDate seminarTime seminarSlot")
      .lean();

    // Same response for missing and non-owned registrations.
    if (!registration) {
      return res.status(404).json({
        success: false,
        message: "This registration is not available for your account.",
      });
    }

    const access = await getSeminarAccess(registration._id);
    if (!mayJoin(access)) {
      return res.status(403).json({
        success: false,
        message: access === "refunded" ? accessRefusal(access) : "A confirmed payment is required for this registration.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Registration verified successfully. Seminar room access is not active yet.",
      registration: {
        registrationId: String(registration._id),
        studentId: registration.studentId,
        studentName: registration.studentName,
        seminarName: registration.seminarName,
        seminarDate: registration.seminarDate,
        seminarTime: registration.seminarTime,
        seminarSlot: registration.seminarSlot,
      },
    });
  } catch (error) {
    console.error("Seminar registration selection verification failed:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to verify this registration. Please try again.",
    });
  }
});

// GET /api/v1/seminar-portal/auth/registrations
router.get("/registrations", requireSeminarStudent, async (_req, res) => {
  try {
    const email = res.locals.studentPortalEmail as string;

    const registrations = await Registration.find({
      email,
      status: { $nin: SEATLESS_STATUSES },
    }).select(
      "_id studentId studentName seminarName seminarDate seminarTime seminarSlot status"
    ).lean();

    const access = await seminarAccessOf(registrations.map((item) => item._id));

    const eligible = registrations
      .filter((registration) => mayJoin(access.get(String(registration._id))!))
      .map((registration) => ({
        registrationId: String(registration._id),
        studentId: registration.studentId,
        studentName: registration.studentName,
        seminarName: registration.seminarName,
        seminarDate: registration.seminarDate,
        seminarTime: registration.seminarTime,
        seminarSlot: registration.seminarSlot,
      }));

    // Shown for information only; these give no access to a room.
    const others = (await Registration.find({ email, _id: { $nin: eligible.map((item) => item.registrationId) } })
      .select("studentName seminarName seminarSlot status")
      .sort({ createdAt: -1 })
      .lean()
    ).map((registration) => ({
      registrationId: String(registration._id),
      studentName: registration.studentName,
      seminarName: registration.seminarName,
      seminarSlot: registration.seminarSlot,
      status: registration.status === "cancelled" ? "cancelled"
        : registration.status === "expired" ? "seat released"
        : access.get(String(registration._id)) === "refunded" ? "refunded" : "payment pending",
    }));

    return res.json({
      success: true,
      registrations: eligible,
      others,
    });
  } catch (error) {
    console.error("Seminar portal registration lookup failed:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to load eligible registrations.",
    });
  }
});

// GET /api/v1/seminar-portal/auth/me
router.get("/me", requireSeminarStudent, (_req, res) => {
  return res.json({
    success: true,
    authenticated: true,
    email: res.locals.studentPortalEmail,
  });
});

// POST /api/v1/seminar-portal/auth/logout
router.post("/logout", (_req, res) => {
  res.clearCookie(SEMINAR_STUDENT_COOKIE, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
  });

  return res.json({ success: true, message: "Logged out." });
});

export default router;
