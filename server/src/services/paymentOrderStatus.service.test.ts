import test from "node:test";
import assert from "node:assert/strict";
import { evaluateReusablePaymentOrder } from "./paymentOrderStatus.service.js";
import type { ActivePaymentOrder } from "./paymentOrderIdempotency.service.js";
import type {
  RazorpayOrderSnapshot,
  RazorpayPaymentSnapshot,
} from "./paymentOrderStatus.service.js";

const local: ActivePaymentOrder = {
  _id: "payment-1",
  registrationId: "registration-1",
  razorpayOrderId: "order_123",
  amount: 99,
  currency: "INR",
  status: "created",
  orderSuperseded: false,
};

const remote: RazorpayOrderSnapshot = {
  id: "order_123",
  amount: 9900,
  currency: "INR",
  status: "created",
};

test("reuses a created Razorpay order without payment attempts", () => {
  assert.equal(evaluateReusablePaymentOrder(local, remote, []), "reuse");
});

test("blocks an order with an authorized payment", () => {
  const payments: RazorpayPaymentSnapshot[] = [
    { order_id: remote.id, status: "authorized" },
  ];
  assert.equal(evaluateReusablePaymentOrder(local, remote, payments), "blocked");
});

test("blocks an order with a captured payment", () => {
  const payments: RazorpayPaymentSnapshot[] = [
    { order_id: remote.id, status: "captured" },
  ];
  assert.equal(evaluateReusablePaymentOrder(local, remote, payments), "blocked");
});

test("blocks an order already marked paid by Razorpay", () => {
  assert.equal(
    evaluateReusablePaymentOrder(local, { ...remote, status: "paid" }, []),
    "blocked"
  );
});

test("replaces an attempted order with only failed payments", () => {
  const payments: RazorpayPaymentSnapshot[] = [
    { order_id: remote.id, status: "failed" },
  ];
  assert.equal(
    evaluateReusablePaymentOrder(
      local,
      { ...remote, status: "attempted" },
      payments
    ),
    "replace"
  );
});

test("rejects mismatched order amount or currency", () => {
  assert.equal(
    evaluateReusablePaymentOrder(local, { ...remote, amount: 5000 }, []),
    "mismatch"
  );
  assert.equal(
    evaluateReusablePaymentOrder(local, { ...remote, currency: "USD" }, []),
    "mismatch"
  );
});

test("rejects payment records belonging to another order", () => {
  assert.equal(
    evaluateReusablePaymentOrder(local, remote, [
      { order_id: "order_other", status: "failed" },
    ]),
    "mismatch"
  );
});
