import Payment from "../models/Payment.js";

const HOUR_MS = 60 * 60 * 1000;
/** Waiting times after each check. The first check follows ten minutes after the order. */
const NEXT_CHECK_MS = [HOUR_MS, 6 * HOUR_MS, 24 * HOUR_MS, 72 * HOUR_MS];

interface ReconciliationDependencies {
  fetchOrderPayments: (orderId: string) => Promise<{ items?: Array<{ id: string; status: string }> }>;
  receive: (input: { eventId: string; event: string; paymentId: string; orderId: string }) => Promise<unknown>;
}

/**
 * Finds payments whose webhook never arrived, for example because the server
 * was down for longer than Razorpay repeats it. Razorpay is only read. A
 * finished payment is queued like a webhook, so the worker checks and records
 * it in the usual way. Returns false when no order is due.
 */
export const reconcileNextOrder = async ({
  fetchOrderPayments, receive,
}: ReconciliationDependencies): Promise<boolean> => {
  const now = new Date();
  const due = {
    status: { $in: ["created", "failed"] as ("created" | "failed")[] },
    reconcileNextAt: { $ne: null, $lte: now },
  };
  const order = await Payment.findOne(due)
    .sort({ reconcileNextAt: 1 }).select("razorpayOrderId reconcileNextAt reconcileAttempts").lean();
  if (!order) return false;

  const wait = NEXT_CHECK_MS[order.reconcileAttempts ?? 0];
  const claimed = await Payment.updateOne(
    { _id: order._id, ...due, reconcileNextAt: order.reconcileNextAt },
    {
      $set: { reconcileNextAt: wait ? new Date(now.getTime() + wait) : null },
      $inc: { reconcileAttempts: 1 },
    },
    { timestamps: false }
  );
  if (claimed.modifiedCount === 0) return true;

  const { items = [] } = await fetchOrderPayments(order.razorpayOrderId);
  const finished = items.find((item) => item.status === "captured") ??
    items.find((item) => item.status === "refunded");
  if (finished) {
    await receive({
      eventId: `reconcile:${finished.id}`,
      event: "payment.captured",
      paymentId: finished.id,
      orderId: order.razorpayOrderId,
    });
  }
  return true;
};

/** Checks an order within seconds instead of at its planned time. */
export const reconcileSoon = (paymentId: unknown) =>
  Payment.updateOne({ _id: paymentId }, { $set: { reconcileNextAt: new Date() } }, { timestamps: false });
