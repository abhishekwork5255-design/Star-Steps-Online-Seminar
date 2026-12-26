import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import dotenv from "dotenv";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";

import SeminarSession from "../models/SeminarSession.js";
import { createAdminCookie, removeTestAdmins } from "../test-utils/adminCookie.js";
import { SEMINAR_STUDENT_COOKIE } from "../middleware/seminarPortalAuth.middleware.js";

dotenv.config();
process.env.NODE_ENV = "test";

const uri = process.env.MONGODB_TEST_URI || "";
if (!uri) throw new Error("MONGODB_TEST_URI is required.");

const databaseName = new URL(uri).pathname.replace("/", "").split("?")[0];
if (!/[_-]test$/i.test(databaseName)) {
  throw new Error("Refusing to run moderation tests outside a dedicated test database.");
}

const previousAdminSecret = process.env.ADMIN_SESSION_SECRET;
const previousStudentSecret = process.env.SEMINAR_STUDENT_SESSION_SECRET;

const adminSecret = "moderation-admin-http-test-secret";
const studentSecret = "moderation-student-http-test-secret";

process.env.ADMIN_SESSION_SECRET = adminSecret;
process.env.SEMINAR_STUDENT_SESSION_SECRET = studentSecret;

let server: Server;
let baseUrl = "";

const sessionIds: mongoose.Types.ObjectId[] = [];

function makeCookie(name: string, token: string) {
  return `${name}=${token}`;
}

let adminSessionCookie = "";
function adminCookie() {
  return adminSessionCookie;
}

function studentCookie() {
  return makeCookie(
    SEMINAR_STUDENT_COOKIE,
    jwt.sign(
      { role: "seminar_student", email: "moderation-student@example.com" },
      studentSecret,
      { expiresIn: "5m" },
    ),
  );
}

async function createSession(status: "scheduled" | "live" = "live") {
  const session = await SeminarSession.create({
    seminarName: "Moderation HTTP Test Seminar",
    seminarDate: "2027-02-15",
    seminarTime: "11:00 AM",
    seminarSlot: `moderation-${new mongoose.Types.ObjectId().toHexString()}`,
    roomName: `moderation-test-${new mongoose.Types.ObjectId().toHexString()}`,
    status,
    capacity: 100,
    ...(status === "live" ? { startedAt: new Date() } : {}),
  });

  sessionIds.push(session._id);
  return String(session._id);
}

async function call(
  path: string,
  method: string,
  options: {
    cookie?: string;
    body?: Record<string, unknown>;
  } = {},
) {
  const headers: Record<string, string> = {};
  if (options.cookie) {
    headers.cookie = options.cookie;
    headers.origin = "http://localhost:5173";
  }
  if (options.body) headers["content-type"] = "application/json";

  return fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
  });
}

before(async () => {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  await mongoose.connection.db!.admin().command({ ping: 1 });

  console.log(`Moderation HTTP tests using isolated database: ${databaseName}`);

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
    await SeminarSession.deleteMany({ _id: { $in: sessionIds } });
  }

  if (server?.listening) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }

  await mongoose.disconnect();

  if (previousAdminSecret === undefined) delete process.env.ADMIN_SESSION_SECRET;
  else process.env.ADMIN_SESSION_SECRET = previousAdminSecret;

  if (previousStudentSecret === undefined) {
    delete process.env.SEMINAR_STUDENT_SESSION_SECRET;
  } else {
    process.env.SEMINAR_STUDENT_SESSION_SECRET = previousStudentSecret;
  }
});

const liveBase = "/api/v1/seminar-portal/live/admin/sessions";

test("blocks unauthenticated access to all moderation endpoints", async () => {
  const sessionId = await createSession();

  const requests = [
    call(`${liveBase}/${sessionId}/participants`, "GET"),
    call(`${liveBase}/${sessionId}/participants/student-test/permissions`, "PATCH", {
      body: { allowCamera: true, allowMicrophone: true, allowScreenShare: false },
    }),
    call(`${liveBase}/${sessionId}/participants/student-test/mute`, "POST", {
      body: { trackSid: "TR_test" },
    }),
    call(`${liveBase}/${sessionId}/participants/student-test`, "DELETE"),
  ];

  const responses = await Promise.all(requests);
  assert.deepEqual(responses.map((response) => response.status), [401, 401, 401, 401]);
});

test("blocks student sessions from using admin moderation endpoints", async () => {
  const sessionId = await createSession();
  const cookie = studentCookie();

  const responses = await Promise.all([
    call(`${liveBase}/${sessionId}/participants`, "GET", { cookie }),
    call(`${liveBase}/${sessionId}/participants/student-test/permissions`, "PATCH", {
      cookie,
      body: { allowCamera: true, allowMicrophone: true, allowScreenShare: false },
    }),
    call(`${liveBase}/${sessionId}/participants/student-test/mute`, "POST", {
      cookie,
      body: { trackSid: "TR_test" },
    }),
    call(`${liveBase}/${sessionId}/participants/student-test`, "DELETE", { cookie }),
  ]);

  assert.deepEqual(responses.map((response) => response.status), [401, 401, 401, 401]);
});

test("rejects participant listing for a session that is not live", async () => {
  const sessionId = await createSession("scheduled");

  const response = await call(
    `${liveBase}/${sessionId}/participants`,
    "GET",
    { cookie: adminCookie() },
  );

  assert.equal(response.status, 404);
});

test("rejects permission changes for a session that is not live", async () => {
  const sessionId = await createSession("scheduled");

  const response = await call(
    `${liveBase}/${sessionId}/participants/student-test/permissions`,
    "PATCH",
    {
      cookie: adminCookie(),
      body: { allowCamera: true, allowMicrophone: true, allowScreenShare: false },
    },
  );

  assert.equal(response.status, 404);
});

test("rejects microphone mute for a session that is not live", async () => {
  const sessionId = await createSession("scheduled");

  const response = await call(
    `${liveBase}/${sessionId}/participants/student-test/mute`,
    "POST",
    { cookie: adminCookie(), body: { trackSid: "TR_test" } },
  );

  assert.equal(response.status, 404);
});

test("rejects participant removal for a session that is not live", async () => {
  const sessionId = await createSession("scheduled");

  const response = await call(
    `${liveBase}/${sessionId}/participants/student-test`,
    "DELETE",
    { cookie: adminCookie() },
  );

  assert.equal(response.status, 404);
});

test("rejects invalid student identity in permission changes", async () => {
  const sessionId = await createSession();

  const response = await call(
    `${liveBase}/${sessionId}/participants/host-identity/permissions`,
    "PATCH",
    {
      cookie: adminCookie(),
      body: { allowCamera: true, allowMicrophone: true, allowScreenShare: false },
    },
  );

  assert.equal(response.status, 400);
});

test("rejects invalid permission payload without contacting LiveKit", async () => {
  const sessionId = await createSession();

  const response = await call(
    `${liveBase}/${sessionId}/participants/student-test/permissions`,
    "PATCH",
    {
      cookie: adminCookie(),
      body: { allowCamera: true, allowMicrophone: "yes", allowScreenShare: false },
    },
  );

  assert.equal(response.status, 400);
});

test("rejects invalid student identity in microphone mute", async () => {
  const sessionId = await createSession();

  const response = await call(
    `${liveBase}/${sessionId}/participants/host-identity/mute`,
    "POST",
    { cookie: adminCookie(), body: { trackSid: "TR_test" } },
  );

  assert.equal(response.status, 400);
});

test("rejects invalid student identity in participant removal", async () => {
  const sessionId = await createSession();

  const response = await call(
    `${liveBase}/${sessionId}/participants/host-identity`,
    "DELETE",
    { cookie: adminCookie() },
  );

  assert.equal(response.status, 400);
});

test("rejects malformed session IDs before calling LiveKit", async () => {
  const response = await call(
    `${liveBase}/not-a-valid-id/participants`,
    "GET",
    { cookie: adminCookie() },
  );

  assert.equal(response.status, 404);
});
