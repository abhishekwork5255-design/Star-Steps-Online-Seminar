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
