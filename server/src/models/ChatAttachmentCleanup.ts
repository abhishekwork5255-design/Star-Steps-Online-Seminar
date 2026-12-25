import mongoose, { Schema } from "mongoose";

/**
 * Outbox of chat attachment objects whose database records were permanently
 * deleted. Rows are written in the same transaction as that deletion, so a
 * storage key is never lost.
 *
 * Nothing processes this collection yet: the project has no chat upload code,
 * so the bucket and key format are unknown. A future processor must re-check
 * that no ChatMessage references the key before deleting the object.
 */
const ChatAttachmentCleanupSchema = new Schema(
  {
    storageKey: { type: String, required: true },
    conversationId: { type: Schema.Types.ObjectId, required: true },
    messageId: { type: Schema.Types.ObjectId, required: true },
    status: {
      type: String,
      enum: ["pending", "completed"],
      default: "pending",
      index: true,
    },
    attempts: { type: Number, default: 0, min: 0 },
    lastError: { type: String, default: "" },
  },
  { timestamps: true }
);

export default mongoose.model("ChatAttachmentCleanup", ChatAttachmentCleanupSchema);
