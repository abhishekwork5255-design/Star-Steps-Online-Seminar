import mongoose, { Schema, Document } from "mongoose";

export interface IAutomationRun extends Document {
  automationKey: string;
  registrationId?: mongoose.Types.ObjectId;
  paymentId?: mongoose.Types.ObjectId;
  studentName: string;
  recipient: string;
  status: "pending" | "leased" | "sent" | "failed" | "stopped";
  attemptCount: number;
  nextExecutionAt?: Date;
  leaseUntil?: Date;
  idempotencyKey: string;
  stopReason?: string;
  lastError?: string;
}

const AutomationRunSchema = new Schema<IAutomationRun>(
  {
    automationKey: { type: String, required: true, index: true },
    registrationId: { type: Schema.Types.ObjectId, ref: "Registration", index: true },
    paymentId: { type: Schema.Types.ObjectId, ref: "Payment", index: true },
    studentName: { type: String, default: "" },
    recipient: { type: String, required: true },
    status: {
      type: String,
      enum: ["pending", "leased", "sent", "failed", "stopped"],
      default: "pending",
      index: true,
    },
    attemptCount: { type: Number, default: 0, min: 0 },
    nextExecutionAt: { type: Date, default: null, index: true },
    leaseUntil: { type: Date, default: null, index: true },
    idempotencyKey: { type: String, required: true, unique: true },
    stopReason: { type: String, default: "" },
    lastError: { type: String, default: "" },
  },
  { timestamps: true }
);

AutomationRunSchema.index(
  { automationKey: 1, registrationId: 1, status: 1 },
  { name: "automation_run_lookup" }
);

export default mongoose.model<IAutomationRun>("AutomationRun", AutomationRunSchema);
