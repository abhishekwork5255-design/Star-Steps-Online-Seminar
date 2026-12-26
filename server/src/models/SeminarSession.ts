import mongoose, { Schema } from "mongoose";

export type SeminarSessionStatus = "scheduled" | "live" | "ended";

export interface ISeminarRun {
  runId: string;
  runNumber: number;
  startedAt: Date;
  endedAt?: Date;
  status: "live" | "ended";
}

export interface ISeminarSession extends mongoose.Document {
  /** Missing on sessions from before managed seminars. */
  seminarId?: mongoose.Types.ObjectId;
  seminarName: string;
  seminarDate: string;
  seminarTime: string;
  seminarSlot: string;
  roomName: string;
  status: SeminarSessionStatus;
  capacity: number;
  startedAt?: Date;
  endedAt?: Date;
  currentRunId?: string;
  runs: ISeminarRun[];
  createdAt: Date;
  updatedAt: Date;
}

const SeminarRunSchema = new Schema<ISeminarRun>(
  {
    runId: { type: String, required: true },
    runNumber: { type: Number, required: true, min: 1 },
    startedAt: { type: Date, required: true },
    endedAt: Date,
    status: { type: String, enum: ["live", "ended"], required: true },
  },
  { _id: false }
);

const SeminarSessionSchema = new Schema<ISeminarSession>(
  {
    seminarId: { type: Schema.Types.ObjectId, ref: "Seminar" },
    seminarName: { type: String, required: true, trim: true },
    seminarDate: { type: String, required: true, trim: true },
    seminarTime: { type: String, required: true, trim: true },
    seminarSlot: { type: String, required: true, trim: true },
    roomName: { type: String, required: true, unique: true, immutable: true },
    status: {
      type: String,
      enum: ["scheduled", "live", "ended"],
      default: "scheduled",
      index: true,
    },
    capacity: { type: Number, default: 101, min: 1, max: 101 },
    startedAt: Date,
    endedAt: Date,
    currentRunId: String,
    runs: { type: [SeminarRunSchema], default: [] },
  },
  { timestamps: true }
);

SeminarSessionSchema.index(
  { seminarName: 1, seminarDate: 1, seminarTime: 1, seminarSlot: 1 },
  { unique: true }
);

SeminarSessionSchema.index(
  { seminarId: 1 },
  {
    unique: true,
    name: "unique_managed_seminar_session",
    partialFilterExpression: { seminarId: { $exists: true } },
  }
);

export default mongoose.model<ISeminarSession>(
  "SeminarSession",
  SeminarSessionSchema
);
