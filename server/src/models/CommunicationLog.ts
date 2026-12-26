import mongoose, { Schema, Document } from "mongoose";

export interface ICommunicationLog extends Document {
  automationKey?: string;
  registrationId?: mongoose.Types.ObjectId;
  paymentId?: mongoose.Types.ObjectId;
  jobId?: mongoose.Types.ObjectId;
  studentName: string;
  recipient: string;
  channel: "email" | "whatsapp";
  templateName: string;
  status: "queued" | "processing" | "submitted" | "sent" | "delivered" | "read" | "failed";
  attempt: number;
  providerMessageId?: string;
  error?: string;
  message?: string;
  manual?: boolean;
  actor?: string;
}

const CommunicationLogSchema = new Schema<ICommunicationLog>(
  {
    automationKey: { type: String, default: "", index: true },
    registrationId: { type: Schema.Types.ObjectId, ref: "Registration", index: true },
    paymentId: { type: Schema.Types.ObjectId, ref: "Payment", index: true },
    // The stored message, so that a later delivery failure can reopen it.
    jobId: { type: Schema.Types.ObjectId, ref: "NotificationJob" },
    studentName: { type: String, required: true },
    recipient: { type: String, required: true },
    channel: { type: String, enum: ["email", "whatsapp"], required: true },
    templateName: { type: String, default: "" },
    status: {
      type: String,
      enum: ["queued", "processing", "submitted", "sent", "delivered", "read", "failed"],
      required: true,
    },
    attempt: { type: Number, default: 1, min: 1 },
    providerMessageId: { type: String, default: "" },
    error: { type: String, default: "" },
    message: { type: String, default: "" },
    manual: { type: Boolean, default: false },
    actor: { type: String, default: "" },
  },
  { timestamps: true }
);

CommunicationLogSchema.index({ createdAt: -1 });

export default mongoose.model<ICommunicationLog>(
  "CommunicationLog",
  CommunicationLogSchema
);
