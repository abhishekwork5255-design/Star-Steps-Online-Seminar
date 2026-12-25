import mongoose, { Schema, Document } from "mongoose";

export type JourneyEventSource = "system" | "admin";

export interface IRegistrationJourneyEvent extends Document {
  registrationId: mongoose.Types.ObjectId;
  trackingId: string;
  idempotencyKey?: string;
  studentId: string;
  stage: string;
  event: string;
  description: string;
  source: JourneyEventSource;
  actor: string;
  metadata: Record<string, unknown>;
  occurredAt: Date;
}

const RegistrationJourneyEventSchema =
  new Schema<IRegistrationJourneyEvent>(
    {
      registrationId: {
        type: Schema.Types.ObjectId,
        ref: "Registration",
        required: true,
        index: true,
      },
      trackingId: {
        type: String,
        required: true,
        index: true,
      },
      idempotencyKey: {
        type: String,
        trim: true,
        unique: true,
        sparse: true,
      },
      studentId: {
        type: String,
        default: "",
        index: true,
      },
      stage: {
        type: String,
        required: true,
        trim: true,
      },
      event: {
        type: String,
        required: true,
        trim: true,
      },
      description: {
        type: String,
        default: "",
        trim: true,
      },
      source: {
        type: String,
        enum: ["system", "admin"],
        default: "system",
        required: true,
      },
      actor: {
        type: String,
        default: "system",
      },
      metadata: {
        type: Schema.Types.Mixed,
        default: {},
      },
      occurredAt: {
        type: Date,
        default: Date.now,
        required: true,
      },
    },
    { timestamps: true }
  );

RegistrationJourneyEventSchema.index({
  registrationId: 1,
  occurredAt: 1,
});

export default mongoose.model<IRegistrationJourneyEvent>(
  "RegistrationJourneyEvent",
  RegistrationJourneyEventSchema
);
