import mongoose, { Schema, Document } from "mongoose";

/** These registrations hold no seat. Expired ones can be taken up again. */
export const SEATLESS_STATUSES = ["cancelled", "expired"];

export interface IRegistration extends Document {
  studentName: string;
  studentId?: string;
  trackingId?: string;
  createdAt?: Date;
  updatedAt?: Date;
  student?: mongoose.Types.ObjectId;
  /** Missing on registrations from before managed seminars. */
  seminar?: mongoose.Types.ObjectId;
  seminarStartsAt?: Date;
  parentName?: string;
  phone: string;
  email: string;
  age?: number;
  grade?: string;
  seminarName: string;
  seminarDate: string;
  seminarTime: string;
  seminarSlot: string;
  status: string;
  /**
   * End of the seat hold of an unpaid registration. Null once it is paid, and on
   * registrations from before seat holds, which never expire by themselves.
   */
  holdExpiresAt?: Date | null;
  /** Set when the hold was restarted by the first payment order. */
  holdOrderAt?: Date | null;
  /** When the expiry scheduler looks at the hold, and why it could not release it yet. */
  holdCheckAt?: Date | null;
  holdCheckAttempts?: number;
  holdCheckNote?: string;
  expiredAt?: Date | null;
  source: string;
  paymentOrderLockToken?: string;
  paymentOrderLockUntil?: Date | null;
}

const RegistrationSchema = new Schema<IRegistration>(
  {
    trackingId: {
      type: String,
      trim: true,
      immutable: true,
      unique: true,
      sparse: true,
    },
    studentId: {
      type: String,
      trim: true,
      immutable: true,
      index: true,
    },
    student: {
      type: Schema.Types.ObjectId,
      ref: "Student",
      index: true,
    },
    seminar: {
      type: Schema.Types.ObjectId,
      ref: "Seminar",
    },
    seminarStartsAt: Date,
    studentName: {
      type: String,
      required: true,
      trim: true,
    },
    parentName: {
      type: String,
      trim: true,
    },
    phone: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    age: Number,
    grade: String,
    // The seminar details below are a copy, kept up to date by updateSeminar.
    seminarName: {
      type: String,
      required: true,
      trim: true,
    },
    seminarDate: {
      type: String,
      required: true,
      trim: true,
    },
    seminarTime: {
      type: String,
      required: true,
      trim: true,
    },
    seminarSlot: {
      type: String,
      required: true,
    },
    status: {
      type: String,
      enum: ["registered", "pending", "cancelled", "expired"],
      default: "registered",
    },
    holdExpiresAt: { type: Date, default: null },
    holdOrderAt: { type: Date, default: null },
    holdCheckAt: { type: Date, default: null },
    holdCheckAttempts: { type: Number, default: 0 },
    holdCheckNote: { type: String, default: "" },
    expiredAt: { type: Date, default: null },
    source: {
      type: String,
      default: "website",
    },
    paymentOrderLockToken: {
      type: String,
      default: "",
    },
    paymentOrderLockUntil: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

// Student portal sign-in and lists.
RegistrationSchema.index({ email: 1 });

// Counts the seats of a seminar.
RegistrationSchema.index({ seminar: 1, status: 1 });

// Finds seat holds that ended.
RegistrationSchema.index(
  { holdCheckAt: 1 },
  { name: "seat_hold_check", partialFilterExpression: { holdCheckAt: { $gt: new Date(0) } } }
);

// One active registration per student and seminar. Registrations without a
// managed seminar are left out, so existing records cannot conflict.
RegistrationSchema.index(
  { seminar: 1, student: 1 },
  {
    unique: true,
    name: "unique_active_seminar_student",
    partialFilterExpression: { seminar: { $exists: true }, status: "registered" },
  }
);

export default mongoose.model<IRegistration>(
  "Registration",
  RegistrationSchema
);
