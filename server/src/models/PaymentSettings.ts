import mongoose, { Schema } from "mongoose";

const PaymentSettingsSchema = new Schema(
  {
    seminarFee: {
      type: Number,
      default: 99,
      min: 1,
      required: true,
    },
    currency: {
      type: String,
      default: "INR",
    },
  },
  { timestamps: true }
);

export default mongoose.model("PaymentSettings", PaymentSettingsSchema);
