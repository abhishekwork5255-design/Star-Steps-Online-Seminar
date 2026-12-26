import mongoose, { Schema, type Types } from "mongoose";

/**
 * Lets one registration join the live seminar although no valid payment
 * allows it. The payment and refund records are not changed by a grant.
 */
export interface IAccessGrant extends mongoose.Document {
  registrationId: Types.ObjectId;
  active: boolean;
  reason: string;
  /** Account ID, or "admin" for the shared login. */
  grantedBy: string;
  grantedByName: string;
  grantedAt: Date;
  revokedBy: string;
  revokedByName: string;
  revokedAt: Date | null;
  revokeReason: string;
}

const AccessGrantSchema = new Schema<IAccessGrant>(
  {
    registrationId: { type: Schema.Types.ObjectId, ref: "Registration", required: true },
    active: { type: Boolean, default: true },
    reason: { type: String, required: true, trim: true, maxlength: 500 },
    grantedBy: { type: String, required: true },
    grantedByName: { type: String, default: "" },
    grantedAt: { type: Date, default: Date.now },
    revokedBy: { type: String, default: "" },
    revokedByName: { type: String, default: "" },
    revokedAt: { type: Date, default: null },
    revokeReason: { type: String, default: "", trim: true, maxlength: 500 },
  },
  { timestamps: true }
);

AccessGrantSchema.index({ registrationId: 1, grantedAt: -1 });
AccessGrantSchema.index(
  { registrationId: 1 },
  { unique: true, name: "one_active_grant", partialFilterExpression: { active: true } }
);

export default mongoose.model<IAccessGrant>("AccessGrant", AccessGrantSchema);
