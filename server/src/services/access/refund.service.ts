import type { Types } from "mongoose";
import AccessGrant from "../../models/AccessGrant.js";
import Payment from "../../models/Payment.js";
import Registration from "../../models/Registration.js";
import RegistrationJourneyEvent from "../../models/RegistrationJourneyEvent.js";
import { recordAudit } from "../admin/audit.service.js";
import { getRazorpay } from "../razorpayClient.js";
import { inTransaction } from "../transaction.js";
import { VALID_PAYMENT, enforceSeminarAccess } from "./seminar-access.service.js";

interface RemoteRefund { id: string; amount?: number; status: string; created_at?: number }

/**
 * Copies the refund state of one payment from Razorpay. It always reads the
 * complete list, so repeated and disordered events lead to the same result.
 * Only a processed refund of the full amount ends access. Nothing is refunded here.
 */
export const syncRefunds = async (razorpayPaymentId: string) => {
  const payment = await Payment.findOne({ razorpayPaymentId, status: "paid" })
    .select("registrationId amount refundStatus").lean();
  if (!payment) return null;

  const { items } = (await getRazorpay().instance.payments.fetchMultipleRefund(razorpayPaymentId, { count: 100 })) as unknown as { items: RemoteRefund[] };
  const processed = items.filter((refund) => refund.status === "processed");
  const paise = processed.reduce((total, refund) => total + Number(refund.amount ?? 0), 0);
  const refundStatus = paise > 0 && paise >= Math.round(payment.amount * 100) ? "refunded" as const
    : items.some((refund) => refund.status === "pending" || refund.status === "created") ? "pending" as const
    : paise > 0 ? "partial" as const
    : items.length ? "failed" as const : "" as const;

  const registrationId = payment.registrationId as Types.ObjectId;
  await inTransaction(async (session) => {
    // A processed refund is final, so an older answer cannot undo it.
    const before = await Payment.findOneAndUpdate(
      { _id: payment._id, refundStatus: { $ne: "refunded" } },
      {
        $set: {
          refundStatus, refundedAmount: paise / 100, refundIds: items.map((refund) => refund.id), refundCheckedAt: new Date(),
          ...(refundStatus === "refunded"
            ? { refundedAt: new Date(Math.max(...processed.map((refund) => refund.created_at ?? 0)) * 1000 || Date.now()) }
            : {}),
        },
      },
      { session, timestamps: false } // updatedAt is the displayed paid date.
    );
    if (!before || refundStatus !== "refunded") return;
    const registration = await Registration.findById(registrationId).select("trackingId studentId").session(session).lean();
    if (registration?.trackingId) {
      await RegistrationJourneyEvent.create([{
        registrationId, trackingId: registration.trackingId, studentId: registration.studentId || "",
        stage: "Payment Refunded", event: "payment.refunded",
        description: "Razorpay completed the refund of this payment.",
        idempotencyKey: `payment-refunded:${payment._id}`,
        metadata: { paymentId: String(payment._id), refundIds: items.map((refund) => refund.id) },
      }], { session });
    }
    const remaining =
      (await Payment.exists({ registrationId, ...VALID_PAYMENT }).session(session)) ? "another payment"
      : (await AccessGrant.exists({ registrationId, active: true }).session(session)) ? "manual access" : "none";
    await recordAudit("system", {
      action: remaining === "none" ? "refund.access_revoked" : "refund.recorded",
      targetType: "registration", targetId: registrationId,
      metadata: { paymentId: String(payment._id), razorpayPaymentId, remainingAccess: remaining },
    }, session);
  });
  // Repeated with every event, in case the student could not be disconnected before.
  if (refundStatus === "refunded") await enforceSeminarAccess(registrationId);
  return { refundStatus, refundedAmount: paise / 100 };
};
