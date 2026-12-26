// Stored messages and their retries, dry-run mode, lost webhooks, live-room access and legacy links.
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import crypto from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { S3Client } from "@aws-sdk/client-s3";
import dotenv from "dotenv";
import jwt from "jsonwebtoken";
import { createAdminCookie } from "../../test-utils/adminCookie.js";
import { AccessToken, RoomServiceClient } from "livekit-server-sdk";
import mongoose, { Types } from "mongoose";
import { SEMINAR_STUDENT_COOKIE } from "../../middleware/seminarPortalAuth.middleware.js";
import Automation from "../../models/Automation.js";
import CommunicationLog from "../../models/CommunicationLog.js";
import NotificationJob from "../../models/NotificationJob.js";
import NotificationSettings from "../../models/NotificationSettings.js";
import Payment from "../../models/Payment.js";
import RazorpayWebhookEvent from "../../models/RazorpayWebhookEvent.js";
import Registration from "../../models/Registration.js";
import Seminar from "../../models/Seminar.js";
import SeminarAttendance from "../../models/SeminarAttendance.js";
import SeminarSession from "../../models/SeminarSession.js";
import { reconcileNextOrder } from "../paymentReconciliation.service.js";
import createRazorpayWebhookEventService from "../razorpayWebhookEvent.service.js";
import { linkLegacyRegistrations } from "../seminars/link-legacy.service.js";
import { seedAutomations } from "./automation-defaults.service.js";
import { processDueNotification, queuePaymentFailedEmail } from "./notification-job.service.js";
import { processDueReminder } from "./payment-reminder.service.js";
import { receiptObjectKey } from "./r2.service.js";

dotenv.config();

const uri = process.env.MONGODB_TEST_URI || "";
if (!uri) throw new Error("MONGODB_TEST_URI is required.");
const baseName = new URL(uri).pathname.replace("/", "");
if (!/[_-]test$/i.test(baseName)) throw new Error("Refusing to run outside a dedicated test database.");
const databaseName = `${baseName.replace(/[_-]test$/i, "")}_messages_${process.pid}_test`;

const ORIGIN = "http://localhost:5173";
const keySecret = "messages-razorpay-test-secret";
Object.assign(process.env, {
  NODE_ENV: "test", ADMIN_SESSION_SECRET: "messages-admin-test-secret", ADMIN_FRONTEND_ORIGINS: ORIGIN,
  SEMINAR_STUDENT_SESSION_SECRET: "messages-student-test-secret",
  RAZORPAY_KEY_ID: "rzp_test_messages", RAZORPAY_KEY_SECRET: keySecret, RESEND_API_KEY: "re_test",
  META_WHATSAPP_ACCESS_TOKEN: "test", META_WHATSAPP_PHONE_NUMBER_ID: "1", META_WHATSAPP_API_VERSION: "v1",
  META_WHATSAPP_APP_SECRET: "messages-meta-test-secret",
  R2_ACCOUNT_ID: "test", R2_ACCESS_KEY_ID: "test", R2_SECRET_ACCESS_KEY: "test-r2-secret",
  R2_ENDPOINT: "http://127.0.0.1:9", R2_BUCKET_NAME: "test",
  LIVEKIT_URL: "wss://livekit.invalid", LIVEKIT_API_KEY: "test-api-key", LIVEKIT_API_SECRET: "test-api-secret-test-api-secret",
});

let server: Server;
let baseUrl = "";
let counter = 0;
let emails: { to: string; subject: string; html: string; key: string | null }[] = [];
let whatsapps: any[] = [];
let uploads: any[] = [];
let adminCookie = "";
let emailStatus = 200;
let whatsappStatus = 200;
let whatsappStalls = false;

const request = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const response = await fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: (text.startsWith("{") ? JSON.parse(text) : text) as any };
};
const admin = (method: string, path: string, body?: unknown) => request(method, path, body, {
  origin: ORIGIN,
  cookie: adminCookie,
});
const makeSeminar = (changes: Record<string, unknown> = {}) => Seminar.create({
  title: `Seminar ${++counter}`, date: "2027-02-15", startTime: "11:00", endTime: "13:00", timezone: "Asia/Kolkata",
  startsAt: new Date("2027-02-15T05:30:00Z"), endsAt: new Date("2027-02-15T07:30:00Z"),
  capacity: 10, published: true, registrationOpen: true, ...changes,
});
const register = async (changes: Record<string, unknown> = {}, headers: Record<string, string> = {}) => {
  const seminar = await makeSeminar();
  const n = ++counter;
  const reply = await request("POST", "/registrations", {
    seminarId: String(seminar._id), studentName: `Student ${n}`, email: `student${n}@example.com`, phone: "+919876543210", ...changes,
  }, headers);
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
  return (await Registration.findById(reply.body.registration._id))!;
};
const makePayment = (registration: { _id: unknown; seminar?: unknown }, changes: Record<string, unknown> = {}) =>
  Payment.create({
    registrationId: registration._id, seminar: registration.seminar, razorpayOrderId: `order_msg_${++counter}`, amount: 99, ...changes,
  } as any);
const settings = (changes: Record<string, unknown>) =>
  NotificationSettings.updateOne({}, { $set: changes }, { upsert: true });
const makeDue = () => NotificationJob.updateMany({ status: "pending" }, { nextAttemptAt: new Date(Date.now() - 1000) });
const theJob = async () => (await NotificationJob.findOne().lean())!;
const failed = async () => (await admin("GET", "/notifications/failed")).body;
const verify = (orderId: string, paymentId: string) => request("POST", "/payments/verify", {
  razorpay_order_id: orderId, razorpay_payment_id: paymentId,
  razorpay_signature: crypto.createHmac("sha256", keySecret).update(`${orderId}|${paymentId}`).digest("hex"),
});
const metaWebhook = (id: string, status: string, errors?: unknown[]) => {
  const body = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id, status, errors }] } }] }] });
  const signature = crypto.createHmac("sha256", process.env.META_WHATSAPP_APP_SECRET!).update(body).digest("hex");
  return request("POST", "/notifications/whatsapp/webhook", body, { "x-hub-signature-256": `sha256=${signature}` });
};

before(async () => {
  await mongoose.connect(uri, { dbName: databaseName, serverSelectionTimeoutMS: 10000 });
  const { app } = await import("../../server.js");
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  for (const level of ["log", "warn", "error"] as const) mock.method(console, level, () => {});
  mock.method(createRequire(__filename)("razorpay/dist/api").prototype, "get", async ({ url }: any) => {
    const id = url.split("/").pop();
    const payment = await Payment.findOne({ razorpayOrderId: id.replace("pay", "order") }).lean();
    return { id, order_id: payment?.razorpayOrderId, amount: 9900, currency: "INR", status: "captured", created_at: 1_798_000_000, method: "upi" };
  });
  mock.method(S3Client.prototype, "send", async (command: any) => { uploads.push(command.input); return {}; });
  mock.method(RoomServiceClient.prototype, "listRooms", async () => []);
  mock.method(RoomServiceClient.prototype, "createRoom", async () => ({}));
  const realFetch = globalThis.fetch;
  mock.method(globalThis, "fetch", async (input: any, init?: any) => {
    const url = String(input?.url ?? input);
    if (url.startsWith(baseUrl)) return realFetch(input, init);
    if (url.startsWith("https://api.resend.com")) {
      if (emailStatus !== 200) return Response.json({ name: "error", message: "refused", statusCode: emailStatus }, { status: emailStatus });
      emails.push({ ...JSON.parse(init.body), key: new Headers(init.headers).get("idempotency-key") });
      return Response.json({ id: "email" });
    }
    if (url.startsWith("https://graph.facebook.com")) {
      if (whatsappStalls) throw new DOMException("timed out", "TimeoutError");
      if (whatsappStatus !== 200) return Response.json({ error: { message: "refused", code: 1 } }, { status: whatsappStatus });
      whatsapps.push(JSON.parse(init.body));
      return Response.json({ messages: [{ id: `wamid.${++counter}` }] });
    }
    throw new Error(`Unexpected request to ${url}`);
  });
});

beforeEach(async () => {
  emails = []; whatsapps = []; uploads = [];
  emailStatus = 200; whatsappStatus = 200; whatsappStalls = false;
  process.env.WHATSAPP_DRY_RUN = "false";
  await Promise.all(Object.values(mongoose.models).map((model) => model.deleteMany({})));
  adminCookie = await createAdminCookie();
});

after(async () => {
  mock.restoreAll();
  if (server) await new Promise((resolve) => server.close(resolve));
  if (mongoose.connection.db?.databaseName === databaseName) await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
});

test("a confirmation email that failed is listed, repeated once, and then settled", async () => {
  emailStatus = 500;
  const registration = await register(); // The registration itself succeeds.
  let list = await failed();
  assert.deepEqual([list.total, list.automaticRetries, list.jobs[0].attempts], [1, false, 1]);
  assert.equal(await processDueNotification(), false); // Not due yet.

  emailStatus = 200;
  await makeDue();
  assert.equal(await processDueNotification(), true);
  assert.equal(await processDueNotification(), false);
  assert.deepEqual([emails.length, emails[0].to], [1, registration.email]);
  assert.match(emails[0].key!, new RegExp(`^registration_email:${registration._id}:`));
  assert.equal((await failed()).total, 0);
  assert.equal((await theJob()).status, "sent");
  assert.deepEqual((await CommunicationLog.find().sort({ createdAt: 1 })).map((log) => [log.status, log.attempt]), [["failed", 1], ["sent", 2]]);
});

test("attempts end at the administrator's limit, and the message stays listed for a manual retry", async () => {
  await seedAutomations();
  await Automation.updateOne({ key: "registration_confirmation" }, { maxAttempts: 3 });
  emailStatus = 500;
  await register();
  for (let i = 0; i < 6; i++) { await makeDue(); await processDueNotification(); }
  const job = await theJob();
  assert.deepEqual([job.status, job.attempts, job.nextAttemptAt], ["needs_review", 3, null]);

  assert.equal((await admin("POST", `/notifications/failed/${job._id}/retry`)).status, 502);
  assert.equal((await failed()).total, 1);
  emailStatus = 200;
  assert.equal((await admin("POST", `/notifications/failed/${job._id}/retry`)).status, 200);
  assert.equal((await admin("POST", `/notifications/failed/${job._id}/retry`)).status, 404); // Not sent twice.
  assert.equal(emails.length, 1);
});

test("a rejected address is not tried again, and can be dismissed", async () => {
  emailStatus = 422;
  await register();
  const job = await theJob();
  assert.deepEqual([job.status, job.attempts], ["needs_review", 1]);
  assert.equal((await request("GET", "/notifications/failed")).status, 401);
  assert.equal((await admin("POST", `/notifications/failed/${job._id}/dismiss`)).status, 200);
  assert.equal((await failed()).total, 0);
});

test("messages of cancelled and deleted registrations are not sent", async () => {
  emailStatus = 500;
  const registration = await register();
  await Registration.updateOne({ _id: registration._id }, { status: "cancelled" });
  emailStatus = 200;
  await makeDue();
  await processDueNotification();
  assert.deepEqual([(await theJob()).status, emails.length], ["closed", 0]);
});

test("the WhatsApp confirmation fills the template in the configured order", async () => {
  await seedAutomations();
  await settings({ whatsappEnabled: true, emailEnabled: true });
  await register();
  assert.equal(whatsapps.length, 0); // Paused until an administrator has checked the template.

  await Automation.updateOne({ key: "registration_whatsapp" }, {
    active: true,
    variableMappings: [{ name: "seminar", source: "registration.seminarName" }, { name: "student", source: "registration.studentName" }],
  });
  const registration = await register();
  assert.equal(whatsapps[0].template.name, "starsteps_registration_success");
  assert.deepEqual(whatsapps[0].template.components[0].parameters.map((p: any) => p.text), [registration.seminarName, registration.studentName]);

  process.env.WHATSAPP_DRY_RUN = "true";
  await register();
  assert.equal(whatsapps.length, 1);
  assert.equal((await failed()).total, 0);
});

test("a WhatsApp request without an answer is not repeated automatically", async () => {
  await seedAutomations();
  await settings({ whatsappEnabled: true, emailEnabled: false });
  await Automation.updateOne({ key: "registration_whatsapp" }, { active: true });
  whatsappStalls = true;
  await register();
  assert.deepEqual([(await theJob()).status, (await theJob()).attempts], ["needs_review", 1]);

  // A reminder counts as sent, and its link stays valid.
  const payment = await makePayment(await register(), { reminderNextAt: new Date(Date.now() - 1000) });
  await processDueReminder();
  const saved = (await Payment.findById(payment._id).lean())!;
  assert.deepEqual([saved.reminderCount, saved.reminderFailureCount], [1, 0]);
  assert.match(saved.reminderTokenHash, /^[a-f0-9]{64}$/);
  assert.ok(saved.reminderNextAt! > new Date());
});

test("the payment failure email is optional, waits, and is dropped once the student has paid", async () => {
  await settings({ emailEnabled: true });
  const first = await register();
  await queuePaymentFailedEmail(await makePayment(first, { status: "failed" }));
  assert.equal(await NotificationJob.countDocuments({ kind: "payment_failed_email" }), 0);

  await settings({ "events.paymentFailed": true });
  emails = [];
  const failedPayment = await makePayment(first, { status: "failed" });
  await queuePaymentFailedEmail(failedPayment);
  await queuePaymentFailedEmail(failedPayment); // A repeated webhook plans no second email.
  assert.equal(await processDueNotification(), false);
  await makeDue();
  await processDueNotification();
  assert.deepEqual([emails.length, emails[0].subject], [1, "Payment not completed - Star Steps"]);
  assert.match(emails[0].html, new RegExp(first.seminarName));

  const second = await register();
  emails = [];
  await queuePaymentFailedEmail(await makePayment(second, { status: "failed" }));
  await makePayment(second, { status: "paid", razorpayPaymentId: "pay_done" });
  await makeDue();
  await processDueNotification();
  assert.equal(emails.length, 0);
});

test("in dry-run mode reminders wait without using up attempts, unless reminder emails are on", async () => {
  process.env.WHATSAPP_DRY_RUN = "true";
  const registration = await register();
  const payment = await makePayment(registration, { reminderNextAt: new Date(Date.now() - 1000) });
  assert.equal(await processDueReminder(), false);
  const waiting = (await Payment.findById(payment._id).lean())!;
  assert.deepEqual([waiting.reminderCount, waiting.reminderFailureCount, waiting.remindersStopped], [0, 0, false]);

  await settings({ emailEnabled: true, "events.paymentPending": true });
  emails = [];
  assert.equal(await processDueReminder(), true);
  assert.equal(emails.length, 1);
  const token = emails[0].html.match(/\/pay\/([a-f0-9]{64})"/)![1];
  const sent = (await Payment.findById(payment._id).lean())!;
  assert.equal(sent.reminderTokenHash, crypto.createHash("sha256").update(token).digest("hex"));
  assert.equal(sent.reminderCount, 1);
});

test("one reminder over two channels shares a link and counts once", async () => {
  await settings({ emailEnabled: true, "events.paymentPending": true });
  const payment = await makePayment(await register(), { reminderNextAt: new Date(Date.now() - 1000) });
  emails = [];
  emailStatus = 500; // One working channel is enough.
  await processDueReminder();
  assert.deepEqual([whatsapps.length, emails.length], [1, 0]);
  const saved = (await Payment.findById(payment._id).lean())!;
  assert.deepEqual([saved.reminderCount, saved.reminderFailureCount], [1, 0]);
  assert.deepEqual((await CommunicationLog.find({ automationKey: "payment_reminder" })).map((log) => `${log.channel} ${log.status}`).sort(), ["email failed", "whatsapp submitted"]);
});

test("manual sends use the complete template or explain why nothing was sent", async () => {
  await seedAutomations();
  const registration = await register();
  emails = [];
  const send = (key: string) => admin("POST", `/notifications/automations/${key}/send/${registration._id}`);
  assert.equal((await send("registration_confirmation")).status, 200);
  assert.equal(emails.length, 1);
  assert.equal((await send("payment_reminder")).status, 409); // No order yet.
  await makePayment(registration);
  assert.equal((await send("payment_reminder")).status, 200);
  const button = whatsapps[0].template.components.find((item: any) => item.type === "button");
  assert.match(button.parameters[0].text, /^pay\/[a-f0-9]{64}$/);
  assert.equal((await send("payment_success_receipt")).status, 409);
  process.env.WHATSAPP_DRY_RUN = "true";
  assert.equal((await send("registration_whatsapp")).status, 409);
});

test("in dry-run mode a receipt is emailed, but nothing is uploaded or retried", async () => {
  process.env.WHATSAPP_DRY_RUN = "true";
  const payment = await makePayment(await register());
  assert.equal((await verify(payment.razorpayOrderId, payment.razorpayOrderId.replace("order", "pay"))).status, 200);
  const saved = (await Payment.findById(payment._id).lean())!;
  assert.deepEqual([saved.status, saved.receiptEmailSent, saved.receiptWhatsAppSent, saved.receiptNextAttemptAt], ["paid", true, false, null]);
  assert.deepEqual([uploads.length, whatsapps.length], [0, 0]);
});

test("receipts are stored privately under a name that cannot be guessed", async () => {
  const payment = await makePayment(await register());
  const paymentId = payment.razorpayOrderId.replace("order", "pay");
  await verify(payment.razorpayOrderId, paymentId);
  const [file] = uploads;
  assert.match(file.Key, new RegExp(`^payment-receipts/${paymentId}-[a-f0-9]{32}\\.pdf$`));
  assert.deepEqual([file.ContentType, file.CacheControl, file.ACL], ["application/pdf", "private, no-store", undefined]);
  const link = new URL(whatsapps[0].template.components[0].parameters[0].document.link);
  assert.equal(link.searchParams.get("X-Amz-Expires"), "3600");
  assert.ok(link.searchParams.get("X-Amz-Signature"));
  assert.throws(() => receiptObjectKey("../other", "secret"), /Invalid payment ID/);
});

test("WhatsApp statuses only move forward, and a late failure reopens the receipt", async () => {
  emailStatus = 500;
  const payment = await makePayment(await register());
  await verify(payment.razorpayOrderId, payment.razorpayOrderId.replace("order", "pay"));
  const log = (await CommunicationLog.findOne({ paymentId: payment._id, channel: "whatsapp" }))!;
  const status = async () => (await CommunicationLog.findById(log._id))!.status;
  // Settled, because the receipt arrived over WhatsApp.
  await Payment.updateOne({ _id: payment._id }, { receiptReviewStatus: "resolved", receiptReviewResolution: "receipt_sent", receiptNextAttemptAt: null });

  await metaWebhook(log.providerMessageId!, "sent");
  assert.equal(await status(), "sent");
  await metaWebhook(log.providerMessageId!, "failed", [{ code: 131026, title: "Message undeliverable" }]);
  assert.equal(await status(), "failed");
  const reopened = (await Payment.findById(payment._id).lean())!;
  assert.deepEqual([reopened.status, reopened.receiptWhatsAppSent, reopened.receiptReviewStatus], ["paid", false, "pending"]);

  await CommunicationLog.updateOne({ _id: log._id }, { status: "submitted" });
  await metaWebhook(log.providerMessageId!, "read");
  await metaWebhook(log.providerMessageId!, "delivered");
  assert.equal(await status(), "read");
});

test("a payment whose webhook was lost is found and queued once", async () => {
  const payment = await makePayment(await register());
  let captured: { id: string; status: string }[] = [];
  const run = () => reconcileNextOrder({
    fetchOrderPayments: async () => ({ items: captured }), receive: createRazorpayWebhookEventService().receive,
  });
  assert.equal(await run(), false); // Ten minutes have not passed.
  const makeOrderDue = () => Payment.updateOne({ _id: payment._id }, { reconcileNextAt: new Date(Date.now() - 1000) });
  await makeOrderDue();
  assert.equal(await run(), true);
  assert.equal(await RazorpayWebhookEvent.countDocuments(), 0); // Not paid.
  captured = [{ id: "pay_lost", status: "captured" }];
  for (let i = 0; i < 2; i++) { await makeOrderDue(); await run(); }
  const events = await RazorpayWebhookEvent.find().lean();
  assert.deepEqual(events.map((event) => [event.eventId, event.orderId, event.status]), [["reconcile:pay_lost", payment.razorpayOrderId, "pending"]]);
  assert.equal((await Payment.findById(payment._id))!.status, "created"); // Only the verified path marks it paid.

  for (let i = 0; i < 5; i++) { await makeOrderDue(); await run(); }
  assert.equal((await Payment.findById(payment._id))!.reconcileNextAt, null); // Checks end.
});

test("one Razorpay payment cannot settle two orders", async () => {
  const registration = await register();
  await makePayment(registration, { status: "paid", razorpayPaymentId: "pay_once" });
  await assert.rejects(makePayment(registration, { status: "paid", razorpayPaymentId: "pay_once" }), /E11000/);
  await makePayment(registration);
  await makePayment(registration); // Orders without a payment do not conflict.
});

test("the live room of an unpublished seminar stays closed, and rooms keep their limit", async () => {
  const registration = await register();
  await makePayment(registration, { status: "paid", razorpayPaymentId: "pay_room" });
  const { seminarName, seminarDate, seminarTime, seminarSlot, seminar } = registration;
  const session = (await admin("POST", "/seminar-portal/live/admin/sessions", { seminarName, seminarDate, seminarTime, seminarSlot })).body.session;
  const start = () => admin("POST", `/seminar-portal/live/admin/sessions/${session._id}/start`);
  const token = () => request("POST", "/seminar-portal/live/student/token",
    { registrationId: String(registration._id), sessionId: session._id },
    { cookie: `${SEMINAR_STUDENT_COOKIE}=${jwt.sign({ role: "seminar_student", email: registration.email }, process.env.SEMINAR_STUDENT_SESSION_SECRET!)}` });

  await admin("POST", `/admin/seminars/${seminar}/unpublish`);
  assert.equal((await start()).status, 409);
  await admin("POST", `/admin/seminars/${seminar}/publish`);
  assert.equal((await start()).status, 200);
  assert.equal((await admin("POST", `/admin/seminars/${seminar}/unpublish`)).status, 409); // Live now.

  const claims = jwt.decode((await token()).body.token) as any;
  assert.equal(claims.roomConfig.maxParticipants, 101);
  assert.equal(JSON.parse(claims.metadata).studentId, undefined); // Other participants can read it.
  await Seminar.updateOne({ _id: seminar }, { published: false });
  assert.equal((await token()).status, 404);
});

test("a finished room closes visits whose leave event was lost, and a visit is stored once", async () => {
  const registration = await register();
  const session = await SeminarSession.create({
    seminarName: "S", seminarDate: "d", seminarTime: "t", seminarSlot: "s", roomName: `room-${++counter}`, status: "live",
  });
  const joinedAt = new Date("2027-02-15T05:30:00Z");
  const visit = {
    sessionId: session._id, runId: "run", runNumber: 1, registrationId: registration._id, studentName: "Asha",
    participantIdentity: `student-${registration._id}`, joinedAt,
  };
  await SeminarAttendance.create({ ...visit, joinEventId: "a" });
  await assert.rejects(SeminarAttendance.create({ ...visit, joinEventId: "b" }), /E11000/);
  await SeminarAttendance.create({ ...visit, joinEventId: "later", joinedAt: new Date("2027-02-15T08:00:00Z") });

  const body = JSON.stringify({ event: "room_finished", id: "EV_1", createdAt: String(joinedAt.getTime() / 1000 + 600), room: { name: session.roomName } });
  const signer = new AccessToken(process.env.LIVEKIT_API_KEY!, process.env.LIVEKIT_API_SECRET!, { ttl: "1m" });
  signer.sha256 = crypto.createHash("sha256").update(body).digest("base64");
  assert.equal((await request("POST", "/seminar-portal/live/webhook", body, { authorization: await signer.toJwt() })).status, 200);
  const visits = await SeminarAttendance.find().sort({ joinedAt: 1 }).lean();
  assert.deepEqual(visits.map((item) => [item.status, item.durationSeconds]), [["left", 600], ["joined", 0]]);
});

test("legacy registrations are linked only on request, within the seats, and payments keep their values", async () => {
  const group = { seminarName: "Typed", seminarDate: "2027-02-15", seminarTime: "11:00", seminarSlot: "Weekend" };
  const legacy = (student: Types.ObjectId) => Registration.create({ ...group, student, trackingId: `T${++counter}`, studentName: "Old", email: "old@example.com", phone: "9876543210" });
  const student = new Types.ObjectId();
  const one = await legacy(student);
  await legacy(student); // The same student twice: only one can move.
  await legacy(new Types.ObjectId());
  const payment = await makePayment(one, { status: "paid", razorpayPaymentId: "pay_legacy" });
  const before = (await Payment.findById(payment._id).lean())!;

  const small = await makeSeminar({ capacity: 1 });
  await assert.rejects(linkLegacyRegistrations(String(small._id), group, true), /Not enough seats/);
  const seminar = await makeSeminar();
  const preview = await linkLegacyRegistrations(String(seminar._id), group, false);
  assert.deepEqual([preview.found, preview.linked, preview.skipped.length], [3, 2, 1]);
  assert.equal(await Registration.countDocuments({ seminar: { $ne: null } }), 0);

  await linkLegacyRegistrations(String(seminar._id), group, true);
  const moved = (await Registration.findById(one._id).lean())!;
  assert.deepEqual([String(moved.seminar), moved.seminarName], [String(seminar._id), seminar.title]);
  const { seminar: reference, ...rest } = (await Payment.findById(payment._id).lean())!;
  assert.equal(String(reference), String(seminar._id));
  assert.deepEqual({ ...rest }, { ...before });
});

test("the readiness check covers the database, and one network cannot register without limit", async () => {
  assert.equal((await request("GET", "/health/ready")).status, 200);
  const from = (address: string) => ({ "x-forwarded-for": address });
  const attempt = (address: string) => request("POST", "/registrations", { email: "one@example.com" }, from(address));
  const statuses = await Promise.all(Array.from({ length: 25 }, () => attempt("203.0.113.5")));
  assert.equal(statuses.filter((reply) => reply.status === 429).length, 5);
  await register({}, from("203.0.113.5")); // Another family in the same school is not affected.
});
