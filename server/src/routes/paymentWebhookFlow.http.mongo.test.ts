// From the signed Razorpay webhook to the recorded payment, using the real
// endpoint, event store, worker and verification. Only providers are replaced.
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import crypto from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { S3Client } from "@aws-sdk/client-s3";
import dotenv from "dotenv";
import mongoose from "mongoose";
import Payment from "../models/Payment.js";
import RazorpayWebhookEvent from "../models/RazorpayWebhookEvent.js";
import Registration from "../models/Registration.js";
import { MAX_WEBHOOK_ATTEMPTS } from "../services/razorpayWebhookEvent.service.js";
import {
  startRazorpayWebhookWorker,
  stopRazorpayWebhookWorker,
} from "../services/razorpayWebhookWorker.service.js";

dotenv.config();

const uri = process.env.MONGODB_TEST_URI || "";
if (!uri) throw new Error("MONGODB_TEST_URI is required.");
const baseName = new URL(uri).pathname.replace("/", "");
if (!/[_-]test$/i.test(baseName)) {
  throw new Error("Refusing to run outside a dedicated test database.");
}
const databaseName = `${baseName.replace(/[_-]test$/i, "")}_webhook_flow_${process.pid}_test`;

const webhookSecret = "webhook-flow-webhook-test-secret";
const keySecret = "webhook-flow-razorpay-test-secret";
Object.assign(process.env, {
  NODE_ENV: "test", RAZORPAY_WEBHOOK_SECRET: webhookSecret,
  RAZORPAY_KEY_ID: "rzp_test_flow", RAZORPAY_KEY_SECRET: keySecret,
  RESEND_API_KEY: "re_test", WHATSAPP_DRY_RUN: "false", META_WHATSAPP_ACCESS_TOKEN: "test",
  META_WHATSAPP_PHONE_NUMBER_ID: "1", META_WHATSAPP_API_VERSION: "v1",
  R2_ACCOUNT_ID: "test", R2_ACCESS_KEY_ID: "test", R2_SECRET_ACCESS_KEY: "test",
  R2_ENDPOINT: "http://127.0.0.1:9", R2_BUCKET_NAME: "test",
});

let server: Server;
let baseUrl = "";
let port = 0;
let counter = 0;
let messages: string[] = [];
let razorpayWrites = 0;
const remote = new Map<string, Record<string, unknown>>();

const hmac = (secret: string, body: string) => crypto.createHmac("sha256", secret).update(body).digest("hex");
const post = (path: string, body: string, headers: Record<string, string> = {}) =>
  fetch(`${baseUrl}/api/v1/payments${path}`, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body,
  });

const sendEvent = async (event: string, paymentId: string, orderId: string, options: { id?: string; signature?: string } = {}) => {
  const body = JSON.stringify({
    event,
    payload: event === "order.paid"
      ? { order: { entity: { id: orderId } } }
      : { payment: { entity: { id: paymentId, order_id: orderId } } },
  });
  const { status } = await post("/webhook", body, {
    "x-razorpay-event-id": options.id ?? `evt_flow_${++counter}`,
    "x-razorpay-signature": options.signature ?? hmac(webhookSecret, body),
  });
  return status;
};
const browserVerify = (paymentId: string, orderId: string) =>
  post("/verify", JSON.stringify({
    razorpay_order_id: orderId, razorpay_payment_id: paymentId,
    razorpay_signature: hmac(keySecret, `${orderId}|${paymentId}`),
  }));

/** Starts the real worker, which works at once, and waits until it is idle. */
const runWorker = async () => {
  startRazorpayWebhookWorker(port);
  await stopRazorpayWebhookWorker();
};
const makeDue = () =>
  RazorpayWebhookEvent.updateMany({ status: "failed" }, { nextAttemptAt: new Date(0) });

const makeOrder = async () => {
  const number = ++counter;
  const registration = await Registration.create({
    studentName: "Asha", email: `asha${number}@example.com`, phone: "9876543210",
    seminarName: "Seminar", seminarDate: "2099-02-15", seminarTime: "11:00", seminarSlot: "Weekend",
  });
  const orderId = `order_flow_${number}`;
  const record = { registrationId: registration._id, razorpayOrderId: orderId, amount: 99, status: "created" as const };
  return { registration, orderId, record, paymentId: `pay_flow_${number}` };
};
const setRemote = (paymentId: string, orderId: string, status: string, amount = 9900) =>
  remote.set(paymentId, {
    id: paymentId, order_id: orderId, status, amount, currency: "INR", created_at: 1_798_000_000, method: "upi",
  });
const byOrder = async (orderId: string) => (await Payment.findOne({ razorpayOrderId: orderId }).lean())!;

before(async () => {
  await mongoose.connect(uri, { dbName: databaseName, serverSelectionTimeoutMS: 10000 });
  const { app } = await import("../server.js");
  await Promise.all([Payment, Registration, RazorpayWebhookEvent].map((model) => (model as any).init()));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  port = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;

  for (const level of ["log", "warn", "error"] as const) mock.method(console, level, () => {});
  const razorpay = createRequire(__filename)("razorpay/dist/api").prototype;
  for (const method of ["post", "put", "patch", "delete"]) {
    if (razorpay[method]) mock.method(razorpay, method, async () => { razorpayWrites++; return {}; });
  }
  mock.method(razorpay, "get", async ({ url }: any) => {
    const [, kind, id] = url.match(/(orders|payments)\/([^/]+)/);
    if (kind === "orders") return { items: [...remote.values()].filter((item) => item.order_id === id) };
    if (!remote.has(id)) throw new Error("Unknown payment");
    return remote.get(id);
  });
  mock.method(S3Client.prototype, "send", async (command: any) => { command.input.Body?.destroy?.(); return {}; });
  const realFetch = globalThis.fetch;
  mock.method(globalThis, "fetch", async (input: any, init?: any) => {
    const url = String(input?.url ?? input);
    if (url.startsWith(baseUrl)) return realFetch(input, init);
    const email = url.startsWith("https://api.resend.com");
    if (!email && !url.startsWith("https://graph.facebook.com")) throw new Error(`Unexpected request to ${url}`);
    messages.push(email ? "email" : "whatsapp");
    return new Response(JSON.stringify(email ? { id: "email" } : { messages: [{ id: "wamid" }] }), {
      headers: { "content-type": "application/json" },
    });
  });
});

beforeEach(async () => {
  messages = [];
  razorpayWrites = 0;
  remote.clear();
  await Promise.all([Payment, Registration, RazorpayWebhookEvent].map((model) => (model as any).deleteMany({})));
});

after(async () => {
  await stopRazorpayWebhookWorker();
  mock.restoreAll();
  if (server) await new Promise((resolve) => server.close(resolve));
  assert.equal(mongoose.connection.db?.databaseName, databaseName);
  await mongoose.connection.db!.dropDatabase();
  await mongoose.disconnect();
});

test("a valid webhook records the payment without the browser", async () => {
  const { record, orderId, paymentId } = await makeOrder();
  await Payment.create(record);
  setRemote(paymentId, orderId, "captured");
  assert.equal(await sendEvent("payment.captured", paymentId, orderId), 202);
  assert.equal((await byOrder(orderId)).status, "created", "only stored so far");
  await runWorker();
  const saved = await byOrder(orderId);
  assert.deepEqual([saved.status, saved.razorpayPaymentId, saved.amount], ["paid", paymentId, 99]);
  assert.deepEqual(messages.sort(), ["email", "whatsapp"]);
  assert.equal(razorpayWrites, 0);
});

test("an invalid signature stores nothing and changes nothing", async () => {
  const { record, orderId, paymentId } = await makeOrder();
  await Payment.create(record);
  setRemote(paymentId, orderId, "captured");
  for (const signature of ["0".repeat(64), "short", hmac(keySecret, "{}")]) {
    assert.equal(await sendEvent("payment.captured", paymentId, orderId, { signature }), 401);
  }
  await runWorker();
  assert.equal(await RazorpayWebhookEvent.countDocuments(), 0);
  assert.equal((await byOrder(orderId)).status, "created");
});

test("repeated webhooks and the browser record one payment and one receipt", async () => {
  const { record, orderId, paymentId } = await makeOrder();
  await Payment.create(record);
  setRemote(paymentId, orderId, "captured");
  for (let i = 0; i < 3; i++) await sendEvent("payment.captured", paymentId, orderId, { id: "evt_same" });
  assert.equal(await RazorpayWebhookEvent.countDocuments(), 1);
  await sendEvent("order.paid", "", orderId);
  await Promise.all([runWorker(), browserVerify(paymentId, orderId)]);
  // Whoever finds the payment lock taken gets 409 and tries again later.
  for (let i = 0; i < 10 && (await RazorpayWebhookEvent.exists({ status: "failed" })); i++) {
    await makeDue();
    await runWorker();
  }
  const first = await byOrder(orderId);

  // The same payment again, later. updatedAt is shown as the paid date.
  await sendEvent("payment.captured", paymentId, orderId);
  await runWorker();
  const saved = await byOrder(orderId);
  assert.equal(await RazorpayWebhookEvent.countDocuments({ status: "processed" }), 3);
  assert.equal(await Payment.countDocuments(), 1);
  assert.deepEqual([saved.status, saved.duplicateReviewStatus], ["paid", ""]);
  assert.deepEqual(saved.updatedAt, first.updatedAt);
  assert.deepEqual(messages.sort(), ["email", "whatsapp"]);
});

test("events in any order end with the payment recorded", async () => {
  const { record, orderId, paymentId } = await makeOrder();
  await Payment.create(record);
  // Failed attempt, then success. The failure arrives first and last.
  setRemote("pay_attempt", orderId, "failed");
  await sendEvent("payment.failed", "pay_attempt", orderId);
  await runWorker();
  assert.equal((await byOrder(orderId)).status, "failed");

  setRemote(paymentId, orderId, "captured");
  await sendEvent("payment.captured", paymentId, orderId);
  await runWorker();
  await sendEvent("payment.failed", "pay_attempt", orderId);
  await sendEvent("payment.authorized", paymentId, orderId);
  await runWorker();
  const saved = await byOrder(orderId);
  assert.deepEqual([saved.status, saved.razorpayPaymentId], ["paid", paymentId]);
});

test("a webhook that arrives before the order was saved is retried", async () => {
  const { record, orderId, paymentId } = await makeOrder();
  setRemote(paymentId, orderId, "captured");
  await sendEvent("payment.captured", paymentId, orderId);
  await runWorker();
  assert.equal((await RazorpayWebhookEvent.findOne().lean())!.status, "failed");

  await Payment.create(record);
  await makeDue();
  await runWorker();
  assert.equal((await byOrder(orderId)).status, "paid");
});

test("a database failure on arrival returns 503, so Razorpay sends it again", async () => {
  const { record, orderId, paymentId } = await makeOrder();
  await Payment.create(record);
  setRemote(paymentId, orderId, "captured");
  const broken = mock.method(RazorpayWebhookEvent, "updateOne", (async () => {
    throw new Error("database unavailable");
  }) as never);
  const status = await sendEvent("payment.captured", paymentId, orderId, { id: "evt_db" });
  broken.mock.restore();
  assert.equal(status, 503);
  assert.equal(await sendEvent("payment.captured", paymentId, orderId, { id: "evt_db" }), 202);
  await runWorker();
  assert.equal((await byOrder(orderId)).status, "paid");
});

test("a database failure while recording is retried by the worker", async () => {
  const { record, orderId, paymentId } = await makeOrder();
  await Payment.create(record);
  setRemote(paymentId, orderId, "captured");
  await sendEvent("payment.captured", paymentId, orderId);
  const broken = mock.method(Payment, "findOneAndUpdate", (async () => {
    throw new Error("database unavailable");
  }) as never);
  await runWorker();
  broken.mock.restore();
  assert.equal((await byOrder(orderId)).status, "created");
  const event = (await RazorpayWebhookEvent.findOne().lean())!;
  assert.deepEqual([event.status, event.attempts], ["failed", 1]);

  await makeDue();
  await runWorker();
  assert.equal((await byOrder(orderId)).status, "paid");
  assert.deepEqual(messages.sort(), ["email", "whatsapp"]);
});

test("a payment that does not match the order is never recorded, and ends in review", async () => {
  const { record, orderId, paymentId } = await makeOrder();
  await Payment.create(record);
  setRemote(paymentId, orderId, "captured", 100); // 1 rupee instead of 99.
  await sendEvent("payment.captured", paymentId, orderId);
  await runWorker();
  await RazorpayWebhookEvent.updateOne({}, { attempts: MAX_WEBHOOK_ATTEMPTS - 1, nextAttemptAt: new Date(0) });
  await runWorker();
  const event = (await RazorpayWebhookEvent.findOne().lean())!;
  assert.deepEqual([event.status, event.attempts], ["needs_review", MAX_WEBHOOK_ATTEMPTS]);
  await runWorker();
  assert.equal((await byOrder(orderId)).status, "created");
  assert.equal(messages.length, 0);
});

test("a second payment is recorded and flagged, never refunded", async () => {
  const { registration, record, orderId, paymentId } = await makeOrder();
  await Payment.create([record, { ...record, razorpayOrderId: "order_flow_second" }]);
  setRemote(paymentId, orderId, "captured");
  setRemote("pay_flow_second", "order_flow_second", "captured");
  await sendEvent("payment.captured", paymentId, orderId);
  await runWorker();
  const first = await byOrder(orderId);
  for (let i = 0; i < 2; i++) await sendEvent("payment.captured", "pay_flow_second", "order_flow_second");
  await runWorker();

  assert.deepEqual(await byOrder(orderId), first, "the first payment is untouched");
  const second = await byOrder("order_flow_second");
  assert.deepEqual([second.status, second.amount, second.duplicateReviewStatus], ["paid", 99, "pending"]);
  assert.equal(String(second.duplicateOfPaymentId), String(first._id));
  assert.equal(await Payment.countDocuments({ registrationId: registration._id, status: "paid" }), 2);
  assert.equal(razorpayWrites, 0);
});

test("an event left behind by a stopped process is finished after the restart", async () => {
  const { record, orderId, paymentId } = await makeOrder();
  await Payment.create(record);
  setRemote(paymentId, orderId, "captured");
  await sendEvent("payment.captured", paymentId, orderId);
  // The old process had claimed the event when it was killed.
  await RazorpayWebhookEvent.updateOne({}, {
    status: "processing", claimToken: "old-process", attempts: 1, leaseUntil: new Date(Date.now() + 60_000),
  });
  await runWorker();
  assert.equal((await byOrder(orderId)).status, "created", "still claimed");
  await RazorpayWebhookEvent.updateOne({}, { leaseUntil: new Date(Date.now() - 1) });
  await runWorker();
  assert.equal((await byOrder(orderId)).status, "paid");
  assert.equal((await RazorpayWebhookEvent.findOne().lean())!.status, "processed");
});
