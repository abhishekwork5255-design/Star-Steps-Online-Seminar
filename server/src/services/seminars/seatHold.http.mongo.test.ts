// The 15-minute seat hold: expiry, late payments and simultaneous bookings.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import Payment from "../../models/Payment.js";
import Registration from "../../models/Registration.js";
import Journey from "../../models/RegistrationJourneyEvent.js";
import { startApiFixture } from "../../test-utils/apiFixture.js";
import { paymentOrderLock } from "../paymentOrderLock.instance.js";
import { createSchedulerLease } from "../schedulerLease.service.js";
import { processEndedHold } from "./seat-hold.service.js";

const { state, admin, request, makeSeminar, register, registerId, createOrder, payRemotely, verify, registerAndPay } = startApiFixture("hold");

const load = async (id: string) => (await Registration.findById(id).lean())!;
const minutesLeft = async (id: string) => Math.round(((await load(id)).holdExpiresAt!.getTime() - Date.now()) / 60_000);
/** Moves the end of all holds into the past. */
const endHolds = (filter = {}) => Registration.updateMany(
  { holdExpiresAt: { $ne: null }, ...filter }, { holdExpiresAt: new Date(Date.now() - 1000), holdCheckAt: new Date(Date.now() - 1000) }
);
const runWorker = async () => { let count = 0; while (await processEndedHold()) count++; return count; };
const expire = async (id: string) => { await endHolds({ _id: id }); await runWorker(); assert.equal((await load(id)).status, "expired"); };
const seats = async (id: string) =>
  (await request("GET", "/seminars")).body.seminars.find((item: any) => item.id === id).seatsLeft;

test("an unpaid seat is held for 15 minutes, then released, and the records stay", async () => {
  const seminar = await makeSeminar({ capacity: 1 });
  const id = await registerId(seminar.id);
  assert.equal(await minutesLeft(id), 15);
  const { orderId } = (await createOrder(id)).body;
  assert.equal((await register(seminar.id)).status, 409);
  assert.equal(await runWorker(), 0); // Nothing is released early.

  await endHolds();
  assert.equal(await runWorker(), 1);
  assert.equal(await runWorker(), 0);
  const expired = await load(id);
  assert.deepEqual([expired.status, expired.holdExpiresAt, Boolean(expired.expiredAt)], ["expired", null, true]);
  assert.equal((await Payment.findOne({ razorpayOrderId: orderId }))!.status, "created");
  assert.equal(await Journey.countDocuments({ registrationId: id, event: "seat.released" }), 1);
  assert.equal(await seats(seminar.id), 1);
  assert.equal((await register(seminar.id)).status, 201); // The seat is available to others.
});

test("the first order restarts the hold once, later ones do not extend it", async () => {
  const id = await registerId((await makeSeminar()).id);
  await Registration.updateOne({ _id: id }, { holdExpiresAt: new Date(Date.now() + 5 * 60_000) });
  await createOrder(id);
  assert.equal(await minutesLeft(id), 15);
  await Registration.updateOne({ _id: id }, { holdExpiresAt: new Date(Date.now() + 4 * 60_000) });
  assert.equal((await createOrder(id)).body.reused, true);
  assert.equal(await minutesLeft(id), 4);
});

test("a verified payment confirms the seat for good, a failed one does not", async () => {
  const seminar = await makeSeminar();
  const { registrationId } = await registerAndPay(seminar.id);
  assert.deepEqual([(await load(registrationId)).status, (await load(registrationId)).holdExpiresAt], ["registered", null]);

  const failing = await registerId(seminar.id);
  const { orderId } = (await createOrder(failing)).body;
  payRemotely(orderId, "failed");
  await Payment.updateOne({ razorpayOrderId: orderId }, { status: "failed" });
  await endHolds();
  await runWorker();
  assert.deepEqual([(await load(registrationId)).status, (await load(failing)).status], ["registered", "expired"]);
});

test("a seat is not released while Razorpay reports or cannot report a payment", async () => {
  const seminar = await makeSeminar();
  const id = await registerId(seminar.id);
  const { orderId } = (await createOrder(id)).body;
  const paymentId = payRemotely(orderId, "created");
  const check = async (note: RegExp) => {
    await endHolds();
    assert.equal(await runWorker(), 1);
    const kept = await load(id);
    assert.equal(kept.status, "registered");
    assert.match(kept.holdCheckNote!, note);
    assert.ok(kept.holdCheckAt! > new Date(Date.now() + 30_000)); // Looked at again later.
    assert.equal(kept.paymentOrderLockToken, "");
  };
  await check(/completing a payment/);
  state.payments[0].status = "authorized";
  await check(/authorized/);
  state.razorpayDown = true;
  await check(/could not be checked/);
  state.razorpayDown = false;
  state.payments[0].status = "captured";
  await check(/being recorded/);
  assert.ok((await Payment.findOne({ razorpayOrderId: orderId }))!.reconcileNextAt! <= new Date()); // The payment worker is asked.
  assert.equal((await verify(orderId, paymentId)).body.confirmation.seatConfirmed, true);
  assert.equal(await runWorker(), 0);

  // An abandoned attempt does not keep the seat for ever.
  const other = await registerId(seminar.id);
  payRemotely((await createOrder(other)).body.orderId, "created");
  state.payments[1].created_at -= 11 * 60;
  await expire(other);
});

test("a payment request in progress and other registrations are not affected", async () => {
  const seminar = await makeSeminar();
  const [busy, idle] = [await registerId(seminar.id), await registerId(seminar.id)];
  const token = await paymentOrderLock.acquire(busy);
  await endHolds();
  assert.equal(await runWorker(), 2);
  assert.deepEqual([(await load(busy)).status, (await load(idle)).status], ["registered", "expired"]);
  await paymentOrderLock.release(busy, token!);
});

test("registrations from before seat holds never expire by themselves", async () => {
  const id = await registerId((await makeSeminar()).id);
  await Registration.collection.updateOne({ _id: (await load(id))._id }, { $unset: { holdExpiresAt: "", holdCheckAt: "" } });
  assert.equal(await runWorker(), 0);
  assert.equal((await load(id)).status, "registered");
});

test("a late payment gets its seat back while one is free", async () => {
  const seminar = await makeSeminar({ capacity: 1 });
  const id = await registerId(seminar.id);
  const { orderId } = (await createOrder(id)).body;
  await expire(id);
  await admin("PATCH", `/admin/seminars/${seminar.id}`, { title: "Renamed meanwhile" });
  const paymentId = payRemotely(orderId);
  const replies = await Promise.all([verify(orderId, paymentId), verify(orderId, paymentId)]);
  assert.ok(replies.some((reply) => reply.body.confirmation?.seatConfirmed === true));
  assert.equal((await verify(orderId, paymentId)).body.confirmation.seatConfirmed, true); // Repeated webhook.
  const confirmed = await load(id);
  assert.deepEqual([confirmed.status, confirmed.seminarName, confirmed.holdExpiresAt], ["registered", "Renamed meanwhile", null]);
  assert.equal(await Journey.countDocuments({ event: "seat.confirmed_late" }), 1);
  assert.equal((await Payment.findOne())!.lateReviewStatus, "");
});

test("a late payment for a full seminar is recorded, but never overbooks it", async () => {
  const seminar = await makeSeminar({ capacity: 1 });
  const late = await registerId(seminar.id);
  const { orderId } = (await createOrder(late)).body;
  await expire(late);
  const { registrationId: winner } = await registerAndPay(seminar.id);

  const reply = await verify(orderId, payRemotely(orderId));
  assert.deepEqual([reply.status, reply.body.confirmation.seatConfirmed], [200, false]);
  assert.match(state.emails.at(-1)!.html, /seat is not confirmed/);
  const payment = (await Payment.findOne({ razorpayOrderId: orderId }))!;
  assert.deepEqual([payment.status, payment.lateReviewStatus, payment.lateReviewReason], ["paid", "pending", "The seminar is full."]);
  assert.equal((await load(late)).status, "expired");
  // The student is not asked to pay a second time.
  const { studentName, email } = await load(late);
  assert.match((await register(seminar.id, { studentName, email })).body.message, /do not pay again/);

  const overview = (await admin("GET", "/admin/access")).body;
  assert.equal(overview.latePayments.length, 1);
  assert.equal((await admin("POST", `/payments/late-payments/${payment._id}/confirm`)).status, 409);
  await admin("POST", "/registrations/bulk-delete", { registrationIds: [winner] });
  assert.equal((await admin("POST", `/payments/late-payments/${payment._id}/confirm`)).status, 200);
  assert.equal((await load(late)).status, "registered");
  assert.equal((await admin("POST", `/payments/late-payments/${payment._id}/resolve`, { note: "x" })).status, 404);
});

test("a late payment settled by hand does not book a seat with a repeated webhook", async () => {
  const seminar = await makeSeminar({ capacity: 1 });
  const id = await registerId(seminar.id);
  const { orderId } = (await createOrder(id)).body;
  await expire(id);
  const other = await registerId(seminar.id);
  const paymentId = payRemotely(orderId);
  await verify(orderId, paymentId);
  const { _id } = (await Payment.findOne({ razorpayOrderId: orderId }))!;
  assert.equal((await admin("POST", `/payments/late-payments/${_id}/resolve`, { note: "Refunded in Razorpay" })).status, 200);
  await expire(other);
  assert.equal((await verify(orderId, paymentId)).body.confirmation.seatConfirmed, false);
  assert.equal((await load(id)).status, "expired");
});

test("a student who returns takes the same registration up again, if a seat is free", async () => {
  const seminar = await makeSeminar({ capacity: 1 });
  const student = { studentName: "Asha Rao", email: "asha@example.com" };
  const id = await registerId(seminar.id, student);
  const { orderId } = (await createOrder(id)).body;
  const token = "a".repeat(64);
  await Payment.updateOne({ razorpayOrderId: orderId }, { reminderTokenHash: crypto.createHash("sha256").update(token).digest("hex") });
  await expire(id);

  const other = await registerId(seminar.id);
  assert.equal((await register(seminar.id, student)).status, 409);
  assert.match((await createOrder(id)).body.message, /full/);
  assert.match((await request("POST", `/payments/resume/${token}/create-order`)).body.message, /full/);
  await expire(other);

  const resumed = await request("POST", `/payments/resume/${token}/create-order`); // The link was not used up.
  assert.deepEqual([resumed.status, resumed.body.orderId], [200, orderId]);
  assert.deepEqual([(await load(id)).status, await minutesLeft(id)], ["registered", 15]);
  await expire(id);
  const again = await register(seminar.id, student);
  assert.deepEqual([again.status, again.body.registration._id, again.body.alreadyRegistered], [200, id, true]);
  assert.equal(await Registration.countDocuments({ email: student.email }), 1);
});

test("returning, late and new students compete for the last seats without overbooking", async () => {
  const seminar = await makeSeminar({ capacity: 3 });
  const ids = [await registerId(seminar.id), await registerId(seminar.id), await registerId(seminar.id)];
  const orders = await Promise.all(ids.map(async (id) => (await createOrder(id)).body.orderId as string));
  await endHolds();
  await runWorker();
  assert.equal(await seats(seminar.id), 3);
  await Promise.all([
    ...orders.slice(0, 2).map((orderId) => verify(orderId, payRemotely(orderId))),
    createOrder(ids[2]),
    ...Array.from({ length: 8 }, () => register(seminar.id)),
    processEndedHold(),
  ]);
  assert.equal(await Registration.countDocuments({ seminar: seminar.id, status: "registered" }), 3);
  assert.equal(await seats(seminar.id), 0);
  // Every payment either has a seat or is listed for a decision.
  for (const payment of await Payment.find({ status: "paid" }).lean()) {
    const seated = (await load(String(payment.registrationId))).status === "registered";
    assert.equal(payment.lateReviewStatus, seated ? "" : "pending");
  }
});

test("expiry and payment at the same moment never lose a paid seat", async () => {
  const seminar = await makeSeminar({ capacity: 10 });
  for (let round = 0; round < 6; round++) {
    const id = await registerId(seminar.id);
    const { orderId } = (await createOrder(id)).body;
    const paymentId = payRemotely(orderId);
    await endHolds({ _id: id });
    await Promise.all([processEndedHold(), verify(orderId, paymentId)]);
    assert.equal((await verify(orderId, paymentId)).status, 200); // The webhook repeats a busy answer.
    assert.equal((await load(id)).status, "registered");
  }
});

test("only one server process holds the lease of the scheduler", async () => {
  const [first, second] = [createSchedulerLease("test", 60_000), createSchedulerLease("test", 60_000)];
  assert.deepEqual((await Promise.all([first.hold(), second.hold()])).sort(), [false, true]);
  const [owner, waiting] = (await first.hold()) ? [first, second] : [second, first];
  assert.deepEqual([await owner.hold(), await waiting.hold()], [true, false]);
  await waiting.release(); // Has no effect on the owner.
  assert.equal(await waiting.hold(), false);
  await owner.release();
  assert.equal(await waiting.hold(), true);
  const short = createSchedulerLease("short", 1);
  await short.hold();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(await createSchedulerLease("short", 1000).hold(), true); // A process that died is replaced.
});
