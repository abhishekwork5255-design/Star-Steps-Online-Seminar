import type { Types } from "mongoose";
import Payment from "../models/Payment.js";

export type DuplicateResolution = "refunded_manually" | "no_refund_needed";

/**
 * Marks a paid payment for admin review when its registration already has
 * another paid payment. Only the audit fields change: no refund is started, and
 * the amount, status and updatedAt (shown as the paid date) stay as they are.
 *
 * Safe to repeat. Of several paid payments, the one not flagged is the original.
 */
export const flagDuplicatePayment = async (payment: {
  _id: Types.ObjectId;
  registrationId: Types.ObjectId;
}): Promise<boolean> => {
  const original = await Payment.findOne({
    _id: { $ne: payment._id },
    registrationId: payment.registrationId,
    status: "paid",
    duplicateReviewStatus: { $nin: ["pending", "resolved"] },
  })
    .sort({ createdAt: 1 })
    .select("_id")
    .lean();
  if (!original) return false;

  const result = await Payment.updateOne(
    {
      _id: payment._id,
      status: "paid",
      duplicateReviewStatus: { $nin: ["pending", "resolved"] },
    },
    {
      $set: {
        duplicateReviewStatus: "pending",
        duplicateOfPaymentId: original._id,
        duplicateFlaggedAt: new Date(),
      },
    },
    { timestamps: false }
  );
  return result.modifiedCount > 0;
};

/** Records what an administrator did in Razorpay. A decision cannot be changed. */
export const resolveDuplicatePayment = async (
  paymentId: Types.ObjectId,
  resolution: DuplicateResolution,
  note: string,
  resolvedBy = "admin"
): Promise<boolean> => {
  const result = await Payment.updateOne(
    { _id: paymentId, duplicateReviewStatus: "pending" },
    {
      $set: {
        duplicateReviewStatus: "resolved",
        duplicateResolution: resolution,
        duplicateResolutionNote: note,
        duplicateResolvedAt: new Date(),
        duplicateResolvedBy: resolvedBy,
      },
    },
    { timestamps: false }
  );
  return result.modifiedCount > 0;
};
