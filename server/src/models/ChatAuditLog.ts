import mongoose, { Schema } from "mongoose";

const ChatAuditLogSchema = new Schema(
  {
    conversation: {
      type: Schema.Types.ObjectId,
      ref: "ChatConversation",
      required: true,
    },

    actorType: {
      type: String,
      enum: ["student", "admin", "system"],
      required: true,
    },

    actorId: {
      type: String,
      required: true,
    },

    action: {
      type: String,
      required: true,
    },

    targetType: {
      type: String,
      default: null,
    },

    targetId: {
      type: String,
      default: null,
    },

    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
  },
  { timestamps: true }
);

ChatAuditLogSchema.index({
  conversation: 1,
  createdAt: -1,
});

ChatAuditLogSchema.index({
  action: 1,
  createdAt: -1,
});

export default mongoose.model(
  "ChatAuditLog",
  ChatAuditLogSchema
);
