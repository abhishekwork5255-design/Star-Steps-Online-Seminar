import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createPaymentVerificationService,
  type VerificationPayment,
} from "./paymentVerification.service.js";

const createStore = (initial: VerificationPayment) => {
  let current: VerificationPayment | null = { ...initial };

  return {
    store: {
      async findOneAndUpdate(
        filter: Record<string, unknown>,
        update: { $set: Record<string, unknown> },
      ): Promise<VerificationPayment | null> {
        if (!current || String(current._id) !== String(filter._id)) return null;

        const statusFilter = filter.status as string | { $in?: string[] };
        const allowed = typeof statusFilter === "string"
          ? [statusFilter]
          : statusFilter.$in || [];

        if (!allowed.includes(current.status)) return null;

        const paymentFilter = filter.razorpayPaymentId as
          | { $in?: string[] }
          | undefined;

        if (
          paymentFilter?.$in &&
          !paymentFilter.$in.includes(current.razorpayPaymentId)
        ) return null;

        current = { ...current, ...update.$set } as VerificationPayment;
        return { ...current };
      },
      async findById(): Promise<VerificationPayment | null> {
        return current ? { ...current } : null;
      },
    },
    getCurrent: () => current,
  };
};

test("promotes failed payment to paid after verified capture", async () => {
  const { store, getCurrent } = createStore({
    _id: "late-capture",
    status: "failed",
    razorpayPaymentId: "",
  });

  const result = await createPaymentVerificationService(store)
    .claim("late-capture", "pay_captured");

  assert.equal(result.status, "paid");
  assert.equal(getCurrent()?.status, "paid");
  assert.equal(getCurrent()?.razorpayPaymentId, "pay_captured");
  assert.equal(getCurrent()?.remindersStopped, true);
});

test("same captured payment remains idempotent", async () => {
  const { store } = createStore({
    _id: "same-payment",
    status: "paid",
    razorpayPaymentId: "pay_same",
  });

  const result = await createPaymentVerificationService(store)
    .claim("same-payment", "pay_same");

  assert.equal(result.status, "paid");
});

test("different payment ID cannot replace an already-paid payment", async () => {
  const { store, getCurrent } = createStore({
    _id: "conflict",
    status: "paid",
    razorpayPaymentId: "pay_original",
  });

  const result = await createPaymentVerificationService(store)
    .claim("conflict", "pay_different");

  assert.equal(result.status, "conflict");
  assert.equal(getCurrent()?.razorpayPaymentId, "pay_original");
});

test("normal created payment can still become paid", async () => {
  const { store } = createStore({
    _id: "normal",
    status: "created",
    razorpayPaymentId: "",
  });

  const result = await createPaymentVerificationService(store)
    .claim("normal", "pay_normal");

  assert.equal(result.status, "paid");
});
