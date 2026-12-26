import mongoose, { Schema, Types } from "mongoose";

export type SeminarAttendanceStatus = "joined" | "left";

export interface ISeminarAttendance extends mongoose.Document {
  sessionId: Types.ObjectId;
  runId: string;
  runNumber: number;
  registrationId: Types.ObjectId;
  studentId: string;
  studentName: string;
  participantIdentity: string;
  joinedAt: Date;
  leftAt?: Date;
  durationSeconds: number;
  status: SeminarAttendanceStatus;
  joinEventId: string;
  leaveEventId?: string;
  createdAt: Date;
  updatedAt: Date;
}

const SeminarAttendanceSchema = new Schema<ISeminarAttendance>(
  {
    sessionId: { type: Schema.Types.ObjectId, ref: "SeminarSession", required: true, index: true },
    runId: { type: String, required: true, index: true },
    runNumber: { type: Number, required: true, min: 1 },
    registrationId: { type: Schema.Types.ObjectId, ref: "Registration", required: true, index: true },
    studentId: { type: String, default: "" },
    studentName: { type: String, required: true },
    participantIdentity: { type: String, required: true },
    joinedAt: { type: Date, required: true },
    leftAt: Date,
    durationSeconds: { type: Number, default: 0, min: 0 },
    status: { type: String, enum: ["joined", "left"], required: true, default: "joined" },
    joinEventId: { type: String, required: true, unique: true },
    leaveEventId: { type: String, sparse: true, unique: true },
  },
  { timestamps: true }
);

SeminarAttendanceSchema.index({
  sessionId: 1,
  registrationId: 1,
  joinedAt: 1,
});

// One record per visit, also if "joined" and "left" are processed together.
SeminarAttendanceSchema.index(
  { sessionId: 1, runId: 1, registrationId: 1, joinedAt: 1 },
  { unique: true, name: "unique_attendance_visit" }
);

export default mongoose.model<ISeminarAttendance>(
  "SeminarAttendance",
  SeminarAttendanceSchema
);
