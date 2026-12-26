import mongoose, { Schema, Document } from "mongoose";

export interface IRazorpayWebhookEvent extends Document {
  eventId: string;
  event: string;
  paymentId: string;
  orderId: string;
  refundId?: string;
  status: "pending" | "processing" | "processed" | "failed" | "needs_review";
  attempts: number;
  receivedAt: Date;
  processedAt?: Date | null;
  leaseUntil?: Date | null;
  claimToken?: string;
  lastError?: string;
  nextAttemptAt?: Date | null;
  manualRetryCount?: number;
  lastManualRetryAt?: Date | null;
}

const RazorpayWebhookEventSchema = new Schema<IRazorpayWebhookEvent>(
  {
    eventId: {
      type: String,
      required: true,
      unique: true,
    },
    event: {
      type: String,
      required: true,
      index: true,
    },
    paymentId: {
      type: String,
      default: "",
      index: true,
    },
    orderId: {
      type: String,
      default: "",
      index: true,
    },
    refundId: {
      type: String,
      default: "",
    },
    status: {
      type: String,
      enum: ["pending", "processing", "processed", "failed", "needs_review"],
      default: "pending",
      index: true,
    },
    attempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    receivedAt: {
      type: Date,
      default: Date.now,
    },
    processedAt: {
      type: Date,
      default: null,
    },
    leaseUntil: {
      type: Date,
      default: null,
      index: true,
    },
    claimToken: {
      type: String,
      default: "",
    },
    lastError: {
      type: String,
      default: "",
    },
    // Earliest time of the next automatic attempt. Null means at once.
    nextAttemptAt: {
      type: Date,
      default: null,
    },
    manualRetryCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastManualRetryAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

RazorpayWebhookEventSchema.index(
  { status: 1, leaseUntil: 1 },
  { name: "razorpay_webhook_processing_lookup" }
);

RazorpayWebhookEventSchema.index(
  { status: 1, nextAttemptAt: 1, receivedAt: 1 },
  { name: "razorpay_webhook_due_lookup" }
);

export default mongoose.model<IRazorpayWebhookEvent>(
  "RazorpayWebhookEvent",
  RazorpayWebhookEventSchema
);
