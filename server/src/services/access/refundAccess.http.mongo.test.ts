// Live access after refunds, and manual access granted by an administrator.
import assert from "node:assert/strict";
import { test } from "node:test";
import jwt from "jsonwebtoken";
import AccessGrant from "../../models/AccessGrant.js";
import AuditLog from "../../models/AuditLog.js";
import Payment from "../../models/Payment.js";
import RazorpayWebhookEvent from "../../models/RazorpayWebhookEvent.js";
import Registration from "../../models/Registration.js";
import SeminarAttendance from "../../models/SeminarAttendance.js";
import SeminarSession from "../../models/SeminarSession.js";
import { SEMINAR_STUDENT_COOKIE } from "../../middleware/seminarPortalAuth.middleware.js";
import { createAdminCookie } from "../../test-utils/adminCookie.js";
import { startApiFixture } from "../../test-utils/apiFixture.js";
import { createRazorpayWebhookWorker } from "../razorpayWebhookWorker.service.js";
import createRazorpayWebhookEventService from "../razorpayWebhookEvent.service.js";
import { processEndedHold } from "../seminars/seat-hold.service.js";
import { syncRefunds } from "./refund.service.js";

const { state, admin, request, makeSeminar, registerId, registerAndPay, razorpayWebhook } = startApiFixture("refund");

/** A paid student whose seminar is live now. */
const liveStudent = async (paid = true) => {
  const seminar = await makeSeminar();
  const { registrationId, paymentId } = paid
    ? await registerAndPay(seminar.id)
    : { registrationId: await registerId(seminar.id), paymentId: "" };
  const session = (await admin("POST", "/seminar-portal/live/admin/sessions", {
    seminarName: seminar.title, seminarDate: "2027-02-15", seminarTime: "11:00", seminarSlot: seminar.schedule,
  })).body.session;
  assert.equal((await admin("POST", `/seminar-portal/live/admin/sessions/${session._id}/start`)).status, 200);
  const { email } = (await Registration.findById(registrationId))!;
  const cookie = `${SEMINAR_STUDENT_COOKIE}=${jwt.sign({ role: "seminar_student", email }, process.env.SEMINAR_STUDENT_SESSION_SECRET!)}`;
  const token = () => request("POST", "/seminar-portal/live/student/token", { registrationId, sessionId: session._id }, { cookie });
  const portal = async () => (await request("GET", "/seminar-portal/auth/registrations", undefined, { cookie })).body;
  return { registrationId, paymentId, sessionId: session._id as string, token, portal, cookie };
};
const refund = (paymentId: string, amount = 9900, status = "processed") => {
  const item = { id: `rfnd_${state.refunds.length + 1}`, payment_id: paymentId, amount, status, created_at: 1_798_000_000 };
  state.refunds.push(item);
  return item;
};
const worker = () => {
  const events = createRazorpayWebhookEventService();
  return createRazorpayWebhookWorker({
    events, listPendingEvents: () => events.listDue(20), logError: () => {},
    fetchPayment: async () => assert.fail("not needed"), fetchOrderPayments: async () => assert.fail("not needed"),
    reconcileCapturedPayment: async () => assert.fail("not needed"), markPaymentFailed: async () => assert.fail("not needed"),
    recordRefund: async (paymentId) => (await syncRefunds(paymentId)) !== null,
  }).processPendingEvents();
};
const announce = async (event: string, entity: { id: string; payment_id: string }, eventId?: string) => {
  assert.equal((await razorpayWebhook(event, { refund: { entity }, payment: { entity: { id: entity.payment_id } } }, eventId)).status, 202);
  await worker();
};
const paymentOf = async (paymentId: string) => (await Payment.findOne({ razorpayPaymentId: paymentId }).lean())!;
const grant = (id: string, reason = "Paid at the reception", cookie?: string) =>
  admin("POST", `/admin/access/registrations/${id}/grant`, { reason }, cookie);

test("a requested refund changes nothing, a completed one ends live access", async () => {
  const student = await liveStudent();
  assert.equal((await student.token()).status, 200);
  const before = await paymentOf(student.paymentId);
  state.inRoom.add(`student-${student.registrationId}`);
  await SeminarAttendance.create({
    sessionId: student.sessionId, runId: "r", runNumber: 1, registrationId: student.registrationId, studentName: "S",
    participantIdentity: "p", joinedAt: new Date(), status: "joined", joinEventId: "e",
  });

  const item = refund(student.paymentId, 9900, "pending");
  await announce("refund.created", item);
  assert.equal((await paymentOf(student.paymentId)).refundStatus, "pending");
  assert.equal((await student.token()).status, 200);
  assert.deepEqual(state.removed, []);

  item.status = "processed";
  await announce("refund.processed", item);
  const after = await paymentOf(student.paymentId);
  // The payment record itself is unchanged.
  assert.deepEqual(
    [after.status, after.amount, after.razorpayPaymentId, after.updatedAt], ["paid", before.amount, before.razorpayPaymentId, before.updatedAt]
  );
  assert.deepEqual([after.refundStatus, after.refundedAmount, after.refundIds], ["refunded", 99, [item.id]]);
  const refused = await student.token();
  assert.equal(refused.status, 403);
  assert.match(refused.body.message, /refunded/);
  assert.deepEqual(state.removed, [`student-${student.registrationId}`]);
  const portal = await student.portal();
  assert.deepEqual([portal.registrations, portal.others[0].status], [[], "refunded"]);
  assert.equal((await request("POST", "/seminar-portal/auth/select-registration", { registrationId: student.registrationId }, { cookie: student.cookie })).status, 403);
  assert.equal(await SeminarAttendance.countDocuments(), 1);
  assert.equal((await Registration.findById(student.registrationId))!.status, "registered");
});

test("repeated and disordered refund events lead to the same result once", async () => {
  const student = await liveStudent();
  const item = refund(student.paymentId);
  await announce("refund.processed", item, "evt_same");
  await announce("refund.processed", item, "evt_same");
  await announce("refund.created", item);
  await Promise.all([syncRefunds(student.paymentId), syncRefunds(student.paymentId)]);
  state.refunds[0].status = "pending"; // An outdated answer does not give access back.
  await syncRefunds(student.paymentId);
  assert.equal((await paymentOf(student.paymentId)).refundStatus, "refunded");
  assert.equal((await student.token()).status, 403);
  assert.equal(await AuditLog.countDocuments({ action: "refund.access_revoked" }), 1);
  assert.equal(await RazorpayWebhookEvent.countDocuments({ status: "processed" }), 2);
});

test("failed and partial refunds keep access, several partial ones together end it", async () => {
  const student = await liveStudent();
  await announce("refund.failed", refund(student.paymentId, 9900, "failed"));
  assert.equal((await paymentOf(student.paymentId)).refundStatus, "failed");
  await announce("refund.processed", refund(student.paymentId, 5000));
  assert.deepEqual([(await paymentOf(student.paymentId)).refundStatus, (await student.token()).status], ["partial", 200]);
  await announce("refund.processed", refund(student.paymentId, 4900));
  assert.deepEqual([(await paymentOf(student.paymentId)).refundStatus, (await student.token()).status], ["refunded", 403]);
});

test("refunding one of two payments keeps the access of the other", async () => {
  const student = await liveStudent();
  await Payment.create({
    registrationId: student.registrationId, razorpayOrderId: "order_second", razorpayPaymentId: "pay_second", amount: 99, status: "paid",
  } as any);
  await announce("refund.processed", refund("pay_second"));
  assert.equal((await student.token()).status, 200);
});

test("a refund that is unknown here is tried again, not lost", async () => {
  await announce("refund.processed", { id: "rfnd_x", payment_id: "pay_unknown" });
  const event = (await RazorpayWebhookEvent.findOne().lean())!;
  assert.deepEqual([event.status, event.paymentId, event.refundId], ["failed", "pay_unknown", "rfnd_x"]);
});

test("an administrator can ask Razorpay about a refund whose event was missed", async () => {
  const student = await liveStudent();
  refund(student.paymentId);
  assert.equal((await student.token()).status, 200);
  state.razorpayDown = true;
  assert.equal((await admin("POST", `/admin/access/registrations/${student.registrationId}/check-refund`)).status, 502);
  state.razorpayDown = false;
  const reply = await admin("POST", `/admin/access/registrations/${student.registrationId}/check-refund`);
  assert.deepEqual([reply.status, reply.body.access], [200, "refunded"]);
  assert.equal((await student.token()).status, 403);
  const { refunds } = (await admin("GET", "/admin/access")).body;
  assert.deepEqual([refunds.length, refunds[0].access], [1, "refunded"]);
});

test("manual access records who, when and why, and leaves the refund as it is", async () => {
  const student = await liveStudent();
  await announce("refund.processed", refund(student.paymentId));
  const before = await paymentOf(student.paymentId);
  assert.equal((await grant(student.registrationId, "")).status, 400);
  assert.equal((await grant(student.registrationId, "Refunded by mistake")).status, 201);
  assert.equal((await grant(student.registrationId)).status, 409);
  assert.equal((await student.token()).status, 200);
  assert.deepEqual(await paymentOf(student.paymentId), before);

  const { id: adminId } = (await request("GET", "/admin/auth/me", undefined, { cookie: state.adminCookie })).body.admin;
  const saved = (await AccessGrant.findOne().lean())!;
  assert.deepEqual([saved.grantedBy, saved.reason, String(saved.registrationId)], [adminId, "Refunded by mistake", student.registrationId]);
  assert.ok(saved.grantedAt);
  const entry = (await AuditLog.findOne({ action: "access.granted" }).lean())!;
  assert.deepEqual([entry.actorId, entry.targetId], [adminId, student.registrationId]);

  state.inRoom.add(`student-${student.registrationId}`);
  assert.equal((await admin("POST", `/admin/access/registrations/${student.registrationId}/revoke`, { reason: "Settled now" })).status, 200);
  assert.equal((await student.token()).status, 403);
  assert.equal(state.removed.length, 1);
  assert.equal(await AccessGrant.countDocuments({ active: false, revokedBy: adminId }), 1); // History stays.
});

test("only permitted administrators grant access, and only for a registration with a seat", async () => {
  const student = await liveStudent(false);
  assert.equal((await student.token()).status, 403);
  const limited = await createAdminCookie({ role: "admin", permissions: ["registrations", "payments", "live"] });
  assert.equal((await grant(student.registrationId, undefined, limited)).status, 403);
  assert.equal((await request("POST", `/admin/access/registrations/${student.registrationId}/grant`, { reason: "Please" }, { cookie: student.cookie })).status, 401);
  assert.equal(await AccessGrant.countDocuments(), 0);

  assert.equal((await grant(student.registrationId)).status, 201);
  assert.equal((await student.token()).status, 200);
  await Registration.updateMany({}, { holdCheckAt: new Date(1), holdExpiresAt: new Date(1) });
  await processEndedHold(); // A granted seat is not released.
  assert.equal((await Registration.findById(student.registrationId))!.status, "registered");

  await Registration.updateOne({ _id: student.registrationId }, { status: "cancelled" });
  assert.equal((await student.token()).status, 404);
  assert.equal((await grant(student.registrationId)).status, 409);
  assert.equal((await SeminarSession.findById(student.sessionId))!.status, "live");
});
