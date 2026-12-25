import mongoose, { Schema } from "mongoose";

const StudentLifecycleLockSchema = new Schema(
  {
    identityHash: { type: String, required: true, unique: true, index: true },
    ownerToken: { type: String, required: true },
    expiresAt: { type: Date, required: true, index: true },
  },
  { timestamps: true }
);

export default mongoose.model("StudentLifecycleLock", StudentLifecycleLockSchema);
