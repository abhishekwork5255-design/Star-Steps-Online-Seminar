// How often a payment reminder is sent, and what ends the reminders.
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import dotenv from "dotenv";
import mongoose from "mongoose";
import Automation from "../../models/Automation.js";
import CommunicationLog from "../../models/CommunicationLog.js";
import Payment from "../../models/Payment.js";
import Registration from "../../models/Registration.js";
import {
  getSeminarStart,
  processDueReminder,
  startPaymentReminderScheduler,
  stopPaymentReminderScheduler,
} from "./payment-reminder.service.js";

dotenv.config();

const uri = process.env.MONGODB_TEST_URI || "";
if (!uri) throw new Error("MONGODB_TEST_URI is required.");
const baseName = new URL(uri).pathname.replace("/", "");
if (!/[_-]test$/i.test(baseName)) {
  throw new Error("Refusing to run outside a dedicated test database.");
}
const databaseName = `${baseName.replace(/[_-]test$/i, "")}_reminder_limits_${process.pid}_test`;

Object.assign(process.env, {
  WHATSAPP_DRY_RUN: "false", META_WHATSAPP_ACCESS_TOKEN: "test",
  META_WHATSAPP_PHONE_NUMBER_ID: "1", META_WHATSAPP_API_VERSION: "v1",
});

let sent = 0;
let failing = false;
let onSend: () => Promise<void> = async () => {};
let counter = 0;

const makeDue = async (
  registration: Record<string, unknown> = {},
  payment: Record<string, unknown> = {}
) => {
  const owner = await Registration.create({
    studentName: "Asha", email: "asha@example.com", phone: "9876543210",
    seminarName: "Seminar", seminarDate: "2099-02-15", seminarTime: "11:00", seminarSlot: "Weekend",
    ...registration,
  });
  return Payment.create({
    registrationId: owner._id, razorpayOrderId: `order_limit_${++counter}`, amount: 99,
    status: "created", reminderNextAt: new Date(Date.now() - 1000), ...payment,
  });
};
const makeDueAgain = (id: unknown) =>
  Payment.updateOne({ _id: id, reminderNextAt: { $ne: null } }, { reminderNextAt: new Date(Date.now() - 1000) });
const read = async (id: unknown) => (await Payment.findById(id).lean())!;
/** Runs the job as if each planned time had arrived, up to 30 times. */
const runAll = async (id: unknown) => {
  for (let i = 0; i < 30 && (await processDueReminder()); i++) await makeDueAgain(id);
};

before(async () => {
  await mongoose.connect(uri, { dbName: databaseName, serverSelectionTimeoutMS: 10000 });
  mock.method(console, "log", () => {});
  mock.method(console, "warn", () => {});
  mock.method(console, "error", () => {});
  mock.method(globalThis, "fetch", async (url: any) => {
    assert.ok(String(url).startsWith("https://graph.facebook.com/"), String(url));
    await onSend();
    if (failing) return new Response(JSON.stringify({ error: { message: "down" } }), { status: 500 });
    sent++;
    return new Response(JSON.stringify({ messages: [{ id: `wamid.${sent}` }] }));
  });
});

beforeEach(async () => {
  sent = 0;
  failing = false;
  onSend = async () => {};
  await Promise.all([Automation, CommunicationLog, Payment, Registration].map((m) => (m as any).deleteMany({})));
});

after(async () => {
  await stopPaymentReminderScheduler();
  mock.restoreAll();
  assert.equal(mongoose.connection.db?.databaseName, databaseName);
  await mongoose.connection.db!.dropDatabase();
  await mongoose.disconnect();
});

test("successful reminders stop at five, and the last link keeps working", async () => {
  const payment = await makeDue();
  await runAll(payment._id);
  assert.equal(sent, 5);
  const saved = await read(payment._id);
  assert.deepEqual([saved.reminderCount, saved.reminderFailureCount, saved.reminderNextAt], [5, 0, null]);
  // Both are required by the resume route.
  assert.equal(saved.remindersStopped, false);
  assert.match(saved.reminderTokenHash, /^[a-f0-9]{64}$/);
  assert.equal(await CommunicationLog.countDocuments({ status: "submitted" }), 5);
});

test("the administrator's limit applies, and zero does not mean unlimited", async () => {
  await Automation.create({
    key: "payment_reminder", name: "r", trigger: "t", studentStage: "s", channel: "whatsapp",
    repeatFrequencySeconds: 60, retryIntervalSeconds: 60, maxAttempts: 2,
  });
  const first = await makeDue();
  await runAll(first._id);
  assert.equal(sent, 2);

  await Automation.updateOne({}, { maxAttempts: 0 });
  const second = await makeDue();
  await runAll(second._id);
  assert.equal(sent, 2 + 5);
});

test("a payment already over the limit gets no more, and keeps its link", async () => {
  const payment = await makeDue({}, { reminderCount: 30, reminderTokenHash: "a".repeat(64) });
  await runAll(payment._id);
  assert.equal(sent, 0);
  const saved = await read(payment._id);
  assert.equal(saved.reminderNextAt, null);
  assert.equal(saved.reminderTokenHash, "a".repeat(64));
});

test("failed sends stop after five attempts and do not count as sent", async () => {
  failing = true;
  const payment = await makeDue();
  await runAll(payment._id);
  const saved = await read(payment._id);
  assert.deepEqual(
    [saved.reminderCount, saved.reminderFailureCount, saved.remindersStopped, saved.reminderNextAt],
    [0, 5, true, null]
  );
  assert.equal(await CommunicationLog.countDocuments({ status: "failed" }), 5);
});

test("a failure is retried and then succeeds", async () => {
  failing = true;
  const payment = await makeDue();
  await processDueReminder();
  failing = false;
  await makeDueAgain(payment._id);
  await processDueReminder();
  const saved = await read(payment._id);
  assert.deepEqual([sent, saved.reminderCount, saved.reminderFailureCount], [1, 1, 1]);
  assert.ok(saved.reminderNextAt! > new Date());
});

test("by default the next reminder waits 6 hours, and a retry 5 minutes", async () => {
  const waits = async (minutes: number, id: unknown) => {
    const wait = (await read(id)).reminderNextAt!.getTime() - Date.now();
    assert.ok(Math.abs(wait - minutes * 60_000) < 10_000, `${wait} ms`);
  };
  const payment = await makeDue();
  await processDueReminder();
  await waits(360, payment._id);
  assert.equal(await processDueReminder(), false, "not due yet");
  failing = true;
  await makeDueAgain(payment._id);
  await processDueReminder();
  await waits(5, payment._id);
  const saved = await read(payment._id);
  assert.deepEqual([saved.reminderCount, saved.reminderFailureCount], [1, 1]);
});

test("the fifth reminder and the fifth failure are the last, also in parallel", async () => {
  const parallel = () => Promise.all(Array.from({ length: 8 }, () => processDueReminder()));
  const payment = await makeDue({}, { reminderCount: 4 });
  await parallel();
  await parallel();
  assert.equal(sent, 1);
  assert.deepEqual([(await read(payment._id)).reminderCount, (await read(payment._id)).reminderNextAt], [5, null]);

  failing = true;
  const failed = await makeDue({}, { reminderFailureCount: 4 });
  await parallel();
  await parallel();
  const saved = await read(failed._id);
  assert.deepEqual([saved.reminderCount, saved.reminderFailureCount, saved.remindersStopped], [0, 5, true]);
  assert.equal(await CommunicationLog.countDocuments({ paymentId: failed._id }), 1);
});

test("cancelled registrations and past seminars get no reminder", async () => {
  for (const registration of [
    { status: "cancelled" },
    { seminarDate: "2020-01-01" },
    { seminarDate: "2020-01-01", seminarTime: "unknown" },
  ]) {
    const payment = await makeDue(registration, { reminderTokenHash: "b".repeat(64) });
    await runAll(payment._id);
    const saved = await read(payment._id);
    assert.deepEqual(
      [saved.status, saved.amount, saved.remindersStopped, saved.reminderNextAt, saved.reminderTokenHash],
      ["created", 99, true, null, ""]
    );
  }
  assert.equal(sent, 0);
});

test("the seminar start is read as Indian time", () => {
  const at = (date: string, time: string) => getSeminarStart(date, time)?.toISOString();
  assert.equal(at("2027-02-15", "11:00"), "2027-02-15T05:30:00.000Z");
  assert.equal(at("2027-02-15", "11:00 PM"), "2027-02-15T17:30:00.000Z");
  assert.equal(at("2027-02-15", "12:15 am"), "2027-02-14T18:45:00.000Z");
  assert.equal(at("2027-02-15", "morning"), "2027-02-15T18:29:00.000Z");
  assert.equal(at("15 Feb 2027", "11:00"), undefined);
  assert.equal(at("2027-02-15", "25:00"), undefined);
});

test("parallel runs send a due reminder once", async () => {
  const payment = await makeDue();
  await Promise.all(Array.from({ length: 5 }, () => processDueReminder()));
  assert.equal(sent, 1);
  assert.equal((await read(payment._id)).reminderCount, 1);
});

test("a result that cannot be saved after sending causes no second reminder", async () => {
  const payment = await makeDue();
  const update = Payment.updateOne.bind(Payment);
  let failSave = false;
  onSend = async () => { failSave = true; };
  const broken = mock.method(Payment, "updateOne", ((...args: any[]) => {
    if (failSave) throw new Error("database unavailable");
    return (update as any)(...args);
  }) as never);
  await processDueReminder();
  broken.mock.restore();

  // As after a crash and a restart: the claim has expired.
  await Payment.updateOne({ _id: payment._id }, { reminderLeaseUntil: new Date(Date.now() - 1000) });
  assert.equal(await processDueReminder(), false);
  assert.equal(sent, 1);
  const saved = await read(payment._id);
  assert.equal(saved.reminderCount, 1);
  assert.equal(saved.reminderFailureCount, 0);
});

test("restarting the scheduler neither repeats nor loses a reminder", async () => {
  const waitFor = async (count: number) => {
    for (let i = 0; i < 100 && sent < count; i++) await new Promise((r) => setTimeout(r, 20));
    await stopPaymentReminderScheduler();
  };
  const payment = await makeDue({}, { reminderCount: 3 });
  startPaymentReminderScheduler();
  await waitFor(1);

  startPaymentReminderScheduler();
  await new Promise((r) => setTimeout(r, 200));
  await stopPaymentReminderScheduler();
  assert.equal(sent, 1);

  // The next one becomes due while the server is off. It is the last allowed.
  await makeDueAgain(payment._id);
  startPaymentReminderScheduler();
  await waitFor(2);
  assert.equal(sent, 2);
  const saved = await read(payment._id);
  assert.deepEqual([saved.reminderCount, saved.reminderNextAt], [5, null]);
});
