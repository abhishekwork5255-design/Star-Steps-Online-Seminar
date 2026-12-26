import type { Types } from "mongoose";
import AuditLog from "../../models/AuditLog.js";
import Registration from "../../models/Registration.js";
import Seminar, { type ISeminar } from "../../models/Seminar.js";
import SeminarAttendance from "../../models/SeminarAttendance.js";
import SeminarSession, { type ISeminarRun, type ISeminarSession } from "../../models/SeminarSession.js";
import { mayJoin, seminarAccessOf } from "../access/seminar-access.service.js";
import { getRoomService } from "../livekit.service.js";
import { seminarSnapshot } from "./seminar.service.js";

/** Read only: how sessions are shown to administrators and students. Nothing here grants access. */
export type SessionState = "live" | "scheduled" | "completed" | "cancelled" | "not_held";

type StoredSession = Pick<ISeminarSession, "status" | "currentRunId"> & { runs?: ISeminarRun[] };
type Schedule = Pick<ISeminar, "status" | "endsAt">;

/**
 * Only the host starts and ends a session, so a time that has passed never makes
 * one live or completed. A seminar whose time is over without a run was not held.
 */
export const sessionState = (
  session: StoredSession | null | undefined,
  seminar: Schedule | null | undefined,
  now = new Date()
): SessionState => {
  if (seminar?.status === "cancelled") return "cancelled";
  if (session?.status === "live") return "live";
  if (session?.status === "ended") return "completed";
  return seminar && seminar.endsAt <= now ? "not_held" : "scheduled";
};

/** Only the current run of a live session is live. Every other run is over. */
const describeRuns = (session: StoredSession) =>
  (session.runs ?? []).map((run) => ({
    runId: run.runId,
    runNumber: run.runNumber,
    startedAt: run.startedAt,
    endedAt: run.endedAt ?? null,
    state: session.status === "live" && run.runId === session.currentRunId && run.status === "live"
      ? "live" as const : "completed" as const,
  }));

// Sessions from before managed seminars have no timezone. Their times are Indian times.
const DEFAULT_TIMEZONE = "Asia/Kolkata";
const ROOM_ANSWER_MS = 3000;

/** Students in the room now, or null if LiveKit does not answer. Never an estimate. */
const countStudentsInRoom = async (roomName: string): Promise<number | null> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("LiveKit did not answer in time.")), ROOM_ANSWER_MS);
    });
    const participants = await Promise.race([getRoomService().listParticipants(roomName), timeout]);
    return participants.filter((item) => item.identity.startsWith("student-")).length;
  } catch (error) {
    console.error("Unable to count the participants of a live room:", error);
    return null;
  } finally {
    clearTimeout(timer);
  }
};

type Totals = { students: number; visits: number; seconds: number };
const NO_ATTENDANCE: Totals = { students: 0, visits: 0, seconds: 0 };

/** Totals per session and per run. A student who joined twice counts once. */
const attendanceOf = async (sessions: Types.ObjectId[]) => {
  const rows = await SeminarAttendance.aggregate<{
    _id: { session: Types.ObjectId; run: string; registration: Types.ObjectId }; visits: number; seconds: number;
  }>([
    { $match: { sessionId: { $in: sessions } } },
    { $group: {
      _id: { session: "$sessionId", run: "$runId", registration: "$registrationId" },
      visits: { $sum: 1 }, seconds: { $sum: "$durationSeconds" },
    } },
  ]);
  const groups = new Map<string, { students: Set<string>; visits: number; seconds: number }>();
  for (const { _id, visits, seconds } of rows) {
    for (const key of [String(_id.session), `${_id.session}:${_id.run}`]) {
      const group = groups.get(key) ?? { students: new Set<string>(), visits: 0, seconds: 0 };
      group.students.add(String(_id.registration));
      group.visits += visits;
      group.seconds += seconds;
      groups.set(key, group);
    }
  }
  return (key: string): Totals => {
    const group = groups.get(key);
    return group ? { students: group.students.size, visits: group.visits, seconds: group.seconds } : NO_ATTENDANCE;
  };
};

const legacyKey = (item: { seminarName: string; seminarDate: string; seminarTime: string; seminarSlot: string }) =>
  JSON.stringify([item.seminarName, item.seminarDate, item.seminarTime, item.seminarSlot]);

const HELD_REGISTRATION = { status: "registered" };

/** Every session, and every seminar that has no session yet. */
export const listSessionOverview = async () => {
  const now = new Date();
  const [sessions, seminars] = await Promise.all([
    SeminarSession.find().sort({ seminarDate: 1, seminarTime: 1 }).lean(),
    Seminar.find().sort({ startsAt: 1 }),
  ]);
  const legacy = sessions.filter((session) => !session.seminarId);
  const [attendance, history, managedCounts, legacyCounts, inRoom] = await Promise.all([
    attendanceOf(sessions.map((session) => session._id)),
    AuditLog.find({
      targetId: { $in: sessions.map((session) => String(session._id)) }, action: { $in: ["live.started", "live.ended"] },
    }).select("action actorName targetId createdAt").sort({ createdAt: -1 }).lean(),
    Registration.aggregate<{ _id: Types.ObjectId; count: number }>([
      { $match: { ...HELD_REGISTRATION, seminar: { $in: seminars.map((seminar) => seminar._id) } } },
      { $group: { _id: "$seminar", count: { $sum: 1 } } },
    ]),
    Promise.all(legacy.map(async ({ seminarName, seminarDate, seminarTime, seminarSlot, ...session }) => [
      String(session._id),
      await Registration.countDocuments({
        ...HELD_REGISTRATION, seminar: null, seminarName, seminarDate, seminarTime, seminarSlot,
      }),
    ] as const)),
    Promise.all(sessions.filter((session) => session.status === "live").map(async (session) =>
      [String(session._id), await countStudentsInRoom(session.roomName)] as const)),
  ]);
  const registeredFor = new Map([
    ...managedCounts.map((row) => [String(row._id), row.count] as const), ...legacyCounts,
  ]);
  const inRoomOf = new Map(inRoom);
  const describeSeminar = (seminar: ISeminar | undefined) => ({
    timezone: seminar?.timezone ?? DEFAULT_TIMEZONE,
    startsAt: seminar?.startsAt ?? null,
    endsAt: seminar?.endsAt ?? null,
    // Seats for students. The room itself also holds the host.
    seats: seminar?.capacity ?? null,
    published: seminar?.published ?? null,
    registrationOpen: seminar?.registrationOpen ?? null,
  });

  return {
    sessions: sessions.map((session) => {
      const id = String(session._id);
      const seminar = seminars.find((item) => String(item._id) === String(session.seminarId));
      return {
        ...session,
        ...describeSeminar(seminar),
        state: sessionState(session, seminar, now),
        registered: registeredFor.get(session.seminarId ? String(session.seminarId) : id) ?? 0,
        participantCount: inRoomOf.get(id) ?? null,
        attendance: attendance(id),
        runs: describeRuns(session).map((run) => ({
          ...run, status: run.state === "live" ? "live" : "ended", attendance: attendance(`${id}:${run.runId}`),
        })),
        history: history.filter((entry) => entry.targetId === id).map((entry) => ({
          action: entry.action, actorName: entry.actorName, at: entry.createdAt,
        })),
      };
    }),
    withoutSession: seminars
      .filter((seminar) => !sessions.some((session) => String(session.seminarId) === String(seminar._id)))
      .map((seminar) => ({
        seminarId: String(seminar._id),
        ...seminarSnapshot(seminar),
        ...describeSeminar(seminar),
        state: sessionState(null, seminar, now),
        cancelReason: seminar.cancelReason || "",
        registered: registeredFor.get(String(seminar._id)) ?? 0,
      })),
  };
};

/** Every registration of one student, with its seminar, session and own attendance. */
export const listStudentSeminars = async (email: string) => {
  const now = new Date();
  const registrations = await Registration.find({ email }).sort({ createdAt: -1 }).lean();
  const ids = registrations.map((registration) => registration._id);
  const legacy = registrations.filter((registration) => !registration.seminar);
  const managed = registrations.flatMap((registration) => registration.seminar ?? []);
  const [access, seminars, sessions, attendance] = await Promise.all([
    seminarAccessOf(ids),
    Seminar.find({ _id: { $in: managed } }).lean(),
    SeminarSession.find({ $or: [
      { seminarId: { $in: managed } },
      ...legacy.map(({ seminarName, seminarDate, seminarTime, seminarSlot }) =>
        ({ seminarId: null, seminarName, seminarDate, seminarTime, seminarSlot })),
    ] }).lean(),
    SeminarAttendance.find({ registrationId: { $in: ids } }).sort({ joinedAt: 1 }).lean(),
  ]);

  return registrations.map((registration) => {
    const seminar = seminars.find((item) => String(item._id) === String(registration.seminar));
    const session = sessions.find((item) => registration.seminar
      ? String(item.seminarId) === String(registration.seminar)
      : !item.seminarId && legacyKey(item) === legacyKey(registration));
    const own = access.get(String(registration._id))!;
    // The seminar of a registration is never deleted. If it is missing, the room refuses entry too.
    const state = registration.seminar && !seminar ? "cancelled" : sessionState(session, seminar, now);
    // Someone who never had access sees no details of the session.
    const shown = own === "unpaid" ? undefined : session;
    return {
      registrationId: String(registration._id),
      studentId: registration.studentId || "",
      studentName: registration.studentName,
      seminarName: registration.seminarName,
      seminarDate: registration.seminarDate,
      seminarTime: registration.seminarTime,
      seminarSlot: registration.seminarSlot,
      timezone: seminar?.timezone ?? DEFAULT_TIMEZONE,
      startsAt: seminar?.startsAt ?? null,
      registrationStatus: registration.status,
      access: own,
      state,
      // For display. The room token request checks all of this again.
      canJoin: state === "live" && registration.status === "registered" && mayJoin(own) && (!seminar || seminar.published),
      sessionId: shown ? String(shown._id) : null,
      runs: shown ? describeRuns(shown) : [],
      attendance: attendance
        .filter((visit) => String(visit.registrationId) === String(registration._id))
        .map((visit) => ({
          runId: visit.runId,
          runNumber: visit.runNumber,
          joinedAt: visit.joinedAt,
          leftAt: visit.leftAt ?? null,
          durationSeconds: visit.durationSeconds || 0,
          status: visit.status,
        })),
    };
  });
};
