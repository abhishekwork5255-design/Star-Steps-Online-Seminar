import mongoose, { Schema, type Types } from "mongoose";

export interface IAdminSession extends mongoose.Document {
  /** Keyed hash of the cookie value. The value itself is never stored. */
  tokenHash: string;
  /** Null for a session of the shared password. */
  admin: Types.ObjectId | null;
  expiresAt: Date;
  lastUsedAt: Date;
  revokedAt: Date | null;
  revokedReason: string;
  ip: string;
  userAgent: string;
  createdAt: Date;
}

const AdminSessionSchema = new Schema<IAdminSession>(
  {
    tokenHash: { type: String, required: true, unique: true },
    admin: { type: Schema.Types.ObjectId, ref: "Admin", default: null },
    expiresAt: { type: Date, required: true },
    lastUsedAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    revokedReason: { type: String, default: "" },
    ip: { type: String, default: "" },
    userAgent: { type: String, default: "" },
  },
  { timestamps: true }
);

AdminSessionSchema.index({ admin: 1, revokedAt: 1 });
// Ended sessions are kept for 30 days and then removed by MongoDB.
AdminSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

export default mongoose.model<IAdminSession>("AdminSession", AdminSessionSchema);
