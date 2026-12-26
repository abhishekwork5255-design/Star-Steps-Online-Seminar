import mongoose, { Schema, type Types } from "mongoose";

export const NOTIFICATION_KINDS = [
  "registration_email", "registration_whatsapp", "payment_failed_email",
  "seminar_rescheduled_email", "seminar_rescheduled_whatsapp",
  "seminar_cancelled_email", "seminar_cancelled_whatsapp",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** What the student is told about a changed seminar. */
export interface SeminarNotice {
  previousSchedule: string;
  newSchedule: string;
  reason: string;
}

export interface INotificationJob extends mongoose.Document {
  /** One message per kind and subject. The unique index prevents a second one. */
  key: string;
  kind: NotificationKind;
  registrationId: Types.ObjectId;
  paymentId?: Types.ObjectId | null;
  /** Only for messages about a rescheduled or cancelled seminar. */
  seminarId?: Types.ObjectId | null;
  notice?: SeminarNotice | null;
  /** closed: no longer wanted, for example paid, cancelled or switched off. */
  status: "pending" | "sent" | "needs_review" | "closed";
  attempts: number;
  nextAttemptAt: Date | null;
  lastError: string;
  manualRetryCount: number;
  createdAt: Date;
  updatedAt: Date;
}

const NotificationJobSchema = new Schema<INotificationJob>(
  {
    key: { type: String, required: true, unique: true },
    kind: {
      type: String,
      enum: NOTIFICATION_KINDS,
      required: true,
    },
    registrationId: { type: Schema.Types.ObjectId, ref: "Registration", required: true, index: true },
    paymentId: { type: Schema.Types.ObjectId, ref: "Payment", default: null },
    seminarId: { type: Schema.Types.ObjectId, ref: "Seminar" },
    notice: {
      type: new Schema<SeminarNotice>(
        { previousSchedule: String, newSchedule: String, reason: String }, { _id: false }
      ),
    },
    status: {
      type: String,
      enum: ["pending", "sent", "needs_review", "closed"],
      default: "pending",
    },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: null },
    lastError: { type: String, default: "" },
    manualRetryCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

NotificationJobSchema.index({ status: 1, nextAttemptAt: 1 });
NotificationJobSchema.index({ seminarId: 1, status: 1 }, { sparse: true });

export default mongoose.model<INotificationJob>("NotificationJob", NotificationJobSchema);
