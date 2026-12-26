import crypto from "node:crypto";
import RazorpayWebhookEvent from "../models/RazorpayWebhookEvent.js";

const LEASE_DURATION_MS = 60_000;
const FIRST_RETRY_MS = 5_000;
const LONGEST_RETRY_MS = 60 * 60 * 1000;
/** With the delays below, automatic attempts continue for about 10 hours. */
export const MAX_WEBHOOK_ATTEMPTS = 20;

/** An event that no automatic retry can complete. */
export class WebhookReviewError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookReviewError";
  }
}

export const webhookRetryDelayMs = (attempts: number) =>
  Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.max(0, attempts - 1));

export type WebhookClaimResult =
  | {
      status: "claimed";
      event: InstanceType<typeof RazorpayWebhookEvent>;
      claimToken: string;
    }
  | { status: "processed" }
  | { status: "busy" };

export const createRazorpayWebhookEventService = (
  leaseDurationMs = LEASE_DURATION_MS,
) => {
  const receive = async (input: {
    eventId: string;
    event: string;
    paymentId?: string;
    orderId?: string;
    refundId?: string;
  }) => {
    try {
      await RazorpayWebhookEvent.updateOne(
        { eventId: input.eventId },
        {
          $setOnInsert: {
            eventId: input.eventId,
            event: input.event,
            paymentId: input.paymentId || "",
            orderId: input.orderId || "",
            refundId: input.refundId || "",
            status: "pending",
            attempts: 0,
            receivedAt: new Date(),
          },
        },
        { upsert: true },
      );
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== 11000
      ) {
        throw error;
      }
    }

    return RazorpayWebhookEvent.findOne({ eventId: input.eventId });
  };

  /** New events come first, so events that keep failing cannot hold them up. */
  const listDue = async (limit: number): Promise<Array<{ eventId: string }>> => {
    const now = new Date();

    return RazorpayWebhookEvent.find({
      $or: [
        {
          status: { $in: ["pending", "failed"] },
          // Null also matches events stored before this field existed.
          $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now } }],
        },
        { status: "processing", leaseUntil: { $lte: now } },
        { status: "processing", leaseUntil: null },
      ],
    })
      .sort({ nextAttemptAt: 1, receivedAt: 1 })
      .limit(limit)
      .select({ eventId: 1 })
      .lean();
  };

  const claim = async (eventId: string): Promise<WebhookClaimResult> => {
    const now = new Date();
    const claimToken = crypto.randomUUID();

    const event = await RazorpayWebhookEvent.findOneAndUpdate(
      {
        eventId,
        status: { $ne: "processed" },
        $or: [
          { status: { $in: ["pending", "failed"] } },
          { status: "processing", leaseUntil: { $lte: now } },
          { status: "processing", leaseUntil: null },
        ],
      },
      {
        $set: {
          status: "processing",
          leaseUntil: new Date(now.getTime() + leaseDurationMs),
          claimToken,
          lastError: "",
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: "after" },
    );

    if (event) {
      return { status: "claimed", event, claimToken };
    }

    const existing = await RazorpayWebhookEvent.findOne({ eventId });

    if (!existing) {
      throw new Error("Webhook event was not recorded");
    }

    return existing.status === "processed"
      ? { status: "processed" }
      : { status: "busy" };
  };

  const complete = async (eventId: string, claimToken: string) => {
    const result = await RazorpayWebhookEvent.updateOne(
      { eventId, status: "processing", claimToken },
      {
        $set: {
          status: "processed",
          processedAt: new Date(),
          leaseUntil: null,
          claimToken: "",
          lastError: "",
        },
      },
    );

    if (result.modifiedCount !== 1) {
      throw new Error("Webhook claim expired or is no longer owned by this worker");
    }
  };

  const fail = async (
    eventId: string,
    claimToken: string,
    error: unknown,
  ) => {
    const current = await RazorpayWebhookEvent.findOne({
      eventId,
      status: "processing",
      claimToken,
    }).select("attempts");
    if (!current) return;

    const needsReview =
      error instanceof WebhookReviewError ||
      current.attempts >= MAX_WEBHOOK_ATTEMPTS;

    await RazorpayWebhookEvent.updateOne(
      { eventId, status: "processing", claimToken },
      {
        $set: {
          status: needsReview ? "needs_review" : "failed",
          nextAttemptAt: needsReview
            ? null
            : new Date(Date.now() + webhookRetryDelayMs(current.attempts)),
          leaseUntil: null,
          claimToken: "",
          lastError: (
            error instanceof Error ? error.message : "Webhook processing failed"
          ).slice(0, 2000),
        },
      },
    );
  };

  /** An administrator's request for a fresh set of automatic attempts. */
  const retry = async (id: string): Promise<boolean> => {
    const result = await RazorpayWebhookEvent.updateOne(
      { _id: id, status: "needs_review" },
      {
        $set: {
          status: "pending",
          attempts: 0,
          nextAttemptAt: null,
          lastManualRetryAt: new Date(),
        },
        $inc: { manualRetryCount: 1 },
      },
    );
    return result.modifiedCount > 0;
  };

  return { receive, listDue, claim, complete, fail, retry };
};

export default createRazorpayWebhookEventService;
