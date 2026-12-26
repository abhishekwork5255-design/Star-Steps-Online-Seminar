export interface PaymentTokenRestorationStore {
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>
  ): Promise<unknown>;
}

export interface RestorePaymentTokenInput {
  paymentId: string;
  tokenHash: string;
  now?: Date;
}

export const createPaymentTokenRestorationService = (
  store: PaymentTokenRestorationStore
) => {
  const restore = async ({
    paymentId,
    tokenHash,
    now = new Date(),
  }: RestorePaymentTokenInput) => {
    if (!paymentId || !/^[a-f0-9]{64}$/i.test(tokenHash)) {
      throw new Error("Invalid payment token restoration input");
    }

    return store.updateOne(
      {
        _id: paymentId,
        reminderTokenHash: "",
        status: { $in: ["created", "failed"] },
        remindersStopped: { $ne: true },
      },
      {
        $set: {
          reminderTokenHash: tokenHash,
          reminderNextAt: new Date(now.getTime() + 5 * 60 * 1000),
          reminderLeaseUntil: null,
        },
      }
    );
  };

  return { restore };
};
