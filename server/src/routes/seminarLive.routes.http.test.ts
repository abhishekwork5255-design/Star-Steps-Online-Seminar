import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, mock, test } from "node:test";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import dotenv from "dotenv";
import mongoose, { Types } from "mongoose";
import jwt from "jsonwebtoken";
import { AccessToken, RoomServiceClient } from "livekit-server-sdk";

import Registration from "../models/Registration.js";
import Payment from "../models/Payment.js";
import SeminarSession from "../models/SeminarSession.js";
import SeminarAttendance from "../models/SeminarAttendance.js";
import {
  SEMINAR_STUDENT_COOKIE,
} from "../middleware/seminarPortalAuth.middleware.js";
import { createAdminCookie, removeTestAdmins } from "../test-utils/adminCookie.js";

dotenv.config();
process.env.NODE_ENV = "test";

const uri = process.env.MONGODB_TEST_URI || "";
if (!uri) throw new Error("MONGODB_TEST_URI is required.");

const databaseName = new URL(uri).pathname.replace("/", "").split("?")[0];
if (!/[_-]test$/i.test(databaseName)) {
  throw new Error("Refusing to run LiveKit tests outside a dedicated _test or -test database.");
}

const previousStudentSecret = process.env.SEMINAR_STUDENT_SESSION_SECRET;
const previousAdminSecret = process.env.ADMIN_SESSION_SECRET;
const previousLiveKitKey = process.env.LIVEKIT_API_KEY;
const previousLiveKitSecret = process.env.LIVEKIT_API_SECRET;

const studentSecret = "livekit-student-http-test-secret";
const adminSecret = "livekit-admin-http-test-secret";

process.env.SEMINAR_STUDENT_SESSION_SECRET = studentSecret;
process.env.ADMIN_SESSION_SECRET = adminSecret;
process.env.LIVEKIT_API_KEY = "test-api-key";
process.env.LIVEKIT_API_SECRET = "test-api-secret";

const registrationIds: Types.ObjectId[] = [];
const sessionIds: Types.ObjectId[] = [];

let server: Server;
let baseUrl: string;

const ownerEmail = "livekit-owner-test@example.com";
const otherEmail = "livekit-other-test@example.com";

function makeSlot() {
  return {
    seminarName: "LiveKit HTTP Test Seminar",
    seminarDate: "2027-01-15",
    seminarTime: "10:00 AM",
    seminarSlot: `livekit-test-${new Types.ObjectId().toHexString()}`,
  };
}

function cookie(name: string, token: string) {
  return `${name}=${token}`;
}

function studentCookie(email: string) {
  return cookie(
    SEMINAR_STUDENT_COOKIE,
    jwt.sign({ role: "seminar_student", email }, studentSecret, { expiresIn: "5m" })
  );
}

let adminSessionCookie = "";
function adminCookie() {
  return adminSessionCookie;
}

async function createRegistration(email: string, testSlot: ReturnType<typeof makeSlot>) {
  const registration = await Registration.create({
    ...testSlot,
    studentName: "LiveKit Test Student",
    studentId: `LK-${new Types.ObjectId().toHexString()}`,
    phone: "9000000000",
    email,
    status: "registered",
    source: "livekit-automated-test",
  });

  registrationIds.push(registration._id);
  return registration;
}

async function createPaidPayment(registrationId: Types.ObjectId) {
  await Payment.create({
    registrationId,
    razorpayOrderId: `order_livekit_${new Types.ObjectId().toHexString()}`,
    razorpayPaymentId: `pay_livekit_${new Types.ObjectId().toHexString()}`,
    amount: 9900,
    currency: "INR",
    status: "paid",
  });
}

async function createSession(
  status: "scheduled" | "live" | "ended" = "live",
  testSlot: ReturnType<typeof makeSlot>
) {
  const session = await SeminarSession.create({
    ...testSlot,
    roomName: `livekit-test-${new Types.ObjectId().toHexString()}`,
    status,
    capacity: 101,
    ...(status === "live" ? { startedAt: new Date() } : {}),
  });

  sessionIds.push(session._id);
  return session;
}

async function postStudentToken(
  registrationId: string,
  sessionId: string,
  email = ownerEmail
) {
  return fetch(`${baseUrl}/api/v1/seminar-portal/live/student/token`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: studentCookie(email),
    },
    body: JSON.stringify({ registrationId, sessionId }),
  });
}

before(async () => {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  await mongoose.connection.db!.admin().command({ ping: 1 });
  // Duplicate webhooks are detected by a unique index, which a new database builds first.
  await SeminarAttendance.init();

  console.log(`LiveKit authorization tests using isolated database: ${databaseName}`);

  adminSessionCookie = await createAdminCookie();
  const { app } = await import("../server.js");
  server = app.listen(0);
  await once(server, "listening");

  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await removeTestAdmins();
  if (sessionIds.length) {
    await SeminarAttendance.deleteMany({ sessionId: { $in: sessionIds } });
    await SeminarSession.deleteMany({ _id: { $in: sessionIds } });
  }

  if (registrationIds.length) {
    await Payment.deleteMany({ registrationId: { $in: registrationIds } });
    await Registration.deleteMany({ _id: { $in: registrationIds } });
  }

  if (server?.listening) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }

  await mongoose.disconnect();

  if (previousStudentSecret === undefined) delete process.env.SEMINAR_STUDENT_SESSION_SECRET;
  else process.env.SEMINAR_STUDENT_SESSION_SECRET = previousStudentSecret;

  if (previousAdminSecret === undefined) delete process.env.ADMIN_SESSION_SECRET;
  else process.env.ADMIN_SESSION_SECRET = previousAdminSecret;

  if (previousLiveKitKey === undefined) delete process.env.LIVEKIT_API_KEY;
  else process.env.LIVEKIT_API_KEY = previousLiveKitKey;

  if (previousLiveKitSecret === undefined) delete process.env.LIVEKIT_API_SECRET;
  else process.env.LIVEKIT_API_SECRET = previousLiveKitSecret;
});

test("rejects session creation without admin authentication", async () => {
  const testSlot = makeSlot();
  const response = await fetch(`${baseUrl}/api/v1/seminar-portal/live/admin/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(testSlot),
  });

  assert.equal(response.status, 401);
});

test("admin can create a session for an existing registered slot", async () => {
  const testSlot = makeSlot();
  await createRegistration(ownerEmail, testSlot);

  const response = await fetch(`${baseUrl}/api/v1/seminar-portal/live/admin/sessions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: adminCookie(), origin: "http://localhost:5173",
    },
    body: JSON.stringify(testSlot),
  });

  const body = await response.json() as {
    success?: boolean;
    session?: { _id?: string; capacity?: number; status?: string };
  };

  assert.equal(response.status, 201);
  assert.equal(body.success, true);
  assert.equal(body.session?.capacity, 101);
  assert.equal(body.session?.status, "scheduled");

  if (body.session?._id) sessionIds.push(new Types.ObjectId(body.session._id));
});

test("student cannot obtain a token without a student session", async () => {
  const testSlot = makeSlot();
  const registration = await createRegistration(ownerEmail, testSlot);
  await createPaidPayment(registration._id);
  const session = await createSession("live", testSlot);

  const response = await fetch(`${baseUrl}/api/v1/seminar-portal/live/student/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      registrationId: String(registration._id),
      sessionId: String(session._id),
    }),
  });

  assert.equal(response.status, 401);
});

test("rejects a registration owned by another email", async () => {
  const testSlot = makeSlot();
  const registration = await createRegistration(otherEmail, testSlot);
  await createPaidPayment(registration._id);
  const session = await createSession("live", testSlot);

  const response = await postStudentToken(
    String(registration._id),
    String(session._id),
    ownerEmail
  );

  assert.equal(response.status, 404);
});

test("rejects an unpaid registration", async () => {
  const testSlot = makeSlot();
  const registration = await createRegistration(ownerEmail, testSlot);
  const session = await createSession("live", testSlot);

  const response = await postStudentToken(
    String(registration._id),
    String(session._id)
  );

  assert.equal(response.status, 403);
});

test("rejects a session that is not live", async () => {
  const testSlot = makeSlot();
  const registration = await createRegistration(ownerEmail, testSlot);
  await createPaidPayment(registration._id);
  const session = await createSession("scheduled", testSlot);

  const response = await postStudentToken(
    String(registration._id),
    String(session._id)
  );

  assert.equal(response.status, 404);
});

test("issues a student token with media publishing disabled", async () => {
  const testSlot = makeSlot();
  const registration = await createRegistration(ownerEmail, testSlot);
  await createPaidPayment(registration._id);
  const session = await createSession("live", testSlot);

  const response = await postStudentToken(
    String(registration._id),
    String(session._id)
  );

  const body = await response.json() as {
    success?: boolean;
    token?: string;
    permissions?: {
      canPublishMedia?: boolean;
      canPublishData?: boolean;
      canSubscribe?: boolean;
    };
  };

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.ok(body.token);

  const payload = JSON.parse(
    Buffer.from(body.token!.split(".")[1], "base64url").toString("utf8")
  );

  assert.equal(payload.video.roomJoin, true);
  assert.equal(payload.video.canPublish, false);
  assert.equal(payload.video.canSubscribe, true);
  assert.equal(payload.video.canPublishData, true);
  assert.equal(body.permissions?.canPublishMedia, false);
  assert.equal(body.permissions?.canPublishData, true);
  assert.equal(body.permissions?.canSubscribe, true);
});



// LIVEKIT SIGNED WEBHOOK ATTENDANCE TESTS

async function createWebhookRun(
  sessionId: Types.ObjectId,
  runId: string,
  runNumber = 1,
  status: "live" | "ended" = "live",
) {
  const startedAt = new Date(Date.now() - 120_000);
  await SeminarSession.updateOne(
    { _id: sessionId },
    {
      $set: { currentRunId: runId },
      $push: {
        runs: {
          runId,
          runNumber,
          startedAt,
          ...(status === "ended" ? { endedAt: new Date(), status } : { status }),
        },
      },
    },
  );
}

function makeAttendanceEvent(
  eventName: "participant_joined" | "participant_left",
  session: { _id: Types.ObjectId; roomName: string },
  registrationId: Types.ObjectId,
  runId: string,
  eventId: string,
  timestampMs: number,
  participantJoinedAtMs = timestampMs,
) {
  return {
    event: eventName,
    id: eventId,
    createdAt: Math.floor(timestampMs / 1000),
    room: { name: session.roomName },
    participant: {
      identity: `student-${registrationId}`,
      metadata: JSON.stringify({
        role: "student",
        sessionId: String(session._id),
        runId,
        registrationId: String(registrationId),
      }),
      joinedAtMs: participantJoinedAtMs,
    },
  };
}

async function signWebhook(body: string, secret = "test-api-secret") {
  const token = new AccessToken("test-api-key", secret, { ttl: "5m" });
  token.sha256 = createHash("sha256").update(body).digest("base64");
  return token.toJwt();
}

function postWebhook(body: string, headers: Record<string, string>) {
  return fetch(`${baseUrl}/api/v1/seminar-portal/live/webhook`, {
    method: "POST",
    // The content type LiveKit really sends.
    headers: { "content-type": "application/webhook+json", ...headers },
    body,
  });
}

async function postSignedAttendanceWebhook(event: Record<string, unknown>, valid = true) {
  const body = JSON.stringify(event);
  return postWebhook(body, {
    authorization: valid ? await signWebhook(body) : "invalid.signature.token",
  });
}

test("rejects an invalid LiveKit webhook signature", async () => {
  const response = await postSignedAttendanceWebhook({
    event: "participant_joined",
    id: "invalid-signature-test",
  }, false);

  assert.equal(response.status, 401);
});

test("accepts signed LiveKit webhooks in each supported content type", async () => {
  const body = JSON.stringify({ event: "room_started", id: "content-type-test" });
  const authorization = await signWebhook(body);

  for (const contentType of [
    "application/webhook+json",
    "application/webhook+json; charset=utf-8",
    "application/json",
  ]) {
    const response = await postWebhook(body, { authorization, "content-type": contentType });
    assert.equal(response.status, 200, contentType);
    assert.deepEqual(await response.json(), { success: true, ignored: true });
  }
});

test("rejects unsigned, wrongly signed and altered LiveKit webhooks", async () => {
  const body = JSON.stringify({ event: "room_started", id: "signature-test" });
  const authorization = await signWebhook(body);

  assert.equal((await postWebhook(body, {})).status, 401, "missing signature");
  assert.equal(
    (await postWebhook(body, { authorization: await signWebhook(body, "another-secret") })).status,
    401,
    "wrong secret",
  );
  assert.equal(
    (await postWebhook(body.replace("room_started", "room_finished"), { authorization })).status,
    401,
    "altered body",
  );
});

test("rejects empty, malformed and unsupported LiveKit webhook bodies", async () => {
  const authorization = await signWebhook("");
  assert.equal((await postWebhook("", { authorization })).status, 400, "empty");
  assert.equal((await postWebhook("{not json", { authorization })).status, 400, "malformed");
  assert.equal(
    (await postWebhook("{}", { authorization, "content-type": "text/plain" })).status,
    400,
    "unsupported content type",
  );
});

test("records a paid student's join, ignores duplicate delivery and records leave duration", async () => {
  const slot = makeSlot();
  const registration = await createRegistration(ownerEmail, slot);
  await createPaidPayment(registration._id);

  const session = await createSession("live", slot);
  const runId = `run-${new Types.ObjectId().toHexString()}`;
  await createWebhookRun(session._id, runId);

  const joinedAtMs = Date.now() - 70_000;
  const joinEvent = makeAttendanceEvent(
    "participant_joined",
    session,
    registration._id,
    runId,
    `join-${new Types.ObjectId().toHexString()}`,
    joinedAtMs,
  );

  const joinResponse = await postSignedAttendanceWebhook(joinEvent);
  assert.equal(joinResponse.status, 200);

  const joinBody = await joinResponse.json() as { recorded?: string };
  assert.equal(joinBody.recorded, "joined");

  let attendance = await SeminarAttendance.findOne({
    sessionId: session._id,
    registrationId: registration._id,
    runId,
  });

  assert.ok(attendance);
  assert.equal(attendance.status, "joined");
  assert.equal(attendance.runNumber, 1);

  const duplicateResponse = await postSignedAttendanceWebhook(joinEvent);
  assert.equal(duplicateResponse.status, 200);

  const duplicateBody = await duplicateResponse.json() as { duplicate?: boolean };
  assert.equal(duplicateBody.duplicate, true);

  assert.equal(
    await SeminarAttendance.countDocuments({
      sessionId: session._id,
      registrationId: registration._id,
      runId,
    }),
    1,
  );

  const leftAtMs = joinedAtMs + 65_000;
  const leaveEvent = makeAttendanceEvent(
    "participant_left",
    session,
    registration._id,
    runId,
    `leave-${new Types.ObjectId().toHexString()}`,
    leftAtMs,
    joinedAtMs,
  );

  const leaveResponse = await postSignedAttendanceWebhook(leaveEvent);
  assert.equal(leaveResponse.status, 200);

  const leaveBody = await leaveResponse.json() as { recorded?: string };
  assert.equal(leaveBody.recorded, "left");

  attendance = await SeminarAttendance.findOne({
    sessionId: session._id,
    registrationId: registration._id,
    runId,
  });

  assert.ok(attendance);
  assert.equal(attendance.status, "left");
  assert.equal(attendance.durationSeconds, 64);
  assert.ok(attendance.leftAt);
});

test("closes the attendance segment matching a delayed leave webhook", async () => {
  const slot = makeSlot();
  const registration = await createRegistration(ownerEmail, slot);
  await createPaidPayment(registration._id);

  const session = await createSession("live", slot);
  const runId = `run-${new Types.ObjectId().toHexString()}`;
  await createWebhookRun(session._id, runId);

  const firstJoinedAt = Math.floor((Date.now() - 40_000) / 1000) * 1000;
  const secondJoinedAt = firstJoinedAt + 10_000;
  const firstJoin = makeAttendanceEvent(
    "participant_joined",
    session,
    registration._id,
    runId,
    `first-join-${new Types.ObjectId().toHexString()}`,
    firstJoinedAt,
  );
  const secondJoin = makeAttendanceEvent(
    "participant_joined",
    session,
    registration._id,
    runId,
    `second-join-${new Types.ObjectId().toHexString()}`,
    secondJoinedAt,
  );

  assert.equal((await postSignedAttendanceWebhook(firstJoin)).status, 200);
  assert.equal((await postSignedAttendanceWebhook(secondJoin)).status, 200);

  const delayedLeaveAt = firstJoinedAt + 15_000;
  const delayedLeave = makeAttendanceEvent(
    "participant_left",
    session,
    registration._id,
    runId,
    `first-leave-${new Types.ObjectId().toHexString()}`,
    delayedLeaveAt,
    firstJoinedAt,
  );
  assert.equal((await postSignedAttendanceWebhook(delayedLeave)).status, 200);

  const attendance = await SeminarAttendance.find({
    sessionId: session._id,
    registrationId: registration._id,
    runId,
  }).sort({ joinedAt: 1 });

  assert.equal(attendance.length, 2);
  assert.equal(attendance[0].status, "left");
  assert.equal(attendance[0].durationSeconds, 15);
  assert.equal(attendance[1].status, "joined");
  assert.equal(attendance[1].leftAt, undefined);
});

test("records delayed webhook events against their original seminar run", async () => {
  const slot = makeSlot();
  const registration = await createRegistration(ownerEmail, slot);
  await createPaidPayment(registration._id);

  const session = await createSession("live", slot);
  const oldRunId = `old-${new Types.ObjectId().toHexString()}`;
  const currentRunId = `current-${new Types.ObjectId().toHexString()}`;

  await createWebhookRun(session._id, oldRunId, 1, "ended");
  await createWebhookRun(session._id, currentRunId, 2, "live");

  const event = makeAttendanceEvent(
    "participant_joined",
    session,
    registration._id,
    oldRunId,
    `old-run-join-${new Types.ObjectId().toHexString()}`,
    Date.now() - 30_000,
  );

  const response = await postSignedAttendanceWebhook(event);
  assert.equal(response.status, 200);

  const attendance = await SeminarAttendance.findOne({
    sessionId: session._id,
    registrationId: registration._id,
  });

  assert.ok(attendance);
  assert.equal(attendance.runId, oldRunId);
  assert.equal(attendance.runNumber, 1);
});

test("a leave event that arrives before its join records the visit once", async () => {
  const slot = makeSlot();
  const registration = await createRegistration(ownerEmail, slot);
  await createPaidPayment(registration._id);
  const session = await createSession("live", slot);
  const runId = `early-leave-${new Types.ObjectId()}`;
  await createWebhookRun(session._id, runId);
  const joined = Date.now() - 90_000;
  const id = String(new Types.ObjectId());
  const leave = makeAttendanceEvent("participant_left", session, registration._id, runId, `leave-${id}`, joined + 60_000, joined);
  const join = makeAttendanceEvent("participant_joined", session, registration._id, runId, `join-${id}`, joined);

  for (const event of [leave, leave, join, join]) {
    assert.equal((await postSignedAttendanceWebhook(event)).status, 200);
  }
  const visits = await SeminarAttendance.find({ sessionId: session._id }).lean();
  assert.equal(visits.length, 1);
  assert.equal(visits[0].status, "left");
  assert.ok(Math.abs(visits[0].durationSeconds - 60) <= 1);
});

test("two simultaneous starts create one run", async () => {
  const rooms = [
    mock.method(RoomServiceClient.prototype, "listRooms", async () => []),
    mock.method(RoomServiceClient.prototype, "createRoom", async () => ({}) as any),
  ];
  try {
    const session = await createSession("scheduled", makeSlot());
    const start = () => fetch(`${baseUrl}/api/v1/seminar-portal/live/admin/sessions/${session._id}/start`, {
      method: "POST", headers: { cookie: adminCookie(), origin: "http://localhost:5173" },
    });
    const replies = await Promise.all([start(), start(), start()]);
    assert.deepEqual(replies.map((reply) => reply.status), [200, 200, 200]);
    const saved = await SeminarSession.findById(session._id);
    assert.equal(saved?.runs.length, 1);
    assert.equal(saved?.currentRunId, saved?.runs[0].runId);
  } finally {
    rooms.forEach((room) => room.mock.restore());
  }
});

test("does not record attendance for an unpaid registration", async () => {
  const slot = makeSlot();
  const registration = await createRegistration(ownerEmail, slot);
  const session = await createSession("live", slot);
  const runId = `unpaid-${new Types.ObjectId().toHexString()}`;

  await createWebhookRun(session._id, runId);

  const event = makeAttendanceEvent(
    "participant_joined",
    session,
    registration._id,
    runId,
    `unpaid-join-${new Types.ObjectId().toHexString()}`,
    Date.now(),
  );

  const response = await postSignedAttendanceWebhook(event);
  assert.equal(response.status, 200);

  assert.equal(
    await SeminarAttendance.countDocuments({
      sessionId: session._id,
      registrationId: registration._id,
    }),
    0,
  );
});
