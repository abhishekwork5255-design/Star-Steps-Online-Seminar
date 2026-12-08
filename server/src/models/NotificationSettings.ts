import mongoose, { Schema, Document } from "mongoose";

export interface INotificationEvents {
  registrationConfirmation: boolean;
  adminNewRegistration: boolean;
  paymentPending: boolean;
  paymentSuccess: boolean;
  paymentFailed: boolean;
  paymentReceipt: boolean;
  interviewerAssigned: boolean;
  seminarReminder24h: boolean;
  seminarReminder1h: boolean;
  seminarStarting: boolean;
  seminarCompleted: boolean;
  feedbackRequest: boolean;
  followUp: boolean;
}

export interface INotificationSettings extends Document {
  emailEnabled: boolean;
  whatsappEnabled: boolean;
  emailSubject: string;
  emailTemplate: string;
  whatsappTemplate: string;
  whatsappProvider: "meta" | "aisensy";
  events: INotificationEvents;
}

const NotificationSettingsSchema = new Schema<INotificationSettings>(
  {
    emailEnabled: {
      type: Boolean,
      default: true,
    },
    whatsappEnabled: {
      type: Boolean,
      default: false,
    },
    emailSubject: {
      type: String,
      default: "Registration Confirmed - Star Steps",
    },
    emailTemplate: {
      type: String,
      default: "",
    },
    whatsappTemplate: {
      type: String,
      default:
        "Hello {{parentName}}, registration for {{studentName}} is confirmed! Seminar Slot: {{seminarSlot}}. Team Star Steps",
    },
    whatsappProvider: {
      type: String,
      enum: ["meta", "aisensy"],
      default: "aisensy",
    },
    events: {
      registrationConfirmation: { type: Boolean, default: true },
      adminNewRegistration: { type: Boolean, default: false },
      paymentPending: { type: Boolean, default: false },
      paymentSuccess: { type: Boolean, default: false },
      paymentFailed: { type: Boolean, default: false },
      paymentReceipt: { type: Boolean, default: false },
      interviewerAssigned: { type: Boolean, default: false },
      seminarReminder24h: { type: Boolean, default: false },
      seminarReminder1h: { type: Boolean, default: false },
      seminarStarting: { type: Boolean, default: false },
      seminarCompleted: { type: Boolean, default: false },
      feedbackRequest: { type: Boolean, default: false },
      followUp: { type: Boolean, default: false },
    },
  },
  { timestamps: true }
);

export default mongoose.model<INotificationSettings>(
  "NotificationSettings",
  NotificationSettingsSchema
);
