import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import dotenv from "dotenv";
import RazorpayWebhookEvent from "../models/RazorpayWebhookEvent.js";
import { createRazorpayWebhookEventService } from "./razorpayWebhookEvent.service.js";

dotenv.config();

const uri = process.env.MONGODB_TEST_URI || "";

if (!uri) {
  throw new Error("MONGODB_TEST_URI is required");
}

const databaseName = new URL(uri).pathname.replace("/", "").split("?")[0];

if (!/[_-]test$/i.test(databaseName)) {
  throw new Error("Refusing to run: database name must end in _test or -test");
}

const service = createRazorpayWebhookEventService(60_000);
const eventIds: string[] = [];

const newEventId = () => {
  const id = `test_webhook_${new mongoose.Types.ObjectId().toHexString()}`;
  eventIds.push(id);
  return id;
};

before(async () => {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  await mongoose.connection.db!.admin().command({ ping: 1 });
  await RazorpayWebhookEvent.init();

  console.log(`Connected to isolated test database: ${databaseName}`);
});

after(async () => {
  if (eventIds.length) {
    await RazorpayWebhookEvent.deleteMany({
      eventId: { $in: eventIds },
    });
  }

  await mongoose.disconnect();
});

test("records a webhook event and does not duplicate it", async () => {
  const eventId = newEventId();

  const first = await service.receive({
    eventId,
    event: "payment.captured",
    paymentId: "pay_test_123",
    orderId: "order_test_123",
  });

  const second = await service.receive({
    eventId,
    event: "payment.captured",
    paymentId: "pay_different",
    orderId: "order_different",
  });

  assert.ok(first);
  assert.ok(second);
  assert.equal(second.eventId, eventId);
  assert.equal(second.paymentId, "pay_test_123");
  assert.equal(await RazorpayWebhookEvent.countDocuments({ eventId }), 1);
});

test("allows only one worker to claim an event at a time", async () => {
  const eventId = newEventId();

  await service.receive({
    eventId,
    event: "payment.captured",
  });

  const results = await Promise.all([
    service.claim(eventId),
    service.claim(eventId),
  ]);

  assert.equal(results.filter((result) => result.status === "claimed").length, 1);
  assert.equal(results.filter((result) => result.status === "busy").length, 1);
});

test("marks an event processed and prevents it from being claimed again", async () => {
  const eventId = newEventId();

  await service.receive({
    eventId,
    event: "payment.captured",
  });

  const claim = await service.claim(eventId);
  assert.equal(claim.status, "claimed");

  if (claim.status !== "claimed") return;

  await service.complete(eventId, claim.claimToken);

  const stored = await RazorpayWebhookEvent.findOne({ eventId });
  assert.equal(stored?.status, "processed");
  assert.ok(stored?.processedAt);

  const nextClaim = await service.claim(eventId);
  assert.equal(nextClaim.status, "processed");
});

test("reclaims an event after its processing lease expires", async () => {
  const eventId = newEventId();

  await service.receive({
    eventId,
    event: "payment.captured",
  });

  const firstClaim = await service.claim(eventId);
  assert.equal(firstClaim.status, "claimed");

  if (firstClaim.status !== "claimed") return;

  await RazorpayWebhookEvent.updateOne(
    { eventId },
    { $set: { leaseUntil: new Date(Date.now() - 1000) } },
  );

  const secondClaim = await service.claim(eventId);
  assert.equal(secondClaim.status, "claimed");

  if (secondClaim.status !== "claimed") return;

  assert.notEqual(secondClaim.claimToken, firstClaim.claimToken);
  assert.equal(secondClaim.event.attempts, 2);
});

test("prevents a stale worker from completing a newer worker's claim", async () => {
  const eventId = newEventId();

  await service.receive({
    eventId,
    event: "payment.captured",
  });

  const oldClaim = await service.claim(eventId);
  assert.equal(oldClaim.status, "claimed");

  if (oldClaim.status !== "claimed") return;

  await RazorpayWebhookEvent.updateOne(
    { eventId },
    { $set: { leaseUntil: new Date(Date.now() - 1000) } },
  );

  const newClaim = await service.claim(eventId);
  assert.equal(newClaim.status, "claimed");

  if (newClaim.status !== "claimed") return;

  await assert.rejects(
    service.complete(eventId, oldClaim.claimToken),
    /claim expired or is no longer owned/,
  );

  await service.complete(eventId, newClaim.claimToken);

  const stored = await RazorpayWebhookEvent.findOne({ eventId });
  assert.equal(stored?.status, "processed");
});

test("retries a failed event with a new claim token", async () => {
  const eventId = newEventId();

  await service.receive({
    eventId,
    event: "payment.captured",
  });

  const firstClaim = await service.claim(eventId);
  assert.equal(firstClaim.status, "claimed");

  if (firstClaim.status !== "claimed") return;

  await service.fail(
    eventId,
    firstClaim.claimToken,
    new Error("Temporary processing failure"),
  );

  const failed = await RazorpayWebhookEvent.findOne({ eventId });
  assert.equal(failed?.status, "failed");
  assert.match(failed?.lastError || "", /Temporary processing failure/);

  const retryClaim = await service.claim(eventId);
  assert.equal(retryClaim.status, "claimed");

  if (retryClaim.status !== "claimed") return;

  assert.notEqual(retryClaim.claimToken, firstClaim.claimToken);
  assert.equal(retryClaim.event.attempts, 2);
});
