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
import Razorpay from "razorpay";
import Payment from "../models/Payment.js";
import PaymentSettings from "../models/PaymentSettings.js";
import Registration from "../models/Registration.js";
import RegistrationJourneyEvent from "../models/RegistrationJourneyEvent.js";
import { deliverPaymentReceipt } from "../services/notifications/payment-receipt-delivery.service.js";
import {
  flagUndeliveredReceipts,
  resolveReceiptReview,
} from "../services/notifications/receipt-review.service.js";
import { z } from "zod";
import { requireAdminSession } from "../middleware/adminAuth.middleware.js";
import { requireAllowedAdminOrigin } from "../middleware/adminOrigin.middleware.js";
import Automation from "../models/Automation.js";

const router = Router();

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

  supersedePending: async (registrationId) => {
    await Payment.collection.updateMany(
      {
        registrationId: registrationId as Types.ObjectId,
        status: "created",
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

const getRazorpay = () => {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;

  if (!keyId || !keySecret) {
    throw new Error("Razorpay configuration is incomplete");
  }

  return {
    instance: new Razorpay({ key_id: keyId, key_secret: keySecret }),
    keyId,
    keySecret,
  };
};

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

  const paymentId =
    typeof paymentEntity?.id === "string" ? paymentEntity.id : "";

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
router.get("/settings", requireAdminSession, async (_req, res) => {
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
router.put("/settings", requireAdminSession, requireAllowedAdminOrigin, async (req, res) => {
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
    } else {
      settings.seminarFee = seminarFee;
      await settings.save();
    }

    res.json({ success: true, settings });
  } catch {
    res.status(500).json({ success: false, message: "Unable to update payment settings" });
  }
});

// ADMIN: Paid payments whose receipt could not be delivered because the
// registration was permanently deleted
router.get("/receipt-reviews", requireAdminSession, async (_req, res) => {
  try {
    const reviews = await Payment.find({ receiptReviewStatus: "pending" })
      .select("razorpayOrderId razorpayPaymentId amount currency receiptReviewUpdatedAt")
      .sort({ receiptReviewUpdatedAt: -1 })
      .lean();
    return res.json({ success: true, reviews });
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

      const payment = await Payment.findOne({
        _id: req.params.paymentId,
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
      const outcome = await deliverPaymentReceipt({
        payment,
        razorpayPaymentId: payment.razorpayPaymentId,
        paidAt: remote.created_at,
        method: remote.method,
        recipient: { studentName, seminarSlot: seminar, seminarName: seminar, email, phone },
        log: { redact: true },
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

      await resolveReceiptReview(payment._id, "receipt_sent");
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
  requireAllowedAdminOrigin,
  async (req, res) => {
    try {
      const id = String(req.params.paymentId);
      if (!Types.ObjectId.isValid(id)) {
        return res.status(400).json({ success: false, message: "Invalid payment ID" });
      }
      if (!(await resolveReceiptReview(new Types.ObjectId(id), "handled_manually"))) {
        return res.status(404).json({
          success: false,
          message: "This receipt has already been handled.",
        });
      }
      return res.json({ success: true });
    } catch (error) {
      console.error("Resolve receipt review error:", error);
      return res.status(500).json({ success: false, message: "Unable to update the receipt" });
    }
  }
);

// PUBLIC: Create Razorpay order for an existing registration
router.post("/create-order", async (req, res) => {
  let lockToken: string | null = null;
  let lockedRegistrationId: string | null = null;

  try {
    const { registrationId } = req.body;

    if (!registrationId) {
      return res.status(400).json({
        success: false,
        message: "Registration ID is required",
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
        return res.status(409).json({
          success: false,
          message: "A payment for this order is already authorized or completed. Please wait while its status is verified.",
        });
      }

      if (decision === "reuse") {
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

    const order = await instance.orders.create({
      amount: Math.round(settings.seminarFee * 100),
      currency: settings.currency || "INR",
      receipt: `seminar_${registrationId}_${Date.now()}`,
    });

    // Retire older pending attempts only after Razorpay creates the new order.
    await paymentOrderIdempotency.supersedePreviousOrders(registration._id);

    await Payment.create({
      registrationId: registration._id,
      razorpayOrderId: order.id,
      amount: settings.seminarFee,
      currency: settings.currency || "INR",
      status: "created",
      orderSuperseded: false,
      reminderNextAt: new Date(
        Date.now() + reminderConfig.initialDelaySeconds * 1000
      ),
      reminderCount: 0,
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
router.post("/resume/:token/create-order", async (req, res) => {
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
      status: "created",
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

    // Consume only after lock acquisition. The hash condition prevents replay.
    const payment = await Payment.findOneAndUpdate(
      {
        _id: tokenPayment._id,
        reminderTokenHash: tokenHash,
        status: "created",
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
        }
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
        }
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
      await paymentTokenRestoration.restore({
        paymentId: consumedPaymentId,
        tokenHash,
      });

      return res.status(409).json({
        success: false,
        message: "A payment for this order is already authorized or completed. Please wait while its status is verified.",
      });
    }

    let orderId = payment.razorpayOrderId;
    let orderAmount = existingOrder.amount;
    let orderCurrency = existingOrder.currency;
    let reused = decision === "reuse";

    if (decision === "replace") {
      const newOrder = await instance.orders.create({
        amount: Math.round(payment.amount * 100),
        currency: payment.currency || "INR",
        receipt: `resume_${String(payment._id)}_${Date.now()}`,
      });

      // Retire all older pending attempts only after the new order exists.
      await paymentOrderIdempotency.supersedePreviousOrders(
        payment.registrationId
      );

      orderId = newOrder.id;
      orderAmount = newOrder.amount;
      orderCurrency = newOrder.currency;
    }

    const reminderConfig = await getPaymentReminderConfig();

    payment.razorpayOrderId = orderId;
    payment.status = "created";
    payment.orderSuperseded = false;
    payment.remindersStopped = false;
    payment.reminderNextAt = new Date(
      Date.now() + reminderConfig.initialDelaySeconds * 1000
    );
    payment.reminderLeaseUntil = null;
    await payment.save();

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
    console.error("Resume payment error:", error);

    // Restore the consumed token if order creation failed.
    if (consumedPaymentId) {
      await paymentTokenRestoration.restore({
        paymentId: consumedPaymentId,
        tokenHash,
      }).catch((restoreError) => {
        console.error("Unable to restore payment token:", restoreError);
      });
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
      }
    );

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

      await deliverPaymentReceipt({
        payment,
        razorpayPaymentId: razorpay_payment_id,
        paidAt: razorpayPayment.created_at,
        method: razorpayPayment.method,
        recipient: registration,
        log: { registrationId: registration._id },
      });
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
        seminarSlot: registration?.seminarSlot || "",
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
