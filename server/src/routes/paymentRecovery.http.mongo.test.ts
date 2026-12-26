// Replaced orders, duplicate payments and the administrator's payment reviews.
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import crypto from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import dotenv from "dotenv";
import jwt from "jsonwebtoken";
import { createAdminCookie } from "../test-utils/adminCookie.js";
import mongoose from "mongoose";
import Payment from "../models/Payment.js";
import RazorpayWebhookEvent from "../models/RazorpayWebhookEvent.js";
import Registration from "../models/Registration.js";
import { flagDuplicatePayment } from "../services/duplicatePayment.service.js";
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
const databaseName = `${baseName.replace(/[_-]test$/i, "")}_payment_recovery_${process.pid}_test`;

const ORIGIN = "http://localhost:5173";
const adminSecret = "payment-recovery-admin-http-test-secret";
const keySecret = "payment-recovery-razorpay-test-secret";
Object.assign(process.env, {
  NODE_ENV: "test",
  ADMIN_SESSION_SECRET: adminSecret,
  ADMIN_FRONTEND_ORIGINS: ORIGIN,
  RAZORPAY_KEY_ID: "rzp_test_recovery",
  RAZORPAY_KEY_SECRET: keySecret,
  // Receipts fail at once instead of reaching a provider.
  RESEND_API_KEY: "",
  META_WHATSAPP_ACCESS_TOKEN: "",
  WHATSAPP_DRY_RUN: "true",
  R2_BUCKET_NAME: "",
});

let server: Server;
let baseUrl = "";
let counter = 0;
let failOrders = false;
let providerWrites: string[] = [];
let orderReceipts: string[] = [];
const orders = new Map<string, { status: string; amount: number }>();
const payments = new Map<string, any>();

const request = async (
  method: string, path: string, body?: unknown, headers: Record<string, string> = {}
) => {
  const response = await fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as any };
};
let adminCookie = ""; // Set before every test.
const cookie = (role = "admin") =>
  role === "admin" ? adminCookie : `starsteps_admin_session=${jwt.sign({ role }, adminSecret, { expiresIn: "5m" })}`;
const admin = () => ({ cookie: cookie(), origin: ORIGIN });

const makeRegistration = () =>
  Registration.create({
    studentName: `Student ${++counter}`, email: `s${counter}@example.com`, phone: "9876543210",
    seminarName: "Seminar", seminarDate: "2027-02-15", seminarTime: "11:00", seminarSlot: "Weekend",
  });
const createOrder = async (registrationId: unknown) =>
  (await request("POST", "/payments/create-order", { registrationId: String(registrationId) })).body;

/** Gives the order a WhatsApp link, as the reminder job does. */
const giveLink = async (orderId: string) => {
  const token = crypto.randomBytes(32).toString("hex");
  await Payment.updateOne({ razorpayOrderId: orderId }, {
    reminderTokenHash: crypto.createHash("sha256").update(token).digest("hex"),
    reminderCount: 2,
    reminderFailureCount: 3,
  });
  return token;
};
const resume = (token: string) => request("POST", `/payments/resume/${token}/create-order`, {});

const attemptFailed = (orderId: string) => {
  orders.get(orderId)!.status = "attempted";
  payments.set(`pay_failed_${orderId}`, { order_id: orderId, status: "failed" });
};
const pay = (orderId: string, paymentId = `pay_${orderId}`) => {
  payments.set(paymentId, {
    order_id: orderId, status: "captured", amount: orders.get(orderId)!.amount,
    currency: "INR", created_at: 1_798_000_000, method: "upi",
  });
  return request("POST", "/payments/verify", {
    razorpay_order_id: orderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: crypto.createHmac("sha256", keySecret).update(`${orderId}|${paymentId}`).digest("hex"),
  });
};
const byOrder = async (orderId: string) => (await Payment.findOne({ razorpayOrderId: orderId }).lean())!;

/** An order with a failed attempt, replaced through the WhatsApp link. */
const replacedOrder = async () => {
  const registration = await makeRegistration();
  const { orderId: oldOrder } = await createOrder(registration._id);
  const token = await giveLink(oldOrder);
  attemptFailed(oldOrder);
  const reply = await resume(token);
  assert.equal(reply.status, 200);
  return { registration, oldOrder, newOrder: reply.body.orderId as string, reply, token };
};

before(async () => {
  await mongoose.connect(uri, { dbName: databaseName, serverSelectionTimeoutMS: 10000 });
  const { app } = await import("../server.js");
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const razorpay = createRequire(__filename)("razorpay/dist/api").prototype;
  mock.method(razorpay, "post", async ({ url, data }: any) => {
    providerWrites.push(url);
    orderReceipts.push(data.receipt);
    if (failOrders) throw new Error("Simulated Razorpay failure");
    const id = `order_recovery_${++counter}`;
    orders.set(id, { status: "created", amount: data.amount });
    return { id, amount: data.amount, currency: "INR", status: "created" };
  });
  mock.method(razorpay, "get", async ({ url }: any) => {
    const [, kind, id, list] = url.match(/(orders|payments)\/([^/]+)(\/payments)?$/);
    if (kind === "payments") return { id, ...payments.get(id) };
    if (!list) return { id, currency: "INR", ...orders.get(id) };
    return { items: [...payments.values()].filter((item) => item.order_id === id) };
  });
});

beforeEach(async () => {
  failOrders = false;
  providerWrites = [];
  orderReceipts = [];
  orders.clear();
  payments.clear();
  await Promise.all(Object.values(mongoose.models).map((model) => model.deleteMany({})));
  adminCookie = await createAdminCookie();
});

after(async () => {
  mock.restoreAll();
  if (server) await new Promise((resolve) => server.close(resolve));
  if (mongoose.connection.db?.databaseName === databaseName) {
    await mongoose.connection.db.dropDatabase();
  }
  await mongoose.disconnect();
});

test("both order requests send a receipt that Razorpay accepts", async () => {
  const { registration, oldOrder } = await replacedOrder();
  assert.equal(orderReceipts.length, 2);
  assert.ok(orderReceipts.every((receipt) => receipt.length <= 40 && /^[a-z0-9_]+$/.test(receipt)));
  assert.equal(new Set(orderReceipts).size, 2);
  assert.ok(orderReceipts[0].startsWith(`sem_${String(registration._id)}_`));
  assert.ok(orderReceipts[1].startsWith(`res_${String((await byOrder(oldOrder))._id)}_`));
});

test("a new order from the website keeps the number of reminders already sent", async () => {
  const registration = await makeRegistration();
  const { orderId } = await createOrder(registration._id);
  await giveLink(orderId);
  attemptFailed(orderId);
  const { orderId: next } = await createOrder(registration._id);
  assert.notEqual(next, orderId);
  assert.equal((await byOrder(next)).reminderCount, 2);
});

test("replacing an order keeps the old record and activates the new one", async () => {
  const { registration, oldOrder, newOrder, reply, token } = await replacedOrder();
  assert.notEqual(newOrder, oldOrder);
  assert.equal(reply.body.reused, false);
  assert.equal(reply.body.amount, 9900);
  assert.equal(await Payment.countDocuments({ registrationId: registration._id }), 2);

  const old = await byOrder(oldOrder);
  assert.deepEqual(
    [old.status, old.amount, old.orderSuperseded, old.remindersStopped, old.reminderNextAt],
    ["created", 99, true, true, null]
  );
  const active = await byOrder(newOrder);
  assert.deepEqual(
    [active.status, active.amount, active.orderSuperseded, active.remindersStopped],
    ["created", 99, false, false]
  );
  assert.ok(active.reminderNextAt! > new Date());
  // Earlier reminders and failures still count towards the limits.
  assert.deepEqual([active.reminderCount, active.reminderFailureCount], [2, 3]);

  assert.equal((await resume(token)).status, 410);
  const again = await createOrder(registration._id);
  assert.deepEqual([again.reused, again.orderId], [true, newOrder]);
});

test("the link still works after Razorpay reported the attempt as failed", async () => {
  const registration = await makeRegistration();
  const { orderId } = await createOrder(registration._id);
  const token = await giveLink(orderId);
  attemptFailed(orderId);
  await Payment.updateOne({ razorpayOrderId: orderId }, { status: "failed" });

  // A provider outage gives the link back.
  failOrders = true;
  assert.equal((await resume(token)).status, 500);
  failOrders = false;
  // The answer is sent just before the payment lock is released.
  while ((await Registration.findById(registration._id))?.paymentOrderLockToken) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  const reply = await resume(token);
  assert.equal(reply.status, 200);
  assert.notEqual(reply.body.orderId, orderId);
  assert.equal((await byOrder(orderId)).status, "failed");
  assert.equal((await pay(reply.body.orderId)).status, 200);
  assert.equal((await resume(token)).status, 410);
});

test("the replacement keeps the original amount after a fee change", async () => {
  const registration = await makeRegistration();
  const { orderId } = await createOrder(registration._id);
  const token = await giveLink(orderId);
  attemptFailed(orderId);
  await request("PUT", "/payments/settings", { seminarFee: 250 }, admin());
  const reply = await resume(token);
  assert.equal(reply.body.amount, 9900);
  assert.equal((await byOrder(reply.body.orderId)).amount, 99);
  assert.equal((await byOrder(orderId)).amount, 99);
});

test("a late capture on the replaced order is recorded as paid", async () => {
  const { registration, oldOrder, newOrder } = await replacedOrder();
  assert.equal((await pay(oldOrder)).status, 200);
  assert.equal((await byOrder(oldOrder)).status, "paid");
  const other = await byOrder(newOrder);
  assert.equal(other.status, "created");
  assert.equal(other.remindersStopped, true);
  assert.equal(await Payment.countDocuments({ duplicateReviewStatus: "pending" }), 0);
  const blocked = await request("POST", "/payments/create-order", { registrationId: String(registration._id) });
  assert.equal(blocked.status, 409);
});

test("an order without an attempt is reused, without a second record", async () => {
  const registration = await makeRegistration();
  const { orderId } = await createOrder(registration._id);
  const reply = await resume(await giveLink(orderId));
  assert.deepEqual([reply.status, reply.body.orderId, reply.body.reused], [200, orderId, true]);
  assert.equal(await Payment.countDocuments(), 1);
  const payment = await byOrder(orderId);
  assert.deepEqual([payment.orderSuperseded, payment.remindersStopped], [false, false]);
  assert.ok(payment.reminderNextAt);
});

test("the link still works after Razorpay or the database fails", async () => {
  const registration = await makeRegistration();
  const { orderId } = await createOrder(registration._id);
  const token = await giveLink(orderId);
  attemptFailed(orderId);

  failOrders = true;
  assert.equal((await resume(token)).status, 500);
  failOrders = false;

  const failing = mock.method(Payment, "create", async () => { throw new Error("Simulated database failure"); });
  const reply = await resume(token);
  failing.mock.restore();
  assert.equal(reply.status, 500);
  assert.equal(await Payment.countDocuments(), 1);
  assert.equal((await byOrder(orderId)).orderSuperseded, false);

  assert.equal((await resume(token)).status, 200);
  assert.equal(await Payment.countDocuments(), 2);
});

test("opening the link several times at once creates one replacement", async () => {
  const registration = await makeRegistration();
  const { orderId } = await createOrder(registration._id);
  const token = await giveLink(orderId);
  attemptFailed(orderId);
  const replies = await Promise.all([1, 2, 3, 4].map(() => resume(token)));
  assert.equal(replies.filter((reply) => reply.status === 200).length, 1);
  assert.ok(replies.every((reply) => [200, 409, 410].includes(reply.status)));
  assert.equal(await Payment.countDocuments(), 2);
  assert.equal(await Payment.countDocuments({ orderSuperseded: false }), 1);
});

test("a second paid order is flagged once and no money is moved", async () => {
  const { oldOrder, newOrder } = await replacedOrder();
  assert.equal((await pay(newOrder)).status, 200);
  const first = await byOrder(newOrder);
  providerWrites = [];

  const second = await pay(oldOrder);
  assert.equal(second.status, 200);
  assert.equal(second.body.confirmation.status, "paid");
  const flagged = await byOrder(oldOrder);
  assert.deepEqual(
    [flagged.status, flagged.amount, flagged.duplicateReviewStatus, String(flagged.duplicateOfPaymentId)],
    ["paid", 99, "pending", String(first._id)]
  );
  assert.ok(flagged.duplicateFlaggedAt);

  // Repeats, in both orders, change nothing: only one of the two is flagged.
  await pay(oldOrder);
  await pay(newOrder);
  assert.equal((await byOrder(newOrder)).duplicateReviewStatus, "");
  assert.equal((await byOrder(newOrder)).status, "paid");
  assert.equal((await byOrder(newOrder)).amount, first.amount);
  assert.deepEqual((await byOrder(oldOrder)).duplicateFlaggedAt, flagged.duplicateFlaggedAt);
  assert.deepEqual(providerWrites, []);
});

test("verifying one payment repeatedly is not a duplicate", async () => {
  const registration = await makeRegistration();
  const { orderId } = await createOrder(registration._id);
  await Promise.all([pay(orderId), pay(orderId), pay(orderId)]);
  assert.equal((await pay(orderId)).status, 200);
  assert.equal(await Payment.countDocuments({ status: "paid" }), 1);
  assert.equal(await Payment.countDocuments({ duplicateReviewStatus: { $ne: "" } }), 0);
});

test("a flag missed because of a failure is added by the next verification", async () => {
  const { oldOrder, newOrder } = await replacedOrder();
  await pay(newOrder);
  const realUpdate = Payment.updateOne.bind(Payment);
  const failing = mock.method(Payment, "updateOne", (filter: any, update: any, options: any) => {
    if (update?.$set?.duplicateReviewStatus) throw new Error("Simulated flag failure");
    return realUpdate(filter, update, options);
  });
  const reply = await pay(oldOrder);
  failing.mock.restore();
  assert.equal(reply.status, 200);
  assert.equal((await byOrder(oldOrder)).status, "paid");
  assert.equal((await byOrder(oldOrder)).duplicateReviewStatus, "");
  await pay(oldOrder);
  assert.equal((await byOrder(oldOrder)).duplicateReviewStatus, "pending");
});

test("flagging changes only the audit fields, and unpaid orders are never flagged", async () => {
  const registrationId = new mongoose.Types.ObjectId();
  const make = (status: "paid" | "created", extra = {}) =>
    Payment.create({ registrationId, razorpayOrderId: `order_${++counter}`, amount: 99, status, ...extra });
  await make("paid");
  const second = await make("paid", { razorpayPaymentId: "pay_second" });
  const pending = await make("created");
  assert.equal(await flagDuplicatePayment(pending), false);

  const beforeFlag = (await Payment.findById(second._id).lean()) as any;
  assert.equal(await flagDuplicatePayment(second), true);
  assert.equal(await flagDuplicatePayment(second), false);
  const afterFlag = (await Payment.findById(second._id).lean()) as any;
  const changed = Object.keys(afterFlag).filter(
    (key) => JSON.stringify(afterFlag[key]) !== JSON.stringify(beforeFlag[key])
  );
  assert.deepEqual(changed.sort(), ["duplicateFlaggedAt", "duplicateOfPaymentId", "duplicateReviewStatus"]);
});

test("an administrator records one outcome, which cannot be changed", async () => {
  const { registration, oldOrder, newOrder } = await replacedOrder();
  await pay(newOrder);
  await pay(oldOrder);
  providerWrites = [];
  const flagged = await byOrder(oldOrder);

  const list = await request("GET", "/payments/duplicate-payments", undefined, { cookie: cookie() });
  assert.equal(list.body.duplicates.length, 1);
  assert.equal(list.body.duplicates[0].registrationId.studentName, registration.studentName);
  assert.equal(list.body.duplicates[0].duplicateOfPaymentId.razorpayPaymentId, `pay_${newOrder}`);
  assert.equal(list.body.duplicates[0].reminderTokenHash, undefined);

  const path = `/payments/duplicate-payments/${flagged._id}/resolve`;
  for (const body of [
    {}, { resolution: "refunded_manually" }, { resolution: "refunded_manually", note: "  " },
    { resolution: "refund_now", note: "x" }, { resolution: "refunded_manually", note: "x".repeat(501) },
    { resolution: "refunded_manually", note: { $ne: "" } },
    { resolution: "refunded_manually", note: "x", status: "failed" },
  ]) assert.equal((await request("POST", path, body, admin())).status, 400);

  const replies = await Promise.all([
    request("POST", path, { resolution: "refunded_manually", note: "rfnd_1" }, admin()),
    request("POST", path, { resolution: "no_refund_needed", note: "other" }, admin()),
  ]);
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 404]);
  const resolved = (await byOrder(oldOrder)) as any;
  assert.equal(resolved.duplicateReviewStatus, "resolved");
  assert.match(resolved.duplicateResolvedBy, /^admin:[a-f0-9]{24}$/);
  assert.ok(resolved.duplicateResolvedAt && resolved.duplicateResolutionNote);
  assert.deepEqual(
    [resolved.status, resolved.amount, resolved.razorpayPaymentId, resolved.updatedAt],
    [flagged.status, flagged.amount, flagged.razorpayPaymentId, flagged.updatedAt]
  );
  await pay(oldOrder);
  await pay(newOrder);
  assert.equal(await Payment.countDocuments({ duplicateReviewStatus: "pending" }), 0);
  assert.deepEqual(providerWrites, []);
});

test("a duplicate stays listed after its registration is deleted", async () => {
  const { registration, oldOrder, newOrder } = await replacedOrder();
  await pay(newOrder);
  await Registration.deleteOne({ _id: registration._id });
  assert.equal((await pay(oldOrder)).status, 200);
  const list = await request("GET", "/payments/duplicate-payments", undefined, { cookie: cookie() });
  assert.equal(list.body.duplicates.length, 1);
  assert.equal(list.body.duplicates[0].registrationId, null);
});

test("the running worker records a payment although 20 older events keep failing", async () => {
  // Captured at Razorpay, but the order was not created by this application.
  payments.set("pay_foreign", { order_id: "order_foreign", status: "captured", amount: 100, currency: "INR" });
  await RazorpayWebhookEvent.insertMany(Array.from({ length: 20 }, (_, i) => ({
    eventId: `evt_foreign_${i}`, event: "payment.captured", paymentId: "pay_foreign",
    orderId: "order_foreign", status: "failed", attempts: 1,
    receivedAt: new Date(i), nextAttemptAt: new Date(i),
  })));
  const { oldOrder } = await replacedOrder();
  payments.set("pay_late", {
    order_id: oldOrder, status: "captured", amount: 9900, currency: "INR", created_at: 1_798_000_000, method: "upi",
  });
  await RazorpayWebhookEvent.create({
    eventId: "evt_late", event: "payment.captured", paymentId: "pay_late", orderId: oldOrder,
  });

  startRazorpayWebhookWorker(Number(new URL(baseUrl).port));
  // Waits for the first run, which starts at once, to finish.
  await stopRazorpayWebhookWorker();

  assert.equal((await byOrder(oldOrder)).status, "paid");
  assert.equal((await RazorpayWebhookEvent.findOne({ eventId: "evt_late" }))?.status, "processed");
  const foreign = await RazorpayWebhookEvent.findOne({ eventId: "evt_foreign_0" });
  assert.deepEqual([foreign?.status, foreign?.attempts], ["failed", 2]);
  assert.ok(foreign!.nextAttemptAt! > new Date());
});

test("events needing review are listed and retried once", async () => {
  const event = await RazorpayWebhookEvent.create({
    eventId: "evt_review", event: "payment.captured", paymentId: "pay_x", orderId: "order_x",
    status: "needs_review", attempts: 20, lastError: "Payment order not found",
  });
  await RazorpayWebhookEvent.create({ eventId: "evt_other", event: "payment.captured", status: "failed" });
  const list = await request("GET", "/payments/webhook-reviews", undefined, { cookie: cookie() });
  assert.equal(list.body.total, 1);
  assert.equal(list.body.events[0].lastError, "Payment order not found");
  assert.equal(list.body.events[0].claimToken, undefined);

  const path = `/payments/webhook-reviews/${event._id}/retry`;
  const replies = await Promise.all([1, 2].map(() => request("POST", path, {}, admin())));
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 404]);
  const stored = await RazorpayWebhookEvent.findById(event._id);
  assert.deepEqual([stored?.status, stored?.attempts, stored?.manualRetryCount], ["pending", 0, 1]);
  assert.equal((await request("POST", "/payments/webhook-reviews/bad/retry", {}, admin())).status, 400);
});

test("review endpoints need an administrator and an allowed origin", async () => {
  const id = new mongoose.Types.ObjectId();
  const posts = [`/payments/duplicate-payments/${id}/resolve`, `/payments/webhook-reviews/${id}/retry`];
  for (const path of ["/payments/duplicate-payments", "/payments/webhook-reviews"]) {
    assert.equal((await request("GET", path)).status, 401);
    assert.equal((await request("GET", path, undefined, { cookie: cookie("seminar_student") })).status, 401);
  }
  for (const path of posts) {
    assert.equal((await request("POST", path, {}, { origin: ORIGIN })).status, 401);
    assert.equal((await request("POST", path, {}, { cookie: cookie(), origin: "https://evil.example" })).status, 403);
    assert.equal((await request("POST", path, {}, { cookie: cookie() })).status, 403);
  }
});
