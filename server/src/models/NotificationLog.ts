import mongoose, { Schema, Document } from "mongoose";

export interface INotificationLog extends Document {
  registrationId?: mongoose.Types.ObjectId;
  studentName: string;
  recipient: string;
  channel: "email" | "whatsapp";
  status: "sent" | "failed";
  message: string;
  error?: string;
}

const NotificationLogSchema = new Schema<INotificationLog>(
  {
    registrationId: {
      type: Schema.Types.ObjectId,
      ref: "Registration",
    },
    studentName: {
      type: String,
      required: true,
    },
    recipient: {
      type: String,
      required: true,
    },
    channel: {
      type: String,
      enum: ["email", "whatsapp"],
      required: true,
    },
    status: {
      type: String,
      enum: ["sent", "failed"],
      required: true,
    },
    message: {
      type: String,
      default: "",
    },
    error: {
      type: String,
      default: "",
    },
  },
  { timestamps: true }
);

export default mongoose.model<INotificationLog>(
  "NotificationLog",
  NotificationLogSchema
);
