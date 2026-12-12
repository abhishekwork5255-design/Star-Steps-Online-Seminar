import mongoose, { Schema } from "mongoose";

interface IStudentCounter {
  _id: number;
  sequence: number;
}

const StudentCounterSchema = new Schema<IStudentCounter>({
  _id: {
    type: Number,
    required: true,
  },
  sequence: {
    type: Number,
    required: true,
    default: 0,
  },
});

export default mongoose.model<IStudentCounter>(
  "StudentCounter",
  StudentCounterSchema
);
