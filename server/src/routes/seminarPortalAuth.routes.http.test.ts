import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import dotenv from "dotenv";
import mongoose, { Types } from "mongoose";
import jwt from "jsonwebtoken";

import Registration from "../models/Registration.js";
import Payment from "../models/Payment.js";
import { SEMINAR_STUDENT_COOKIE } from "../middleware/seminarPortalAuth.middleware.js";

dotenv.config();
process.env.NODE_ENV = "test";

const uri = process.env.MONGODB_TEST_URI || "";

if (!uri) {
  throw new Error("MONGODB_TEST_URI is required for seminar portal tests");
}

const databaseName = new URL(uri).pathname.replace("/", "").split("?")[0];

if (!/[_-]test$/i.test(databaseName)) {
  throw new Error(
    "Refusing to run seminar tests: database name must end in _test or -test"
  );
}

const previousSecret = process.env.SEMINAR_STUDENT_SESSION_SECRET;
const testSecret = "seminar-portal-http-test-secret";
process.env.SEMINAR_STUDENT_SESSION_SECRET = testSecret;

const registrationIds: Types.ObjectId[] = [];

let server: Server;
let baseUrl: string;

const ownerEmail = "seminar-owner-test@example.com";
const otherEmail = "seminar-other-test@example.com";

async function createRegistration(
  email: string,
  status: "registered" | "pending" | "cancelled" = "registered"
) {
  const registration = await Registration.create({
    studentName: "Seminar Test Student",
    studentId: `TEST-${new Types.ObjectId().toHexString()}`,
    phone: "9000000000",
    email,
    seminarName: "Seminar Authorization Test",
    seminarDate: "2026-12-30",
    seminarTime: "10:00 AM",
    seminarSlot: "test-slot",
    status,
    source: "automated-test",
  });

  registrationIds.push(registration._id);
  return registration;
}

async function createPaidPayment(registrationId: Types.ObjectId) {
  return Payment.create({
    registrationId,
    razorpayOrderId: `order_seminar_test_${new Types.ObjectId().toHexString()}`,
    razorpayPaymentId: `pay_seminar_test_${new Types.ObjectId().toHexString()}`,
    amount: 10000,
    currency: "INR",
    status: "paid",
  });
}

function sessionCookie(email: string) {
  const token = jwt.sign(
    { role: "seminar_student", email },
    testSecret,
    { expiresIn: "5m" }
  );

  return `${SEMINAR_STUDENT_COOKIE}=${token}`;
}

async function selectRegistration(
  registrationId: string,
  email?: string
) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };

  if (email) {
    headers.cookie = sessionCookie(email);
  }

  return fetch(`${baseUrl}/api/v1/seminar-portal/auth/select-registration`, {
    method: "POST",
    headers,
    body: JSON.stringify({ registrationId }),
  });
}

before(async () => {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  await mongoose.connection.db!.admin().command({ ping: 1 });

  console.log(`Seminar authorization tests using isolated database: ${databaseName}`);

  const { app } = await import("../server.js");
  server = app.listen(0);
  await once(server, "listening");

  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (registrationIds.length) {
    await Payment.deleteMany({
      registrationId: { $in: registrationIds },
    });

    await Registration.deleteMany({
      _id: { $in: registrationIds },
    });
  }

  if (server?.listening) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }

  await mongoose.disconnect();

  if (previousSecret === undefined) {
    delete process.env.SEMINAR_STUDENT_SESSION_SECRET;
  } else {
    process.env.SEMINAR_STUDENT_SESSION_SECRET = previousSecret;
  }
});

test("allows an authenticated owner with a paid registration", async () => {
  const registration = await createRegistration(ownerEmail);
  await createPaidPayment(registration._id);

  const response = await selectRegistration(
    String(registration._id),
    ownerEmail
  );

  const body = await response.json() as {
    success?: boolean;
    registration?: { registrationId?: string };
    message?: string;
  };

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.registration?.registrationId, String(registration._id));
  assert.match(body.message ?? "", /room access is not active yet/i);
});

test("rejects a registration owned by another student", async () => {
  const registration = await createRegistration(otherEmail);
  await createPaidPayment(registration._id);

  const response = await selectRegistration(
    String(registration._id),
    ownerEmail
  );

  assert.equal(response.status, 404);
});

test("rejects a registration without a paid payment", async () => {
  const registration = await createRegistration(ownerEmail);

  const response = await selectRegistration(
    String(registration._id),
    ownerEmail
  );

  assert.equal(response.status, 403);
});

test("rejects a cancelled registration", async () => {
  const registration = await createRegistration(ownerEmail, "cancelled");
  await createPaidPayment(registration._id);

  const response = await selectRegistration(
    String(registration._id),
    ownerEmail
  );

  assert.equal(response.status, 404);
});

test("rejects an invalid registration ID", async () => {
  const response = await selectRegistration("not-a-valid-object-id", ownerEmail);

  assert.equal(response.status, 400);
});

test("rejects requests without a student session", async () => {
  const response = await selectRegistration(
    new Types.ObjectId().toHexString()
  );

  assert.equal(response.status, 401);
});
