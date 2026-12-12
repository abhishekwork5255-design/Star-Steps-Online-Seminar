import mongoose, { Schema, Document } from "mongoose";

export interface IStudent extends Document {
  studentId: string;
  studentName: string;
  studentNameNormalized: string;
  email: string;
  emailNormalized: string;
  idYear: number;
}

const StudentSchema = new Schema<IStudent>(
  {
    studentId: {
      type: String,
      required: true,
      unique: true,
      immutable: true,
    },
    studentName: {
      type: String,
      required: true,
      trim: true,
    },
    studentNameNormalized: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    emailNormalized: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    idYear: {
      type: Number,
      required: true,
      immutable: true,
    },
  },
  { timestamps: true }
);

StudentSchema.index(
  { emailNormalized: 1, studentNameNormalized: 1 },
  { unique: true, name: "unique_student_email_name" }
);

export default mongoose.model<IStudent>("Student", StudentSchema);
