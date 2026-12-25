import crypto from "node:crypto";
import Razorpay from "razorpay";
import Payment from "../models/Payment.js";
import RazorpayWebhookEvent from "../models/RazorpayWebhookEvent.js";
import createRazorpayWebhookEventService from "./razorpayWebhookEvent.service.js";

const BATCH_SIZE = 20;
const POLL_INTERVAL_MS = 5_000;

type EventService = ReturnType<typeof createRazorpayWebhookEventService>;

type WorkerEvent = {
  event: string;
  paymentId: string;
  orderId: string;
};

type WorkerDependencies = {
  events: EventService;
  listPendingEvents: () => Promise<Array<{ eventId: string }>>;
  fetchPayment: (paymentId: string) => Promise<any>;
  fetchOrderPayments: (orderId: string) => Promise<any>;
  reconcileCapturedPayment: (
    paymentId: string,
    orderId: string,
  ) => Promise<void>;
  markPaymentFailed: (orderId: string) => Promise<void>;
  logError?: (message: string, error: unknown) => void;
};

export const createRazorpayWebhookWorker = (
  dependencies: WorkerDependencies,
) => {
  let running = false;

  const processEvent = async (event: WorkerEvent) => {
    let paymentId = event.paymentId;
    const orderId = event.orderId;

    if (event.event === "payment.authorized") return;

    if (
      event.event !== "payment.captured" &&
      event.event !== "order.paid" &&
      event.event !== "payment.failed"
    ) {
      return;
    }

    if (event.event === "order.paid" && !paymentId && orderId) {
      const result = await dependencies.fetchOrderPayments(orderId);
      const captured = result.items?.find(
        (item: any) => item.status === "captured",
      );
      paymentId = captured?.id || "";
    }

    if (!paymentId) {
      throw new Error("Webhook event does not contain a resolvable payment ID");
    }

    const remotePayment = await dependencies.fetchPayment(paymentId);
    const authoritativeOrderId = String(remotePayment.order_id || "");

    if (!authoritativeOrderId || (orderId && authoritativeOrderId !== orderId)) {
      throw new Error("Razorpay payment order ID does not match webhook event");
    }

    if (remotePayment.status === "captured") {
      await dependencies.reconcileCapturedPayment(
        paymentId,
        authoritativeOrderId,
      );
      return;
    }

    if (
      event.event === "payment.failed" &&
      remotePayment.status === "failed"
    ) {
      await dependencies.markPaymentFailed(authoritativeOrderId);
      return;
    }

    if (remotePayment.status === "authorized") return;

    throw new Error(
      `Razorpay payment is not in a final state: ${String(remotePayment.status)}`,
    );
  };

  const processPendingEvents = async () => {
    if (running) return;
    running = true;

    try {
      const pendingEvents = await dependencies.listPendingEvents();

      for (const item of pendingEvents.slice(0, BATCH_SIZE)) {
        const claim = await dependencies.events.claim(item.eventId);

        if (claim.status !== "claimed") continue;

        try {
          await processEvent({
            event: claim.event.event,
            paymentId: claim.event.paymentId,
            orderId: claim.event.orderId,
          });

          await dependencies.events.complete(item.eventId, claim.claimToken);
        } catch (error) {
          (dependencies.logError || console.error)(
            `Razorpay webhook event processing failed (${item.eventId}):`,
            error,
          );

          await dependencies.events.fail(item.eventId, claim.claimToken, error);
        }
      }
    } catch (error) {
      (dependencies.logError || console.error)(
        "Razorpay webhook worker error:",
        error,
      );
    } finally {
      running = false;
    }
  };

  return { processPendingEvents };
};

const getRazorpay = () => {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;

  if (!keyId || !keySecret) {
    throw new Error("Razorpay worker configuration is incomplete");
  }

  return {
    instance: new Razorpay({ key_id: keyId, key_secret: keySecret }),
    keySecret,
  };
};

const reconcileCapturedPayment = async (
  paymentId: string,
  orderId: string,
  port: number,
) => {
  const { keySecret } = getRazorpay();

  const signature = crypto
    .createHmac("sha256", keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");

  const response = await fetch(
    `http://127.0.0.1:${port}/api/v1/payments/verify`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: signature,
      }),
    },
  );

  const responseText = await response.text();

  if (!response.ok) {
    throw new Error(
      `Internal payment reconciliation failed (${response.status}): ${responseText.slice(0, 500)}`,
    );
  }

  let result: { success?: boolean };

  try {
    result = JSON.parse(responseText) as { success?: boolean };
  } catch {
    throw new Error("Payment reconciliation returned an invalid response");
  }

  if (!result.success) {
    throw new Error("Payment reconciliation was not successful");
  }
};

let workerTimer: ReturnType<typeof setInterval> | null = null;
let activeWorkerRun: Promise<void> | null = null;

export const startRazorpayWebhookWorker = (port: number) => {
  if (workerTimer) {
    console.log("Razorpay webhook recovery worker is already running.");
    return;
  }

  const events = createRazorpayWebhookEventService();

  const worker = createRazorpayWebhookWorker({
    events,

    listPendingEvents: async () => {
      const now = new Date();

      return RazorpayWebhookEvent.find({
        $or: [
          { status: { $in: ["pending", "failed"] } },
          { status: "processing", leaseUntil: { $lte: now } },
          { status: "processing", leaseUntil: null },
        ],
      })
        .sort({ receivedAt: 1 })
        .limit(BATCH_SIZE)
        .select({ eventId: 1 })
        .lean();
    },

    fetchPayment: async (paymentId) => {
      const { instance } = getRazorpay();
      return instance.payments.fetch(paymentId);
    },

    fetchOrderPayments: async (orderId) => {
      const { instance } = getRazorpay();
      return instance.orders.fetchPayments(orderId);
    },

    reconcileCapturedPayment: (paymentId, orderId) =>
      reconcileCapturedPayment(paymentId, orderId, port),

    markPaymentFailed: async (orderId) => {
      await Payment.updateOne(
        {
          razorpayOrderId: orderId,
          status: "created",
          razorpayPaymentId: { $in: ["", null] },
        },
        { $set: { status: "failed" } },
      );
    },
  });

  const runWorkerTick = async () => {
    if (activeWorkerRun) return;

    const task = worker.processPendingEvents();
    activeWorkerRun = task;

    try {
      await task;
    } finally {
      if (activeWorkerRun === task) {
        activeWorkerRun = null;
      }
    }
  };

  workerTimer = setInterval(() => {
    void runWorkerTick();
  }, POLL_INTERVAL_MS);

  workerTimer.unref();
  void runWorkerTick();

  console.log("Razorpay webhook recovery worker started.");
};

export const stopRazorpayWebhookWorker = async () => {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }

  if (activeWorkerRun) {
    console.log("Waiting for active Razorpay webhook processing to finish...");
    await activeWorkerRun;
  }

  console.log("Razorpay webhook recovery worker stopped.");
};
