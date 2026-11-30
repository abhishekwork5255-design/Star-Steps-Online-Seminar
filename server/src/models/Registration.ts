import mongoose, { Schema, Document } from "mongoose";

export interface IRegistration extends Document {
  studentName: string;
  parentName?: string;
  phone: string;
  email: string;
  age?: number;
  grade?: string;
  seminarSlot: string;
  status: string;
  source: string;
}

const RegistrationSchema = new Schema<IRegistration>(
  {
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
  },
  { timestamps: true }
);

export default mongoose.model<IRegistration>(
  "Registration",
  RegistrationSchema
);
