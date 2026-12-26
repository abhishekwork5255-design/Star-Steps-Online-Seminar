export interface ActivePaymentOrder {
  _id: unknown;
  registrationId: unknown;
  razorpayOrderId: string;
  amount: number;
  currency: string;
  status: "created" | "paid" | "failed";
  orderSuperseded?: boolean;
}

export interface PaymentOrderIdempotencyStore {
  findActivePending(registrationId: unknown): Promise<ActivePaymentOrder | null>;
  supersedePending(registrationId: unknown, exceptPaymentId?: unknown): Promise<void>;
}

export const createPaymentOrderIdempotencyService = (
  store: PaymentOrderIdempotencyStore
) => {
  const findReusableOrder = async (registrationId: unknown) => {
    const payment = await store.findActivePending(registrationId);

    if (
      !payment ||
      payment.status !== "created" ||
      payment.orderSuperseded !== false
    ) {
      return null;
    }

    return payment;
  };

  /** Retires pending orders, except the given payment if one is named. */
  const supersedePreviousOrders = async (
    registrationId: unknown,
    exceptPaymentId?: unknown
  ) => {
    await store.supersedePending(registrationId, exceptPaymentId);
  };

  return { findReusableOrder, supersedePreviousOrders };
};
