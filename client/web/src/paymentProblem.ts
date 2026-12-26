import { isNonEmptyString, isRecord } from "./paymentConfirmation";

const KEY = "starsteps_payment_problem";

export interface PaymentProblem {
  /** unconfirmed: Razorpay took the payment, but the API could not record it yet. */
  kind: "failed" | "unconfirmed";
  /** Lets the student continue with the same registration. */
  registrationId?: string;
  seminarName?: string;
  reason?: string;
  paymentId?: string;
}

/** Kept in this browser tab only. */
export function readPaymentProblem(): PaymentProblem | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(KEY) || "null");
    if (!isRecord(value) || (value.kind !== "failed" && value.kind !== "unconfirmed")) return null;
    const text = (name: string) => (isNonEmptyString(value[name]) ? value[name] : undefined);
    return {
      kind: value.kind,
      registrationId: text("registrationId"),
      seminarName: text("seminarName"),
      reason: text("reason"),
      paymentId: text("paymentId"),
    };
  } catch {
    return null;
  }
}

export function showPaymentProblem(problem: PaymentProblem) {
  sessionStorage.setItem(KEY, JSON.stringify(problem));
  window.location.href = "/payment-failed";
}

export function clearPaymentProblem() {
  sessionStorage.removeItem(KEY);
}
