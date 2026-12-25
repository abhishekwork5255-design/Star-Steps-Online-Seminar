import mongoose, { Schema } from "mongoose";

const ChatReadStateSchema = new Schema(
  {
    conversation: {
      type: Schema.Types.ObjectId,
      ref: "ChatConversation",
      required: true,
    },

    readerType: {
      type: String,
      enum: ["student", "admin"],
      required: true,
    },

    readerId: {
      type: String,
      required: true,
    },

    lastReadMessage: {
      type: Schema.Types.ObjectId,
      ref: "ChatMessage",
      default: null,
    },

    lastReadAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

ChatReadStateSchema.index(
  {
    conversation: 1,
    readerType: 1,
    readerId: 1,
  },
  {
    unique: true,
    name: "unique_chat_read_state",
  }
);

export default mongoose.model(
  "ChatReadState",
  ChatReadStateSchema
);
