import mongoose, { Schema } from "mongoose";

const AttachmentSchema = new Schema(
  {
    storageKey: {
      type: String,
      required: true,
    },

    filename: {
      type: String,
      required: true,
    },

    mimeType: {
      type: String,
      required: true,
    },

    size: {
      type: Number,
      required: true,
      min: 0,
    },
  },
  { _id: false }
);

const ChatMessageSchema = new Schema(
  {
    conversation: {
      type: Schema.Types.ObjectId,
      ref: "ChatConversation",
      required: true,
      index: true,
    },

    senderType: {
      type: String,
      enum: ["student", "admin", "system"],
      required: true,
    },

    senderId: {
      type: String,
      required: true,
    },

    senderName: {
      type: String,
      required: true,
      maxlength: 150,
    },

    type: {
      type: String,
      enum: ["text", "image", "document", "system"],
      required: true,
    },

    text: {
      type: String,
      maxlength: 10000,
      default: "",
    },

    attachments: {
      type: [AttachmentSchema],
      default: [],
    },

    clientMessageId: {
      type: String,
      required: true,
    },

    editedAt: {
      type: Date,
      default: null,
    },

    deletedAt: {
      type: Date,
      default: null,
    },

    moderatedAt: {
      type: Date,
      default: null,
    },

    moderatedBy: {
      type: String,
      default: null,
    },
  },
  { timestamps: true }
);

ChatMessageSchema.index({
  conversation: 1,
  createdAt: -1,
  _id: -1,
});

ChatMessageSchema.index(
  {
    conversation: 1,
    senderType: 1,
    senderId: 1,
    clientMessageId: 1,
  },
  {
    unique: true,
    name: "unique_chat_message_idempotency",
  }
);

export default mongoose.model(
  "ChatMessage",
  ChatMessageSchema
);
