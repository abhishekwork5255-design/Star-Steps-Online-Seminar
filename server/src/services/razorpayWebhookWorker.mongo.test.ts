import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import dotenv from "dotenv";

import Payment from "../models/Payment.js";
import RazorpayWebhookEvent from "../models/RazorpayWebhookEvent.js";
import createRazorpayWebhookEventService from "./razorpayWebhookEvent.service.js";
import { createRazorpayWebhookWorker } from "./razorpayWebhookWorker.service.js";
import { createPaymentVerificationService } from "./paymentVerification.service.js";

dotenv.config();

const uri = process.env.MONGODB_TEST_URI || "";

if (!uri) throw new Error("MONGODB_TEST_URI is required");

const databaseName = new URL(uri).pathname.replace("/", "").split("?")[0];

if (!/[_-]test$/i.test(databaseName)) {
  throw new Error("Refusing worker tests: database must end in _test or -test");
}

const events = createRazorpayWebhookEventService();
const eventIds: string[] = [];
const paymentIds: mongoose.Types.ObjectId[] = [];
const orderIds: string[] = [];

const newEventId = () => {
  const id = `worker_e2e_${new mongoose.Types.ObjectId().toHexString()}`;
  eventIds.push(id);
  return id;
};

const newOrderId = () => {
  const id = `order_worker_${new mongoose.Types.ObjectId().toHexString()}`;
  orderIds.push(id);
  return id;
};

const createPayment = async (status: "created" | "failed" = "created") => {
  const payment = await Payment.create({
    registrationId: new mongoose.Types.ObjectId(),
    razorpayOrderId: newOrderId(),
    amount: 500,
    currency: "INR",
    status,
    razorpayPaymentId: "",
  });

  paymentIds.push(payment._id);
  return payment;
};

const createWorker = (
  overrides: Record<string, any> = {},
  scopedEventIds: string[] = [],
) => {
  const calls = {
    fetchPayment: [] as string[],
    fetchOrderPayments: [] as string[],
    reconcile: [] as Array<{ paymentId: string; orderId: string }>,
    failed: [] as string[],
  };

  const worker = createRazorpayWebhookWorker({
    events,

    listPendingEvents: async () => {
      const now = new Date();

      return RazorpayWebhookEvent.find({
        eventId: { $in: scopedEventIds },
        $or: [
          { status: { $in: ["pending", "failed"] } },
          { status: "processing", leaseUntil: { $lte: now } },
          { status: "processing", leaseUntil: null },
        ],
      })
        .select({ eventId: 1 })
        .lean();
    },

    fetchPayment: async (id: string) => {
      calls.fetchPayment.push(id);
      if (overrides.fetchPayment) return overrides.fetchPayment(id);
      return {
        id,
        order_id: overrides.orderId,
        status: overrides.remoteStatus || "captured",
      };
    },

    fetchOrderPayments: async (id: string) => {
      calls.fetchOrderPayments.push(id);
      if (overrides.fetchOrderPayments) return overrides.fetchOrderPayments(id);
      return {
        items: [{ id: "pay_order_paid_test", status: "captured" }],
      };
    },

    reconcileCapturedPayment: async (paymentId: string, orderId: string) => {
      calls.reconcile.push({ paymentId, orderId });
      if (overrides.reconcileCapturedPayment) {
        return overrides.reconcileCapturedPayment(paymentId, orderId);
      }
    },

    markPaymentFailed: async (orderId: string) => {
      calls.failed.push(orderId);
      if (overrides.markPaymentFailed) {
        return overrides.markPaymentFailed(orderId);
      }

      await Payment.updateOne(
        {
          razorpayOrderId: orderId,
          status: "created",
          razorpayPaymentId: { $in: ["", null] },
        },
        { $set: { status: "failed" } },
      );
    },

    logError: () => undefined,
  });

  return { worker, calls };
};

before(async () => {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  await mongoose.connection.db!.admin().command({ ping: 1 });
  await Payment.init();
  await RazorpayWebhookEvent.init();

  console.log(`Worker E2E tests using isolated database: ${databaseName}`);
});

after(async () => {
  if (eventIds.length) {
    await RazorpayWebhookEvent.deleteMany({ eventId: { $in: eventIds } });
  }

  if (paymentIds.length) {
    await Payment.deleteMany({ _id: { $in: paymentIds } });
  }

  await mongoose.disconnect();
});

test("captured webhook reconciles payment and completes event", async () => {
  const payment = await createPayment();
  const eventId = newEventId();

  await events.receive({
    eventId,
    event: "payment.captured",
    paymentId: "pay_worker_capture",
    orderId: payment.razorpayOrderId,
  });

  const verification = createPaymentVerificationService({
    findOneAndUpdate: async (filter: any, update: any) =>
      await Payment.findOneAndUpdate(filter, update, {
        returnDocument: "after",
      }) as any,
    findById: async (id: any) => await Payment.findById(id) as any,
  });

  const { worker, calls } = createWorker({
    orderId: payment.razorpayOrderId,
    reconcileCapturedPayment: async (paymentId: string) => {
      const result = await verification.claim(payment._id, paymentId);
      assert.equal(result.status, "paid");
    },
  }, [eventId]);

  await worker.processPendingEvents();

  const updatedPayment = await Payment.findById(payment._id);
  const updatedEvent = await RazorpayWebhookEvent.findOne({ eventId });

  assert.equal(updatedPayment?.status, "paid");
  assert.equal(updatedPayment?.razorpayPaymentId, "pay_worker_capture");
  assert.equal(updatedEvent?.status, "processed");
  assert.equal(updatedEvent?.attempts, 1);
  assert.equal(calls.reconcile.length, 1);
});

test("failed payment event marks only an unpaid created order as failed", async () => {
  const payment = await createPayment();
  const eventId = newEventId();

  await events.receive({
    eventId,
    event: "payment.failed",
    paymentId: "pay_worker_failed",
    orderId: payment.razorpayOrderId,
  });

  const { worker } = createWorker({
    orderId: payment.razorpayOrderId,
    remoteStatus: "failed",
  }, [eventId]);

  await worker.processPendingEvents();

  const updatedPayment = await Payment.findById(payment._id);
  const updatedEvent = await RazorpayWebhookEvent.findOne({ eventId });

  assert.equal(updatedPayment?.status, "failed");
  assert.equal(updatedEvent?.status, "processed");
});

test("failed payment event never downgrades an already paid order", async () => {
  const payment = await createPayment("created");

  payment.status = "paid";
  payment.razorpayPaymentId = "pay_already_paid";
  await payment.save();

  const eventId = newEventId();

  await events.receive({
    eventId,
    event: "payment.failed",
    paymentId: "pay_old_failed_attempt",
    orderId: payment.razorpayOrderId,
  });

  const { worker } = createWorker({
    orderId: payment.razorpayOrderId,
    remoteStatus: "failed",
  }, [eventId]);

  await worker.processPendingEvents();

  const updatedPayment = await Payment.findById(payment._id);

  assert.equal(updatedPayment?.status, "paid");
  assert.equal(updatedPayment?.razorpayPaymentId, "pay_already_paid");
});

test("transient Razorpay failure is recorded and retried successfully", async () => {
  const payment = await createPayment();
  const eventId = newEventId();
  let fetchAttempts = 0;

  await events.receive({
    eventId,
    event: "payment.captured",
    paymentId: "pay_worker_retry",
    orderId: payment.razorpayOrderId,
  });

  const { worker } = createWorker({
    orderId: payment.razorpayOrderId,
    fetchPayment: async () => {
      fetchAttempts += 1;

      if (fetchAttempts === 1) {
        throw new Error("Simulated temporary Razorpay API failure");
      }

      return {
        id: "pay_worker_retry",
        order_id: payment.razorpayOrderId,
        status: "captured",
      };
    },
  }, [eventId]);

  await worker.processPendingEvents();

  let stored = await RazorpayWebhookEvent.findOne({ eventId });
  assert.equal(stored?.status, "failed");
  assert.equal(stored?.attempts, 1);

  await worker.processPendingEvents();

  stored = await RazorpayWebhookEvent.findOne({ eventId });
  assert.equal(stored?.status, "processed");
  assert.equal(stored?.attempts, 2);
  assert.equal(fetchAttempts, 2);
});

test("authorized event is acknowledged without marking payment paid", async () => {
  const payment = await createPayment();
  const eventId = newEventId();

  await events.receive({
    eventId,
    event: "payment.authorized",
    paymentId: "pay_worker_authorized",
    orderId: payment.razorpayOrderId,
  });

  const { worker, calls } = createWorker({
    orderId: payment.razorpayOrderId,
  }, [eventId]);

  await worker.processPendingEvents();

  const updatedPayment = await Payment.findById(payment._id);
  const updatedEvent = await RazorpayWebhookEvent.findOne({ eventId });

  assert.equal(updatedPayment?.status, "created");
  assert.equal(updatedEvent?.status, "processed");
  assert.equal(calls.fetchPayment.length, 0);
  assert.equal(calls.reconcile.length, 0);
});

test("order.paid resolves a captured payment when event has no payment ID", async () => {
  const eventId = newEventId();
  const orderId = newOrderId();

  await events.receive({
    eventId,
    event: "order.paid",
    orderId,
  });

  const { worker, calls } = createWorker({
    orderId,
    fetchOrderPayments: async () => ({
      items: [{ id: "pay_resolved_order", status: "captured" }],
    }),
  }, [eventId]);

  await worker.processPendingEvents();

  const stored = await RazorpayWebhookEvent.findOne({ eventId });

  assert.equal(stored?.status, "processed");
  assert.deepEqual(calls.fetchOrderPayments, [orderId]);
  assert.deepEqual(calls.fetchPayment, ["pay_resolved_order"]);
  assert.equal(calls.reconcile.length, 1);
});

test("payment from a different order is rejected and remains retryable", async () => {
  const payment = await createPayment();
  const eventId = newEventId();

  await events.receive({
    eventId,
    event: "payment.captured",
    paymentId: "pay_wrong_order",
    orderId: payment.razorpayOrderId,
  });

  const { worker } = createWorker({
    orderId: "order_different_from_webhook",
  }, [eventId]);

  await worker.processPendingEvents();

  const stored = await RazorpayWebhookEvent.findOne({ eventId });
  const unchangedPayment = await Payment.findById(payment._id);

  assert.equal(stored?.status, "failed");
  assert.equal(unchangedPayment?.status, "created");
});
