import { Router } from "express";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import rateLimit from "express-rate-limit";
import Registration from "../models/Registration.js";
import Payment from "../models/Payment.js";
import SeminarPortalOTP from "../models/SeminarPortalOTP.js";
import { sendEmail } from "../services/notifications/email.service.js";
import {
  requireSeminarStudent,
  SEMINAR_STUDENT_COOKIE,
} from "../middleware/seminarPortalAuth.middleware.js";

const router = Router();

const normalizeEmail = (value: string) => value.trim().toLowerCase();

const otpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many OTP requests. Please try again later.",
  },
});

const verifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many verification attempts. Please try again later.",
  },
});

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
router.post("/request-otp", otpLimiter, async (req, res) => {
  try {
    const email = req.body?.email;

    if (
      typeof email !== "string" ||
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
    ) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid email address.",
      });
    }

    const normalizedEmail = normalizeEmail(email);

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
router.post("/verify-otp", verifyLimiter, async (req, res) => {
  try {
    const { email, otp } = req.body ?? {};

    if (
      typeof email !== "string" ||
      typeof otp !== "string" ||
      !/^\d{6}$/.test(otp)
    ) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid six-digit verification code.",
      });
    }

    const normalizedEmail = normalizeEmail(email);
    const record = await SeminarPortalOTP.findOne({
      emailNormalized: normalizedEmail,
      expiresAt: { $gt: new Date() },
      consumedAt: null,
      attempts: { $lt: 5 },
    });

    if (!record) {
      return res.status(401).json({
        success: false,
        message: "Invalid or expired verification code.",
      });
    }

    const submittedHash = hashOTP(normalizedEmail, otp);

    if (!safeCompare(record.otpHash, submittedHash)) {
      await SeminarPortalOTP.updateOne(
        {
          _id: record._id,
          consumedAt: null,
          attempts: { $lt: 5 },
        },
        { $inc: { attempts: 1 } }
      );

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
        attempts: { $lt: 5 },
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
      status: { $ne: "cancelled" },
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

    const paidPayment = await Payment.exists({
      registrationId: registration._id,
      status: "paid",
    });

    if (!paidPayment) {
      return res.status(403).json({
        success: false,
        message: "A confirmed payment is required for this registration.",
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
      status: { $ne: "cancelled" },
    }).select(
      "_id studentId studentName seminarName seminarDate seminarTime seminarSlot status"
    ).lean();

    const registrationIds = registrations.map((item) => item._id);

    const paidPayments = await Payment.find({
      registrationId: { $in: registrationIds },
      status: "paid",
    }).select("registrationId").lean();

    const paidIds = new Set(
      paidPayments.map((payment) => String(payment.registrationId))
    );

    const eligible = registrations
      .filter((registration) => paidIds.has(String(registration._id)))
      .map((registration) => ({
        registrationId: String(registration._id),
        studentId: registration.studentId,
        studentName: registration.studentName,
        seminarName: registration.seminarName,
        seminarDate: registration.seminarDate,
        seminarTime: registration.seminarTime,
        seminarSlot: registration.seminarSlot,
      }));

    return res.json({
      success: true,
      registrations: eligible,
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
