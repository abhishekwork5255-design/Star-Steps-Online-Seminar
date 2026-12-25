import mongoose, { Schema } from "mongoose";

const ChatConversationSchema = new Schema(
  {
    type: {
      type: String,
      enum: ["private", "group"],
      required: true,
    },

    student: {
      type: Schema.Types.ObjectId,
      ref: "Student",
      default: null,
    },

    name: {
      type: String,
      trim: true,
      maxlength: 120,
    },

    description: {
      type: String,
      trim: true,
      maxlength: 2000,
    },

    status: {
      type: String,
      enum: ["active", "closed", "archived"],
      default: "active",
    },

    lastMessage: {
      type: Schema.Types.ObjectId,
      ref: "ChatMessage",
      default: null,
    },

    lastActivityAt: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true }
);

ChatConversationSchema.index(
  { type: 1, student: 1 },
  {
    unique: true,
    partialFilterExpression: { type: "private" },
    name: "unique_private_student_chat",
  }
);

ChatConversationSchema.index({
  lastActivityAt: -1,
});

ChatConversationSchema.index({
  type: 1,
  status: 1,
  lastActivityAt: -1,
});

export default mongoose.model(
  "ChatConversation",
  ChatConversationSchema
);
