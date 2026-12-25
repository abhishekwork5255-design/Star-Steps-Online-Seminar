import crypto from "crypto";

const LOCK_DURATION_MS = 5 * 60 * 1000;

type Query = Record<string, unknown>;
type Update = { $set: Record<string, unknown> };

export interface PaymentOrderLockStore {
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

export const createPaymentOrderLockService = (
  store: PaymentOrderLockStore,
  generateToken: () => string = () => crypto.randomUUID(),
  getNow: () => Date = () => new Date()
) => {
  const acquire = async (registrationId: unknown): Promise<string | null> => {
    const token = generateToken();
    const now = getNow();

    const result = await store.findOneAndUpdate(
      {
        _id: registrationId,
        $or: [
          { paymentOrderLockUntil: null },
          { paymentOrderLockUntil: { $exists: false } },
          { paymentOrderLockUntil: { $lte: now } },
        ],
      },
      {
        $set: {
          paymentOrderLockToken: token,
          paymentOrderLockUntil: new Date(now.getTime() + LOCK_DURATION_MS),
        },
      },
      { returnDocument: "after" }
    );

    return result ? token : null;
  };

  const release = async (
    registrationId: unknown,
    token: string
  ): Promise<boolean> => {
    const result = await store.updateOne(
      {
        _id: registrationId,
        paymentOrderLockToken: token,
      },
      {
        $set: {
          paymentOrderLockToken: "",
          paymentOrderLockUntil: null,
        },
      }
    );

    return result.matchedCount > 0;
  };


  const renew = async (
    registrationId: unknown,
    token: string
  ): Promise<boolean> => {
    const now = getNow();
    const result = await store.updateOne(
      {
        _id: registrationId,
        paymentOrderLockToken: token,
        paymentOrderLockUntil: { $gt: now },
      },
      {
        $set: {
          paymentOrderLockUntil: new Date(now.getTime() + LOCK_DURATION_MS),
        },
      }
    );
    return result.matchedCount > 0;
  };

  return { acquire, release, renew };
};
