import test from "node:test";
import assert from "node:assert/strict";
import {
  createPaymentOrderIdempotencyService,
  type ActivePaymentOrder,
} from "./paymentOrderIdempotency.service.js";

const createStore = (initial: ActivePaymentOrder | null = null) => {
  let active = initial;
  let supersedeCalls = 0;

  return {
    get active() {
      return active;
    },
    get supersedeCalls() {
      return supersedeCalls;
    },
    async findActivePending(registrationId: unknown) {
      if (!active || active.registrationId !== registrationId) return null;
      if (active.status !== "created" || active.orderSuperseded !== false) return null;
      return { ...active };
    },
    async supersedePending(registrationId: unknown) {
      supersedeCalls++;
      if (active && active.registrationId === registrationId && active.status === "created") {
        active = { ...active, orderSuperseded: true };
      }
    },
  };
};

const pendingPayment = (): ActivePaymentOrder => ({
  _id: "payment-1",
  registrationId: "registration-1",
  razorpayOrderId: "order_existing",
  amount: 99,
  currency: "INR",
  status: "created",
  orderSuperseded: false,
});

test("reuses an active pending order for the same registration", async () => {
  const store = createStore(pendingPayment());
  const service = createPaymentOrderIdempotencyService(store);

  const result = await service.findReusableOrder("registration-1");

  assert.equal(result?.razorpayOrderId, "order_existing");
  assert.equal(result?.amount, 99);
});

test("does not reuse an order belonging to another registration", async () => {
  const store = createStore(pendingPayment());
  const service = createPaymentOrderIdempotencyService(store);

  assert.equal(await service.findReusableOrder("registration-other"), null);
});

test("does not reuse superseded orders", async () => {
  const payment = { ...pendingPayment(), orderSuperseded: true };
  const store = createStore(payment);
  const service = createPaymentOrderIdempotencyService(store);

  assert.equal(await service.findReusableOrder("registration-1"), null);
});

test("does not reuse paid orders", async () => {
  const payment = { ...pendingPayment(), status: "paid" as const };
  const store = createStore(payment);
  const service = createPaymentOrderIdempotencyService(store);

  assert.equal(await service.findReusableOrder("registration-1"), null);
});

test("supersedes the previous pending order", async () => {
  const store = createStore(pendingPayment());
  const service = createPaymentOrderIdempotencyService(store);

  await service.supersedePreviousOrders("registration-1");

  assert.equal(store.supersedeCalls, 1);
  assert.equal(store.active?.orderSuperseded, true);
  assert.equal(await service.findReusableOrder("registration-1"), null);
});
