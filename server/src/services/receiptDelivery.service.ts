import crypto from "crypto";

const RECEIPT_LEASE_MS = 5 * 60 * 1000;

export type ReceiptChannel = "email" | "whatsapp";

type Query = Record<string, unknown>;
type Update = { $set: Record<string, unknown> };

export interface ReceiptPaymentStore {
  findOneAndUpdate(
    filter: Query,
    update: Update,
    options: { returnDocument: "after" }
  ): Promise<unknown | null>;

  updateOne(
    filter: Query,
    update: Update
  ): Promise<{ matchedCount: number }>;
}

export const createReceiptDeliveryService = (
  store: ReceiptPaymentStore,
  generateToken: () => string = () => crypto.randomUUID(),
  getNow: () => Date = () => new Date()
) => {
  const fields = (channel: ReceiptChannel) => ({
    sent: channel === "email" ? "receiptEmailSent" : "receiptWhatsAppSent",
    lease: channel === "email" ? "receiptEmailLeaseUntil" : "receiptWhatsAppLeaseUntil",
    token: channel === "email" ? "receiptEmailClaimToken" : "receiptWhatsAppClaimToken",
  });

  const claim = async (
    paymentId: unknown,
    channel: ReceiptChannel
  ): Promise<string | null> => {
    const now = getNow();
    const token = generateToken();
    const field = fields(channel);

    const claimed = await store.findOneAndUpdate(
      {
        _id: paymentId,
        status: "paid",
        [field.sent]: { $ne: true },
        $or: [
          { [field.lease]: null },
          { [field.lease]: { $exists: false } },
          { [field.lease]: { $lte: now } },
        ],
      },
      {
        $set: {
          [field.lease]: new Date(now.getTime() + RECEIPT_LEASE_MS),
          [field.token]: token,
        },
      },
      { returnDocument: "after" }
    );

    return claimed ? token : null;
  };

  const complete = async (
    paymentId: unknown,
    channel: ReceiptChannel,
    token: string
  ): Promise<void> => {
    const field = fields(channel);

    const result = await store.updateOne(
      { _id: paymentId, [field.token]: token },
      {
        $set: {
          [field.sent]: true,
          [field.lease]: null,
          [field.token]: "",
        },
      }
    );

    if (result.matchedCount === 0) return;

    await store.updateOne(
      {
        _id: paymentId,
        receiptEmailSent: true,
        receiptWhatsAppSent: true,
      },
      { $set: { receiptSent: true } }
    );
  };

  const release = async (
    paymentId: unknown,
    channel: ReceiptChannel,
    token: string
  ): Promise<void> => {
    const field = fields(channel);

    await store.updateOne(
      { _id: paymentId, [field.token]: token },
      {
        $set: {
          [field.lease]: null,
          [field.token]: "",
        },
      }
    );
  };

  return { claim, complete, release };
};
