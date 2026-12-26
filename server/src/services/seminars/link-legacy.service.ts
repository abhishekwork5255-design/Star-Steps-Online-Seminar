import mongoose, { type Types } from "mongoose";
import Payment from "../../models/Payment.js";
import Registration, { SEATLESS_STATUSES } from "../../models/Registration.js";
import RegistrationJourneyEvent from "../../models/RegistrationJourneyEvent.js";
import SeminarSession from "../../models/SeminarSession.js";
import { SeminarError, lockSeminar, seminarSnapshot } from "./seminar.service.js";

export interface LegacyGroup {
  seminarName: string;
  seminarDate: string;
  seminarTime: string;
  seminarSlot: string;
}

/**
 * Moves the active registrations of one legacy group to a managed seminar that
 * an administrator chose. Payments keep every value and only gain the seminar
 * reference. Without `apply` nothing is written.
 */
export const linkLegacyRegistrations = async (seminarId: string, group: LegacyGroup, apply: boolean) => {
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(async () => {
      const seminar = await lockSeminar(seminarId, session);
      if (!seminar) throw new SeminarError(404, "Seminar not found.");
      if (seminar.status === "cancelled") throw new SeminarError(409, "This seminar was cancelled.");
      const id = seminar._id as Types.ObjectId;

      if (await SeminarSession.exists({ ...group, seminarId: null }).session(session)) {
        throw new SeminarError(409, "A live session exists for this group. Its attendance belongs to the old details, so the group must stay as it is.");
      }
      const candidates = await Registration.find({ ...group, seminar: null, status: "registered" })
        .select("student studentId trackingId").session(session).lean();
      const taken = await Registration.find({ seminar: id, status: { $nin: SEATLESS_STATUSES } })
        .select("student").session(session).lean();

      // One registration per student and seminar. Registrations without a student record cannot be compared.
      const known = new Set(taken.map((item) => String(item.student)));
      const skipped: string[] = [];
      const linkable = candidates.filter((item) => {
        if (!item.student || known.has(String(item.student))) {
          skipped.push(String(item._id));
          return false;
        }
        known.add(String(item.student));
        return true;
      });
      if (taken.length + linkable.length > seminar.capacity) {
        throw new SeminarError(409, `Not enough seats: ${taken.length} of ${seminar.capacity} are taken and ${linkable.length} would be added.`);
      }

      if (apply && linkable.length) {
        const ids = linkable.map((item) => item._id);
        const details = seminarSnapshot(seminar);
        await Registration.updateMany(
          { _id: { $in: ids } },
          { $set: { seminar: id, seminarStartsAt: seminar.startsAt, ...details } },
          { session }
        );
        await Payment.updateMany(
          { registrationId: { $in: ids }, seminar: null },
          { $set: { seminar: id } },
          { session, timestamps: false }
        );
        const events = linkable.filter((item) => item.trackingId).map((item) => ({
          registrationId: item._id,
          trackingId: item.trackingId!,
          studentId: item.studentId || "",
          stage: "Seminar Updated",
          event: "seminar.linked",
          description: `Moved from "${group.seminarName}" (${group.seminarSlot}) to "${details.seminarName}" (${details.seminarSlot}).`,
          source: "admin" as const,
          actor: "admin",
          metadata: { seminarId: String(id), before: group, after: details },
        }));
        if (events.length) await RegistrationJourneyEvent.insertMany(events, { session });
      }
      return { found: candidates.length, linked: linkable.length, skipped, applied: apply };
    }, {
      readPreference: "primary",
      readConcern: { level: "snapshot" },
      writeConcern: { w: "majority" },
    });
  } finally {
    await session.endSession();
  }
};
