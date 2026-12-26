import type { Types } from "mongoose";
import Payment from "../../models/Payment.js";
import Registration from "../../models/Registration.js";
import { getRazorpay } from "../razorpayClient.js";
import { paymentOrderLock } from "../paymentOrderLock.instance.js";
import {
  deliverPaymentReceipt,
  type ReceiptDeliveryResult,
} from "./payment-receipt-delivery.service.js";
import { getRetryPolicy, retryDelayMs } from "./automation-defaults.service.js";
import { flagUndeliveredReceipts, resolveReceiptReview } from "./receipt-review.service.js";

// Only messages about recorded payments are repeated here. Nothing in this file
// creates, captures or refunds a payment; Razorpay is only read.

const CHECK_INTERVAL_MS = 60 * 1000;
const BATCH_SIZE = 10;
const LOCK_RENEWAL_MS = 60 * 1000;
const LOCK_BUSY_RETRY_MS = 60 * 1000;
/** Longer than the claim on a channel, so an interrupted send is free again. */
const CLAIM_MS = 10 * 60 * 1000;

/** Used unless the "Payment success receipt" automation has its own limit. Includes the attempt at verification. */
export const MAX_RECEIPT_ATTEMPTS = 8;

const retryPolicy = () => getRetryPolicy("payment_success_receipt", MAX_RECEIPT_ATTEMPTS);

// updatedAt is displayed as the paid date, so retries must not move it.
const keepPaidDate = { timestamps: false } as const;

/** Ends automatic attempts. A payment without any receipt stays listed. */
const stopRetrying = async (paymentId: Types.ObjectId) => {
  await Payment.updateOne(
    { _id: paymentId },
    { $set: { receiptNextAttemptAt: null } },
    keepPaidDate
  );
  await flagUndeliveredReceipts({ _id: paymentId });
};

const recordOutcome = async (
  paymentId: Types.ObjectId,
  { outcome, permanentFailure }: ReceiptDeliveryResult,
  attempts: number,
  onlyIf: Record<string, unknown> = {}
) => {
  const results = Object.values(outcome);

  if (results.includes("failed")) {
    const { maxAttempts, retryIntervalSeconds } = await retryPolicy();
    if (permanentFailure || attempts >= maxAttempts) {
      console.warn(`Receipt for payment ${String(paymentId)} was not fully delivered; no automatic attempts are left.`);
      await stopRetrying(paymentId);
      return;
    }
    await Payment.updateOne(
      { _id: paymentId, receiptReviewStatus: { $ne: "resolved" }, ...onlyIf },
      {
        $set: {
          receiptAttempts: attempts,
          receiptNextAttemptAt: new Date(Date.now() + retryDelayMs(attempts, retryIntervalSeconds)),
        },
      },
      keepPaidDate
    );
    // Listed at once, because automatic retries may be switched off.
    await flagUndeliveredReceipts({ _id: paymentId });
    return;
  }

  // Another process is sending. It records the result; if it dies, the time
  // already stored in receiptNextAttemptAt brings the payment back.
  if (results.includes("busy")) return;

  // Nothing was sent, for example no email address while WhatsApp is in dry-run mode.
  if (!results.includes("sent")) {
    await stopRetrying(paymentId);
    return;
  }

  await Payment.updateOne(
    { _id: paymentId },
    { $set: { receiptNextAttemptAt: null } },
    keepPaidDate
  );
  await resolveReceiptReview(paymentId, "receipt_sent");
};

/**
 * Records the delivery made during verification. Verification may be repeated,
 * so only the first failure starts the retry schedule.
 */
export const recordVerificationDelivery = (
  paymentId: Types.ObjectId,
  result: ReceiptDeliveryResult
) => recordOutcome(paymentId, result, 1, { receiptAttempts: { $in: [0, null] } });

const fetchRazorpayPayment = async (razorpayPaymentId: string) =>
  getRazorpay().instance.payments.fetch(razorpayPaymentId);

/** Handles one due receipt. Returns false when none is due. */
export const processDueReceipt = async (): Promise<boolean> => {
  // Pausing the automation holds planned receipts without using up attempts.
  const { active, maxAttempts } = await retryPolicy();
  if (!active) return false;

  const now = new Date();

  // Counted before sending, so a crash cannot cause endless attempts.
  const payment = await Payment.findOneAndUpdate(
    { status: "paid", receiptNextAttemptAt: { $ne: null, $lte: now } },
    {
      $set: { receiptNextAttemptAt: new Date(now.getTime() + CLAIM_MS) },
      $inc: { receiptAttempts: 1 },
    },
    { returnDocument: "after", sort: { receiptNextAttemptAt: 1 }, ...keepPaidDate }
  );
  if (!payment) return false;

  if (
    payment.receiptSent ||
    payment.receiptReviewStatus === "resolved" ||
    payment.receiptAttempts > maxAttempts
  ) {
    await stopRetrying(payment._id);
    return true;
  }

  // Keeps the registration from being deleted while its receipt is sent.
  const lockToken = await paymentOrderLock.acquire(payment.registrationId);
  if (!lockToken) {
    if (await Registration.exists({ _id: payment.registrationId })) {
      await Payment.updateOne(
        { _id: payment._id, receiptNextAttemptAt: payment.receiptNextAttemptAt },
        {
          $set: { receiptNextAttemptAt: new Date(Date.now() + LOCK_BUSY_RETRY_MS) },
          $inc: { receiptAttempts: -1 },
        },
        keepPaidDate
      );
    } else {
      // Deleted: no verified recipient is left, so an administrator decides.
      await stopRetrying(payment._id);
    }
    return true;
  }

  const heartbeat = setInterval(() => {
    void paymentOrderLock.renew(payment.registrationId, lockToken).catch((error) =>
      console.error("Receipt payment lock renewal failed:", error)
    );
  }, LOCK_RENEWAL_MS);

  try {
    const registration = await Registration.findById(payment.registrationId);
    if (!registration) {
      await stopRetrying(payment._id);
      return true;
    }

    let remote: Awaited<ReturnType<typeof fetchRazorpayPayment>>;
    try {
      remote = await fetchRazorpayPayment(payment.razorpayPaymentId);
    } catch (error) {
      console.error(`Receipt retry could not read payment ${String(payment._id)} from Razorpay:`, error);
      await recordOutcome(
        payment._id,
        { outcome: { email: "failed", whatsapp: "failed" }, permanentFailure: false },
        payment.receiptAttempts
      );
      return true;
    }

    // For example refunded since: a "payment received" message would be wrong.
    if (remote.order_id !== payment.razorpayOrderId || remote.status !== "captured") {
      console.warn(
        `Receipt retry stopped: Razorpay reports payment ${String(payment._id)} as ${String(remote.status)}.`
      );
      await stopRetrying(payment._id);
      return true;
    }

    const result = await deliverPaymentReceipt({
      payment,
      razorpayPaymentId: payment.razorpayPaymentId,
      paidAt: remote.created_at,
      method: remote.method,
      recipient: registration,
      log: { registrationId: registration._id },
      attempt: payment.receiptAttempts,
    });
    await recordOutcome(payment._id, result, payment.receiptAttempts);
    return true;
  } finally {
    clearInterval(heartbeat);
    await paymentOrderLock.release(payment.registrationId, lockToken).catch((error) =>
      console.error("Receipt payment lock release failed:", error)
    );
  }
};

export const isReceiptRetryEnabled = () =>
  process.env.ENABLE_RECEIPT_RETRY_SCHEDULER === "true";

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let activeRun: Promise<void> | null = null;
let stopping = false;

const processBatch = async () => {
  try {
    for (let i = 0; i < BATCH_SIZE && !stopping; i++) {
      if (!(await processDueReceipt())) break;
    }
  } catch (error) {
    console.error("Receipt retry scheduler error:", error);
  }
};

const runOnce = async () => {
  if (activeRun || stopping) return;
  activeRun = processBatch();
  await activeRun;
  activeRun = null;
};

export const startReceiptRetryScheduler = () => {
  if (schedulerTimer) return;

  stopping = false;
  console.log("Receipt retry scheduler started.");
  void runOnce();
  schedulerTimer = setInterval(() => void runOnce(), CHECK_INTERVAL_MS);
};

/** Starts no further receipts and waits for the current one to be recorded. */
export const stopReceiptRetryScheduler = async () => {
  stopping = true;

  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
    console.log("Receipt retry scheduler stopped.");
  }

  await activeRun;
};
