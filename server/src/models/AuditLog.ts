import mongoose, { Schema } from "mongoose";

/** Who did what. Entries are only ever added; no route changes or deletes them. */
export interface IAuditLog extends mongoose.Document {
  action: string;
  actorType: "admin" | "shared" | "system" | "visitor";
  actorId: string;
  actorName: string;
  targetType: string;
  targetId: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

const AuditLogSchema = new Schema<IAuditLog>(
  {
    action: { type: String, required: true, immutable: true },
    actorType: { type: String, enum: ["admin", "shared", "system", "visitor"], required: true, immutable: true },
    actorId: { type: String, default: "", immutable: true },
    actorName: { type: String, default: "", immutable: true },
    targetType: { type: String, default: "", immutable: true },
    targetId: { type: String, default: "", immutable: true },
    metadata: { type: Schema.Types.Mixed, default: {}, immutable: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

AuditLogSchema.index({ createdAt: -1 });
AuditLogSchema.index({ action: 1, createdAt: -1 });
AuditLogSchema.index({ targetId: 1, createdAt: -1 });

export default mongoose.model<IAuditLog>("AuditLog", AuditLogSchema);
