import type mongoose from "mongoose";
import Payment from "../../models/Payment.js";

/**
 * Every paid payment that an administrator should look at: no receipt on any
 * channel, or a review still open. A payment verified moments ago is left out
 * while its first delivery is running.
 */
export const listUndeliveredReceipts = () =>
  Payment.find({
    status: "paid",
    $or: [
      { receiptReviewStatus: "pending" },
      {
        receiptReviewStatus: { $ne: "resolved" },
        receiptSent: { $ne: true },
        receiptEmailSent: { $ne: true },
        receiptWhatsAppSent: { $ne: true },
        $or: [{ receiptNextAttemptAt: null }, { receiptNextAttemptAt: { $lte: new Date() } }],
      },
    ],
  });

/**
 * Marks paid payments that never got a receipt on any channel for admin
 * review. Idempotent; reviews that were already resolved are not reopened.
 */
export const flagUndeliveredReceipts = async (
  filter: { _id: mongoose.Types.ObjectId } | { registrationId: { $in: mongoose.Types.ObjectId[] } },
  session?: mongoose.ClientSession
) => {
  const result = await Payment.updateMany(
    {
      ...filter,
      status: "paid",
      receiptSent: { $ne: true },
      receiptEmailSent: { $ne: true },
      receiptWhatsAppSent: { $ne: true },
      receiptReviewStatus: { $nin: ["pending", "resolved"] },
    },
    { $set: { receiptReviewStatus: "pending", receiptReviewUpdatedAt: new Date() } },
    // updatedAt is displayed as the paid date, so it must not move.
    { timestamps: false, ...(session ? { session } : {}) }
  );
  return result.modifiedCount;
};

export const resolveReceiptReview = async (
  paymentId: mongoose.Types.ObjectId,
  resolution: "receipt_sent" | "handled_manually"
): Promise<boolean> => {
  const result = await Payment.updateOne(
    { _id: paymentId, receiptReviewStatus: "pending" },
    {
      $set: {
        receiptReviewStatus: "resolved",
        receiptReviewResolution: resolution,
        receiptNextAttemptAt: null,
        receiptReviewUpdatedAt: new Date(),
      },
    },
    { timestamps: false }
  );
  return result.modifiedCount > 0;
};
