import { Router, type Request, type Response } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { currentAdmin, requireAdminSession, requirePermission } from "../middleware/adminAuth.middleware.js";
import { requireAllowedAdminOrigin } from "../middleware/adminOrigin.middleware.js";
import AccessGrant from "../models/AccessGrant.js";
import Payment from "../models/Payment.js";
import Registration from "../models/Registration.js";
import { syncRefunds } from "../services/access/refund.service.js";
import {
  AccessError,
  grantAccess,
  revokeAccess,
  seminarAccessOf,
} from "../services/access/seminar-access.service.js";
import { recordAudit } from "../services/admin/audit.service.js";
import { SEAT_HOLD_MINUTES, isSeatExpiryEnabled, seatExpiryPollSeconds } from "../services/seminars/seat-hold.service.js";

/** ADMIN: /api/v1/admin/access — seat holds, late payments, refunds and manual access. */
const router = Router();
router.use(requireAdminSession);
router.use(requireAllowedAdminOrigin);

const LIST_LIMIT = 100;

const handle = (action: (req: Request, res: Response) => Promise<unknown>) =>
  async (req: Request, res: Response) => {
    try {
      await action(req, res);
    } catch (error) {
      if (error instanceof AccessError) {
        res.status(error.status).json({ success: false, message: error.message });
        return;
      }
      console.error("Access request failed:", error);
      res.status(500).json({ success: false, message: "The request could not be completed." });
    }
  };

const reasonSchema = z.object({ reason: z.string().trim().min(5).max(500) }).strict();
const readReason = (req: Request) => {
  const result = reasonSchema.safeParse(req.body ?? {});
  if (!result.success) throw new AccessError(400, "Enter a reason of at least 5 characters.");
  return result.data.reason;
};
const readId = (value: unknown) => {
  if (typeof value !== "string" || !/^[a-f0-9]{24}$/i.test(value)) throw new AccessError(400, "Invalid ID.");
  return new Types.ObjectId(value);
};

const STUDENT = "studentName studentId email phone seminarName seminarSlot status";

router.get("/", requirePermission("registrations", "payments", "access"), handle(async (_req, res) => {
  const open = { status: "registered", holdExpiresAt: { $ne: null } };
  const [openHolds, endedHolds, expiredTotal, holds, expired, late, refunds, grants] = await Promise.all([
    Registration.countDocuments(open),
    Registration.countDocuments({ status: "registered", holdExpiresAt: { $ne: null, $lte: new Date() } }),
    Registration.countDocuments({ status: "expired" }),
    Registration.find(open).select(`${STUDENT} holdExpiresAt holdCheckNote`).sort({ holdExpiresAt: 1 }).limit(LIST_LIMIT).lean(),
    Registration.find({ status: "expired" }).select(`${STUDENT} expiredAt`).sort({ expiredAt: -1 }).limit(LIST_LIMIT).lean(),
    Payment.find({ lateReviewStatus: "pending" })
      .select("registrationId amount currency razorpayPaymentId razorpayOrderId lateFlaggedAt lateReviewReason")
      .populate("registrationId", STUDENT).sort({ lateFlaggedAt: -1 }).limit(LIST_LIMIT).lean(),
    Payment.find({ refundStatus: { $in: ["pending", "partial", "refunded", "failed"] } })
      .select("registrationId amount currency razorpayPaymentId refundStatus refundedAmount refundedAt refundCheckedAt")
      .populate("registrationId", STUDENT).sort({ refundCheckedAt: -1 }).limit(LIST_LIMIT).lean(),
    AccessGrant.find({ active: true }).populate("registrationId", STUDENT).sort({ grantedAt: -1 }).limit(LIST_LIMIT).lean(),
  ]);
  const idOf = (value: unknown) => (value as { _id?: Types.ObjectId } | null)?._id;
  const access = await seminarAccessOf(refunds.map((item) => idOf(item.registrationId)).filter((id) => id !== undefined));
  res.set("Cache-Control", "no-store");
  return res.json({
    success: true,
    seatExpiry: {
      enabled: isSeatExpiryEnabled(), pollSeconds: seatExpiryPollSeconds(), holdMinutes: SEAT_HOLD_MINUTES,
      openHolds, endedHolds, expiredTotal,
    },
    holds, expired, latePayments: late, grants,
    refunds: refunds.map((item) => {
      const id = idOf(item.registrationId);
      return { ...item, access: id ? access.get(String(id)) : null };
    }),
  });
}));

router.post("/registrations/:registrationId/grant", requirePermission("access"), handle(async (req, res) => {
  await grantAccess(currentAdmin(res), readId(req.params.registrationId), readReason(req));
  return res.status(201).json({ success: true });
}));

router.post("/registrations/:registrationId/revoke", requirePermission("access"), handle(async (req, res) => {
  await revokeAccess(currentAdmin(res), readId(req.params.registrationId), readReason(req));
  return res.json({ success: true });
}));

router.get("/registrations/:registrationId/grants", requirePermission("access", "registrations"), handle(async (req, res) =>
  res.json({
    success: true,
    grants: await AccessGrant.find({ registrationId: readId(req.params.registrationId) }).sort({ grantedAt: -1 }).lean(),
  })
));

/** Asks Razorpay for the refund state, for refunds whose webhook was missed. Starts no refund. */
router.post("/registrations/:registrationId/check-refund", requirePermission("payments", "access"), handle(async (req, res) => {
  const registrationId = readId(req.params.registrationId);
  const payments = await Payment.find({ registrationId, status: "paid", razorpayPaymentId: { $gt: "" } }).select("razorpayPaymentId").lean();
  if (!payments.length) throw new AccessError(404, "This registration has no completed payment.");
  const results: (Awaited<ReturnType<typeof syncRefunds>>)[] = [];
  try {
    for (const payment of payments) results.push(await syncRefunds(payment.razorpayPaymentId));
  } catch (error) {
    console.error("Refund check failed:", error);
    throw new AccessError(502, "Razorpay could not be asked about refunds. Please try again.");
  }
  await recordAudit(currentAdmin(res), {
    action: "refund.checked", targetType: "registration", targetId: registrationId,
    metadata: { results: results.map((item) => item?.refundStatus || "none") },
  });
  const access = (await seminarAccessOf([registrationId])).get(String(registrationId));
  return res.json({ success: true, refunds: results, access });
}));

export default router;
