import crypto from "node:crypto";
import Payment from "../models/Payment.js";
import { queuePaymentFailedEmail } from "./notifications/notification-job.service.js";
import { reconcileNextOrder } from "./paymentReconciliation.service.js";
import { syncRefunds } from "./access/refund.service.js";
import { getRazorpay } from "./razorpayClient.js";
import createRazorpayWebhookEventService, {
  WebhookReviewError,
} from "./razorpayWebhookEvent.service.js";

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
  /** False if no recorded payment has this ID. */
  recordRefund?: (paymentId: string) => Promise<boolean>;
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

    if (["refund.created", "refund.processed", "refund.failed"].includes(event.event)) {
      if (!paymentId) throw new WebhookReviewError("Refund event without a payment ID");
      // The event only starts the check. The refund state is read from Razorpay.
      if (!(await dependencies.recordRefund?.(paymentId))) {
        throw new Error("The refunded payment is not recorded as paid");
      }
      return;
    }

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

    // Refunded before it was recorded here. Whether the student keeps the
    // registration is a decision for an administrator.
    if (remotePayment.status === "refunded") {
      throw new WebhookReviewError("Razorpay reports this payment as refunded");
    }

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

    listPendingEvents: () => events.listDue(BATCH_SIZE),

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

    recordRefund: async (paymentId) => (await syncRefunds(paymentId)) !== null,

    markPaymentFailed: async (orderId) => {
      const failed = await Payment.findOneAndUpdate(
        {
          razorpayOrderId: orderId,
          status: "created",
          razorpayPaymentId: { $in: ["", null] },
        },
        { $set: { status: "failed" } },
      );
      // The status is recorded, so a problem with the email must not repeat the event.
      if (failed) {
        await queuePaymentFailedEmail(failed).catch((error) =>
          console.error("Planning the payment failure email failed:", error)
        );
      }
    },
  });

  const runWorkerTick = async () => {
    if (activeWorkerRun) return;

    const task = (async () => {
      try {
        // One order per run keeps the number of requests to Razorpay low.
        await reconcileNextOrder({
          fetchOrderPayments: (orderId) => getRazorpay().instance.orders.fetchPayments(orderId),
          receive: events.receive,
        });
      } catch (error) {
        console.error("Payment reconciliation error:", error);
      }
      await worker.processPendingEvents();
    })();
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
