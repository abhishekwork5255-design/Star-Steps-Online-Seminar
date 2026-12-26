import { randomUUID } from "node:crypto";
import type { ClientSession, Types } from "mongoose";
import Payment from "../../models/Payment.js";
import AccessGrant from "../../models/AccessGrant.js";
import NotificationJob from "../../models/NotificationJob.js";
import Registration, { SEATLESS_STATUSES } from "../../models/Registration.js";
import RegistrationJourneyEvent from "../../models/RegistrationJourneyEvent.js";
import Seminar, { type ISeminar } from "../../models/Seminar.js";
import SeminarAttendance from "../../models/SeminarAttendance.js";
import SeminarSession from "../../models/SeminarSession.js";
import { queueSeminarNotices, wantedNoticeChannels } from "../notifications/seminar-notice.service.js";
import { inTransaction as runInTransaction, isDuplicateKey } from "../transaction.js";
import { describeSchedule, localToMoment } from "./seminar-time.js";

/** An expected refusal whose message is safe to show to the user. */
export class SeminarError extends Error {
  constructor(readonly status: 400 | 404 | 409, message: string) {
    super(message);
    this.name = "SeminarError";
  }
}

export interface SeminarInput {
  title: string;
  description: string;
  date: string;
  startTime: string;
  endTime: string;
  timezone: string;
  capacity: number;
}

const inTransaction = <T>(work: (session: ClientSession) => Promise<T>): Promise<T> =>
  runInTransaction(work).catch((error) => {
    if (isDuplicateKey(error)) {
      throw new SeminarError(409, "A seminar with this title and start time already exists.");
    }
    throw error;
  });

/**
 * Must be the first operation of a transaction that books a seat or changes a
 * seminar. Writing the seminar makes a second such transaction wait for this
 * one and start again with its result, so the seat count cannot be outdated.
 */
export const lockSeminar = (id: Types.ObjectId | string, session: ClientSession) =>
  Seminar.findOneAndUpdate(
    { _id: id },
    { $inc: { bookingVersion: 1 } },
    { session, returnDocument: "after", timestamps: false }
  );

const lockForChange = async (id: string, session: ClientSession) => {
  const seminar = await lockSeminar(id, session);
  if (!seminar) throw new SeminarError(404, "Seminar not found.");
  if (seminar.status === "cancelled") {
    throw new SeminarError(409, "This seminar was cancelled and can no longer be changed.");
  }
  return seminar;
};

const holdsSeat = { status: { $nin: SEATLESS_STATUSES } };

export const countSeatsTaken = (seminar: Types.ObjectId, session: ClientSession) =>
  Registration.countDocuments({ seminar, ...holdsSeat }).session(session);

/** Throws unless a new student may book. Call after lockSeminar. */
export const assertSeatAvailable = async (seminar: ISeminar, session: ClientSession) => {
  if (seminar.status === "cancelled") throw new SeminarError(409, "This seminar has been cancelled.");
  if (!seminar.published) throw new SeminarError(404, "This seminar is not available.");
  if (seminar.startsAt <= new Date()) throw new SeminarError(409, "This seminar has already started.");
  if (!seminar.registrationOpen) throw new SeminarError(409, "Registration for this seminar is closed.");
  if ((await countSeatsTaken(seminar._id as Types.ObjectId, session)) >= seminar.capacity) {
    throw new SeminarError(409, "This seminar is full.");
  }
};

/**
 * Registrations and live sessions keep a copy of the seminar's name and
 * schedule. Every message, receipt and room check reads that copy, and
 * updateSeminar changes it in the same transaction as the seminar.
 */
export const seminarSnapshot = (seminar: ISeminar) => ({
  seminarName: seminar.title,
  seminarDate: seminar.date,
  seminarTime: seminar.startTime,
  seminarSlot: describeSchedule(seminar),
});

const resolveSchedule = (input: Pick<SeminarInput, "date" | "startTime" | "endTime" | "timezone">) => {
  const startsAt = localToMoment(input.date, input.startTime, input.timezone);
  const endsAt = localToMoment(input.date, input.endTime, input.timezone);
  if (!startsAt || !endsAt) {
    throw new SeminarError(400, "Enter a date and time that exist in the selected timezone.");
  }
  if (endsAt <= startsAt) throw new SeminarError(400, "The end time must be after the start time.");
  return { startsAt, endsAt };
};

const assertInFuture = (startsAt: Date) => {
  if (startsAt <= new Date()) throw new SeminarError(400, "The seminar must start in the future.");
};

/** Adds one journey event per registration, even if the transaction restarts. */
const recordForAll = async (
  registrations: { _id: Types.ObjectId; trackingId?: string; studentId?: string }[],
  event: { stage: string; event: string; description: string; metadata: Record<string, unknown> },
  actor: string,
  session: ClientSession
) => {
  const events = registrations.filter((r) => r.trackingId).map((r) => ({
    ...event,
    registrationId: r._id,
    trackingId: r.trackingId!,
    studentId: r.studentId || "",
    source: "admin" as const,
    actor,
  }));
  if (events.length) await RegistrationJourneyEvent.insertMany(events, { session });
};

const activeRegistrations = (seminar: Types.ObjectId, session: ClientSession) =>
  Registration.find({ seminar, ...holdsSeat })
    .select("trackingId studentId")
    .session(session)
    .lean();

export const createSeminar = async (input: SeminarInput) => {
  const schedule = resolveSchedule(input);
  assertInFuture(schedule.startsAt);
  return inTransaction(async (session) => {
    const [seminar] = await Seminar.create([{ ...input, ...schedule }], { session });
    return seminar;
  });
};

export const updateSeminar = async (id: string, changes: Partial<SeminarInput>, actor = "admin") => {
  const channels = await wantedNoticeChannels("rescheduled");
  return inTransaction(async (session) => {
    const seminar = await lockForChange(id, session);
    const seminarId = seminar._id as Types.ObjectId;
    const before = seminarSnapshot(seminar);
    const previousStart = seminar.startsAt.getTime();

    seminar.set(changes);
    Object.assign(seminar, resolveSchedule(seminar));
    const after = seminarSnapshot(seminar);
    const renamed = before.seminarName !== after.seminarName;
    const rescheduled = before.seminarSlot !== after.seminarSlot || previousStart !== seminar.startsAt.getTime();

    if (renamed || rescheduled) {
      if (await SeminarSession.exists({ seminarId, "runs.0": { $exists: true } }).session(session)) {
        throw new SeminarError(409, "This seminar has already been held. Its title and schedule are part of the attendance record.");
      }
      if (rescheduled) assertInFuture(seminar.startsAt);
    }

    const taken = await countSeatsTaken(seminarId, session);
    if (seminar.capacity < taken) {
      throw new SeminarError(409, `${taken} students are registered, so the capacity cannot be lower than ${taken}.`);
    }

    await seminar.save({ session });

    let planned = { email: 0, whatsapp: 0 };
    let affected = 0;
    if (renamed || rescheduled) {
      const registrations = await activeRegistrations(seminarId, session);
      await Registration.updateMany(
        { seminar: seminarId, ...holdsSeat },
        { $set: { ...after, seminarStartsAt: seminar.startsAt } },
        { session }
      );
      await SeminarSession.updateOne({ seminarId }, { $set: after }, { session });
      await recordForAll(registrations, {
        stage: rescheduled ? "Seminar Rescheduled" : "Seminar Updated",
        event: rescheduled ? "seminar.rescheduled" : "seminar.renamed",
        description: rescheduled
          ? `Moved from ${before.seminarSlot} to ${after.seminarSlot}.`
          : `Renamed from "${before.seminarName}" to "${after.seminarName}".`,
        metadata: { seminarId: String(seminarId), before, after },
      }, actor, session);
      if (rescheduled) {
        affected = registrations.length;
        planned = await queueSeminarNotices("rescheduled", {
          seminarId, version: seminar.bookingVersion, registrations, channels,
          notice: { previousSchedule: before.seminarSlot, newSchedule: after.seminarSlot, reason: "" },
        }, session);
      }
    }
    return { seminar, rescheduled, before, after, notices: { students: affected, ...planned, notes: affected ? channels.notes : [] } };
  });
};

export const setSeminarVisibility = (
  id: string,
  change: { published?: boolean; registrationOpen?: boolean }
) =>
  inTransaction(async (session) => {
    const seminar = await lockForChange(id, session);
    if ((change.published || change.registrationOpen) && seminar.startsAt <= new Date()) {
      throw new SeminarError(409, "This seminar has already started. Reschedule it first.");
    }
    if (
      change.published === false &&
      (await SeminarSession.exists({ seminarId: seminar._id, status: "live" }).session(session))
    ) {
      throw new SeminarError(409, "This seminar is live. End the session before unpublishing it.");
    }
    seminar.set(change);
    await seminar.save({ session });
    return seminar;
  });

/** Why the live room of this seminar may not be opened or entered, or null. */
export const liveRoomRefusal = async (seminarId?: Types.ObjectId | null): Promise<string | null> => {
  // Sessions from before managed seminars have nothing to check.
  if (!seminarId) return null;
  const seminar = await Seminar.findById(seminarId).select("published status").lean();
  if (!seminar || seminar.status === "cancelled") return "This seminar has been cancelled.";
  return seminar.published ? null : "This seminar is not published.";
};

/**
 * Cancels the seminar and its registrations. Payments are neither changed nor
 * refunded; the number of paid registrations is returned for the administrator.
 */
export const cancelSeminar = async (id: string, reason: string, actor = "admin") => {
  const channels = await wantedNoticeChannels("cancelled");
  return inTransaction(async (session) => {
    const seminar = await lockForChange(id, session);
    const seminarId = seminar._id as Types.ObjectId;
    if (await SeminarSession.exists({ seminarId, "runs.0": { $exists: true } }).session(session)) {
      throw new SeminarError(409, "This seminar has already been held or is live, so it cannot be cancelled.");
    }

    const registrations = await activeRegistrations(seminarId, session);
    const paid = await Payment.distinct("registrationId", {
      registrationId: { $in: registrations.map((r) => r._id) },
      status: "paid",
    }).session(session);

    seminar.set({
      status: "cancelled", cancelledAt: new Date(), cancelReason: reason,
      published: false, registrationOpen: false,
    });
    await seminar.save({ session });
    await Registration.updateMany(
      { seminar: seminarId, ...holdsSeat },
      { $set: { status: "cancelled", holdExpiresAt: null, holdCheckAt: null } },
      { session }
    );
    // A room that was prepared but never opened holds no history.
    await SeminarSession.deleteOne({ seminarId }, { session });
    await recordForAll(registrations, {
      stage: "Seminar Cancelled",
      event: "seminar.cancelled",
      description: reason ? `The seminar was cancelled: ${reason}` : "The seminar was cancelled.",
      metadata: { seminarId: String(seminarId) },
    }, actor, session);
    const planned = await queueSeminarNotices("cancelled", {
      seminarId, version: seminar.bookingVersion, registrations, channels,
      notice: { previousSchedule: describeSchedule(seminar), newSchedule: "", reason },
    }, session);
    return {
      seminar, cancelledRegistrations: registrations.length, paidRegistrations: paid.length,
      notices: { students: registrations.length, ...planned, notes: registrations.length ? channels.notes : [] },
    };
  });
};

/** Only for seminars without any history. Payments outlive deleted registrations. */
export const deleteSeminar = (id: string) =>
  inTransaction(async (session) => {
    const seminar = await lockSeminar(id, session);
    if (!seminar) throw new SeminarError(404, "Seminar not found.");
    const seminarId = seminar._id as Types.ObjectId;
    const history =
      (await Registration.exists({ seminar: seminarId }).session(session)) ||
      (await Payment.exists({ seminar: seminarId }).session(session)) ||
      (await SeminarSession.exists({ seminarId, "runs.0": { $exists: true } }).session(session));
    if (history) {
      throw new SeminarError(409, "This seminar has registrations, payments or attendance and must be kept. Unpublish or cancel it instead.");
    }
    await SeminarSession.deleteOne({ seminarId }, { session });
    await Seminar.deleteOne({ _id: seminarId }, { session });
  });

/** The live room of a seminar. Fails if the seminar is cancelled meanwhile. */
export const createSeminarSession = (id: Types.ObjectId) =>
  inTransaction(async (session) => {
    const seminar = await lockForChange(String(id), session);
    if (await SeminarSession.exists({ seminarId: id }).session(session)) {
      throw new SeminarError(409, "A session already exists for this seminar.");
    }
    const [created] = await SeminarSession.create([{
      ...seminarSnapshot(seminar),
      seminarId: id,
      roomName: `starsteps-${randomUUID()}`,
      capacity: 101,
      status: "scheduled",
    }], { session });
    return created;
  });

/** Why this registration may not be paid for now, or null if it may. */
export const paymentRefusal = async (registration: {
  status: string;
  seminar?: Types.ObjectId | null;
}): Promise<string | null> => {
  if (registration.status === "cancelled") {
    return "This registration has been cancelled. Please contact Star Steps for assistance.";
  }
  // Registrations from before managed seminars have no seminar to check.
  if (!registration.seminar) return null;
  const seminar = await Seminar.findById(registration.seminar).select("status endsAt").lean();
  if (!seminar || seminar.status === "cancelled") {
    return "This seminar has been cancelled. Please contact Star Steps for assistance.";
  }
  return seminar.endsAt <= new Date() ? "This seminar has already ended." : null;
};

const countBy = async (seminars: Types.ObjectId[]) => {
  const rows = await Registration.aggregate<{ _id: { seminar: Types.ObjectId; group: string }; count: number }>([
    { $match: { seminar: { $in: seminars } } },
    { $group: { _id: { seminar: "$seminar", group: { $cond: [{ $in: ["$status", SEATLESS_STATUSES] }, "$status", "seated"] } }, count: { $sum: 1 } } },
  ]);
  return new Map(rows.map((row) => [`${row._id.seminar}:${row._id.group}`, row.count]));
};

/** Seminars that students can see: published, not cancelled, not started. */
export const listPublicSeminars = async () => {
  const seminars = await Seminar.find({
    published: true, status: "scheduled", startsAt: { $gt: new Date() },
  }).sort({ startsAt: 1 });
  const counts = await countBy(seminars.map((s) => s._id as Types.ObjectId));
  return seminars.map((seminar) => {
    const seatsLeft = Math.max(0, seminar.capacity - (counts.get(`${seminar._id}:seated`) ?? 0));
    return {
      id: String(seminar._id),
      title: seminar.title,
      description: seminar.description,
      schedule: describeSchedule(seminar),
      startsAt: seminar.startsAt,
      seatsLeft,
      availability: !seminar.registrationOpen ? "closed" : seatsLeft === 0 ? "full" : "open",
    };
  });
};

export const describeForAdmin = async (seminars: ISeminar[]) => {
  const ids = seminars.map((s) => s._id as Types.ObjectId);
  const [counts, paid, sessions, notices] = await Promise.all([
    countBy(ids),
    Payment.aggregate<{ _id: Types.ObjectId; count: number }>([
      { $match: { seminar: { $in: ids }, status: "paid" } },
      { $group: { _id: { seminar: "$seminar", registration: "$registrationId" } } },
      { $group: { _id: "$_id.seminar", count: { $sum: 1 } } },
    ]),
    SeminarSession.find({ seminarId: { $in: ids } }).select("seminarId status runs").lean(),
    NotificationJob.aggregate<{ _id: { seminar: Types.ObjectId; status: string }; count: number }>([
      { $match: { seminarId: { $in: ids } } },
      { $group: { _id: { seminar: "$seminarId", status: "$status" }, count: { $sum: 1 } } },
    ]),
  ]);
  return seminars.map((seminar) => {
    const id = String(seminar._id);
    const session = sessions.find((item) => String(item.seminarId) === id);
    return {
      id,
      title: seminar.title,
      description: seminar.description,
      date: seminar.date,
      startTime: seminar.startTime,
      endTime: seminar.endTime,
      timezone: seminar.timezone,
      startsAt: seminar.startsAt,
      endsAt: seminar.endsAt,
      schedule: describeSchedule(seminar),
      capacity: seminar.capacity,
      published: seminar.published,
      registrationOpen: seminar.registrationOpen,
      status: seminar.status,
      cancelReason: seminar.cancelReason || "",
      registered: counts.get(`${id}:seated`) ?? 0,
      cancelledRegistrations: counts.get(`${id}:cancelled`) ?? 0,
      expiredRegistrations: counts.get(`${id}:expired`) ?? 0,
      notices: Object.fromEntries((["pending", "sent", "needs_review"] as const).map((status) => [
        status, notices.find((row) => String(row._id.seminar) === id && row._id.status === status)?.count ?? 0,
      ])),
      paid: paid.find((row) => String(row._id) === id)?.count ?? 0,
      held: Boolean(session?.runs?.length),
      sessionStatus: session?.status ?? null,
    };
  });
};

export const listAdminSeminars = async () =>
  describeForAdmin(await Seminar.find().sort({ startsAt: -1 }));

/** Everyone registered for a seminar, with payment and attendance. */
export const listSeminarRegistrations = async (id: string) => {
  const seminar = await Seminar.findById(id);
  if (!seminar) throw new SeminarError(404, "Seminar not found.");
  const registrations = await Registration.find({ seminar: seminar._id })
    .select("studentName studentId email phone status createdAt holdExpiresAt expiredAt")
    .sort({ createdAt: 1 })
    .lean();
  const ids = registrations.map((r) => r._id);
  const [payments, attendance, grants] = await Promise.all([
    Payment.find({ registrationId: { $in: ids } }).select("registrationId status refundStatus refundedAmount").lean(),
    SeminarAttendance.find({ registrationId: { $in: ids } })
      .select("registrationId joinedAt durationSeconds").sort({ joinedAt: 1 }).lean(),
    AccessGrant.find({ registrationId: { $in: ids }, active: true }).select("registrationId").lean(),
  ]);
  return registrations.map((registration) => {
    const own = <T extends { registrationId: unknown }>(rows: T[]) =>
      rows.filter((row) => String(row.registrationId) === String(registration._id));
    const statuses = own(payments).map((payment) => payment.status);
    const paidPayments = own(payments).filter((payment) => payment.status === "paid");
    const refunds = paidPayments.map((payment) => payment.refundStatus).filter(Boolean);
    const manualAccess = own(grants).length > 0;
    const visits = own(attendance);
    return {
      id: String(registration._id),
      studentName: registration.studentName,
      studentId: registration.studentId || "",
      email: registration.email,
      phone: registration.phone,
      status: registration.status,
      registeredAt: registration.createdAt,
      paymentStatus: statuses.includes("paid") ? "paid" : statuses.includes("created") ? "pending" : statuses.length ? "failed" : "not started",
      refundStatus: refunds[0] ?? "",
      seatHeldUntil: registration.status === "registered" ? registration.holdExpiresAt ?? null : null,
      manualAccess,
      liveAccess: registration.status === "registered" &&
        (manualAccess || paidPayments.some((payment) => payment.refundStatus !== "refunded")),
      attended: visits.length > 0,
      firstJoinedAt: visits[0]?.joinedAt ?? null,
      attendedSeconds: visits.reduce((total, visit) => total + (visit.durationSeconds || 0), 0),
    };
  });
};
