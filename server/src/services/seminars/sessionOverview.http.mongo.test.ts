// How sessions are sorted into live, upcoming, completed and cancelled for administrators and students.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import jwt from "jsonwebtoken";
import { RoomServiceClient } from "livekit-server-sdk";
import Payment from "../../models/Payment.js";
import Registration from "../../models/Registration.js";
import Seminar from "../../models/Seminar.js";
import SeminarAttendance from "../../models/SeminarAttendance.js";
import SeminarSession from "../../models/SeminarSession.js";
import { SEMINAR_STUDENT_COOKIE } from "../../middleware/seminarPortalAuth.middleware.js";
import { startApiFixture } from "../../test-utils/apiFixture.js";
import { sessionState } from "./session-overview.service.js";

const { state, admin, request, makeSeminar, registerId, registerAndPay } = startApiFixture("overview");
const LIVE = "/seminar-portal/live";
const EMAIL = "asha@example.com";
const cookieOf = (email: string) =>
  ({ cookie: `${SEMINAR_STUDENT_COOKIE}=${jwt.sign({ role: "seminar_student", email }, process.env.SEMINAR_STUDENT_SESSION_SECRET!)}` });

const sessionFor = async (seminar: { id: string; title: string; schedule: string }) => {
  if (!(await Registration.exists({ seminar: seminar.id, status: "registered" }))) await registerId(seminar.id);
  const reply = await admin("POST", `${LIVE}/admin/sessions`, {
    seminarName: seminar.title, seminarDate: "2027-02-15", seminarTime: "11:00", seminarSlot: seminar.schedule,
  });
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
  return reply.body.session._id as string;
};
const start = async (id: string) => assert.equal((await admin("POST", `${LIVE}/admin/sessions/${id}/start`)).status, 200);
const end = async (id: string) => assert.equal((await admin("POST", `${LIVE}/admin/sessions/${id}/end`)).status, 200);
const overview = async () => {
  const { status, body } = await admin("GET", `${LIVE}/admin/sessions`);
  assert.equal(status, 200);
  return body as { sessions: any[]; withoutSession: any[] };
};
const mine = async (email = EMAIL) => {
  const { status, body } = await request("GET", `${LIVE}/student/seminars`, undefined, cookieOf(email));
  assert.equal(status, 200);
  return body.seminars as any[];
};
const token = (registrationId: string, sessionId: string, email = EMAIL) =>
  request("POST", `${LIVE}/student/token`, { registrationId, sessionId }, cookieOf(email));
const visit = (sessionId: string, runId: string, runNumber: number, registrationId: string, n: number, seconds: number) =>
  SeminarAttendance.create({
    sessionId, runId, runNumber, registrationId, studentName: "S", participantIdentity: `student-${registrationId}`,
    joinedAt: new Date(2027, 1, 15, 11, n), leftAt: new Date(2027, 1, 15, 12), durationSeconds: seconds,
    status: "left", joinEventId: `${runId}-${n}`, leaveEventId: `${runId}-${n}-left`,
  });
const endRoom = () => mock.method(RoomServiceClient.prototype, "deleteRoom", async () => {});

test("the state follows the host and the seminar, never the clock alone", () => {
  const now = new Date("2027-02-15T06:00:00Z");
  const running = { status: "scheduled" as const, endsAt: new Date("2027-02-15T07:30:00Z") };
  const over = { status: "scheduled" as const, endsAt: new Date("2027-02-15T05:00:00Z") };
  const cancelled = { status: "cancelled" as const, endsAt: running.endsAt };
  const stored = (status: "scheduled" | "live" | "ended") => ({ status, runs: [] });
  assert.equal(sessionState(stored("scheduled"), running, now), "scheduled"); // Started by the clock, not by the host.
  assert.equal(sessionState(null, running, now), "scheduled");
  assert.equal(sessionState(stored("live"), over, now), "live"); // Runs late.
  assert.equal(sessionState(stored("ended"), running, now), "completed"); // Ended early.
  assert.equal(sessionState(stored("scheduled"), over, now), "not_held");
  assert.equal(sessionState(null, over, now), "not_held");
  for (const session of [null, stored("scheduled"), stored("live")]) assert.equal(sessionState(session, cancelled, now), "cancelled");
  assert.equal(sessionState(stored("scheduled"), null, now), "scheduled"); // From before managed seminars.
});

test("no live session: upcoming seminars appear with and without a room", async () => {
  assert.deepEqual(await overview().then((o) => [o.sessions, o.withoutSession]), [[], []]);
  const [first, second] = [await makeSeminar(), await makeSeminar({ capacity: 25 })];
  await sessionFor(first);
  const { sessions, withoutSession } = await overview();
  assert.deepEqual(
    [sessions, withoutSession].map(([item]) => [item.seminarName, item.state, item.seats, item.registered, item.registrationOpen, item.timezone]),
    [[first.title, "scheduled", 10, 1, true, "Asia/Kolkata"], [second.title, "scheduled", 25, 0, true, "Asia/Kolkata"]]
  );
  assert.deepEqual([sessions[0].participantCount, sessions[0].runs, sessions[0].attendance.students], [null, [], 0]);
  // The fields the page used before are still there.
  assert.deepEqual([sessions[0].status, sessions[0].capacity, typeof sessions[0].roomName], ["scheduled", 101, "string"]);
});

test("several live sessions show the students LiveKit counts, without the host", async () => {
  const ids = [await sessionFor(await makeSeminar()), await sessionFor(await makeSeminar())];
  for (const id of ids) await start(id);
  state.inRoom = new Set(["starsteps-host", "student-1", "student-2"]);
  assert.deepEqual((await overview()).sessions.map((s) => [s.state, s.participantCount]), [["live", 2], ["live", 2]]);
});

test("an unreachable LiveKit gives no count, not zero", async () => {
  await start(await sessionFor(await makeSeminar()));
  const broken = mock.method(RoomServiceClient.prototype, "listParticipants", async () => { throw new Error("down"); });
  const [session] = (await overview()).sessions;
  broken.mock.restore();
  mock.method(RoomServiceClient.prototype, "listParticipants", async () => [...state.inRoom].map((identity) => ({ identity })));
  assert.deepEqual([session.state, session.participantCount], ["live", null]);
});

test("a restarted session keeps each run, its attendance and who started it", async () => {
  const room = endRoom();
  const seminar = await makeSeminar();
  const a = await registerAndPay(seminar.id, { email: EMAIL });
  const b = await registerAndPay(seminar.id);
  const id = await sessionFor(seminar);
  await start(id);
  const run1 = (await SeminarSession.findById(id))!.currentRunId!;
  await visit(id, run1, 1, a.registrationId, 1, 600);
  await visit(id, run1, 1, a.registrationId, 2, 300);
  await visit(id, run1, 1, b.registrationId, 3, 900);
  await end(id);
  let [session] = (await overview()).sessions;
  assert.deepEqual([session.state, session.attendance], ["completed", { students: 2, visits: 3, seconds: 1800 }]);

  await start(id);
  const run2 = (await SeminarSession.findById(id))!.currentRunId!;
  await visit(id, run2, 2, a.registrationId, 4, 60);
  [session] = (await overview()).sessions;
  assert.equal(session.state, "live");
  assert.deepEqual(session.runs.map((r: any) => [r.runNumber, r.state, r.status, r.attendance.students]), [[1, "completed", "ended", 2], [2, "live", "live", 1]]);
  assert.equal(session.attendance.students, 2); // The same student in two runs counts once.
  assert.deepEqual(session.history.map((h: any) => h.action), ["live.started", "live.ended", "live.started"]);
  assert.ok(session.history.every((h: any) => h.actorName && h.at));

  let [own] = await mine();
  assert.deepEqual([own.state, own.canJoin, own.runs.map((r: any) => r.state)], ["live", true, ["completed", "live"]]);
  assert.deepEqual(own.attendance.map((v: any) => v.runNumber), [1, 1, 2]);
  await end(id);
  [own] = await mine();
  assert.deepEqual([own.state, own.canJoin, own.runs.map((r: any) => r.state)], ["completed", false, ["completed", "completed"]]);
  assert.equal((await token(a.registrationId, id)).status, 404);
  assert.equal(await SeminarAttendance.countDocuments(), 4);
  room.mock.restore();
});

test("a cancelled seminar is neither upcoming nor live, and its payment is unchanged", async () => {
  const seminar = await makeSeminar();
  const { registrationId } = await registerAndPay(seminar.id, { email: EMAIL });
  await sessionFor(seminar);
  const before = await Payment.findOne({ registrationId }).lean();
  assert.equal((await admin("POST", `/admin/seminars/${seminar.id}/cancel`, { reason: "Venue closed" })).status, 200);
  const { sessions, withoutSession } = await overview();
  assert.deepEqual([sessions, withoutSession.map((s) => [s.state, s.cancelReason])], [[], [["cancelled", "Venue closed"]]]);
  const [own] = await mine();
  assert.deepEqual([own.state, own.registrationStatus, own.access, own.canJoin], ["cancelled", "cancelled", "paid", false]);
  assert.deepEqual(await Payment.findOne({ registrationId }).lean(), before);
});

test("a seminar whose time has passed is not live, and not completed", async () => {
  const seminar = await makeSeminar();
  await registerAndPay(seminar.id, { email: EMAIL });
  await sessionFor(seminar);
  await Seminar.updateOne({ _id: seminar.id }, { startsAt: new Date(Date.now() - 60_000) }); // Should have begun.
  assert.equal((await overview()).sessions[0].state, "scheduled");
  assert.deepEqual((await mine()).map((s) => [s.state, s.canJoin]), [["scheduled", false]]);
  await Seminar.updateOne({ _id: seminar.id }, { endsAt: new Date(Date.now() - 1) });
  assert.equal((await overview()).sessions[0].state, "not_held");
  assert.equal((await mine())[0].state, "not_held");
});

test("only the paid student may join, and what is shown agrees with the room", async () => {
  const seminars = [await makeSeminar(), await makeSeminar(), await makeSeminar()];
  const paid = [(await registerAndPay(seminars[0].id, { email: EMAIL })), (await registerAndPay(seminars[1].id, { email: EMAIL }))];
  const unpaid = await registerId(seminars[2].id, { email: EMAIL });
  const stranger = await registerAndPay(seminars[0].id, { email: "other@example.com" });
  const ids: string[] = [];
  for (const seminar of seminars) ids.push(await sessionFor(seminar));
  for (const id of ids) await start(id);

  const own = await mine();
  assert.equal(own.length, 3); // Nothing of the other student.
  assert.equal(own.filter((s) => s.canJoin).length, 2);
  const blocked = own.find((s) => s.registrationId === unpaid);
  assert.deepEqual([blocked.state, blocked.access, blocked.canJoin, blocked.sessionId, blocked.runs], ["live", "unpaid", false, null, []]);

  assert.equal((await token(paid[0].registrationId, ids[0])).status, 200);
  assert.equal((await token(paid[1].registrationId, ids[1])).status, 200);
  assert.equal((await token(unpaid, ids[2])).status, 403);
  assert.equal((await token(paid[0].registrationId, ids[1])).status, 404); // Another seminar.
  assert.equal((await token(stranger.registrationId, ids[0])).status, 404); // Another student.
  assert.equal((await request("GET", `${LIVE}/student/seminars`)).status, 401);
  assert.equal((await request("GET", `${LIVE}/admin/sessions`, undefined, cookieOf(EMAIL))).status, 401);

  await Payment.updateOne({ registrationId: paid[0].registrationId }, { refundStatus: "refunded" });
  const refunded = (await mine()).find((s) => s.registrationId === paid[0].registrationId);
  assert.deepEqual([refunded.access, refunded.canJoin], ["refunded", false]);
  assert.equal((await token(paid[0].registrationId, ids[0])).status, 403);
});

test("registrations from before managed seminars find their own session only", async () => {
  const typed = { seminarName: "Typed", seminarDate: "2027-02-15", seminarTime: "11:00", seminarSlot: "Weekend" };
  const person = { studentName: "Old Student", email: EMAIL, phone: "9876543210" };
  const old = await Registration.create({ ...person, ...typed });
  await Registration.create({ ...person, ...typed, seminarSlot: "Weekday" });
  await Payment.create({ registrationId: old._id, razorpayOrderId: "order_old", amount: 99, status: "paid" } as any);
  const created = await admin("POST", `${LIVE}/admin/sessions`, typed);
  await start(created.body.session._id);
  const [session] = (await overview()).sessions;
  assert.deepEqual([session.state, session.registered, session.seats, session.timezone], ["live", 1, null, "Asia/Kolkata"]);
  const own = await mine();
  assert.deepEqual(own.map((s) => [s.seminarSlot, s.state, s.canJoin]).sort(), [["Weekday", "scheduled", false], ["Weekend", "live", true]]);
});
