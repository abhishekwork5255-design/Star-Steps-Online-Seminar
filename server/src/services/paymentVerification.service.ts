export type PaymentVerificationStatus = "created" | "paid" | "failed";

export interface VerificationPayment {
  _id: unknown;
  status: PaymentVerificationStatus;
  razorpayPaymentId: string;
  [key: string]: unknown;
}

export interface PaymentVerificationStore {
  findOneAndUpdate(
    filter: Record<string, unknown>,
    update: { $set: Record<string, unknown> },
    options: { returnDocument: "after" }
  ): Promise<VerificationPayment | null>;

  findById(id: unknown): Promise<VerificationPayment | null>;
}

export type PaymentVerificationResult =
  | { status: "paid"; payment: VerificationPayment; newlyPaid: boolean }
  | { status: "conflict" };

/**
 * Saved together with the paid status, so a receipt is still noticed if the
 * server stops before sending it. Normal delivery finishes long before this.
 */
const RECEIPT_CHECK_DELAY_MS = 10 * 60 * 1000;

export const createPaymentVerificationService = (
  store: PaymentVerificationStore
) => {
  const claim = async (
    paymentId: unknown,
    razorpayPaymentId: string
  ): Promise<PaymentVerificationResult> => {
    const claimed = await store.findOneAndUpdate(
      {
        _id: paymentId,
        status: { $in: ["created", "failed"] },
        razorpayPaymentId: { $in: ["", null] },
      },
      {
        $set: {
          razorpayPaymentId,
          status: "paid",
          receiptNextAttemptAt: new Date(Date.now() + RECEIPT_CHECK_DELAY_MS),
          remindersStopped: true,
          reminderNextAt: null,
          reminderLeaseUntil: null,
          reminderTokenHash: "",
        },
      },
      { returnDocument: "after" }
    );

    const latest = claimed
      ? await store.findById(claimed._id)
      : await store.findById(paymentId);

    if (
      !latest ||
      latest.status !== "paid" ||
      latest.razorpayPaymentId !== razorpayPaymentId
    ) {
      return { status: "conflict" };
    }

    return { status: "paid", payment: latest, newlyPaid: Boolean(claimed) };
  };

  return { claim };
};
