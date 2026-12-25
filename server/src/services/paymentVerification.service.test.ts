import test from "node:test";
import assert from "node:assert/strict";
import {
  createPaymentVerificationService,
  type VerificationPayment,
} from "./paymentVerification.service.js";

const createStore = () => {
  const payment: VerificationPayment = {
    _id: "payment-1",
    status: "created",
    razorpayPaymentId: "",
  };

  return {
    payment,

    async findOneAndUpdate(
      filter: Record<string, unknown>,
      update: { $set: Record<string, unknown> }
    ) {
      const allowedIds = (filter.razorpayPaymentId as { $in: unknown[] }).$in;

      const statusFilter = filter.status as
        | string
        | { $in?: string[] };

      const allowedStatuses =
        typeof statusFilter === "string"
          ? [statusFilter]
          : statusFilter.$in || [];

      if (
        payment._id !== filter._id ||
        !allowedStatuses.includes(payment.status) ||
        !allowedIds.includes(payment.razorpayPaymentId)
      ) {
        return null;
      }

      Object.assign(payment, update.$set);
      return { ...payment };
    },

    async findById() {
      return { ...payment };
    },
  };
};

test("same payment ID is safely idempotent", async () => {
  const store = createStore();
  const service = createPaymentVerificationService(store);

  const results = await Promise.all([
    service.claim("payment-1", "pay_same"),
    service.claim("payment-1", "pay_same"),
  ]);

  assert.deepEqual(results.map((result) => result.status), ["paid", "paid"]);
  assert.equal(store.payment.status, "paid");
  assert.equal(store.payment.razorpayPaymentId, "pay_same");
});

test("different payment IDs cannot both claim the same order", async () => {
  const store = createStore();
  const service = createPaymentVerificationService(store);

  const results = await Promise.all([
    service.claim("payment-1", "pay_A"),
    service.claim("payment-1", "pay_B"),
  ]);

  assert.equal(results.filter((result) => result.status === "paid").length, 1);
  assert.equal(results.filter((result) => result.status === "conflict").length, 1);
});

test("failed payment can be recovered after verified capture", async () => {
  const store = createStore();
  store.payment.status = "failed";

  const service = createPaymentVerificationService(store);
  const result = await service.claim("payment-1", "pay_captured");

  assert.equal(result.status, "paid");
  assert.equal(store.payment.status, "paid");
  assert.equal(store.payment.razorpayPaymentId, "pay_captured");
});

test("successful claim clears payment reminder state", async () => {
  const store = createStore();
  const service = createPaymentVerificationService(store);

  const result = await service.claim("payment-1", "pay_reminder");

  assert.equal(result.status, "paid");
  assert.equal(store.payment.remindersStopped, true);
  assert.equal(store.payment.reminderNextAt, null);
  assert.equal(store.payment.reminderLeaseUntil, null);
  assert.equal(store.payment.reminderTokenHash, "");
});
