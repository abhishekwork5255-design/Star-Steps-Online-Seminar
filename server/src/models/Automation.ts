import mongoose, { Schema, Document } from "mongoose";

export interface IAutomationVariable {
  name: string;
  source: string;
}

export interface IAutomation extends Document {
  key: string;
  name: string;
  description: string;
  trigger: string;
  studentStage: string;
  channel: "email" | "whatsapp";
  templateName: string;
  templateLanguage: string;
  variableMappings: IAutomationVariable[];
  initialDelaySeconds: number;
  repeatFrequencySeconds: number;
  maxAttempts: number;
  retryIntervalSeconds: number;
  active: boolean;
  stopConditions: string[];
  lastExecutionAt?: Date;
  nextExecutionAt?: Date;
  successCount: number;
  failureCount: number;
  updatedBy?: string;
}

const AutomationSchema = new Schema<IAutomation>(
  {
    key: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "", trim: true },
    trigger: { type: String, required: true, trim: true },
    studentStage: { type: String, required: true, trim: true },
    channel: { type: String, enum: ["email", "whatsapp"], required: true },
    templateName: { type: String, default: "", trim: true },
    templateLanguage: { type: String, default: "en", trim: true },
    variableMappings: [
      {
        name: { type: String, required: true },
        source: { type: String, required: true },
      },
    ],
    initialDelaySeconds: { type: Number, default: 0, min: 0 },
    repeatFrequencySeconds: { type: Number, default: 0, min: 0 },
    maxAttempts: { type: Number, default: 1, min: 0 },
    retryIntervalSeconds: { type: Number, default: 0, min: 0 },
    active: { type: Boolean, default: true },
    stopConditions: [{ type: String, trim: true }],
    lastExecutionAt: { type: Date, default: null },
    nextExecutionAt: { type: Date, default: null },
    successCount: { type: Number, default: 0, min: 0 },
    failureCount: { type: Number, default: 0, min: 0 },
    updatedBy: { type: String, default: "" },
  },
  { timestamps: true }
);

export default mongoose.model<IAutomation>("Automation", AutomationSchema);
