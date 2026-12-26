import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { Types } from "mongoose";
import Automation from "../../models/Automation.js";
import NotificationSettings from "../../models/NotificationSettings.js";
import Payment from "../../models/Payment.js";
import Registration from "../../models/Registration.js";
import { paymentOrderLock } from "../paymentOrderLock.instance.js";
import {
  startPaymentReminderScheduler,
  stopPaymentReminderScheduler,
} from "./payment-reminder.service.js";

process.env.WHATSAPP_DRY_RUN = "false"; // In dry-run mode reminders wait.
const POLL_MS = 30_000;

/** Lets already resolved promises run; setImmediate is not mocked. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};

let claim: () => Promise<unknown>;
let claims: ReturnType<typeof mock.fn>;

beforeEach(() => {
  mock.timers.enable({ apis: ["setInterval"] });
  mock.method(console, "log", () => {});
  claim = async () => null;
  claims = mock.fn(() => claim());
  mock.method(Automation, "findOne", async () => null);
  mock.method(NotificationSettings, "findOne", () => ({ lean: async () => null }));
  mock.method(Payment, "findOneAndUpdate", claims as never);
});

afterEach(async () => {
  await stopPaymentReminderScheduler();
  mock.restoreAll();
  mock.timers.reset();
});

test("checks at once and on every poll, even when started twice", async () => {
  startPaymentReminderScheduler();
  startPaymentReminderScheduler();
  await settle();
  assert.equal(claims.mock.callCount(), 1);

  mock.timers.tick(POLL_MS);
  await settle();
  assert.equal(claims.mock.callCount(), 2);
});

test("a slow batch is not started a second time", async () => {
  const slow = deferred<null>();
  claim = () => slow.promise;
  startPaymentReminderScheduler();
  await settle();
  mock.timers.tick(POLL_MS * 3);
  await settle();
  assert.equal(claims.mock.callCount(), 1);

  slow.resolve(null);
  await settle();
  mock.timers.tick(POLL_MS);
  await settle();
  assert.equal(claims.mock.callCount(), 2);
});

test("stopping waits for the current reminder and starts no other", async () => {
  const saving = deferred<object>();
  claim = async () => ({
    _id: new Types.ObjectId(),
    registrationId: new Types.ObjectId(),
    reminderLeaseUntil: new Date(),
  });
  mock.method(paymentOrderLock, "acquire", async () => null);
  mock.method(Registration, "exists", async () => ({ _id: new Types.ObjectId() }));
  const saves = mock.method(Payment, "updateOne", (() => saving.promise) as never);

  startPaymentReminderScheduler();
  await settle();
  assert.equal(saves.mock.callCount(), 1);

  let stopped = false;
  const stopping = stopPaymentReminderScheduler().then(() => { stopped = true; });
  await settle();
  assert.equal(stopped, false, "must wait until the reminder is saved");

  saving.resolve({});
  await stopping;
  mock.timers.tick(POLL_MS * 3);
  await settle();
  assert.equal(claims.mock.callCount(), 1);
});

test("a database error does not end the scheduler or block stopping", async () => {
  const errors = mock.method(console, "error", () => {});
  claim = async () => { throw new Error("database unavailable"); };
  startPaymentReminderScheduler();
  await settle();
  assert.equal(errors.mock.callCount(), 1);

  claim = async () => null;
  mock.timers.tick(POLL_MS);
  await settle();
  assert.equal(claims.mock.callCount(), 2);
  await stopPaymentReminderScheduler();
});

test("stopping is safe before starting and twice, and allows a restart", async () => {
  await stopPaymentReminderScheduler();
  await stopPaymentReminderScheduler();
  mock.timers.tick(POLL_MS);
  await settle();
  assert.equal(claims.mock.callCount(), 0);

  startPaymentReminderScheduler();
  await settle();
  assert.equal(claims.mock.callCount(), 1);
});
