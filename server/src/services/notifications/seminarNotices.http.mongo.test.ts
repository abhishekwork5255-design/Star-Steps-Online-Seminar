// Messages to students about rescheduled and cancelled seminars.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import Automation from "../../models/Automation.js";
import CommunicationLog from "../../models/CommunicationLog.js";
import NotificationJob from "../../models/NotificationJob.js";
import NotificationSettings from "../../models/NotificationSettings.js";
import Payment from "../../models/Payment.js";
import Registration from "../../models/Registration.js";
import Seminar from "../../models/Seminar.js";
import { eventually, startApiFixture } from "../../test-utils/apiFixture.js";
import { seedAutomations } from "./automation-defaults.service.js";
import { processDueNotification } from "./notification-job.service.js";
import { queueSeminarNotices } from "./seminar-notice.service.js";
import { inTransaction } from "../transaction.js";

const { state, admin, request, makeSeminar, registerId, registerAndPay } = startApiFixture("notices");

const move = (id: string, changes: Record<string, unknown>) => admin("PATCH", `/admin/seminars/${id}`, changes);
const cancel = (id: string, reason = "") => admin("POST", `/admin/seminars/${id}/cancel`, { reason });
const notices = (filter = {}) => NotificationJob.find({ kind: /^seminar_/, ...filter }).sort({ createdAt: 1 }).lean();
const settled = () => eventually(async () => !(await NotificationJob.exists({ kind: /^seminar_/, status: "pending", lastError: "" })));
const received = (pattern: RegExp) => state.emails.filter((email) => pattern.test(email.subject));

test("rescheduling informs each registered student once, with the old and the new time", async () => {
  const seminar = await makeSeminar({ title: "Airport Careers" });
  await registerAndPay(seminar.id, { email: "paid@example.com" });
  await registerId(seminar.id, { email: "unpaid@example.com" });
  const cancelled = await registerId(seminar.id, { email: "cancelled@example.com" });
  await Registration.updateOne({ _id: cancelled }, { status: "cancelled" });
  await Registration.updateOne({ _id: await registerId(seminar.id, { email: "expired@example.com" }) }, { status: "expired" });

  const reply = await move(seminar.id, { date: "2027-03-01", startTime: "09:30" });
  assert.deepEqual([reply.status, reply.body.rescheduled, reply.body.notices.email, reply.body.notices.whatsapp], [200, true, 2, 0]);
  assert.match(reply.body.notices.notes.join(), /dry-run/);
  await settled();
  const emails = received(/New date/);
  assert.deepEqual(emails.map((email) => email.to).sort(), ["paid@example.com", "unpaid@example.com"]);
  assert.match(emails[0].html, /Airport Careers/);
  assert.match(emails[0].html, /15 Feb 2027, 11:00 AM – 1:00 PM IST/);
  assert.match(emails[0].html, /1 Mar 2027, 9:30 AM – 1:00 PM IST/);

  // Saving the same date again, or another detail, sends nothing.
  await move(seminar.id, { date: "2027-03-01", startTime: "09:30" });
  assert.equal((await move(seminar.id, { description: "More", capacity: 20 })).body.rescheduled, false);
  await move(seminar.id, { title: "Airport Careers 2" });
  assert.equal(await NotificationJob.countDocuments({ kind: /^seminar_/ }), 2);
  assert.equal(await CommunicationLog.countDocuments({ automationKey: "seminar_rescheduled", status: "sent" }), 2);
  const row = (await admin("GET", "/admin/seminars")).body.seminars.find((item: any) => item.id === seminar.id);
  assert.deepEqual(row.notices, { pending: 0, sent: 2, needs_review: 0 });
});

test("times are shown in the timezone of the seminar", async () => {
  const seminar = await makeSeminar({ timezone: "America/New_York" });
  await registerId(seminar.id);
  await move(seminar.id, { date: "2027-07-01" });
  await settled();
  assert.match(received(/New date/)[0].html, /15 Feb 2027, 11:00 AM – 1:00 PM GMT-5[\s\S]*1 Jul 2027, 11:00 AM – 1:00 PM GMT-4/);
});

test("the same change cannot be planned twice", async () => {
  const seminar = await makeSeminar();
  const registration = (await Registration.findById(await registerId(seminar.id)))!;
  const plan = () => inTransaction((session) => queueSeminarNotices("cancelled", {
    seminarId: registration.seminar!, version: 7, registrations: [registration as any],
    channels: { email: true, whatsapp: false, notes: [] }, notice: { previousSchedule: "a", newSchedule: "", reason: "" },
  }, session));
  await plan();
  await assert.rejects(plan(), { code: 11000 });
  assert.equal((await notices()).length, 1);
});

test("students hear only the latest date, and nothing if the seminar moved back", async () => {
  const seminar = await makeSeminar();
  await registerId(seminar.id);
  state.emailStatus = 500;
  await move(seminar.id, { date: "2027-03-01" });
  await settled();
  assert.equal((await admin("GET", "/notifications/failed")).body.total, 1);

  await move(seminar.id, { date: "2027-03-08" });
  await settled();
  const [first, second] = await notices();
  assert.deepEqual([first.status, first.lastError], ["closed", "Replaced by a newer change of the seminar"]);
  assert.match(second.notice!.previousSchedule, /15 Feb 2027/); // The date the student knows.
  assert.match(second.notice!.newSchedule, /8 Mar 2027/);

  await move(seminar.id, { date: "2027-02-15" });
  assert.deepEqual((await notices()).map((job) => job.status), ["closed", "closed"]);
  assert.equal((await admin("GET", "/notifications/failed")).body.total, 0);
  assert.equal(received(/New date/).length, 0);
});

test("a cancellation explains the reason and the next steps, and keeps every record", async () => {
  const seminar = await makeSeminar();
  await registerAndPay(seminar.id, { email: "paid@example.com" });
  await registerId(seminar.id, { email: "unpaid@example.com" });
  const paymentsBefore = await Payment.find().lean();
  const reply = await cancel(seminar.id, "Speaker <b>ill</b>");
  assert.deepEqual([reply.body.notices.email, reply.body.cancelledRegistrations], [2, 2]);
  await settled();
  const emails = received(/^Cancelled/);
  assert.equal(emails.length, 2);
  for (const email of emails) assert.match(email.html, /<strong>cancelled<\/strong>[\s\S]*Reason: Speaker &lt;b&gt;ill/);
  assert.match(emails.find((email) => email.to === "paid@example.com")!.html, /contact you about it. Please do not pay again/);
  assert.match(emails.find((email) => email.to === "unpaid@example.com")!.html, /do not need to do anything/);
  assert.deepEqual([await Registration.countDocuments({ status: "cancelled" }), await Payment.find().lean()], [2, paymentsBefore]);
  assert.equal((await cancel(seminar.id)).status, 409);
  assert.equal((await notices()).length, 2);
});

test("a failed notice is listed, repeated by the scheduler or by hand, and sent only once", async () => {
  const seminar = await makeSeminar();
  await registerId(seminar.id);
  state.emailStatus = 500;
  await cancel(seminar.id);
  await settled();
  const { jobs } = (await admin("GET", "/notifications/failed")).body;
  assert.deepEqual([jobs.length, jobs[0].kind, jobs[0].attempts], [1, "seminar_cancelled_email", 1]);
  assert.equal(await processDueNotification(), false); // Waits for its next attempt.
  await NotificationJob.updateMany({}, { nextAttemptAt: new Date(Date.now() - 1000) });
  await processDueNotification();
  assert.equal((await notices())[0].attempts, 2);
  state.emailStatus = 200;
  assert.equal((await admin("POST", `/notifications/failed/${jobs[0]._id}/retry`)).status, 200);
  assert.equal((await admin("POST", `/notifications/failed/${jobs[0]._id}/retry`)).status, 404);
  assert.equal(received(/^Cancelled/).length, 1);
});

test("a notice left behind by a stopped server is visible and can be sent", async () => {
  const seminar = await makeSeminar();
  await registerId(seminar.id);
  state.emailStatus = 500;
  await cancel(seminar.id);
  await settled();
  await NotificationJob.updateMany({ kind: /^seminar_/ }, { status: "pending", attempts: 0, lastError: "", nextAttemptAt: new Date(Date.now() - 1000) });
  state.emailStatus = 200;
  assert.equal((await admin("GET", "/notifications/failed")).body.total, 1);
  assert.equal(await processDueNotification(), true);
  assert.equal(received(/^Cancelled/).length, 1);
});

test("a message that became wrong is not sent", async () => {
  const seminar = await makeSeminar();
  const id = await registerId(seminar.id);
  state.emailStatus = 500;
  await move(seminar.id, { date: "2027-03-01" });
  await settled();
  state.emailStatus = 200;
  await Seminar.updateOne({ _id: seminar.id }, { startsAt: new Date(Date.now() - 1000) });
  await Registration.updateOne({ _id: id }, { seminarStartsAt: new Date(Date.now() - 1000) });
  await NotificationJob.updateMany({}, { nextAttemptAt: new Date(Date.now() - 1000) });
  await processDueNotification();
  assert.deepEqual([(await notices())[0].status, (await notices())[0].lastError], ["closed", "The seminar has started"]);
  assert.equal(received(/New date/).length, 0);
});

test("WhatsApp uses the configured template only when it is switched on and not in dry-run mode", async () => {
  await seedAutomations();
  await NotificationSettings.create({ whatsappEnabled: true });
  assert.equal(await Automation.countDocuments({ key: /^seminar_.*whatsapp$/, active: false }), 2);
  process.env.WHATSAPP_DRY_RUN = "false";
  const paused = await makeSeminar();
  await registerId(paused.id);
  assert.match((await cancel(paused.id)).body.notices.notes.join(), /automation is paused/);

  await Automation.updateMany({ key: /^seminar_.*whatsapp$/ }, { active: true });
  const seminar = await makeSeminar({ title: "Airport Careers" });
  await registerId(seminar.id, { studentName: "Asha" });
  const reply = await move(seminar.id, { date: "2027-03-01" });
  assert.deepEqual([reply.body.notices.email, reply.body.notices.whatsapp, reply.body.notices.notes], [1, 1, []]);
  await settled();
  const { template } = state.whatsapps[0];
  assert.equal(template.name, "starsteps_seminar_rescheduled");
  assert.deepEqual(template.components[0].parameters.map((item: any) => item.text), [
    "Asha", "Airport Careers", "15 Feb 2027, 11:00 AM – 1:00 PM IST", "1 Mar 2027, 11:00 AM – 1:00 PM IST",
  ]);

  // Meta reports later that the message did not arrive.
  await eventually(() => CommunicationLog.exists({ automationKey: "seminar_rescheduled_whatsapp" })); // Written after sending.
  const log = (await CommunicationLog.findOne({ channel: "whatsapp", automationKey: "seminar_rescheduled_whatsapp" }))!;
  const body = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: log.providerMessageId, status: "failed", errors: [{ code: 131026, title: "Undeliverable" }] }] } }] }] });
  await request("POST", "/notifications/whatsapp/webhook", body, {
    "x-hub-signature-256": `sha256=${crypto.createHmac("sha256", process.env.META_WHATSAPP_APP_SECRET!).update(body).digest("hex")}`,
  });
  const failed = (await admin("GET", "/notifications/failed")).body.jobs;
  assert.deepEqual([failed.length, failed[0].kind], [1, "seminar_rescheduled_whatsapp"]);
});

test("nothing is planned while emails are switched off, and the administrator is told", async () => {
  await NotificationSettings.create({ emailEnabled: false });
  const seminar = await makeSeminar();
  await registerId(seminar.id);
  const reply = await cancel(seminar.id);
  assert.equal(reply.status, 200);
  assert.match(reply.body.notices.notes.join(), /email is switched off/);
  assert.equal((await notices()).length, 0);
});
