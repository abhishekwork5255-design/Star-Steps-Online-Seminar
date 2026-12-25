import mongoose, { Schema, Document } from "mongoose";

export interface IRazorpayWebhookEvent extends Document {
  eventId: string;
  event: string;
  paymentId: string;
  orderId: string;
  status: "pending" | "processing" | "processed" | "failed";
  attempts: number;
  receivedAt: Date;
  processedAt?: Date | null;
  leaseUntil?: Date | null;
  claimToken?: string;
  lastError?: string;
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
    status: {
      type: String,
      enum: ["pending", "processing", "processed", "failed"],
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
  },
  { timestamps: true }
);

RazorpayWebhookEventSchema.index(
  { status: 1, leaseUntil: 1 },
  { name: "razorpay_webhook_processing_lookup" }
);

export default mongoose.model<IRazorpayWebhookEvent>(
  "RazorpayWebhookEvent",
  RazorpayWebhookEventSchema
);
