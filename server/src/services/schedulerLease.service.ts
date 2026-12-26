import { randomUUID } from "node:crypto";
import SchedulerLease from "../models/SchedulerLease.js";
import { isDuplicateKey } from "./transaction.js";

/**
 * A lease in the database that one process holds at a time. If that process
 * dies, another one takes over when the lease ends.
 */
export const createSchedulerLease = (name: string, durationMs: number) => {
  const owner = randomUUID();
  return {
    /** Takes or extends the lease. False while another process holds it. */
    async hold(): Promise<boolean> {
      const now = new Date();
      try {
        await SchedulerLease.updateOne(
          { name, $or: [{ owner }, { expiresAt: { $lte: now } }] },
          { $set: { owner, expiresAt: new Date(now.getTime() + durationMs) } },
          { upsert: true }
        );
        return true;
      } catch (error) {
        // The document exists, but belongs to another process.
        if (isDuplicateKey(error)) return false;
        throw error;
      }
    },
    release: () => SchedulerLease.deleteOne({ name, owner }),
  };
};
