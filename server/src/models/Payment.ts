import mongoose, { Schema } from "mongoose";

const PaymentSchema = new Schema(
  {
    registrationId: {
      type: Schema.Types.ObjectId,
      ref: "Registration",
      required: true,
    },
    // Kept when the registration is deleted. Missing on older payments.
    seminar: {
      type: Schema.Types.ObjectId,
      ref: "Seminar",
      index: true,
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
    // When Razorpay is asked again whether this unpaid order was paid.
    reconcileNextAt: {
      type: Date,
      default: () => new Date(Date.now() + 10 * 60 * 1000),
      index: true,
    },
    reconcileAttempts: {
      type: Number,
      default: 0,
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
    // Automatic delivery attempts, including the one made at verification.
    receiptAttempts: {
      type: Number,
      default: 0,
    },
    // Next automatic attempt. Null means none is planned.
    receiptNextAttemptAt: {
      type: Date,
      default: null,
      index: true,
    },
    // Pending when a paid payment has no receipt on any channel. A later
    // delivery or an admin resolves it.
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
    // Set when a registration was paid more than once. An admin decides about a
    // refund in Razorpay and records the outcome; nothing is refunded by code.
    duplicateReviewStatus: {
      type: String,
      enum: ["", "pending", "resolved"],
      default: "",
      index: true,
    },
    duplicateOfPaymentId: {
      type: Schema.Types.ObjectId,
      ref: "Payment",
      default: null,
    },
    duplicateFlaggedAt: {
      type: Date,
      default: null,
    },
    duplicateResolution: {
      type: String,
      enum: ["", "refunded_manually", "no_refund_needed"],
      default: "",
    },
    duplicateResolutionNote: {
      type: String,
      default: "",
    },
    duplicateResolvedAt: {
      type: Date,
      default: null,
    },
    duplicateResolvedBy: {
      type: String,
      default: "",
    },
    // What Razorpay reports about refunds. The payment itself stays "paid".
    refundStatus: {
      type: String,
      enum: ["", "pending", "partial", "refunded", "failed"],
      default: "",
    },
    // Rupees that were really refunded. Pending refunds do not count.
    refundedAmount: {
      type: Number,
      default: 0,
    },
    refundIds: {
      type: [String],
      default: [],
    },
    refundedAt: {
      type: Date,
      default: null,
    },
    refundCheckedAt: {
      type: Date,
      default: null,
    },
    // Set when the payment arrived after the seat was released and no seat was
    // free any more. An admin decides; nothing is refunded by code.
    lateReviewStatus: {
      type: String,
      enum: ["", "pending", "resolved"],
      default: "",
    },
    lateFlaggedAt: {
      type: Date,
      default: null,
    },
    lateReviewReason: {
      type: String,
      default: "",
    },
    lateResolution: {
      type: String,
      enum: ["", "seat_confirmed", "handled_manually"],
      default: "",
    },
    lateResolutionNote: {
      type: String,
      default: "",
    },
    lateResolvedAt: {
      type: Date,
      default: null,
    },
    lateResolvedBy: {
      type: String,
      default: "",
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

// Looked up for every order, reminder, sign-in and admin list.
PaymentSchema.index({ registrationId: 1, status: 1 });

// Admin lists. Most payments have neither, so the indexes stay small.
PaymentSchema.index(
  { refundStatus: 1 },
  { name: "refund_status", partialFilterExpression: { refundStatus: { $gt: "" } } }
);
PaymentSchema.index(
  { lateReviewStatus: 1 },
  { name: "late_review_status", partialFilterExpression: { lateReviewStatus: { $gt: "" } } }
);

// One Razorpay payment can settle only one order.
PaymentSchema.index(
  { razorpayPaymentId: 1 },
  {
    unique: true,
    name: "unique_razorpay_payment",
    partialFilterExpression: { razorpayPaymentId: { $gt: "" } },
  }
);

export default mongoose.model("Payment", PaymentSchema);
