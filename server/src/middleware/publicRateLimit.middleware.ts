import type { Request, RequestHandler } from "express";
import rateLimit, { type Options } from "express-rate-limit";

// Wide enough for a class of 100 students on one school network with retries.
const limiter = (limit: number, message: string, options: Partial<Options> = {}) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { success: false, message },
    // Visitors arrive through Nginx with their own address. Only programs on
    // this server connect directly.
    skip: (req) => /^(::ffff:)?127\.|^::1$/.test(req.ip ?? ""),
    ...options,
  });

const emailOf = (req: Request) =>
  typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase().slice(0, 254) : "";

// Typed as plain handlers, so routes keep the types of their own parameters.
export const registrationLimiters: RequestHandler<any>[] = [
  limiter(300, "Too many registrations from this network. Please try again in a few minutes."),
  // One address may register several children, but not without limit.
  limiter(20, "Too many registrations with this email address. Please try again in a few minutes.", {
    keyGenerator: emailOf,
  }),
];

export const paymentOrderLimiter: RequestHandler<any> =
  limiter(300, "Too many payment attempts from this network. Please try again in a few minutes.");
