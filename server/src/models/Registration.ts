import mongoose, { Schema, Document } from "mongoose";

export interface IRegistration extends Document {
  studentName: string;
  studentId?: string;
  trackingId?: string;
  createdAt?: Date;
  updatedAt?: Date;
  student?: mongoose.Types.ObjectId;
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
      enum: ["registered", "pending", "cancelled"],
      default: "registered",
    },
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

export default mongoose.model<IRegistration>(
  "Registration",
  RegistrationSchema
);
