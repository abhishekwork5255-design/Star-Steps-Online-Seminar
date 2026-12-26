// Managed seminars: administration, booking, capacity and payment association.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, beforeEach, mock, test } from "node:test";
import { once } from "node:events";
import { createRequire } from "node:module";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import dotenv from "dotenv";
import jwt from "jsonwebtoken";
import mongoose, { Types } from "mongoose";
import Automation from "../models/Automation.js";
import Payment from "../models/Payment.js";
import Registration from "../models/Registration.js";
import Journey from "../models/RegistrationJourneyEvent.js";
import Seminar from "../models/Seminar.js";
import SeminarAttendance from "../models/SeminarAttendance.js";
import SeminarSession from "../models/SeminarSession.js";
import Student from "../models/Student.js";
import { SEMINAR_STUDENT_COOKIE } from "../middleware/seminarPortalAuth.middleware.js";
import { createAdminCookie } from "../test-utils/adminCookie.js";
import { processDueReminder } from "../services/notifications/payment-reminder.service.js";

dotenv.config();

const uri = process.env.MONGODB_TEST_URI || "";
if (!uri) throw new Error("MONGODB_TEST_URI is required.");
const baseName = new URL(uri).pathname.replace("/", "");
if (!/[_-]test$/i.test(baseName)) {
  throw new Error("Refusing to run outside a dedicated test database.");
}
const databaseName = `${baseName.replace(/[_-]test$/i, "")}_seminar_${process.pid}_test`;

const ORIGIN = "http://localhost:5173";
const adminSecret = "seminar-admin-http-test-secret";
const studentSecret = "seminar-student-http-test-secret";
const keySecret = "seminar-razorpay-test-secret";
Object.assign(process.env, {
  NODE_ENV: "test",
  ADMIN_SESSION_SECRET: adminSecret,
  SEMINAR_STUDENT_SESSION_SECRET: studentSecret,
  ADMIN_FRONTEND_ORIGINS: ORIGIN,
  RAZORPAY_KEY_ID: "rzp_test_seminar",
  RAZORPAY_KEY_SECRET: keySecret,
  RESEND_API_KEY: "re_test",
  WHATSAPP_DRY_RUN: "true",
});

let server: Server;
let baseUrl = "";
let counter = 0;
let emails: { to: string; subject: string; html: string }[] = [];
const orders = new Map<string, number>();

type Reply = { status: number; body: any };
const request = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> => {
  const response = await fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
};
const adminHeaders = {
  cookie: "", // Set before every test.
  origin: ORIGIN,
};
const admin = (method: string, path = "", body?: unknown) =>
  request(method, `/admin/seminars${path}`, body, adminHeaders);

const input = (changes: Record<string, unknown> = {}) => ({
  title: `Sandbox Seminar ${++counter}`, description: "What you will learn", date: "2027-02-15",
  startTime: "11:00", endTime: "13:00", timezone: "Asia/Kolkata", capacity: 10, ...changes,
});
const makeSeminar = async (changes: Record<string, unknown> = {}, publish = true) => {
  const { status, body } = await admin("POST", "", input(changes));
  assert.equal(status, 201, JSON.stringify(body));
  if (publish) assert.equal((await admin("POST", `/${body.seminar.id}/publish`)).status, 200);
  return body.seminar as { id: string; title: string; schedule: string };
};
const register = (seminarId: string, changes: Record<string, unknown> = {}) => {
  const n = ++counter;
  return request("POST", "/registrations", {
    seminarId, studentName: `Student ${n}`, email: `student${n}@example.com`, phone: "+919876543210", ...changes,
  });
};
const createOrder = (registrationId: string) => request("POST", "/payments/create-order", { registrationId });
const pay = (orderId: string) => {
  const paymentId = `pay_${orderId}`;
  return request("POST", "/payments/verify", {
    razorpay_order_id: orderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: crypto.createHmac("sha256", keySecret).update(`${orderId}|${paymentId}`).digest("hex"),
  });
};
const registerAndPay = async (seminarId: string, changes = {}) => {
  const registrationId = (await register(seminarId, changes)).body.registration._id as string;
  const { orderId } = (await createOrder(registrationId)).body;
  const confirmation = await pay(orderId);
  assert.equal(confirmation.status, 200);
  return { registrationId, orderId, confirmation: confirmation.body.confirmation };
};
const listed = async (id: string) =>
  (await admin("GET")).body.seminars.find((seminar: any) => seminar.id === id);

before(async () => {
  await mongoose.connect(uri, { dbName: databaseName, serverSelectionTimeoutMS: 10000 });
  const { app } = await import("../server.js");
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const razorpay = createRequire(__filename)("razorpay/dist/api").prototype;
  mock.method(razorpay, "post", async ({ data }: any) => {
    const id = `order_seminar_${++counter}`;
    orders.set(id, data.amount);
    return { id, amount: data.amount, currency: "INR", status: "created" };
  });
  mock.method(razorpay, "get", async ({ url }: any) => {
    const [, kind, id, list] = url.match(/(orders|payments)\/([^/]+)(\/payments)?$/);
    if (kind === "orders") {
      return list ? { items: [] } : { id, amount: orders.get(id), currency: "INR", status: "created" };
    }
    const order_id = id.replace(/^pay_/, "");
    return { id, order_id, amount: orders.get(order_id), currency: "INR", status: "captured", created_at: 1_798_000_000, method: "upi" };
  });
  const realFetch = globalThis.fetch;
  mock.method(globalThis, "fetch", async (target: any, init?: any) => {
    const url = String(target?.url ?? target);
    if (url.startsWith(baseUrl)) return realFetch(target, init);
    if (!url.startsWith("https://api.resend.com")) throw new Error(`Unexpected request: ${url}`);
    emails.push(JSON.parse(init.body));
    return Response.json({ id: "email_test" });
  });
});

beforeEach(async () => {
  emails = [];
  await Promise.all(Object.values(mongoose.models).map((model) => model.deleteMany({})));
  adminHeaders.cookie = await createAdminCookie();
});

after(async () => {
  mock.restoreAll();
  if (server) await new Promise((resolve) => server.close(resolve));
  if (mongoose.connection.db?.databaseName === databaseName) await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
});

test("an administrator creates a seminar, which starts as a draft", async () => {
  const { status, body } = await admin("POST", "", input({ title: "  Sandbox Seminar  " }));
  assert.equal(status, 201);
  assert.equal(body.seminar.title, "Sandbox Seminar");
  assert.equal(body.seminar.schedule, "15 Feb 2027, 11:00 AM – 1:00 PM IST");
  assert.equal(body.seminar.startsAt, "2027-02-15T05:30:00.000Z");
  assert.deepEqual([body.seminar.published, body.seminar.registrationOpen, body.seminar.status], [false, true, "scheduled"]);
  assert.deepEqual((await request("GET", "/seminars")).body.seminars, []);
});

test("creation is refused without an administrator, or from another website", async () => {
  const student = jwt.sign({ role: "seminar_student", email: "a@example.com" }, adminSecret);
  for (const [headers, status] of [
    [{ origin: ORIGIN }, 401],
    [{ origin: ORIGIN, cookie: `starsteps_admin_session=${student}` }, 401],
    [{ ...adminHeaders, origin: "https://evil.example" }, 403],
    [{ cookie: adminHeaders.cookie }, 403],
  ] as [Record<string, string>, number][]) {
    assert.equal((await request("POST", "/admin/seminars", input(), headers)).status, status);
  }
  assert.equal(await Seminar.countDocuments(), 0);
});

test("invalid seminar details are refused with a reason", async () => {
  for (const change of [
    { title: "" }, { title: "x".repeat(151) }, { date: "2020-01-01" }, { date: "2027-02-30" }, { date: "tomorrow" },
    { startTime: "25:00" }, { endTime: "11:00" }, { endTime: "10:00" }, { timezone: "Mars/Base" },
    { capacity: 0 }, { capacity: 101 }, { capacity: 2.5 }, { capacity: "10" }, { status: "cancelled" }, { published: true },
  ]) {
    const reply = await admin("POST", "", input(change));
    assert.equal(reply.status, 400, JSON.stringify(change));
    assert.ok(reply.body.message);
  }
  const details = input();
  assert.equal((await admin("POST", "", details)).status, 201);
  assert.equal((await admin("POST", "", details)).status, 409);
  assert.equal(await Seminar.countDocuments(), 1);
  assert.equal((await admin("PATCH", "/bad-id", {})).status, 400);
  assert.equal((await admin("PATCH", `/${new Types.ObjectId()}`, {})).status, 404);
});

test("students see published, upcoming seminars only", async () => {
  const visible = await makeSeminar({ capacity: 2 });
  await makeSeminar({}, false);
  const past = await makeSeminar();
  await Seminar.updateOne({ _id: past.id }, { startsAt: new Date(Date.now() - 1000) });

  const list = async () => (await request("GET", "/seminars")).body.seminars;
  let [seminar, ...rest] = await list();
  assert.equal(rest.length, 0);
  assert.deepEqual(
    [seminar.id, seminar.title, seminar.schedule, seminar.seatsLeft, seminar.availability],
    [visible.id, visible.title, visible.schedule, 2, "open"]
  );
  assert.equal(seminar.bookingVersion, undefined);

  await register(visible.id);
  await register(visible.id);
  [seminar] = await list();
  assert.deepEqual([seminar.seatsLeft, seminar.availability], [0, "full"]);

  assert.equal((await admin("POST", `/${visible.id}/unpublish`)).status, 200);
  assert.deepEqual(await list(), []);
});

test("registration stores the selected seminar and confirms its details by email", async () => {
  const seminar = await makeSeminar({ title: "Sandbox Seminar" });
  const reply = await register(seminar.id, { seminarName: "Typed by the visitor", seminarDate: "2030-01-01" });
  assert.equal(reply.status, 201);
  const saved = await Registration.findById(reply.body.registration._id);
  assert.equal(String(saved?.seminar), seminar.id);
  assert.deepEqual(
    [saved?.seminarName, saved?.seminarDate, saved?.seminarTime, saved?.seminarSlot],
    ["Sandbox Seminar", "2027-02-15", "11:00", seminar.schedule]
  );
  assert.match(emails[0].html, /Sandbox Seminar/);
  assert.match(emails[0].html, /15 Feb 2027, 11:00 AM/);
});

test("draft, closed, cancelled, started and unknown seminars cannot be booked", async () => {
  const draft = await makeSeminar({}, false);
  const closed = await makeSeminar();
  await admin("POST", `/${closed.id}/close-registration`);
  const cancelled = await makeSeminar();
  await admin("POST", `/${cancelled.id}/cancel`, {});
  const started = await makeSeminar();
  await Seminar.updateOne({ _id: started.id }, { startsAt: new Date(Date.now() - 1000) });

  for (const [id, status, message] of [
    [draft.id, 404, /not available/], [closed.id, 409, /closed/], [cancelled.id, 409, /cancelled/],
    [started.id, 409, /started/], [String(new Types.ObjectId()), 404, /not available/],
  ] as [string, number, RegExp][]) {
    const reply = await register(id);
    assert.equal(reply.status, status, reply.body.message);
    assert.match(reply.body.message, message);
  }
  // A refused registration leaves nothing behind, not even a used Student ID.
  assert.deepEqual([await Registration.countDocuments(), await Student.countDocuments(), emails.length], [0, 0, 0]);

  assert.equal((await admin("POST", `/${closed.id}/open-registration`)).status, 200);
  assert.equal((await register(closed.id)).status, 201);
});

test("a student registers once per seminar and can return to pay", async () => {
  const seminar = await makeSeminar();
  const student = { studentName: "Asha Rao", email: "asha@example.com" };
  const first = await register(seminar.id, student);
  const again = await register(seminar.id, { studentName: " asha  RAO ", email: "ASHA@example.com", phone: "+910000000000" });
  assert.deepEqual([first.status, again.status, again.body.alreadyRegistered], [201, 200, true]);
  assert.equal(again.body.registration._id, first.body.registration._id);
  // Someone who knows only a name and an email learns no contact details.
  assert.doesNotMatch(JSON.stringify(again.body), /9876543210|asha@/i);
  assert.equal(emails.length, 1);

  await pay((await createOrder(first.body.registration._id)).body.orderId);
  const paid = await register(seminar.id, student);
  assert.equal(paid.status, 409);
  assert.match(paid.body.message, /already registered and paid/);

  // Another seminar, and a sibling with the same email, remain possible.
  const other = await register((await makeSeminar()).id, student);
  assert.deepEqual([other.status, other.body.studentId], [201, first.body.studentId]);
  assert.equal((await register(seminar.id, { ...student, studentName: "Ravi Rao" })).status, 201);
});

test("parallel sign-ups of one student create one registration, backed by a unique index", async () => {
  const seminar = await makeSeminar();
  const student = { studentName: "Asha Rao", email: "asha@example.com" };
  const replies = await Promise.all(Array.from({ length: 6 }, () => register(seminar.id, student)));
  assert.ok(replies.every((reply) => [200, 201].includes(reply.status)), JSON.stringify(replies.map((r) => r.status)));
  assert.equal(replies.filter((reply) => reply.status === 201).length, 1);
  const saved = (await Registration.find().lean());
  assert.equal(saved.length, 1);
  const { _id, trackingId, ...copy } = saved[0];
  await assert.rejects(Registration.collection.insertOne({ ...copy, trackingId: "other" } as any), { code: 11000 });
});

test("the last seats are never overbooked by simultaneous students", async () => {
  const seminar = await makeSeminar({ capacity: 5 });
  const replies = await Promise.all(Array.from({ length: 25 }, () => register(seminar.id)));
  const statuses = replies.map((reply) => reply.status);
  assert.equal(statuses.filter((status) => status === 201).length, 5, statuses.join());
  assert.equal(statuses.filter((status) => status === 409).length, 20, statuses.join());
  assert.ok(replies.filter((r) => r.status === 409).every((r) => /full/.test(r.body.message)));
  assert.deepEqual([await Registration.countDocuments(), await Student.countDocuments()], [5, 5]);

  // Deleting a registration frees exactly one seat.
  const { _id } = (await Registration.findOne())!;
  await request("POST", "/registrations/bulk-delete", { registrationIds: [String(_id)] }, adminHeaders);
  const next = await Promise.all([register(seminar.id), register(seminar.id), register(seminar.id)]);
  assert.deepEqual(next.map((r) => r.status).sort(), [201, 409, 409]);
});

test("capacity reduced during bookings never ends below the number of students", async () => {
  const seminar = await makeSeminar({ capacity: 10 });
  await Promise.all([
    ...Array.from({ length: 8 }, () => register(seminar.id)),
    admin("PATCH", `/${seminar.id}`, { capacity: 4 }),
  ]);
  const saved = (await Seminar.findById(seminar.id))!;
  assert.ok((await Registration.countDocuments()) <= saved.capacity);
});

test("the payment belongs to the selected seminar, and the confirmation names it", async () => {
  await makeSeminar({ title: "Another Seminar" });
  const seminar = await makeSeminar({ title: "Sandbox Seminar" });
  const { registrationId, orderId, confirmation } = await registerAndPay(seminar.id);
  assert.equal(confirmation.seminarName, "Sandbox Seminar");
  assert.equal(confirmation.seminarSlot, seminar.schedule);
  assert.equal(confirmation.registrationCancelled, false);

  const payment = (await Payment.findOne({ razorpayOrderId: orderId }))!;
  assert.deepEqual([String(payment.seminar), String(payment.registrationId), payment.amount], [seminar.id, registrationId, 99]);
  const receipt = emails.find((email) => /Receipt/.test(email.subject))!;
  assert.match(receipt.html, /Sandbox Seminar<br>15 Feb 2027, 11:00 AM/);

  const row = await listed(seminar.id);
  assert.deepEqual([row.registered, row.paid], [1, 1]);
});

test("editing moves the students and the room along, but not payments", async () => {
  const seminar = await makeSeminar({ capacity: 3 });
  const { registrationId, orderId } = await registerAndPay(seminar.id);
  await register(seminar.id);
  const session = await request("POST", "/seminar-portal/live/admin/sessions", {
    seminarName: seminar.title, seminarDate: "2027-02-15", seminarTime: "11:00", seminarSlot: seminar.schedule,
  }, adminHeaders);
  assert.equal(session.status, 201);
  assert.equal(session.body.session.seminarId, seminar.id);
  const before = await Payment.findOne({ razorpayOrderId: orderId }).lean();

  assert.equal((await admin("PATCH", `/${seminar.id}`, { capacity: 1 })).status, 409);
  assert.equal((await admin("PATCH", `/${seminar.id}`, { date: "2020-01-01" })).status, 400);
  const reply = await admin("PATCH", `/${seminar.id}`, { title: "New Title", date: "2027-03-01", startTime: "09:30" });
  assert.equal(reply.status, 200);
  assert.equal(reply.body.seminar.schedule, "1 Mar 2027, 9:30 AM – 1:00 PM IST");

  for (const copy of [await Registration.findById(registrationId).lean(), await SeminarSession.findOne().lean()]) {
    assert.deepEqual(
      [copy?.seminarName, copy?.seminarDate, copy?.seminarTime, copy?.seminarSlot],
      ["New Title", "2027-03-01", "09:30", reply.body.seminar.schedule]
    );
  }
  assert.equal((await Registration.findById(registrationId))?.seminarStartsAt?.toISOString(), "2027-03-01T04:00:00.000Z");
  assert.deepEqual(await Payment.findOne({ razorpayOrderId: orderId }).lean(), before);
  assert.equal(await Journey.countDocuments({ event: "seminar.rescheduled" }), 2);
});

test("cancelling keeps every payment, ends registrations and stops new payments", async () => {
  const seminar = await makeSeminar();
  const { registrationId, orderId } = await registerAndPay(seminar.id);
  const unpaid = (await register(seminar.id)).body.registration._id;
  const open = (await createOrder(unpaid)).body.orderId;
  const token = "a".repeat(64);
  await Payment.updateOne({ razorpayOrderId: open }, {
    reminderTokenHash: crypto.createHash("sha256").update(token).digest("hex"), reminderNextAt: new Date(0),
  });
  const before = await Payment.findOne({ razorpayOrderId: orderId }).lean();

  const reply = await admin("POST", `/${seminar.id}/cancel`, { reason: "Speaker is ill" });
  assert.deepEqual([reply.status, reply.body.cancelledRegistrations, reply.body.paidRegistrations], [200, 2, 1]);
  assert.deepEqual(await Payment.findOne({ razorpayOrderId: orderId }).lean(), before);
  assert.equal((await Registration.findById(registrationId))?.status, "cancelled");
  assert.equal(await Journey.countDocuments({ event: "seminar.cancelled" }), 2);

  assert.equal((await createOrder(unpaid)).status, 409);
  assert.equal((await request("POST", `/payments/resume/${token}/create-order`, {})).status, 409);
  await Automation.deleteMany({});
  process.env.WHATSAPP_DRY_RUN = "false";
  await processDueReminder(); // Stops without contacting anyone: any request would throw.
  process.env.WHATSAPP_DRY_RUN = "true";
  assert.equal((await Payment.findOne({ razorpayOrderId: open }))?.remindersStopped, true);

  // A checkout that was already open is still recorded, and says what happened.
  const late = await pay(open);
  assert.deepEqual([late.status, late.body.confirmation.registrationCancelled], [200, true]);
  assert.equal((await listed(seminar.id)).paid, 2);

  for (const [method, path, body] of [
    ["PATCH", "", { capacity: 20 }], ["POST", "/publish", {}], ["POST", "/cancel", {}],
  ] as [string, string, unknown][]) {
    assert.equal((await admin(method, `/${seminar.id}${path}`, body)).status, 409);
  }
});

test("a booking cannot slip into a seminar that is being cancelled", async () => {
  const seminar = await makeSeminar({ capacity: 50 });
  await Promise.all([
    ...Array.from({ length: 6 }, () => register(seminar.id)),
    admin("POST", `/${seminar.id}/cancel`, {}),
    ...Array.from({ length: 6 }, () => register(seminar.id)),
  ]);
  assert.equal((await Seminar.findById(seminar.id))?.status, "cancelled");
  assert.equal(await Registration.countDocuments({ status: "registered" }), 0);
});

test("only seminars without history can be deleted", async () => {
  const unused = await makeSeminar();
  assert.equal((await admin("DELETE", `/${unused.id}`)).status, 200);
  assert.equal(await Seminar.countDocuments(), 0);

  const seminar = await makeSeminar();
  const { registrationId } = await registerAndPay(seminar.id);
  assert.equal((await admin("DELETE", `/${seminar.id}`)).status, 409);
  // The payment outlives its registration, and still needs its seminar.
  await request("POST", "/registrations/bulk-delete", { registrationIds: [registrationId] }, adminHeaders);
  assert.equal(await Registration.countDocuments(), 0);
  assert.equal((await admin("DELETE", `/${seminar.id}`)).status, 409);
  assert.equal(await Seminar.countDocuments(), 1);
});

test("a seminar that was held keeps its name and schedule, and shows attendance", async () => {
  const seminar = await makeSeminar();
  const { registrationId } = await registerAndPay(seminar.id, { studentName: "Asha Rao" });
  await register(seminar.id, { studentName: "Ravi Rao" });
  const sessionId = new Types.ObjectId();
  await SeminarSession.create({
    _id: sessionId, seminarId: seminar.id, seminarName: seminar.title, seminarDate: "2027-02-15", seminarTime: "11:00",
    seminarSlot: seminar.schedule, roomName: "room", status: "ended", currentRunId: "run",
    runs: [{ runId: "run", runNumber: 1, startedAt: new Date(), endedAt: new Date(), status: "ended" }],
  });
  for (const [n, seconds] of [[1, 600], [2, 300]]) {
    await SeminarAttendance.create({
      sessionId, runId: "run", runNumber: 1, registrationId, studentName: "Asha Rao", participantIdentity: "p",
      joinedAt: new Date(2027, 1, 15, 11, n), durationSeconds: seconds, status: "left", joinEventId: `join-${n}`, leaveEventId: `leave-${n}`,
    });
  }
  const { body } = await admin("GET", `/${seminar.id}/registrations`);
  assert.deepEqual(
    body.registrations.map((r: any) => [r.studentName, r.paymentStatus, r.attended, r.attendedSeconds]),
    [["Asha Rao", "paid", true, 900], ["Ravi Rao", "not started", false, 0]]
  );
  assert.equal((await admin("PATCH", `/${seminar.id}`, { title: "Rewritten" })).status, 409);
  assert.equal((await admin("PATCH", `/${seminar.id}`, { date: "2027-04-01" })).status, 409);
  assert.equal((await admin("POST", `/${seminar.id}/cancel`, {})).status, 409);
  assert.equal((await admin("PATCH", `/${seminar.id}`, { description: "Recording available" })).status, 200);
});

test("registrations from before managed seminars keep working and are not reassigned", async () => {
  const typed = { seminarName: "Typed Seminar", seminarDate: "2027-02-15", seminarTime: "11:00", seminarSlot: "Weekend Seminar" };
  // Even a managed seminar with the same name and time is not assumed to be theirs.
  const managed = await makeSeminar({ title: "Typed Seminar" });
  const person = { studentName: "Old Student", email: "old@example.com", phone: "9876543210" };
  const [legacy] = await Registration.create([{ ...person, ...typed }, { ...person, ...typed }]);
  assert.equal(await Registration.countDocuments({ seminar: { $exists: false } }), 2); // No index conflict.

  const { orderId } = (await createOrder(String(legacy._id))).body;
  const paid = await pay(orderId);
  assert.deepEqual([paid.status, paid.body.confirmation.seminarName], [200, "Typed Seminar"]);
  assert.equal((await Payment.findOne({ razorpayOrderId: orderId }))?.seminar, undefined);

  const session = await request("POST", "/seminar-portal/live/admin/sessions", typed, adminHeaders);
  assert.deepEqual([session.status, session.body.session.seminarId], [201, undefined]);
  const sessions = await request("GET", `/seminar-portal/live/student/sessions?registrationId=${legacy._id}`, undefined, {
    cookie: `${SEMINAR_STUDENT_COOKIE}=${jwt.sign({ role: "seminar_student", email: person.email }, studentSecret)}`,
  });
  assert.equal(sessions.body.sessions.length, 1);

  await admin("PATCH", `/${managed.id}`, { title: "Renamed", date: "2027-05-01" });
  const after = await Registration.findById(legacy._id).lean();
  assert.deepEqual([after?.seminarName, after?.seminarDate, after?.seminar], ["Typed Seminar", "2027-02-15", undefined]);
  assert.equal((await listed(managed.id)).registered, 0);
  assert.equal((await request("GET", "/registrations", undefined, adminHeaders)).body.count, 2);
});

test("the student portal shows unpaid and cancelled registrations separately", async () => {
  const student = { studentName: "Asha Rao", email: "asha@example.com" };
  const paid = await registerAndPay((await makeSeminar()).id, student);
  await register((await makeSeminar({ title: "Unpaid Seminar" })).id, student);
  const cancelled = await makeSeminar({ title: "Cancelled Seminar" });
  await register(cancelled.id, student);
  await admin("POST", `/${cancelled.id}/cancel`, {});
  await register((await makeSeminar()).id); // Someone else.

  const { body } = await request("GET", "/seminar-portal/auth/registrations", undefined, {
    cookie: `${SEMINAR_STUDENT_COOKIE}=${jwt.sign({ role: "seminar_student", email: student.email }, studentSecret)}`,
  });
  assert.deepEqual(body.registrations.map((r: any) => r.registrationId), [paid.registrationId]);
  assert.deepEqual(
    body.others.map((r: any) => [r.seminarName, r.status]).sort(),
    [["Cancelled Seminar", "cancelled"], ["Unpaid Seminar", "payment pending"]]
  );
});

test("the admin journey shows the amount in rupees", async () => {
  const { registrationId } = await registerAndPay((await makeSeminar()).id, { studentName: "Asha Rao" });
  assert.ok(registrationId);
  const { body } = await request("GET", "/admin/student-journey?search=Asha", undefined, adminHeaders);
  const entry = body.journeys[0].timeline.find((item: any) => item.type === "payment");
  assert.equal(entry.description, "₹99.00 INR");
});

test("payment reminders cannot be set seconds apart", async () => {
  await Automation.create({
    key: "payment_reminder", name: "Payment reminder", trigger: "payment.created", studentStage: "s", channel: "whatsapp",
  });
  const save = (repeatFrequencySeconds: number) =>
    request("PUT", "/notifications/automations/payment_reminder", { repeatFrequencySeconds }, adminHeaders);
  assert.deepEqual([(await save(0)).status, (await save(299)).status, (await save(300)).status], [400, 400, 200]);
});
