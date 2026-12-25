import crypto from "node:crypto";
import RazorpayWebhookEvent from "../models/RazorpayWebhookEvent.js";

const LEASE_DURATION_MS = 60_000;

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
    await RazorpayWebhookEvent.updateOne(
      { eventId, status: "processing", claimToken },
      {
        $set: {
          status: "failed",
          leaseUntil: null,
          claimToken: "",
          lastError: (
            error instanceof Error ? error.message : "Webhook processing failed"
          ).slice(0, 2000),
        },
      },
    );
  };

  return { receive, claim, complete, fail };
};

export default createRazorpayWebhookEventService;
