import mongoose, { Schema } from "mongoose";

/** The live room holds 101 people: one host and up to 100 students. */
export const MAX_SEMINAR_CAPACITY = 100;

export interface ISeminar extends mongoose.Document {
  title: string;
  description: string;
  /** Local date (YYYY-MM-DD) and times (HH:mm) in `timezone`. */
  date: string;
  startTime: string;
  endTime: string;
  timezone: string;
  /** The same schedule as exact moments. */
  startsAt: Date;
  endsAt: Date;
  capacity: number;
  published: boolean;
  registrationOpen: boolean;
  status: "scheduled" | "cancelled";
  cancelledAt?: Date | null;
  cancelReason?: string;
  /** Written by every booking and change, so that they cannot overlap. */
  bookingVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

const SeminarSchema = new Schema<ISeminar>(
  {
    title: { type: String, required: true, trim: true, maxlength: 150 },
    description: { type: String, default: "", trim: true, maxlength: 2000 },
    date: { type: String, required: true },
    startTime: { type: String, required: true },
    endTime: { type: String, required: true },
    timezone: { type: String, required: true, default: "Asia/Kolkata" },
    startsAt: { type: Date, required: true },
    endsAt: { type: Date, required: true },
    capacity: { type: Number, required: true, min: 1, max: MAX_SEMINAR_CAPACITY },
    published: { type: Boolean, default: false },
    registrationOpen: { type: Boolean, default: true },
    status: { type: String, enum: ["scheduled", "cancelled"], default: "scheduled" },
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, default: "", trim: true, maxlength: 500 },
    bookingVersion: { type: Number, default: 0 },
  },
  { timestamps: true }
);

SeminarSchema.index({ published: 1, status: 1, startsAt: 1 });

// The same seminar cannot be entered twice. A cancelled one may be replaced.
SeminarSchema.index(
  { title: 1, startsAt: 1 },
  {
    unique: true,
    name: "unique_scheduled_seminar",
    partialFilterExpression: { status: "scheduled" },
  }
);

export default mongoose.model<ISeminar>("Seminar", SeminarSchema);
