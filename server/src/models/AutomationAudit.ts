import mongoose, { Schema, Document } from "mongoose";

export interface IAutomationAudit extends Document {
  automationKey: string;
  action: "create" | "update" | "pause" | "resume" | "manual-send";
  actor: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
}

const AutomationAuditSchema = new Schema<IAutomationAudit>(
  {
    automationKey: { type: String, required: true, index: true },
    action: {
      type: String,
      enum: ["create", "update", "pause", "resume", "manual-send"],
      required: true,
    },
    actor: { type: String, default: "admin" },
    before: { type: Schema.Types.Mixed, default: null },
    after: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true }
);

export default mongoose.model<IAutomationAudit>(
  "AutomationAudit",
  AutomationAuditSchema
);
