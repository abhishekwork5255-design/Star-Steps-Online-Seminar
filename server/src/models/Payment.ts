import mongoose, { Schema } from "mongoose";

const PaymentSchema = new Schema(
  {
    registrationId: {
      type: Schema.Types.ObjectId,
      ref: "Registration",
      required: true,
    },
    razorpayOrderId: {
      type: String,
      required: true,
      unique: true,
    },
    razorpayPaymentId: {
      type: String,
      default: "",
    },
    amount: {
      type: Number,
      required: true,
    },
    currency: {
      type: String,
      default: "INR",
    },
    status: {
      type: String,
      enum: ["created", "paid", "failed"],
      default: "created",
    },
    orderSuperseded: {
      type: Boolean,
      default: false,
      index: true,
    },
    receiptSent: {
      type: Boolean,
      default: false,
    },
    receiptEmailSent: {
      type: Boolean,
      default: false,
    },
    receiptWhatsAppSent: {
      type: Boolean,
      default: false,
    },
    receiptEmailLeaseUntil: {
      type: Date,
      default: null,
      index: true,
    },
    receiptWhatsAppLeaseUntil: {
      type: Date,
      default: null,
      index: true,
    },
    receiptEmailClaimToken: {
      type: String,
      default: "",
    },
    receiptWhatsAppClaimToken: {
      type: String,
      default: "",
    },
    // Set when a paid payment has no receipt and its registration (the only
    // verified recipient) was permanently deleted. An admin resolves it.
    receiptReviewStatus: {
      type: String,
      enum: ["", "pending", "resolved"],
      default: "",
      index: true,
    },
    receiptReviewResolution: {
      type: String,
      enum: ["", "receipt_sent", "handled_manually"],
      default: "",
    },
    receiptReviewUpdatedAt: {
      type: Date,
      default: null,
    },
    registrationWhatsAppSent: {
      type: Boolean,
      default: false,
    },
    reminderTokenHash: {
      type: String,
      default: "",
      index: true,
    },
    reminderNextAt: {
      type: Date,
      default: null,
      index: true,
    },
    reminderCount: {
      type: Number,
      default: 0,
    },
    reminderFailureCount: {
      type: Number,
      default: 0,
    },
    reminderLeaseUntil: {
      type: Date,
      default: null,
      index: true,
    },
    remindersStopped: {
      type: Boolean,
      default: false,
    },
  },
  { timestamps: true }
);

export default mongoose.model("Payment", PaymentSchema);
