import assert from "node:assert/strict";
import test, { before, after } from "node:test";
import crypto from "node:crypto";
import mongoose from "mongoose";
import dotenv from "dotenv";

dotenv.config();

process.env.NODE_ENV = "test";

const uri = process.env.MONGODB_TEST_URI || "";
const databaseName = uri
  ? new URL(uri).pathname.replace("/", "").split("?")[0]
  : "";

if (!uri) {
  throw new Error("MONGODB_TEST_URI is required for Razorpay webhook HTTP tests");
}

if (!/[_-]test$/i.test(databaseName)) {
  throw new Error(
    "Refusing to run webhook HTTP tests: database must end in _test or -test",
  );
}

const TEST_SECRET = "razorpay-webhook-http-integration-test-secret";
const eventIds: string[] = [];

let server: import("node:http").Server;
let baseUrl: string;
let RazorpayWebhookEvent: any;

const newEventId = () => {
  const id = `http_webhook_test_${new mongoose.Types.ObjectId().toHexString()}`;
  eventIds.push(id);
  return id;
};

const makeSignature = (body: string, secret = TEST_SECRET) =>
  crypto.createHmac("sha256", secret).update(Buffer.from(body)).digest("hex");

const sendWebhook = (
  body: string,
  options: {
    signature?: string;
    eventId?: string;
    includeSignature?: boolean;
  } = {},
) => {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };

  if (options.includeSignature !== false) {
    headers["x-razorpay-signature"] =
      options.signature ?? makeSignature(body);
  }

  if (options.eventId) {
    headers["x-razorpay-event-id"] = options.eventId;
  }

  return fetch(`${baseUrl}/api/v1/payments/webhook`, {
    method: "POST",
    headers,
    body,
  });
};

before(async () => {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  await mongoose.connection.db!.admin().command({ ping: 1 });

  const modelModule = await import("../models/RazorpayWebhookEvent.js");
  RazorpayWebhookEvent = modelModule.default;
  await RazorpayWebhookEvent.init();

  const { app } = await import("../server.js");
  server = app.listen(0);

  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  const address = server.address();

  if (!address || typeof address === "string") {
    throw new Error("Unable to determine test HTTP server address");
  }

  baseUrl = `http://127.0.0.1:${address.port}`;

  console.log(`Webhook HTTP tests using isolated database: ${databaseName}`);
});

after(async () => {
  if (server?.listening) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }

  if (RazorpayWebhookEvent && eventIds.length) {
    await RazorpayWebhookEvent.deleteMany({
      eventId: { $in: eventIds },
    });
  }

  await mongoose.disconnect();
  delete process.env.RAZORPAY_WEBHOOK_SECRET;
});

test("rejects webhook when webhook secret is missing", async () => {
  delete process.env.RAZORPAY_WEBHOOK_SECRET;

  const body = JSON.stringify({ event: "payment.captured" });

  const response = await sendWebhook(body, {
    eventId: newEventId(),
  });

  assert.equal(response.status, 503);
});

test("rejects invalid webhook signature", async () => {
  process.env.RAZORPAY_WEBHOOK_SECRET = TEST_SECRET;

  const body = JSON.stringify({ event: "payment.captured" });

  const response = await sendWebhook(body, {
    eventId: newEventId(),
    signature: "a".repeat(64),
  });

  assert.equal(response.status, 401);
});

test("rejects webhook without Razorpay event ID", async () => {
  process.env.RAZORPAY_WEBHOOK_SECRET = TEST_SECRET;

  const body = JSON.stringify({ event: "payment.captured" });

  const response = await sendWebhook(body);

  assert.equal(response.status, 400);
});

test("rejects tampered body even when original body signature is supplied", async () => {
  process.env.RAZORPAY_WEBHOOK_SECRET = TEST_SECRET;

  const originalBody = JSON.stringify({
    event: "payment.captured",
    payload: {},
  });

  const tamperedBody = JSON.stringify({
    event: "payment.failed",
    payload: {},
  });

  const response = await sendWebhook(tamperedBody, {
    eventId: newEventId(),
    signature: makeSignature(originalBody),
  });

  assert.equal(response.status, 401);
});

test("accepts valid signature and persists event in MongoDB", async () => {
  process.env.RAZORPAY_WEBHOOK_SECRET = TEST_SECRET;

  const eventId = newEventId();

  const body = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "pay_http_integration",
          order_id: "order_http_integration",
        },
      },
    },
  });

  const response = await sendWebhook(body, { eventId });

  assert.equal(response.status, 202);

  const responseBody = await response.json() as {
    success?: boolean;
    accepted?: boolean;
    duplicateSafe?: boolean;
  };

  assert.equal(responseBody.success, true);
  assert.equal(responseBody.accepted, true);
  assert.equal(responseBody.duplicateSafe, true);

  const stored = await RazorpayWebhookEvent.findOne({ eventId });

  assert.ok(stored);
  assert.equal(stored.event, "payment.captured");
  assert.equal(stored.paymentId, "pay_http_integration");
  assert.equal(stored.orderId, "order_http_integration");
  assert.equal(stored.status, "pending");
  assert.equal(stored.attempts, 0);
});

test("duplicate webhook delivery returns accepted without duplicate database record", async () => {
  process.env.RAZORPAY_WEBHOOK_SECRET = TEST_SECRET;

  const eventId = newEventId();

  const body = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "pay_duplicate_http",
          order_id: "order_duplicate_http",
        },
      },
    },
  });

  const first = await sendWebhook(body, { eventId });
  const second = await sendWebhook(body, { eventId });

  assert.equal(first.status, 202);
  assert.equal(second.status, 202);

  assert.equal(
    await RazorpayWebhookEvent.countDocuments({ eventId }),
    1,
  );
});
