import type { ActivePaymentOrder } from "./paymentOrderIdempotency.service.js";

export interface RazorpayOrderSnapshot {
  id: string;
  amount: number | string;
  currency: string;
  status: "created" | "attempted" | "paid";
}

export interface RazorpayPaymentSnapshot {
  order_id: string;
  status: "created" | "authorized" | "captured" | "refunded" | "failed";
}

export const evaluateReusablePaymentOrder = (
  local: ActivePaymentOrder,
  remote: RazorpayOrderSnapshot,
  payments: RazorpayPaymentSnapshot[]
): "reuse" | "replace" | "blocked" | "mismatch" => {
  if (
    remote.id !== local.razorpayOrderId ||
    Number(remote.amount) !== Math.round(local.amount * 100) ||
    remote.currency !== (local.currency || "INR") ||
    payments.some((payment) => payment.order_id !== remote.id)
  ) {
    return "mismatch";
  }

  if (
    remote.status === "paid" ||
    payments.some(
      (payment) =>
        payment.status === "authorized" || payment.status === "captured"
    )
  ) {
    return "blocked";
  }

  if (remote.status === "created") {
    return "reuse";
  }

  // An attempted order without an authorized/captured payment
  // is retired and replaced with a fresh order.
  return "replace";
};
