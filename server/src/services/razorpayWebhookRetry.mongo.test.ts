// Events that cannot be processed must not hold up real payments.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import dotenv from "dotenv";
import mongoose from "mongoose";
import RazorpayWebhookEvent from "../models/RazorpayWebhookEvent.js";
import createRazorpayWebhookEventService, {
  MAX_WEBHOOK_ATTEMPTS,
  webhookRetryDelayMs,
} from "./razorpayWebhookEvent.service.js";
import { createRazorpayWebhookWorker } from "./razorpayWebhookWorker.service.js";

dotenv.config();

const uri = process.env.MONGODB_TEST_URI || "";
if (!uri) throw new Error("MONGODB_TEST_URI is required.");
const baseName = new URL(uri).pathname.replace("/", "");
if (!/[_-]test$/i.test(baseName)) {
  throw new Error("Refusing to run outside a dedicated test database.");
}
const databaseName = `${baseName.replace(/[_-]test$/i, "")}_webhook_retry_${process.pid}_test`;

const events = createRazorpayWebhookEventService();
let reconciled: string[] = [];
/** Remote status by payment ID. A missing payment is a provider error. */
let remote: Record<string, string> = {};

// Uses the production query (listDue), not a copy of it.
const worker = createRazorpayWebhookWorker({
  events,
  listPendingEvents: () => events.listDue(20),
  fetchPayment: async (id) => {
    if (!remote[id]) throw new Error("Payment not found at Razorpay");
    return { id, order_id: `order_${id}`, status: remote[id] };
  },
  fetchOrderPayments: async () => ({ items: [] }),
  reconcileCapturedPayment: async (id) => { reconciled.push(id); },
  markPaymentFailed: async () => undefined,
  logError: () => undefined,
});

const receive = (id: string, event = "payment.captured") =>
  events.receive({ eventId: `evt_${id}`, event, paymentId: id, orderId: `order_${id}` });
const load = async (id: string) =>
  (await RazorpayWebhookEvent.findOne({ eventId: `evt_${id}` }).lean())!;
const makeDue = () =>
  RazorpayWebhookEvent.updateMany({ status: "failed" }, { $set: { nextAttemptAt: new Date(0) } });

before(async () => {
  await mongoose.connect(uri, { dbName: databaseName, serverSelectionTimeoutMS: 10000 });
  await RazorpayWebhookEvent.init();
});
beforeEach(async () => {
  reconciled = [];
  remote = {};
  await RazorpayWebhookEvent.deleteMany({});
});
after(async () => {
  if (mongoose.connection.db?.databaseName === databaseName) {
    await mongoose.connection.db.dropDatabase();
  }
  await mongoose.disconnect();
});

test("retry delays start at 5 seconds, double, and stop at 1 hour", () => {
  assert.deepEqual([1, 2, 3, 10, 11, 20, 5000].map(webhookRetryDelayMs), [
    5_000, 10_000, 20_000, 2_560_000, 3_600_000, 3_600_000, 3_600_000,
  ]);
  let total = 0;
  for (let attempt = 1; attempt < MAX_WEBHOOK_ATTEMPTS; attempt++) total += webhookRetryDelayMs(attempt);
  assert.ok(total > 10 * 3_600_000 && total < 11 * 3_600_000);
});

test("45 failing events do not hold up a later real payment", async () => {
  for (let i = 0; i < 45; i++) await receive(`bad${i}`);
  await worker.processPendingEvents();
  await receive("good");
  remote.good = "captured";
  // Even if every failed event is due again, the new one is next.
  await makeDue();
  // The unprocessed bad events are older and also new, so allow for both batches.
  for (let run = 0; run < 2; run++) await worker.processPendingEvents();
  assert.deepEqual(reconciled, ["good"]);
  assert.equal((await load("good")).status, "processed");
});

test("a new event is taken before older failed events that are due", async () => {
  for (let i = 0; i < 20; i++) await receive(`bad${i}`);
  await worker.processPendingEvents();
  await makeDue();
  await receive("good");
  assert.equal((await events.listDue(20))[0].eventId, "evt_good");
});

test("a failed event waits before it is tried again, then recovers", async () => {
  await receive("slow");
  const started = Date.now();
  await worker.processPendingEvents();
  const failed = await load("slow");
  assert.equal(failed.status, "failed");
  const wait = failed.nextAttemptAt!.getTime() - started;
  assert.ok(wait >= 5_000 && wait < 8_000, `waits ${wait} ms`);

  remote.slow = "captured";
  await worker.processPendingEvents();
  assert.equal((await load("slow")).attempts, 1);
  assert.deepEqual(reconciled, []);

  await makeDue();
  await worker.processPendingEvents();
  assert.equal((await load("slow")).status, "processed");
  assert.deepEqual(reconciled, ["slow"]);
});

test("after 20 attempts the event is kept for review and no longer tried", async () => {
  await receive("dead");
  for (let i = 0; i < MAX_WEBHOOK_ATTEMPTS + 3; i++) {
    await makeDue();
    await worker.processPendingEvents();
  }
  const event = await load("dead");
  assert.equal(event.status, "needs_review");
  assert.equal(event.attempts, MAX_WEBHOOK_ATTEMPTS);
  assert.match(event.lastError || "", /not found at Razorpay/);
  assert.equal((await events.claim("evt_dead")).status, "busy");
  // Razorpay sending the same event again does not restart it.
  await receive("dead");
  assert.equal((await load("dead")).status, "needs_review");
  assert.deepEqual(await events.listDue(20), []);
});

test("a refunded payment goes to review at once and is not marked paid", async () => {
  remote.refund = "refunded";
  await receive("refund");
  await worker.processPendingEvents();
  const event = await load("refund");
  assert.equal(event.status, "needs_review");
  assert.equal(event.attempts, 1);
  assert.deepEqual(reconciled, []);
});

test("an administrator's retry runs once and leaves a record", async () => {
  remote.fix = "refunded";
  await receive("fix");
  await worker.processPendingEvents();
  const { _id } = await load("fix");

  remote.fix = "captured";
  const replies = await Promise.all([1, 2, 3].map(() => events.retry(String(_id))));
  assert.equal(replies.filter(Boolean).length, 1);
  await worker.processPendingEvents();
  const event = await load("fix");
  assert.equal(event.status, "processed");
  assert.equal(event.manualRetryCount, 1);
  assert.ok(event.lastManualRetryAt);
  assert.equal(await events.retry(String(_id)), false);
});

test("events stored before this change are still processed", async () => {
  remote.old = "captured";
  await RazorpayWebhookEvent.collection.insertOne({
    eventId: "evt_old", event: "payment.captured", paymentId: "old", orderId: "order_old",
    status: "failed", attempts: 7000, receivedAt: new Date(0), leaseUntil: null,
  });
  await worker.processPendingEvents();
  assert.equal((await load("old")).status, "processed");
});

test("a stale worker cannot record a failure for a newer claim", async () => {
  await receive("stale");
  const old = await events.claim("evt_stale");
  await RazorpayWebhookEvent.updateOne({ eventId: "evt_stale" }, { leaseUntil: new Date(0) });
  await events.claim("evt_stale");
  assert.equal(old.status, "claimed");
  if (old.status === "claimed") await events.fail("evt_stale", old.claimToken, new Error("late"));
  assert.equal((await load("stale")).status, "processing");
});
