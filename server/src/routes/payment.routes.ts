import RazorpayWebhookEvent from "../models/RazorpayWebhookEvent.js";
import createRazorpayWebhookEventService from "../services/razorpayWebhookEvent.service.js";
import { verifyRazorpayWebhookSignature } from "../services/razorpayWebhookSecurity.service.js";
import { Router } from "express";
import { Types } from "mongoose";
import { paymentOrderLock } from "../services/paymentOrderLock.instance.js";
import {
  createPaymentOrderIdempotencyService,
  type ActivePaymentOrder,
} from "../services/paymentOrderIdempotency.service.js";
import { evaluateReusablePaymentOrder } from "../services/paymentOrderStatus.service.js";
import { createPaymentTokenRestorationService } from "../services/paymentTokenRestoration.service.js";

import {
  createPaymentVerificationService,
  type VerificationPayment,
} from "../services/paymentVerification.service.js";
import crypto from "crypto";
import { getRazorpay } from "../services/razorpayClient.js";
import { reconcileSoon } from "../services/paymentReconciliation.service.js";
import { paymentOrderLimiter } from "../middleware/publicRateLimit.middleware.js";
import Payment from "../models/Payment.js";
import PaymentSettings from "../models/PaymentSettings.js";
import Registration from "../models/Registration.js";
import RegistrationJourneyEvent from "../models/RegistrationJourneyEvent.js";
import { deliverPaymentReceipt } from "../services/notifications/payment-receipt-delivery.service.js";
import {
  isReceiptRetryEnabled,
  recordVerificationDelivery,
} from "../services/notifications/receipt-retry.service.js";
import { createOrderReceipt } from "../services/orderReceipt.service.js";
import {
  flagUndeliveredReceipts,
  listUndeliveredReceipts,
  resolveReceiptReview,
} from "../services/notifications/receipt-review.service.js";
import {
  flagDuplicatePayment,
  resolveDuplicatePayment,
} from "../services/duplicatePayment.service.js";
import { SeminarError, paymentRefusal } from "../services/seminars/seminar.service.js";
import { confirmSeat, holdSeatForPayment } from "../services/seminars/seat-hold.service.js";
import { actorLabel, recordAudit } from "../services/admin/audit.service.js";
import { z } from "zod";
import { currentAdmin, requireAdminSession, requirePermission } from "../middleware/adminAuth.middleware.js";
import { requireAllowedAdminOrigin } from "../middleware/adminOrigin.middleware.js";
import Automation from "../models/Automation.js";

const router = Router();

// Stopping reminders also touches paid records of the registration. Their
// updatedAt is displayed as the paid date, so it must not move.
const keepPaidDate = { timestamps: false } as const;

const razorpayWebhookEvents = createRazorpayWebhookEventService();


const paymentVerification = createPaymentVerificationService({
  findOneAndUpdate: async (filter, update, options) =>
    await Payment.findOneAndUpdate(filter, update, options) as unknown as VerificationPayment | null,
  findById: async (id) =>
    await Payment.findById(id) as unknown as VerificationPayment | null,
});

const paymentOrderIdempotency = createPaymentOrderIdempotencyService({
  findActivePending: async (registrationId) =>
    await Payment.collection.findOne(
      {
        registrationId: registrationId as Types.ObjectId,
        status: "created",
        orderSuperseded: false,
      },
      { sort: { createdAt: -1 } }
    ) as unknown as ActivePaymentOrder | null,

  supersedePending: async (registrationId, exceptPaymentId) => {
    await Payment.collection.updateMany(
      {
        registrationId: registrationId as Types.ObjectId,
        status: "created",
        ...(exceptPaymentId ? { _id: { $ne: exceptPaymentId as Types.ObjectId } } : {}),
      },
      {
        $set: {
          remindersStopped: true,
          reminderNextAt: null,
          reminderLeaseUntil: null,
          reminderTokenHash: "",
          orderSuperseded: true,
        },
      }
    );
  },
});

const paymentTokenRestoration = createPaymentTokenRestorationService({
  updateOne: async (filter, update) =>
    await Payment.updateOne(filter, update),
});

const getPaymentReminderConfig = async () => {
  const automation = await Automation.findOne({ key: "payment_reminder" });
  return {
    active: automation?.active ?? true,
    initialDelaySeconds: automation?.initialDelaySeconds ?? 300,
    repeatFrequencySeconds: automation?.repeatFrequencySeconds ?? 21600,
  };
};


// PUBLIC: Razorpay webhook. Persist the event before acknowledging it.
router.post("/webhook", async (req, res) => {
  const rawBody = (req as typeof req & { rawBody?: Buffer }).rawBody;
  const signature = req.header("x-razorpay-signature");
  const eventId = req.header("x-razorpay-event-id");
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;

  if (!secret) {
    console.error("Razorpay webhook rejected: webhook secret is not configured.");
    return res.sendStatus(503);
  }

  if (!verifyRazorpayWebhookSignature(rawBody, signature, secret)) {
    return res.sendStatus(401);
  }

  if (!eventId || eventId.length > 255) {
    return res.status(400).json({
      success: false,
      message: "Razorpay event ID is missing or invalid",
    });
  }

  const body = req.body;

  if (!body || typeof body !== "object" || typeof body.event !== "string") {
    return res.status(400).json({
      success: false,
      message: "Invalid Razorpay webhook payload",
    });
  }

  const paymentEntity = body.payload?.payment?.entity;
  const orderEntity = body.payload?.order?.entity;
  const refundEntity = body.payload?.refund?.entity;

  const paymentId = [refundEntity?.payment_id, paymentEntity?.id].find((id) => typeof id === "string") ?? "";

  const orderId =
    typeof paymentEntity?.order_id === "string"
      ? paymentEntity.order_id
      : typeof orderEntity?.id === "string"
        ? orderEntity.id
        : "";

  try {
    await razorpayWebhookEvents.receive({
      eventId,
      event: body.event,
      paymentId,
      orderId,
      refundId: typeof refundEntity?.id === "string" ? refundEntity.id : "",
    });

    return res.status(202).json({
      success: true,
      accepted: true,
      duplicateSafe: true,
    });
  } catch (error) {
    console.error(
      "Unable to persist Razorpay webhook:",
      error instanceof Error ? error.message : "Unknown error",
    );

    return res.status(503).json({
      success: false,
      message: "Webhook could not be safely persisted",
    });
  }
});

// PUBLIC: Fetch current fee for displaying on registration UI
router.get("/fee", async (_req, res) => {
  try {
    let settings = await PaymentSettings.findOne();

    if (!settings) {
      settings = await PaymentSettings.create({ seminarFee: 99 });
    }

    res.json({
      success: true,
      fee: settings.seminarFee,
      currency: settings.currency,
    });
  } catch {
    res.status(500).json({ success: false, message: "Unable to fetch seminar fee" });
  }
});

// ADMIN: Get payment settings
router.get("/settings", requireAdminSession, requirePermission("payments", "settings"), async (_req, res) => {
  try {
    let settings = await PaymentSettings.findOne();

    if (!settings) {
      settings = await PaymentSettings.create({ seminarFee: 99 });
    }

    res.json({ success: true, settings });
  } catch {
    res.status(500).json({ success: false, message: "Unable to load payment settings" });
  }
});

// ADMIN: Update payment fee
router.put("/settings", requireAdminSession, requirePermission("settings"), requireAllowedAdminOrigin, async (req, res) => {
  try {
    const seminarFee = Number(req.body.seminarFee);

    if (!Number.isFinite(seminarFee) || seminarFee < 1 || seminarFee > 100000) {
      return res.status(400).json({
        success: false,
        message: "Seminar fee must be between 1 and 100000",
      });
    }

    let settings = await PaymentSettings.findOne();

    if (!settings) {
      settings = await PaymentSettings.create({ seminarFee });
      await recordAudit(currentAdmin(res), { action: "payment.fee_changed", metadata: { to: seminarFee } });
    } else {
      const before = settings.seminarFee;
      settings.seminarFee = seminarFee;
      await settings.save();
      if (before !== seminarFee) {
        await recordAudit(currentAdmin(res), { action: "payment.fee_changed", metadata: { from: before, to: seminarFee } });
      }
    }

    res.json({ success: true, settings });
  } catch {
    res.status(500).json({ success: false, message: "Unable to update payment settings" });
  }
});

// ADMIN: Paid payments without a delivered receipt
router.get("/receipt-reviews", requireAdminSession, requirePermission("payments"), async (_req, res) => {
  try {
    const reviews = await listUndeliveredReceipts()
      .select("registrationId razorpayOrderId razorpayPaymentId amount currency receiptReviewUpdatedAt receiptEmailSent receiptWhatsAppSent receiptAttempts receiptNextAttemptAt")
      .populate("registrationId", "studentName seminarName seminarSlot email phone")
      .sort({ receiptReviewUpdatedAt: -1, createdAt: -1 })
      .lean();
    return res.json({ success: true, automaticRetries: isReceiptRetryEnabled(), reviews });
  } catch (error) {
    console.error("Load receipt reviews error:", error);
    return res.status(500).json({ success: false, message: "Unable to load undelivered receipts" });
  }
});

const receiptRecipientSchema = z.object({
  studentName: z.string().trim().min(1).max(120),
  seminar: z.string().trim().min(1).max(200),
  email: z.union([z.literal(""), z.email().max(254)]).default(""),
  phone: z.union([z.literal(""), z.string().trim().regex(/^\+?[\d\s()-]{8,20}$/)]).default(""),
}).strict().refine((value) => value.email || value.phone);

// ADMIN: Send such a receipt to a recipient the administrator has confirmed
router.post(
  "/receipt-reviews/:paymentId/send",
  requireAdminSession,
  requirePermission("payments"),
  requireAllowedAdminOrigin,
  async (req, res) => {
    try {
      const input = receiptRecipientSchema.safeParse(req.body);
      if (!Types.ObjectId.isValid(String(req.params.paymentId)) || !input.success) {
        return res.status(400).json({
          success: false,
          message: "Enter the student name, seminar, and a valid email or phone number.",
        });
      }

      const paymentId = new Types.ObjectId(String(req.params.paymentId));
      await flagUndeliveredReceipts({ _id: paymentId });
      const payment = await Payment.findOne({
        _id: paymentId,
        status: "paid",
        receiptReviewStatus: "pending",
      });
      if (!payment) {
        return res.status(404).json({
          success: false,
          message: "This receipt has already been handled.",
        });
      }

      const remote = await getRazorpay().instance.payments.fetch(payment.razorpayPaymentId);
      if (remote.order_id !== payment.razorpayOrderId || remote.status !== "captured") {
        return res.status(409).json({
          success: false,
          message: "Razorpay no longer reports this payment as captured. No receipt was sent.",
        });
      }

      const { studentName, seminar, email, phone } = input.data;
      const registration = await Registration.findById(payment.registrationId);
      const { outcome } = await deliverPaymentReceipt({
        payment,
        razorpayPaymentId: payment.razorpayPaymentId,
        paidAt: remote.created_at,
        method: remote.method,
        recipient: {
          studentName,
          studentId: registration?.studentId,
          seminarName: seminar,
          seminarSlot: registration?.seminarSlot || "",
          email,
          phone,
        },
        log: registration ? { registrationId: registration._id } : { redact: true },
      });

      const failed = Object.values(outcome).some((result) => result === "failed");
      const busy = Object.values(outcome).some((result) => result === "busy");
      if (failed || busy) {
        return res.status(failed ? 502 : 409).json({
          success: false,
          message: failed
            ? `Receipt not fully delivered (email: ${outcome.email}, WhatsApp: ${outcome.whatsapp}). You can retry; channels already sent are not repeated.`
            : "This receipt is already being sent. Please retry in a few minutes.",
          outcome,
        });
      }

      if (!Object.values(outcome).includes("sent")) {
        return res.status(409).json({
          success: false,
          message: "WhatsApp is in dry-run mode, so nothing was sent. Enter an email address.",
          outcome,
        });
      }

      await resolveReceiptReview(payment._id, "receipt_sent");
      await recordAudit(currentAdmin(res), { action: "payment.receipt_sent", targetType: "payment", targetId: payment._id });
      return res.json({ success: true, outcome });
    } catch (error) {
      console.error("Reviewed receipt delivery error:", error);
      return res.status(500).json({ success: false, message: "Unable to send the receipt" });
    }
  }
);

// ADMIN: Close a review without sending, e.g. after a manual refund
router.post(
  "/receipt-reviews/:paymentId/resolve",
  requireAdminSession,
  requirePermission("payments"),
  requireAllowedAdminOrigin,
  async (req, res) => {
    try {
      const id = String(req.params.paymentId);
      if (!Types.ObjectId.isValid(id)) {
        return res.status(400).json({ success: false, message: "Invalid payment ID" });
      }
      const paymentId = new Types.ObjectId(id);
      await flagUndeliveredReceipts({ _id: paymentId });
      if (!(await resolveReceiptReview(paymentId, "handled_manually"))) {
        return res.status(404).json({
          success: false,
          message: "This receipt has already been handled.",
        });
      }
      await recordAudit(currentAdmin(res), { action: "payment.receipt_closed", targetType: "payment", targetId: paymentId });
      return res.json({ success: true });
    } catch (error) {
      console.error("Resolve receipt review error:", error);
      return res.status(500).json({ success: false, message: "Unable to update the receipt" });
    }
  }
);

// ADMIN: Razorpay events that automatic processing gave up on
router.get("/webhook-reviews", requireAdminSession, requirePermission("payments"), async (_req, res) => {
  try {
    const [total, events] = await Promise.all([
      RazorpayWebhookEvent.countDocuments({ status: "needs_review" }),
      RazorpayWebhookEvent.find({ status: "needs_review" })
        .select("event paymentId orderId attempts lastError receivedAt manualRetryCount lastManualRetryAt")
        .sort({ receivedAt: -1 })
        .limit(100)
        .lean(),
    ]);
    return res.json({ success: true, total, events });
  } catch (error) {
    console.error("Load webhook reviews error:", error);
    return res.status(500).json({ success: false, message: "Unable to load payment events" });
  }
});

// ADMIN: Process such an event again. The worker still checks it with Razorpay.
router.post(
  "/webhook-reviews/:id/retry",
  requireAdminSession,
  requirePermission("payments"),
  requireAllowedAdminOrigin,
  async (req, res) => {
    try {
      const id = String(req.params.id);
      if (!Types.ObjectId.isValid(id)) {
        return res.status(400).json({ success: false, message: "Invalid event ID" });
      }
      if (!(await razorpayWebhookEvents.retry(id))) {
        return res.status(404).json({
          success: false,
          message: "This payment event is no longer waiting for review.",
        });
      }
      await recordAudit(currentAdmin(res), { action: "payment.event_retried", targetType: "payment event", targetId: id });
      return res.json({ success: true });
    } catch (error) {
      console.error("Retry webhook event error:", error);
      return res.status(500).json({ success: false, message: "Unable to retry the payment event" });
    }
  }
);

// ADMIN: Registrations that were paid more than once
router.get("/duplicate-payments", requireAdminSession, requirePermission("payments"), async (_req, res) => {
  try {
    const duplicates = await Payment.find({ duplicateReviewStatus: "pending" })
      .select("registrationId razorpayOrderId razorpayPaymentId amount currency duplicateOfPaymentId duplicateFlaggedAt")
      .populate("registrationId", "studentName email phone")
      .populate("duplicateOfPaymentId", "razorpayOrderId razorpayPaymentId amount currency")
      .sort({ duplicateFlaggedAt: -1 })
      .lean();
    return res.json({ success: true, duplicates });
  } catch (error) {
    console.error("Load duplicate payments error:", error);
    return res.status(500).json({ success: false, message: "Unable to load duplicate payments" });
  }
});

const duplicateResolutionSchema = z.object({
  resolution: z.enum(["refunded_manually", "no_refund_needed"]),
  note: z.string().trim().min(1).max(500),
}).strict();

// ADMIN: Record how a duplicate was handled. This never contacts Razorpay.
router.post(
  "/duplicate-payments/:paymentId/resolve",
  requireAdminSession,
  requirePermission("payments"),
  requireAllowedAdminOrigin,
  async (req, res) => {
    try {
      const id = String(req.params.paymentId);
      const input = duplicateResolutionSchema.safeParse(req.body);
      if (!Types.ObjectId.isValid(id) || !input.success) {
        return res.status(400).json({
          success: false,
          message: "Choose an outcome and enter a note, such as the refund ID.",
        });
      }
      if (!(await resolveDuplicatePayment(new Types.ObjectId(id), input.data.resolution, input.data.note, actorLabel(currentAdmin(res))))) {
        return res.status(404).json({
          success: false,
          message: "This duplicate payment has already been handled.",
        });
      }
      await recordAudit(currentAdmin(res), {
        action: "payment.duplicate_resolved", targetType: "payment", targetId: id, metadata: { resolution: input.data.resolution },
      });
      return res.json({ success: true });
    } catch (error) {
      console.error("Resolve duplicate payment error:", error);
      return res.status(500).json({ success: false, message: "Unable to update the duplicate payment" });
    }
  }
);

const lateDecisionSchema = z.object({ note: z.string().trim().min(1).max(500) }).strict();

// ADMIN: Give a seat to a payment that arrived too late. Refused while the seminar is full.
router.post(
  "/late-payments/:paymentId/confirm",
  requireAdminSession,
  requirePermission("payments"),
  requireAllowedAdminOrigin,
  async (req, res) => {
    try {
      const id = String(req.params.paymentId);
      if (!Types.ObjectId.isValid(id)) return res.status(400).json({ success: false, message: "Invalid payment ID" });
      const payment = await Payment.findOne({ _id: id, lateReviewStatus: "pending" }).select("_id").lean();
      if (!payment) return res.status(404).json({ success: false, message: "This payment has already been handled." });
      if ((await confirmSeat(payment._id, currentAdmin(res))) !== "confirmed") {
        const current = await Payment.findById(payment._id).select("lateReviewReason").lean();
        return res.status(409).json({ success: false, message: `No seat was confirmed. ${current?.lateReviewReason ?? ""}`.trim() });
      }
      await recordAudit(currentAdmin(res), { action: "payment.late_seat_confirmed", targetType: "payment", targetId: id });
      return res.json({ success: true });
    } catch (error) {
      console.error("Confirm late payment error:", error);
      return res.status(500).json({ success: false, message: "Unable to confirm the seat" });
    }
  }
);

// ADMIN: Record another outcome, such as a refund made in Razorpay. This never contacts Razorpay.
router.post(
  "/late-payments/:paymentId/resolve",
  requireAdminSession,
  requirePermission("payments"),
  requireAllowedAdminOrigin,
  async (req, res) => {
    try {
      const id = String(req.params.paymentId);
      const input = lateDecisionSchema.safeParse(req.body);
      if (!Types.ObjectId.isValid(id) || !input.success) {
        return res.status(400).json({ success: false, message: "Enter a note, such as the refund ID." });
      }
      const result = await Payment.updateOne(
        { _id: id, lateReviewStatus: "pending" },
        {
          $set: {
            lateReviewStatus: "resolved", lateResolution: "handled_manually", lateResolutionNote: input.data.note,
            lateResolvedAt: new Date(), lateResolvedBy: actorLabel(currentAdmin(res)),
          },
        },
        keepPaidDate
      );
      if (!result.modifiedCount) {
        return res.status(404).json({ success: false, message: "This payment has already been handled." });
      }
      await recordAudit(currentAdmin(res), { action: "payment.late_resolved", targetType: "payment", targetId: id });
      return res.json({ success: true });
    } catch (error) {
      console.error("Resolve late payment error:", error);
      return res.status(500).json({ success: false, message: "Unable to update the payment" });
    }
  }
);

// PUBLIC: Create Razorpay order for an existing registration
router.post("/create-order", paymentOrderLimiter, async (req, res) => {
  let lockToken: string | null = null;
  let lockedRegistrationId: string | null = null;

  try {
    const registrationId: unknown = req.body?.registrationId;

    // An object would reach MongoDB as a query and match other registrations.
    if (
      typeof registrationId !== "string" ||
      !/^[a-f0-9]{24}$/i.test(registrationId)
    ) {
      return res.status(400).json({
        success: false,
        message: "A valid registration ID is required",
      });
    }

    const registration = await Registration.findById(registrationId);

    if (!registration) {
      return res.status(404).json({
        success: false,
        message: "Registration not found",
      });
    }

    lockedRegistrationId = String(registration._id);
    lockToken = await paymentOrderLock.acquire(registration._id);

    if (!lockToken) {
      return res.status(409).json({
        success: false,
        message: "A payment order is already being processed. Please try again shortly.",
      });
    }

    // Read again: an administrator may have cancelled it before the lock.
    const current = await Registration.findById(registration._id);
    const refusal = current ? await paymentRefusal(current) : "Registration not found";
    if (refusal) return res.status(409).json({ success: false, message: refusal });

    const alreadyPaid = await Payment.findOne({
      registrationId: registration._id,
      status: "paid",
    });

    if (alreadyPaid) {
      return res.status(409).json({
        success: false,
        message: "This registration is already paid",
      });
    }

    const activePayment = await paymentOrderIdempotency.findReusableOrder(
      registration._id
    );

    if (activePayment) {
      const { instance, keyId } = getRazorpay();

      let remoteOrder;
      let remotePayments;

      try {
        [remoteOrder, remotePayments] = await Promise.all([
          instance.orders.fetch(activePayment.razorpayOrderId),
          instance.orders.fetchPayments(activePayment.razorpayOrderId),
        ]);
      } catch (error) {
        console.error("Unable to verify existing Razorpay order:", error);
        return res.status(503).json({
          success: false,
          message: "Unable to verify the existing payment. Please retry shortly.",
        });
      }

      const decision = evaluateReusablePaymentOrder(
        activePayment,
        remoteOrder,
        remotePayments.items
      );

      if (decision === "mismatch") {
        console.error("Razorpay order details mismatch:", activePayment.razorpayOrderId);
        return res.status(502).json({
          success: false,
          message: "Payment order verification failed. Please contact support.",
        });
      }

      if (decision === "blocked") {
        // Its webhook may be lost. The worker records the payment if it is complete.
        await reconcileSoon(activePayment._id);
        return res.status(409).json({
          success: false,
          message: "A payment for this order is already authorized or completed. Please wait while its status is verified.",
        });
      }

      if (decision === "reuse") {
        await holdSeatForPayment(registration._id);
        return res.json({
          success: true,
          orderId: activePayment.razorpayOrderId,
          amount: remoteOrder.amount,
          currency: remoteOrder.currency,
          keyId,
          reused: true,
        });
      }

      // "replace": the previous order was attempted but has no
      // authorized/captured payment. Continue to create a fresh order.
    }

    let settings = await PaymentSettings.findOne();

    if (!settings) {
      settings = await PaymentSettings.create({ seminarFee: 99 });
    }

    const reminderConfig = await getPaymentReminderConfig();
    const { instance, keyId } = getRazorpay();

    // Before the order exists, so nobody can pay for a seat that is gone.
    await holdSeatForPayment(registration._id);

    const order = await instance.orders.create({
      amount: Math.round(settings.seminarFee * 100),
      currency: settings.currency || "INR",
      receipt: createOrderReceipt("sem", registrationId),
    });

    // A new order must not give the student a fresh set of reminders.
    const mostReminded = await Payment.findOne({ registrationId: registration._id })
      .sort({ reminderCount: -1 })
      .select("reminderCount")
      .lean();

    // Retire older pending attempts only after Razorpay creates the new order.
    await paymentOrderIdempotency.supersedePreviousOrders(registration._id);

    await Payment.create({
      registrationId: registration._id,
      seminar: registration.seminar,
      razorpayOrderId: order.id,
      amount: settings.seminarFee,
      currency: settings.currency || "INR",
      status: "created",
      orderSuperseded: false,
      reminderNextAt: new Date(
        Date.now() + reminderConfig.initialDelaySeconds * 1000
      ),
      reminderCount: mostReminded?.reminderCount ?? 0,
      remindersStopped: false,
    });

    return res.json({
      success: true,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId,
    });
  } catch (error) {
    if (error instanceof SeminarError) {
      return res.status(error.status).json({ success: false, message: error.message });
    }
    console.error("Create payment order error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to create payment order",
    });
  } finally {
    if (lockToken && lockedRegistrationId) {
      await paymentOrderLock.release(
        lockedRegistrationId,
        lockToken
      ).catch((error) => {
        console.error("Unable to release payment order lock:", error);
      });
    }
  }
});


// PUBLIC: Resume payment using a secure, single-use WhatsApp token
router.post("/resume/:token/create-order", paymentOrderLimiter, async (req, res) => {
  let consumedPaymentId = "";
  let tokenHash = "";
  let lockToken: string | null = null;
  let lockedRegistrationId: string | null = null;

  try {
    const { token } = req.params;

    if (!/^[a-f0-9]{64}$/i.test(token)) {
      return res.status(400).json({
        success: false,
        message: "This payment link is invalid or expired.",
      });
    }

    tokenHash = crypto
      .createHash("sha256")
      .update(token)
      .digest("hex");

    // Read first; do not consume the single-use token before acquiring the lock.
    const tokenPayment = await Payment.findOne({
      reminderTokenHash: tokenHash,
      // A failed attempt must not end the link: the student can try again.
      status: { $in: ["created", "failed"] },
      remindersStopped: { $ne: true },
    });

    if (!tokenPayment) {
      return res.status(410).json({
        success: false,
        message: "This payment link has expired. Please contact Star Steps for assistance.",
      });
    }

    lockedRegistrationId = String(tokenPayment.registrationId);
    lockToken = await paymentOrderLock.acquire(tokenPayment.registrationId);

    if (!lockToken) {
      return res.status(409).json({
        success: false,
        message: "A payment order is already being processed. Please try again shortly.",
      });
    }

    // Checked before the link is used up. A deleted registration is handled below.
    const linked = await Registration.findById(tokenPayment.registrationId);
    const refusal = linked && (await paymentRefusal(linked));
    if (refusal) return res.status(409).json({ success: false, message: refusal });

    // Consume only after lock acquisition. The hash condition prevents replay.
    const payment = await Payment.findOneAndUpdate(
      {
        _id: tokenPayment._id,
        reminderTokenHash: tokenHash,
        status: { $in: ["created", "failed"] },
        remindersStopped: { $ne: true },
      },
      {
        $set: {
          reminderTokenHash: "",
          reminderNextAt: null,
          reminderLeaseUntil: null,
        },
      },
      { returnDocument: "after" }
    );

    if (!payment) {
      return res.status(410).json({
        success: false,
        message: "This payment link has expired. Please contact Star Steps for assistance.",
      });
    }

    consumedPaymentId = String(payment._id);

    const alreadyPaid = await Payment.findOne({
      registrationId: payment.registrationId,
      status: "paid",
    });

    if (alreadyPaid) {
      await Payment.updateMany(
        { registrationId: payment.registrationId },
        {
          $set: {
            remindersStopped: true,
            reminderNextAt: null,
            reminderLeaseUntil: null,
            reminderTokenHash: "",
          },
        },
        keepPaidDate
      );

      return res.status(409).json({
        success: false,
        message: "This registration is already paid.",
      });
    }

    const registration = await Registration.findById(payment.registrationId);

    if (!registration) {
      await Payment.updateMany(
        { registrationId: payment.registrationId },
        {
          $set: {
            remindersStopped: true,
            reminderNextAt: null,
            reminderLeaseUntil: null,
            reminderTokenHash: "",
          },
        },
        keepPaidDate
      );

      return res.status(404).json({
        success: false,
        message: "Registration details could not be found.",
      });
    }

    const { instance, keyId } = getRazorpay();

    // Verify the existing Razorpay order before deciding whether to reuse it.
    let existingOrder;
    let existingPayments;

    try {
      [existingOrder, existingPayments] = await Promise.all([
        instance.orders.fetch(payment.razorpayOrderId),
        instance.orders.fetchPayments(payment.razorpayOrderId),
      ]);
    } catch (error) {
      // The outer catch restores the consumed single-use token.
      throw new Error("Unable to verify existing Razorpay order", {
        cause: error,
      });
    }

    const decision = evaluateReusablePaymentOrder(
      {
        _id: payment._id,
        registrationId: payment.registrationId,
        razorpayOrderId: payment.razorpayOrderId,
        amount: payment.amount,
        currency: payment.currency || "INR",
        status: payment.status,
        orderSuperseded: payment.orderSuperseded,
      },
      existingOrder,
      existingPayments.items
    );

    if (decision === "mismatch") {
      throw new Error("Existing Razorpay order details do not match the payment record");
    }

    if (decision === "blocked") {
      // Keep the resume link usable while Razorpay authorization is being reconciled.
      await reconcileSoon(payment._id);
      await paymentTokenRestoration.restore({
        paymentId: consumedPaymentId,
        tokenHash,
      });

      return res.status(409).json({
        success: false,
        message: "A payment for this order is already authorized or completed. Please wait while its status is verified.",
      });
    }

    // The outer catch restores the link if the seminar is full by now.
    await holdSeatForPayment(registration._id);

    let orderId = payment.razorpayOrderId;
    let orderAmount = existingOrder.amount;
    let orderCurrency = existingOrder.currency;
    let reused = decision === "reuse";

    const reminderConfig = await getPaymentReminderConfig();
    const reminderNextAt = new Date(
      Date.now() + reminderConfig.initialDelaySeconds * 1000
    );

    if (decision === "replace") {
      const newOrder = await instance.orders.create({
        amount: Math.round(payment.amount * 100),
        currency: payment.currency || "INR",
        receipt: createOrderReceipt("res", payment._id),
      });

      // Keep the old record: a late capture on its order must still be found.
      // The new one is saved first, so a failure cannot leave no active order.
      const replacement = await Payment.create({
        registrationId: payment.registrationId,
        seminar: registration.seminar,
        razorpayOrderId: newOrder.id,
        amount: payment.amount,
        currency: payment.currency || "INR",
        status: "created",
        orderSuperseded: false,
        reminderNextAt,
        reminderCount: payment.reminderCount,
        reminderFailureCount: payment.reminderFailureCount,
        remindersStopped: false,
      });
      await paymentOrderIdempotency.supersedePreviousOrders(
        payment.registrationId,
        replacement._id
      );

      orderId = newOrder.id;
      orderAmount = newOrder.amount;
      orderCurrency = newOrder.currency;
    } else {
      payment.status = "created";
      payment.orderSuperseded = false;
      payment.remindersStopped = false;
      payment.reminderNextAt = reminderNextAt;
      payment.reminderLeaseUntil = null;
      await payment.save();
    }

    return res.json({
      success: true,
      orderId,
      amount: orderAmount,
      currency: orderCurrency,
      keyId,
      reused,
      student: {
        name: registration.studentName,
        email: registration.email,
        phone: registration.phone,
      },
    });
  } catch (error) {
    if (!(error instanceof SeminarError)) console.error("Resume payment error:", error);

    // Restore the consumed token if order creation failed.
    if (consumedPaymentId) {
      await paymentTokenRestoration.restore({
        paymentId: consumedPaymentId,
        tokenHash,
      }).catch((restoreError) => {
        console.error("Unable to restore payment token:", restoreError);
      });
    }
    if (error instanceof SeminarError) {
      return res.status(error.status).json({ success: false, message: error.message });
    }

    return res.status(500).json({
      success: false,
      message: "Unable to resume payment. Please try again.",
    });
  } finally {
    if (lockToken && lockedRegistrationId) {
      await paymentOrderLock.release(
        lockedRegistrationId,
        lockToken
      ).catch((error) => {
        console.error("Unable to release payment order lock:", error);
      });
    }
  }
});


// PUBLIC: Verify Razorpay payment and send receipt
router.post("/verify", async (req, res) => {
  let verifyLockToken: string | null = null;
  let verifyLockHeartbeat: ReturnType<typeof setInterval> | null = null;
  let verifyRegistrationId: unknown;

  try {
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
    } = req.body;

    if (
      typeof razorpay_order_id !== "string" ||
      typeof razorpay_payment_id !== "string" ||
      typeof razorpay_signature !== "string" ||
      !razorpay_order_id.trim() ||
      !razorpay_payment_id.trim() ||
      !/^[a-f0-9]{64}$/i.test(razorpay_signature)
    ) {
      return res.status(400).json({
        success: false,
        message: "Payment verification details are invalid or incomplete",
      });
    }

    const { instance, keySecret } = getRazorpay();

    const expectedSignature = crypto
      .createHmac("sha256", keySecret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest("hex");

    const signatureBuffer = Buffer.from(razorpay_signature, "hex");
    const expectedBuffer = Buffer.from(expectedSignature, "hex");

    if (
      signatureBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(signatureBuffer, expectedBuffer)
    ) {
      return res.status(400).json({
        success: false,
        message: "Payment signature verification failed",
      });
    }

    let payment = await Payment.findOne({
      razorpayOrderId: razorpay_order_id,
    });

    if (!payment) {
      return res.status(404).json({
        success: false,
        message: "Payment order not found",
      });
    }

    verifyRegistrationId = payment.registrationId;
    verifyLockToken = await paymentOrderLock.acquire(verifyRegistrationId);

    if (!verifyLockToken) {
      // The lock lives on the registration. If an admin permanently deleted it,
      // no lock can ever be acquired, but a captured payment must still be
      // recorded. The claim below is atomic on the Payment document itself.
      if (await Registration.exists({ _id: payment.registrationId })) {
        return res.status(409).json({
          success: false,
          message: "Payment is currently being processed. Please retry shortly.",
        });
      }
      console.warn(
        `Verifying payment ${String(payment._id)} for a permanently deleted registration.`
      );
    }

    verifyLockHeartbeat = setInterval(() => {
      if (verifyLockToken) {
        void paymentOrderLock.renew(
          verifyRegistrationId,
          verifyLockToken
        ).catch((error) =>
          console.error("Payment verification lock renewal failed:", error)
        );
      }
    }, 60 * 1000);

    if (
      payment.status === "paid" &&
      payment.razorpayPaymentId &&
      payment.razorpayPaymentId !== razorpay_payment_id
    ) {
      return res.status(409).json({
        success: false,
        message: "This order is already verified with a different payment ID",
      });
    }

    // Fetch authoritative payment details directly from Razorpay
    const razorpayPayment = await instance.payments.fetch(razorpay_payment_id);

    if (
      razorpayPayment.order_id !== razorpay_order_id ||
      razorpayPayment.amount !== Math.round(payment.amount * 100) ||
      razorpayPayment.currency !== payment.currency ||
      razorpayPayment.status !== "captured"
    ) {
      return res.status(400).json({
        success: false,
        message: "Payment details do not match or payment is not captured",
      });
    }

    // Atomically claim or safely retry the payment transition.
    const verification = await paymentVerification.claim(
      payment._id,
      razorpay_payment_id
    );

    if (verification.status === "conflict") {
      return res.status(409).json({
        success: false,
        message: "This order is already verified with a different payment ID",
      });
    }

    // Preserve the Mongoose document for downstream receipt processing.
    payment = verification.payment as unknown as typeof payment;

    // Stop and invalidate every reminder token for this registration.
    await Payment.updateMany(
      { registrationId: payment.registrationId },
      {
        $set: {
          remindersStopped: true,
          reminderNextAt: null,
          reminderLeaseUntil: null,
          reminderTokenHash: "",
        },
      },
      keepPaidDate
    );

    // Checked on every verification, so a repeated webhook repairs a missed flag.
    // The payment itself is valid, so a failure here must not reject it.
    try {
      if (await flagDuplicatePayment(payment)) {
        console.warn(
          `Payment ${String(payment._id)} was flagged: registration ${String(payment.registrationId)} was already paid.`
        );
      }
    } catch (duplicateError) {
      console.error("Duplicate payment check failed:", duplicateError);
    }

    // A failure here is answered with an error, so the webhook repeats it.
    const seat = await confirmSeat(payment._id);
    if (seat === "needs_review") {
      console.warn(`Payment ${String(payment._id)} arrived after its seat was released and needs a decision.`);
    }

    const registration = await Registration.findById(payment.registrationId);

    if (registration) {
      if (verification.newlyPaid && registration.trackingId) {
        try {
          await RegistrationJourneyEvent.updateOne(
            { idempotencyKey: `payment-paid:${String(payment._id)}` },
            {
              $setOnInsert: {
                registrationId: registration._id,
                trackingId: registration.trackingId,
                studentId: registration.studentId || "",
                stage: "Payment Completed",
                event: "payment.paid",
                description: "Payment was successfully verified.",
                source: "system",
                actor: "system",
                metadata: {
                  paymentId: String(payment._id),
                  razorpayPaymentId: razorpay_payment_id,
                },
                occurredAt: new Date(),
              },
            },
            { upsert: true }
          );
        } catch (journeyError) {
          console.error("Payment journey event recording failed:", journeyError);
        }
      }

      const delivery = await deliverPaymentReceipt({
        payment,
        razorpayPaymentId: razorpay_payment_id,
        paidAt: razorpayPayment.created_at,
        method: razorpayPayment.method,
        recipient: registration,
        seatConfirmed: seat === "confirmed",
        log: { registrationId: registration._id },
      });
      // The payment is recorded, so a failure here must not reject it. The time
      // saved with the paid status still brings an unsent receipt back.
      await recordVerificationDelivery(payment._id, delivery).catch((error) =>
        console.error("Recording the receipt delivery failed:", error)
      );
    } else {
      // No verified recipient is left; keep the undelivered receipt visible.
      await flagUndeliveredReceipts({ _id: payment._id });
    }
    res.json({
      success: true,
      message: "Payment verified successfully",
      confirmation: {
        registrationId: String(payment.registrationId),
        studentId: registration?.studentId || "",
        studentName: registration?.studentName || "",
        email: registration?.email || "",
        phone: registration?.phone || "",
        seminarName: registration?.seminarName || "",
        seminarSlot: registration?.seminarSlot || "",
        // The payment may finish after the seminar was cancelled.
        registrationCancelled: registration?.status === "cancelled",
        // False if the seat was released before the payment arrived and the seminar is full.
        seatConfirmed: seat === "confirmed",
        amount: payment.amount,
        currency: payment.currency,
        paymentId: razorpay_payment_id,
        status: payment.status,
      },
    });
  } catch (error) {
    console.error("Payment verification error:", error);
    res.status(500).json({
      success: false,
      message: "Payment verification failed",
    });
  } finally {
    if (verifyLockHeartbeat) clearInterval(verifyLockHeartbeat);
    if (verifyLockToken && verifyRegistrationId) {
      await paymentOrderLock.release(
        verifyRegistrationId,
        verifyLockToken
      ).catch((error) =>
        console.error("Payment verification lock release failed:", error)
      );
    }
  }
});

export default router;
