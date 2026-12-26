import mongoose, { Schema } from "mongoose";
import { ADMIN_ROLES, ALL_PERMISSIONS, type AdminRole, type Permission } from "../config/permissions.js";

export interface IAdmin extends mongoose.Document {
  name: string;
  /** Lower case. Used to sign in. */
  email: string;
  /** Empty until the invited person has chosen a password. */
  passwordHash: string;
  passwordChangedAt?: Date | null;
  role: AdminRole;
  /** Ignored for Super Admins. */
  permissions: Permission[];
  active: boolean;
  lastLoginAt?: Date | null;
  /** SHA-256 of the emailed token, which works once. */
  resetTokenHash?: string;
  resetTokenExpiresAt?: Date | null;
  /** Written by every change of a Super Admin, so that two cannot overlap. */
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}

const AdminSchema = new Schema<IAdmin>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 254, unique: true },
    passwordHash: { type: String, default: "", select: false },
    passwordChangedAt: { type: Date, default: null },
    role: { type: String, enum: ADMIN_ROLES, required: true },
    permissions: { type: [{ type: String, enum: ALL_PERMISSIONS }], default: [] },
    active: { type: Boolean, default: true },
    lastLoginAt: { type: Date, default: null },
    resetTokenHash: { type: String, select: false },
    resetTokenExpiresAt: { type: Date, default: null, select: false },
    revision: { type: Number, default: 0 },
  },
  { timestamps: true }
);

AdminSchema.index({ resetTokenHash: 1 }, { sparse: true });

export default mongoose.model<IAdmin>("Admin", AdminSchema);
