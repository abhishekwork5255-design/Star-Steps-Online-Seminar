import mongoose, { Schema } from "mongoose";

const ChatMembershipSchema = new Schema(
  {
    conversation: {
      type: Schema.Types.ObjectId,
      ref: "ChatConversation",
      required: true,
    },

    memberType: {
      type: String,
      enum: ["student", "admin"],
      required: true,
    },

    memberId: {
      type: String,
      required: true,
    },

    role: {
      type: String,
      enum: ["member", "moderator"],
      default: "member",
    },

    status: {
      type: String,
      enum: ["active", "removed"],
      default: "active",
    },

    joinedAt: {
      type: Date,
      default: Date.now,
    },

    removedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

ChatMembershipSchema.index(
  {
    conversation: 1,
    memberType: 1,
    memberId: 1,
  },
  {
    unique: true,
    name: "unique_chat_membership",
  }
);

ChatMembershipSchema.index({
  memberType: 1,
  memberId: 1,
  status: 1,
});

ChatMembershipSchema.index({
  conversation: 1,
  status: 1,
});

export default mongoose.model(
  "ChatMembership",
  ChatMembershipSchema
);
