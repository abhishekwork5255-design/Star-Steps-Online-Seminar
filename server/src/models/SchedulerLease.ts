import mongoose, { Schema } from "mongoose";

/** Lets only one server process at a time run a background job. */
export interface ISchedulerLease extends mongoose.Document {
  name: string;
  owner: string;
  expiresAt: Date;
}

const SchedulerLeaseSchema = new Schema<ISchedulerLease>({
  name: { type: String, required: true, unique: true },
  owner: { type: String, required: true },
  expiresAt: { type: Date, required: true },
});

export default mongoose.model<ISchedulerLease>("SchedulerLease", SchedulerLeaseSchema);
