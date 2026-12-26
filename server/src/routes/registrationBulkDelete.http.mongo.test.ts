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
import { createAdminCookie } from "../test-utils/adminCookie.js";
import mongoose, { Types } from "mongoose";
import Registration from "../models/Registration.js";
import Student from "../models/Student.js";
import Payment from "../models/Payment.js";
import Journey from "../models/RegistrationJourneyEvent.js";
import Attendance from "../models/SeminarAttendance.js";
import Seminar from "../models/Seminar.js";
import SeminarSession from "../models/SeminarSession.js";
import NotificationLog from "../models/NotificationLog.js";
import CommunicationLog from "../models/CommunicationLog.js";
import AutomationRun from "../models/AutomationRun.js";
import OTP from "../models/SeminarPortalOTP.js";
import LifecycleLock from "../models/StudentLifecycleLock.js";
import Conversation from "../models/ChatConversation.js";
import Message from "../models/ChatMessage.js";
import Membership from "../models/ChatMembership.js";
import ReadState from "../models/ChatReadState.js";
import AttachmentCleanup from "../models/ChatAttachmentCleanup.js";
import WebhookEvent from "../models/RazorpayWebhookEvent.js";
import ChatAudit from "../models/ChatAuditLog.js";
import createRazorpayWebhookEventService from "../services/razorpayWebhookEvent.service.js";
import { createRazorpayWebhookWorker } from "../services/razorpayWebhookWorker.service.js";
import { processDueReminder } from "../services/notifications/payment-reminder.service.js";
import { getStudentIdentityHash } from "../services/students/student-lifecycle-lock.service.js";
import { purgeArtifactsIfRegistrationDeleted } from "../services/registrations/registration-artifacts.service.js";

dotenv.config();

const uri = process.env.MONGODB_TEST_URI || "";
if (!uri) throw new Error("MONGODB_TEST_URI is required.");
const baseName = new URL(uri).pathname.replace("/", "");
if (!/[_-]test$/i.test(baseName)) {
  throw new Error("Refusing to run outside a dedicated test database.");
}
// Own database per process (dropped at the end): the reminder worker claims any
// due payment it finds, which would interfere with tests running in parallel.
const databaseName = `${baseName.replace(/[_-]test$/i, "")}_bulk_delete_${process.pid}_test`;

const adminSecret = "bulk-delete-admin-http-test-secret";
const ORIGIN = "http://localhost:5173";
const RAZORPAY_SECRET = "bulk-delete-razorpay-test-secret";

// Empty strings (not deletes): server.ts loads dotenv again and would restore
// missing keys. No email, WhatsApp, storage or payment provider is reachable.
for (const key of [
  "RESEND_API_KEY", "META_WHATSAPP_ACCESS_TOKEN", "META_WHATSAPP_PHONE_NUMBER_ID",
]) process.env[key] = "";
Object.assign(process.env, {
  // Port 9 is closed: uploads can only succeed through withProviders().
  R2_ACCOUNT_ID: "test", R2_ACCESS_KEY_ID: "test", R2_SECRET_ACCESS_KEY: "test",
  R2_ENDPOINT: "http://127.0.0.1:9", R2_BUCKET_NAME: "test",
  NODE_ENV: "test",
  ADMIN_SESSION_SECRET: adminSecret,
  ADMIN_FRONTEND_ORIGINS: ORIGIN,
  RAZORPAY_KEY_ID: "rzp_test_bulk",
  RAZORPAY_KEY_SECRET: RAZORPAY_SECRET,
});

let server: Server;
let baseUrl = "";
let counter = 0;

const seminar = {
  seminarName: "Bulk Delete Test Seminar",
  seminarDate: "2027-02-15",
  seminarTime: "11:00 AM",
  seminarSlot: "15 Feb 2027, 11:00 AM",
};

let adminCookie = ""; // Set before every test.
const cookie = (role = "admin") =>
  role === "admin" ? adminCookie : `starsteps_admin_session=${jwt.sign({ role }, adminSecret, { expiresIn: "5m" })}`;

const post = async (
  path: string,
  body: unknown,
  headers: Record<string, string> = {}
) => {
  const response = await fetch(`${baseUrl}/api/v1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
};

const remove = (ids: unknown) =>
  post("/registrations/bulk-delete", { registrationIds: ids }, {
    cookie: cookie(),
    origin: ORIGIN,
  });

const makeStudent = async (name = `Student ${++counter}`, email?: string) => {
  const address = email ?? `parent${++counter}@example.com`;
  return Student.create({
    studentId: `SS-TEST-${++counter}`,
    studentName: name,
    studentNameNormalized: name.toLowerCase(),
    email: address,
    emailNormalized: address,
    idYear: 2026,
  });
};
type StudentDoc = Awaited<ReturnType<typeof makeStudent>>;

const makeRegistration = (student: StudentDoc, extra: Record<string, unknown> = {}) =>
  Registration.create({
    trackingId: `SS-T-${++counter}`,
    student: student._id,
    studentId: student.studentId,
    studentName: student.studentName,
    email: student.email,
    phone: "+910000000000",
    ...seminar,
    ...extra,
  });

const makePayment = (
  registrationId: Types.ObjectId,
  status: "created" | "paid" = "paid",
  extra: Record<string, unknown> = {}
) =>
  Payment.create({
    registrationId,
    razorpayOrderId: `order_${++counter}`,
    razorpayPaymentId: status === "paid" ? `pay_${++counter}` : "",
    amount: 99,
    status,
    ...(status === "paid"
      ? { receiptSent: true, receiptEmailSent: true, receiptWhatsAppSent: true }
      : {
          reminderNextAt: new Date(Date.now() - 1000),
          reminderTokenHash: crypto.randomBytes(32).toString("hex"),
        }),
    ...extra,
  });

const makeChat = async (type: "private" | "group", student: StudentDoc) => {
  const conversation = await Conversation.create({
    type,
    ...(type === "private" ? { student: student._id } : { name: "Group" }),
  });
  const message = await Message.create({
    conversation: conversation._id,
    senderType: "student",
    senderId: String(student._id),
    senderName: student.studentName,
    type: "image",
    clientMessageId: `client-${++counter}`,
    attachments: [
      { storageKey: `key-${counter}`, filename: "a.png", mimeType: "image/png", size: 1 },
    ],
  });
  const member = { conversation: conversation._id };
  await Membership.create({ ...member, memberType: "student", memberId: String(student._id) });
  await ReadState.create({
    ...member, readerType: "student", readerId: String(student._id), lastReadMessage: message._id,
  });
  await ChatAudit.create({ ...member, actorType: "system", actorId: "system", action: "created" });
  return conversation._id;
};

const chatCounts = (conversation: Types.ObjectId) =>
  Promise.all([
    Conversation.countDocuments({ _id: conversation }),
    Message.countDocuments({ conversation }),
    Membership.countDocuments({ conversation }),
    ReadState.countDocuments({ conversation }),
    ChatAudit.countDocuments({ conversation }),
  ]);

/** Full raw contents of the database, for "nothing changed" assertions. */
const snapshot = async (ignoreLocks = true) => {
  const contents: Record<string, unknown> = {};
  await Promise.all(
    Object.values(mongoose.models).map(async (model) => {
      contents[model.modelName] = await model.collection
        .find({}, { sort: { _id: 1 } })
        .toArray();
    })
  );
  if (ignoreLocks) {
    // Acquire/release legitimately touches the lock fields and updatedAt.
    contents.Registration = (contents.Registration as Record<string, unknown>[]).map(
      ({ updatedAt, paymentOrderLockToken, paymentOrderLockUntil, ...rest }) => rest
    );
  }
  return JSON.parse(JSON.stringify(contents));
};

const assertNoLocksHeld = async () => {
  assert.equal(await LifecycleLock.countDocuments(), 0);
  assert.equal(
    await Registration.countDocuments({ paymentOrderLockUntil: { $ne: null } }),
    0
  );
};

before(async () => {
  await mongoose.connect(uri, { dbName: databaseName, serverSelectionTimeoutMS: 10000 });
  assert.equal(mongoose.connection.db!.databaseName, databaseName);
  const { app } = await import("../server.js");
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  server = app.listen(0);
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(async () => {
  await Promise.all(Object.values(mongoose.models).map((model) => model.deleteMany({})));
  adminCookie = await createAdminCookie();
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (mongoose.connection.db?.databaseName === databaseName) {
    await mongoose.connection.db.dropDatabase();
  }
  await mongoose.disconnect();
});

test("rejects unauthenticated, non-admin and foreign-origin requests", async () => {
  const registration = await makeRegistration(await makeStudent());
  const body = { registrationIds: [String(registration._id)] };
  const path = "/registrations/bulk-delete";

  assert.equal((await post(path, body, { origin: ORIGIN })).status, 401);
  assert.equal(
    (await post(path, body, { origin: ORIGIN, cookie: cookie("seminar_student") })).status,
    401
  );
  assert.equal(
    (await post(path, body, { origin: "https://evil.example", cookie: cookie() })).status,
    403
  );
  assert.equal(await Registration.countDocuments(), 1);

  const list = (headers: Record<string, string>) =>
    fetch(`${baseUrl}/api/v1/registrations`, { headers });
  const anonymous = await list({});
  assert.equal(anonymous.status, 401);
  assert.doesNotMatch(await anonymous.text(), /example\.com/);
  const admin = await list({ cookie: cookie() });
  assert.equal(admin.status, 200);
  assert.equal(((await admin.json()) as any).count, 1);
});

test("rejects empty, malformed and oversized selections", async () => {
  const valid = String((await makeRegistration(await makeStudent()))._id);
  for (const ids of [
    undefined, [], "abc", {}, ["not-an-id"], [valid, "bad"], [{ $ne: null }], [null], [123],
    ["abcdefghijkl"], Array.from({ length: 101 }, () => new Types.ObjectId().toHexString()),
  ]) {
    const result = await remove(ids);
    assert.equal(result.status, 400, JSON.stringify(ids)?.slice(0, 60));
    assert.equal(result.body.success, false);
  }
  assert.equal(await Registration.countDocuments(), 1);
});

test("duplicate IDs count once and unknown IDs are reported", async () => {
  const id = String((await makeRegistration(await makeStudent()))._id);
  const unknown = new Types.ObjectId().toHexString();
  const { status, body } = await remove([id, id, id.toUpperCase(), unknown]);
  assert.equal(status, 200);
  assert.equal(body.deletedCount, 1);
  assert.deepEqual(body.deletedRegistrationIds, [id]);
  assert.deepEqual(body.notFoundRegistrationIds, [unknown]);
});

test("mixed paid and unpaid deletion preserves every financial field", async () => {
  const paidReg = await makeRegistration(await makeStudent());
  const unpaidReg = await makeRegistration(await makeStudent());
  const keptReg = await makeRegistration(await makeStudent());
  const paid = await makePayment(paidReg._id);
  const unpaid = await makePayment(unpaidReg._id, "created");
  const kept = await makePayment(keptReg._id, "created");
  const raw = (id: Types.ObjectId) => Payment.collection.findOne({ _id: id });
  const [paidBefore, unpaidBefore, keptBefore] = [
    await raw(paid._id), await raw(unpaid._id), await raw(kept._id),
  ];

  const { status, body } = await remove([String(paidReg._id), String(unpaidReg._id)]);
  assert.equal(status, 200);
  assert.equal(body.deletedCount, 2);
  assert.equal(body.orphanedStudentsDeleted, 2);

  const stopped = {
    remindersStopped: true, reminderNextAt: null, reminderLeaseUntil: null, reminderTokenHash: "",
  };
  // Everything else, including updatedAt, amounts, IDs and receipt state.
  assert.deepEqual(await raw(paid._id), { ...paidBefore, ...stopped });
  assert.deepEqual(await raw(unpaid._id), { ...unpaidBefore, ...stopped });
  assert.deepEqual(await raw(kept._id), keptBefore);
  assert.ok(await Registration.exists({ _id: keptReg._id }));
  await assertNoLocksHeld();
});

test("deletes registration records, anonymizes payment logs, keeps shared data", async () => {
  const student = await makeStudent();
  const other = await makeStudent();
  const registration = await makeRegistration(student);
  const otherRegistration = await makeRegistration(other);
  const payment = await makePayment(registration._id);
  const session = await SeminarSession.create({
    ...seminar, roomName: `room-${++counter}`, status: "scheduled", capacity: 10,
  });

  for (const r of [registration, otherRegistration]) {
    const base = { registrationId: r._id, studentName: r.studentName };
    await Journey.create({
      registrationId: r._id, trackingId: r.trackingId, stage: "s", event: "e",
      idempotencyKey: `k-${++counter}`,
    });
    await Attendance.create({
      ...base, sessionId: session._id, runId: "run", runNumber: 1,
      participantIdentity: `student-${r._id}`, joinedAt: new Date(),
      joinEventId: `join-${++counter}`, leaveEventId: `leave-${counter}`,
    });
    await NotificationLog.create({
      ...base, recipient: r.email, channel: "email", status: "sent",
    });
    await AutomationRun.create({
      ...base, automationKey: "x", recipient: r.email, idempotencyKey: `run-${++counter}`,
    });
    await CommunicationLog.create({
      ...base, recipient: r.email, channel: "email", status: "sent",
    });
    await CommunicationLog.create({
      ...base, paymentId: null as never, recipient: r.email, channel: "email", status: "sent",
    });
    await OTP.create({ emailNormalized: r.email, otpHash: "x", expiresAt: new Date(Date.now() + 60000) });
  }
  const evidence = {
    automationKey: "payment_success_receipt", paymentId: payment._id, channel: "whatsapp" as const,
    templateName: "starsteps_payment_success", status: "delivered" as const, attempt: 2,
    providerMessageId: "wamid.1", manual: true, actor: "admin",
  };
  const personal = {
    studentName: student.studentName, recipient: "+910000000000", message: "hi", error: "e",
  };
  const linked = await CommunicationLog.create({
    ...evidence, ...personal, registrationId: registration._id,
  });
  // Linked only through the payment: still contains personal information.
  const paymentOnly = await CommunicationLog.create({ ...evidence, ...personal });

  const { status, body } = await remove([String(registration._id)]);
  assert.equal(status, 200);
  assert.equal(body.cleanup.communicationLogsDeleted, 2);
  assert.equal(body.cleanup.communicationLogsAnonymized, 2);

  for (const model of [Journey, Attendance, NotificationLog, AutomationRun, CommunicationLog]) {
    const count = (id: Types.ObjectId) =>
      model.collection.countDocuments({ registrationId: id });
    assert.equal(await count(registration._id), 0, model.modelName);
    assert.ok((await count(otherRegistration._id)) > 0, model.modelName);
  }
  assert.equal(await OTP.countDocuments({ emailNormalized: student.email }), 0);
  assert.equal(await OTP.countDocuments({ emailNormalized: other.email }), 1);

  for (const log of [linked, paymentOnly]) {
    const raw = await CommunicationLog.collection.findOne({ _id: log._id });
    for (const key of ["registrationId", ...Object.keys(personal)]) {
      assert.equal(key in raw!, false, key);
    }
    for (const [key, value] of Object.entries(evidence)) {
      assert.deepEqual(raw![key], value, key);
    }
    assert.deepEqual(raw!.createdAt, log.get("createdAt"));
    assert.deepEqual(raw!.updatedAt, log.get("updatedAt"));
  }
  assert.ok(await SeminarSession.exists({ _id: session._id }));
});

test("student and private chat survive while another registration exists", async () => {
  const student = await makeStudent();
  const first = await makeRegistration(student);
  const second = await makeRegistration(student);
  const chat = await makeChat("private", student);

  const result = await remove([String(first._id)]);
  assert.equal(result.body.orphanedStudentsDeleted, 0);
  assert.equal(result.body.preservedSharedStudents, 1);
  assert.equal((await Student.findById(student._id))?.studentId, student.studentId);
  assert.deepEqual(await chatCounts(chat), [1, 1, 1, 1, 1]);

  const last = await remove([String(second._id)]);
  assert.equal(last.body.orphanedStudentsDeleted, 1);
  assert.equal(await Student.countDocuments(), 0);
  assert.deepEqual(await chatCounts(chat), [0, 0, 0, 0, 0]);
});

test("older registrations without a student reference still protect the student", async () => {
  for (const unset of [{ student: 1 }, { student: 1, studentId: 1 }]) {
    const student = await makeStudent("Asha Rao", `legacy${++counter}@example.com`);
    const target = await makeRegistration(student);
    const legacy = await makeRegistration(student, { studentName: "asha   RAO" });
    await Registration.collection.updateOne({ _id: legacy._id }, { $unset: unset });

    const { body } = await remove([String(target._id)]);
    assert.equal(body.preservedSharedStudents, 1);
    assert.ok(await Student.exists({ _id: student._id }));
  }
});

test("sibling with the same email does not keep an orphan student alive", async () => {
  const email = "family@example.com";
  const one = await makeStudent("Sibling One", email);
  const two = await makeStudent("Sibling Two", email);
  const target = await makeRegistration(one);
  await makeRegistration(two);
  await OTP.create({ emailNormalized: email, otpHash: "x", expiresAt: new Date(Date.now() + 60000) });

  const { body } = await remove([String(target._id)]);
  assert.equal(body.orphanedStudentsDeleted, 1);
  assert.equal(await Student.countDocuments({ _id: two._id }), 1);
  assert.equal(await OTP.countDocuments({ emailNormalized: email }), 1);
});

test("only the orphan's private chat is removed", async () => {
  const orphan = await makeStudent();
  const other = await makeStudent();
  const registration = await makeRegistration(orphan);
  await makeRegistration(other);
  const ownChat = await makeChat("private", orphan);
  const otherChat = await makeChat("private", other);
  const group = await makeChat("group", orphan);

  const { body } = await remove([String(registration._id)]);
  assert.equal(body.cleanup.privateConversationsDeleted, 1);
  assert.equal(body.cleanup.attachmentMetadataRemoved, 1);
  assert.equal(body.cleanup.attachmentStorageObjectsDeleted, 0);
  assert.deepEqual(await chatCounts(ownChat), [0, 0, 0, 0, 0]);
  assert.deepEqual(await chatCounts(otherChat), [1, 1, 1, 1, 1]);
  // The group keeps everything except the deleted student's own membership.
  assert.deepEqual(await chatCounts(group), [1, 1, 0, 1, 1]);
});

test("only the deleted student's group memberships are removed", async () => {
  const orphan = await makeStudent();
  const shared = await makeStudent();
  const other = await makeStudent();
  const targets = [await makeRegistration(orphan), await makeRegistration(shared)];
  await makeRegistration(shared);
  await makeRegistration(other);
  const groupA = await makeChat("group", orphan);
  const groupB = await makeChat("group", shared);
  const otherChat = await makeChat("private", other);
  const join = (conversation: Types.ObjectId, memberType: "student" | "admin", memberId: string) =>
    Membership.create({ conversation, memberType, memberId });

  await join(groupB, "student", orphan.studentId); // the other possible ID form
  const kept = [
    await join(groupA, "student", String(other._id)),
    await join(groupA, "student", shared.studentId),
    await join(groupA, "admin", String(orphan._id)), // same value, not a student
  ];
  kept.push(
    ...(await Membership.find({ conversation: { $in: [groupB, otherChat] }, memberId: { $ne: orphan.studentId } }))
  );

  const { body } = await remove(targets.map((r) => String(r._id)));
  assert.equal(body.orphanedStudentsDeleted, 1);
  assert.equal(body.cleanup.groupMembershipsDeleted, 2);
  assert.deepEqual(
    (await Membership.find()).map((m) => String(m._id)).sort(),
    kept.map((m) => String(m._id)).sort()
  );
  assert.equal(await Conversation.countDocuments({ type: "group" }), 2);
  assert.equal(await Message.countDocuments({ conversation: { $in: [groupA, groupB] } }), 2);
});

test("attachment keys are queued for cleanup unless shared or a receipt", async () => {
  const student = await makeStudent();
  const registration = await makeRegistration(student);
  const chat = await makeChat("private", student);
  const group = await makeChat("group", student);
  const groupKey = (await Message.findOne({ conversation: group }))!.attachments[0].storageKey;
  const own = (await Message.findOne({ conversation: chat }))!;
  const ownKey = own.attachments[0].storageKey;
  const file = { filename: "a.png", mimeType: "image/png", size: 1 };
  await Message.updateOne({ _id: own._id }, {
    $push: { attachments: { $each: [
      { ...file, storageKey: groupKey },
      { ...file, storageKey: "payment-receipts/pay_1.pdf" },
    ] } },
  });

  const { body } = await remove([String(registration._id)]);
  assert.equal(body.cleanup.attachmentMetadataRemoved, 3);
  assert.equal(body.cleanup.attachmentCleanupsQueued, 1);
  assert.equal(body.cleanup.attachmentStorageObjectsDeleted, 0);
  const [record, ...rest] = await AttachmentCleanup.find();
  assert.equal(rest.length, 0);
  assert.equal(record.storageKey, ownKey);
  assert.equal(String(record.conversationId), String(chat));
  assert.equal(String(record.messageId), String(own._id));
  assert.equal(record.status, "pending");
});

test("reminder worker never sends for a deleted registration", async () => {
  process.env.WHATSAPP_DRY_RUN = "false"; // In dry-run mode the worker would not look at all.
  const registration = await makeRegistration(await makeStudent());
  await makePayment(registration._id, "created");
  assert.equal((await remove([String(registration._id)])).status, 200);
  assert.equal(await processDueReminder(), false);

  // Even a due payment that somehow still references a missing registration.
  const dangling = await makePayment(new Types.ObjectId(), "created");
  assert.equal(await processDueReminder(), true);
  assert.equal(await processDueReminder(), false);
  const after = await Payment.findById(dangling._id);
  assert.equal(after?.remindersStopped, true);
  assert.equal(after?.reminderCount, 0);
  assert.equal(await CommunicationLog.countDocuments(), 0);
  delete process.env.WHATSAPP_DRY_RUN;
});

test("payment captured after deletion is still recorded as paid", async () => {
  const registration = await makeRegistration(await makeStudent());
  const payment = await makePayment(registration._id, "created");
  const paymentId = `pay_late_${++counter}`;
  const verifyBody = {
    razorpay_order_id: payment.razorpayOrderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: crypto
      .createHmac("sha256", RAZORPAY_SECRET)
      .update(`${payment.razorpayOrderId}|${paymentId}`)
      .digest("hex"),
  };
  const RazorpayApi = createRequire(__filename)("razorpay/dist/api");
  const get = mock.method(RazorpayApi.prototype, "get", async () => ({
    order_id: payment.razorpayOrderId, amount: 9900, currency: "INR", status: "captured",
  }));

  try {
    // While the registration exists, a busy lock must still block verification.
    await Registration.updateOne(
      { _id: registration._id },
      { paymentOrderLockToken: "busy", paymentOrderLockUntil: new Date(Date.now() + 60000) }
    );
    assert.equal((await post("/payments/verify", verifyBody)).status, 409);
    await Registration.updateOne({ _id: registration._id }, { paymentOrderLockUntil: null });

    assert.equal((await remove([String(registration._id)])).status, 200);
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await post("/payments/verify", verifyBody);
      assert.equal(result.status, 200);
      assert.equal(result.body.confirmation.status, "paid");
    }
    const saved = await Payment.findById(payment._id);
    assert.equal(saved?.status, "paid");
    assert.equal(saved?.razorpayPaymentId, paymentId);
    assert.equal(await Journey.countDocuments(), 0);
    assert.equal(await CommunicationLog.countDocuments(), 0);
    assert.ok(get.mock.callCount() > 0);
  } finally {
    get.mock.restore();
  }
});

test("busy payment lock returns 409, changes nothing and releases other locks", async () => {
  const free = await makeRegistration(await makeStudent());
  const busy = await makeRegistration(await makeStudent());
  await makePayment(free._id);
  await Registration.updateOne(
    { _id: busy._id },
    { paymentOrderLockToken: "other-owner", paymentOrderLockUntil: new Date(Date.now() + 60000) }
  );
  const before = await snapshot();

  const { status, body } = await remove([String(free._id), String(busy._id)]);
  assert.equal(status, 409);
  assert.equal(body.success, false);
  assert.deepEqual(await snapshot(), before);
  assert.equal(await LifecycleLock.countDocuments(), 0);
  assert.equal((await Registration.findById(free._id))?.paymentOrderLockUntil, null);
  assert.equal((await Registration.findById(busy._id))?.paymentOrderLockToken, "other-owner");
});

test("busy lifecycle lock returns 409 and an expired one does not block", async () => {
  const student = await makeStudent();
  const registration = await makeRegistration(student);
  const identityHash = getStudentIdentityHash(student.studentName, student.email);
  await LifecycleLock.create({
    identityHash, ownerToken: "other-owner", expiresAt: new Date(Date.now() + 60000),
  });

  assert.equal((await remove([String(registration._id)])).status, 409);
  assert.ok(await Registration.exists({ _id: registration._id }));
  assert.equal((await LifecycleLock.findOne({ identityHash }))?.ownerToken, "other-owner");

  await LifecycleLock.updateOne({ identityHash }, { expiresAt: new Date(Date.now() - 1) });
  assert.equal((await remove([String(registration._id)])).status, 200);
  await assertNoLocksHeld();
});

test("a failure at the last step rolls everything back and a retry succeeds", async () => {
  const student = await makeStudent();
  const registration = await makeRegistration(student);
  const payment = await makePayment(registration._id, "created");
  await makeChat("private", student);
  await makeChat("group", student);
  await makePayment(registration._id, "paid", {
    receiptSent: false, receiptEmailSent: false, receiptWhatsAppSent: false,
  });
  await NotificationLog.create({
    registrationId: registration._id, studentName: "x", recipient: "x", channel: "email", status: "sent",
  });
  await CommunicationLog.create({
    registrationId: registration._id, paymentId: payment._id, studentName: "x", recipient: "x",
    channel: "email", status: "sent",
  });
  const before = await snapshot();

  const failure = mock.method(Student, "deleteMany", () => {
    throw new Error("injected secret detail");
  });
  try {
    const { status, body } = await remove([String(registration._id)]);
    assert.equal(status, 500);
    assert.equal(body.success, false);
    assert.doesNotMatch(JSON.stringify(body), /injected|stack/);
  } finally {
    failure.mock.restore();
  }
  assert.deepEqual(await snapshot(), before);
  await assertNoLocksHeld();

  assert.equal((await remove([String(registration._id)])).status, 200);
  const afterDelete = await snapshot();
  assert.equal((await remove([String(registration._id)])).status, 404);
  assert.deepEqual(await snapshot(), afterDelete);
  await assertNoLocksHeld();
});

test("a database without transaction support fails safely", async () => {
  const student = await makeStudent();
  const registration = await makeRegistration(student);
  await makePayment(registration._id, "created");
  const before = await snapshot();
  const unsupported = mock.method(mongoose.mongo.ClientSession.prototype, "withTransaction", async () => {
    throw new mongoose.mongo.MongoServerError({
      code: 20, message: "Transaction numbers are only allowed on a replica set member or mongos",
    });
  });
  try {
    const { status, body } = await remove([String(registration._id)]);
    assert.equal(status, 500);
    assert.equal(body.success, false);
    assert.equal(unsupported.mock.callCount(), 1);
  } finally {
    unsupported.mock.restore();
  }
  assert.deepEqual(await snapshot(), before);
  await assertNoLocksHeld();
});

test("losing either lock mid-operation aborts without deleting anything", async () => {
  const student = await makeStudent();
  const registration = await makeRegistration(student);
  const startSession = mongoose.startSession.bind(mongoose);

  for (const steal of [
    () => LifecycleLock.updateMany({}, { ownerToken: "thief" }),
    () => Registration.updateMany({}, { paymentOrderLockToken: "thief" }),
  ]) {
    const stolen = mock.method(mongoose, "startSession", async () => {
      await steal();
      return startSession();
    });
    try {
      assert.equal((await remove([String(registration._id)])).status, 409);
    } finally {
      stolen.mock.restore();
    }
    assert.ok(await Registration.exists({ _id: registration._id }));
    assert.ok(await Student.exists({ _id: student._id }));
    await LifecycleLock.deleteMany({});
    await Registration.updateMany({}, { paymentOrderLockToken: "", paymentOrderLockUntil: null });
  }
});

test("records written late for a deleted registration are removed", async () => {
  const kept = await makeRegistration(await makeStudent());
  const goneId = new Types.ObjectId();
  for (const registrationId of [kept._id, goneId]) {
    await NotificationLog.create({
      registrationId, studentName: "x", recipient: "x", channel: "email", status: "sent",
    });
    await purgeArtifactsIfRegistrationDeleted(registrationId);
  }
  assert.equal(await NotificationLog.countDocuments({ registrationId: goneId }), 0);
  assert.equal(await NotificationLog.countDocuments({ registrationId: kept._id }), 1);
});

const verifyBodyFor = (orderId: string, paymentId: string) => ({
  razorpay_order_id: orderId,
  razorpay_payment_id: paymentId,
  razorpay_signature: crypto
    .createHmac("sha256", RAZORPAY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest("hex"),
});

/** Fakes Razorpay, Resend, Meta and R2 in-process and records what was sent. */
const withProviders = async (
  orderId: string,
  run: (providers: {
    emails: any[]; whatsapps: any[]; failEmail: boolean; failWhatsApp: boolean; status: string;
  }) => Promise<void>
) => {
  const providers = {
    emails: [] as any[], whatsapps: [] as any[],
    failEmail: false, failWhatsApp: false, status: "captured",
  };
  const env = {
    RESEND_API_KEY: "re_test", WHATSAPP_DRY_RUN: "false", META_WHATSAPP_ACCESS_TOKEN: "test",
    META_WHATSAPP_PHONE_NUMBER_ID: "1", META_WHATSAPP_API_VERSION: "v1",
  };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key] ?? ""]));
  const realFetch = globalThis.fetch;
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const mocks = [
    mock.method(createRequire(__filename)("razorpay/dist/api").prototype, "get", async () => ({
      order_id: orderId, amount: 9900, currency: "INR", status: providers.status,
      created_at: 1_798_000_000, method: "upi",
    })),
    mock.method(S3Client.prototype, "send", async (command: any) => {
      command.input.Body?.destroy?.();
      return {};
    }),
    mock.method(globalThis, "fetch", async (input: any, init?: any) => {
      const url = String(input?.url ?? input);
      if (url.startsWith(baseUrl)) return realFetch(input, init);
      if (url.startsWith("https://api.resend.com")) {
        if (providers.failEmail) return reply(500, { name: "application_error", message: "down" });
        providers.emails.push(JSON.parse(init.body));
        return reply(200, { id: "email-1" });
      }
      if (url.startsWith("https://graph.facebook.com")) {
        if (providers.failWhatsApp) return reply(500, { error: { message: "down" } });
        providers.whatsapps.push(JSON.parse(init.body));
        return reply(200, { messages: [{ id: "wamid.test" }] });
      }
      throw new Error(`Unexpected request to ${url}`);
    }),
  ];
  Object.assign(process.env, env);
  try {
    await run(providers);
  } finally {
    Object.assign(process.env, previous);
    for (const item of mocks) item.mock.restore();
  }
};

const adminHeaders = () => ({ cookie: cookie(), origin: ORIGIN });
const reviewPath = (id: unknown, action: string) => `/payments/receipt-reviews/${id}/${action}`;
const listReviews = async () => {
  const response = await fetch(`${baseUrl}/api/v1/payments/receipt-reviews`, {
    headers: { cookie: cookie() },
  });
  return ((await response.json()) as any).reviews as any[];
};
const recipient = {
  studentName: "Asha <Rao>", seminar: "Seminar A", email: "payer@example.com", phone: "+919999999999",
};

test("payment completed before deletion: receipts sent once, no review", async () => {
  const student = await makeStudent();
  const registration = await makeRegistration(student);
  const payment = await makePayment(registration._id, "created");
  await withProviders(payment.razorpayOrderId, async ({ emails, whatsapps }) => {
    const body = verifyBodyFor(payment.razorpayOrderId, "pay_before");
    const replies = await Promise.all([post("/payments/verify", body), post("/payments/verify", body)]);
    assert.ok(replies.some((r) => r.status === 200));
    assert.equal((await post("/payments/verify", body)).status, 200);
    assert.equal(emails.length, 1);
    assert.equal(whatsapps.length, 1);
    assert.deepEqual([emails[0].to].flat(), [student.email]);
    assert.equal(whatsapps[0].to, "910000000000");
    assert.deepEqual(
      whatsapps[0].template.components[1].parameters.map((p: any) => p.text).slice(3),
      ["pay_before", "upi", "Star Steps", seminar.seminarName]
    );
    const logs = await CommunicationLog.find({ paymentId: payment._id });
    assert.equal(logs.length, 2);
    assert.ok(logs.every((log) => String(log.registrationId) === String(registration._id)));

    const paid = await Payment.findById(payment._id);
    assert.equal(paid?.receiptSent, true);
    const { body: result } = await remove([String(registration._id)]);
    assert.equal(result.cleanup.receiptsNeedingReview, 0);
    assert.equal((await post("/payments/verify", body)).status, 200);
    assert.deepEqual(await listReviews(), []);
    assert.equal(emails.length + whatsapps.length, 2);
  });
});

test("payment during deletion: webhook retries until recorded, then waits for review", async () => {
  const registration = await makeRegistration(await makeStudent());
  const payment = await makePayment(registration._id, "created");
  const orderId = payment.razorpayOrderId;
  const events = createRazorpayWebhookEventService();
  const verifyStatuses: number[] = [];
  const worker = createRazorpayWebhookWorker({
    events,
    listPendingEvents: async () =>
      WebhookEvent.find({ status: { $in: ["pending", "failed"] } }).select("eventId").lean(),
    fetchPayment: async (id) => ({ id, order_id: orderId, status: "captured" }),
    fetchOrderPayments: async () => ({ items: [{ id: "pay_during", status: "captured" }] }),
    reconcileCapturedPayment: async (paymentId, order) => {
      const { status } = await post("/payments/verify", verifyBodyFor(order, paymentId));
      verifyStatuses.push(status);
      if (status !== 200) throw new Error(`verify ${status}`);
    },
    markPaymentFailed: async () => assert.fail("must not be marked failed"),
    logError: () => undefined,
  });

  await withProviders(orderId, async ({ emails, whatsapps }) => {
    await events.receive({ eventId: "evt_1", event: "payment.captured", paymentId: "pay_during", orderId });
    // Deletion holds every lock when it opens its session.
    const startSession = mongoose.startSession.bind(mongoose);
    const hook = mock.method(mongoose, "startSession", async () => {
      await worker.processPendingEvents();
      return startSession();
    });
    try {
      assert.equal((await remove([String(registration._id)])).status, 200);
    } finally {
      hook.mock.restore();
    }
    assert.deepEqual(verifyStatuses, [409]);
    assert.equal((await WebhookEvent.findOne({ eventId: "evt_1" }))?.status, "failed");

    await worker.processPendingEvents();
    await events.receive({ eventId: "evt_2", event: "order.paid", paymentId: "", orderId });
    await worker.processPendingEvents();
    assert.deepEqual(verifyStatuses, [409, 200, 200]);
    assert.equal(await WebhookEvent.countDocuments({ status: "processed" }), 2);

    const saved = await Payment.findById(payment._id);
    assert.equal(saved?.status, "paid");
    assert.equal(saved?.razorpayPaymentId, "pay_during");
    const reviews = await listReviews();
    assert.equal(reviews.length, 1);
    assert.equal(reviews[0].razorpayPaymentId, "pay_during");
    assert.equal(emails.length + whatsapps.length, 0, "no unverified recipient is contacted");
  });
});

test("reviewed receipt: validated, retryable per channel, never sent twice", async () => {
  const payment = await makePayment(new Types.ObjectId(), "created");
  await withProviders(payment.razorpayOrderId, async (providers) => {
    const body = verifyBodyFor(payment.razorpayOrderId, "pay_after");
    assert.equal((await post("/payments/verify", body)).status, 200);
    const send = (input: unknown, headers: Record<string, string> = adminHeaders()) =>
      post(reviewPath(payment._id, "send"), input, headers);

    assert.equal((await send(recipient, { origin: ORIGIN })).status, 401);
    assert.equal((await send(recipient, { cookie: cookie(), origin: "https://evil.example" })).status, 403);
    for (const bad of [
      {}, { ...recipient, email: "", phone: "" }, { ...recipient, email: "nope" },
      { ...recipient, phone: "abc" }, { ...recipient, studentName: " " }, { ...recipient, seminar: "" },
    ]) assert.equal((await send(bad)).status, 400);

    providers.status = "refunded";
    assert.equal((await send(recipient)).status, 409);
    providers.status = "captured";
    assert.equal(providers.emails.length + providers.whatsapps.length, 0);

    providers.failWhatsApp = true;
    const partial = await send(recipient);
    assert.equal(partial.status, 502);
    assert.deepEqual(partial.body.outcome, { email: "sent", whatsapp: "failed" });
    assert.equal((await listReviews()).length, 1);

    providers.failWhatsApp = false;
    const replies = await Promise.all([send(recipient), send(recipient)]);
    assert.ok(replies.some((r) => r.status === 200), JSON.stringify(replies));
    assert.equal((await send(recipient)).status, 404);
    assert.equal(providers.emails.length, 1);
    assert.equal(providers.whatsapps.length, 1);
    assert.match(providers.emails[0].html, /Asha &lt;Rao&gt;/);
    assert.deepEqual(await listReviews(), []);

    const saved = await Payment.findById(payment._id);
    assert.equal(saved?.receiptSent, true);
    assert.equal(saved?.receiptReviewResolution, "receipt_sent");
    const logs = JSON.stringify(await CommunicationLog.find({ paymentId: payment._id }));
    assert.doesNotMatch(logs, /Asha|payer@|9999999999/);
  });
});

test("paid but unreceipted payment is flagged at deletion and can be closed manually", async () => {
  const registration = await makeRegistration(await makeStudent());
  const payment = await makePayment(registration._id, "paid", {
    receiptSent: false, receiptEmailSent: false, receiptWhatsAppSent: false,
  });
  const { body } = await remove([String(registration._id)]);
  assert.equal(body.cleanup.receiptsNeedingReview, 1);
  const flagged = await Payment.findById(payment._id);
  assert.deepEqual(flagged?.get("updatedAt"), payment.get("updatedAt"));
  assert.equal((await listReviews()).length, 1);

  const path = reviewPath(payment._id, "resolve");
  assert.equal((await post(path, {}, { origin: ORIGIN })).status, 401);
  assert.equal((await post(reviewPath("bad", "resolve"), {}, adminHeaders())).status, 400);
  assert.equal((await post(path, {}, adminHeaders())).status, 200);
  assert.equal((await post(path, {}, adminHeaders())).status, 404);
  assert.deepEqual(await listReviews(), []);
  const saved = await Payment.findById(payment._id);
  assert.equal(saved?.receiptReviewResolution, "handled_manually");
  assert.equal(saved?.status, "paid");
  assert.equal(saved?.amount, 99);
});

const makeSeminar = async (title = `Managed ${++counter}`) =>
  String((await Seminar.create({
    title, date: "2027-02-15", startTime: "11:00", endTime: "13:00",
    startsAt: new Date("2027-02-15T05:30:00Z"), endsAt: new Date("2027-02-15T07:30:00Z"),
    capacity: 50, published: true,
  }))._id);

const register = async (studentName: string, email: string, seminarId?: string) =>
  post("/registrations", {
    studentName, email, phone: "+910000000000", seminarId: seminarId ?? (await makeSeminar()),
  });

test("registration keeps the Student ID rule, including parallel sign-ups", async () => {
  const email = `rule${++counter}@example.com`;
  const parallel = await Promise.all([
    register("Asha Rao", email),
    register("  asha   RAO ", email.toUpperCase()),
    register("Asha Rao", ` ${email} `),
  ]);
  assert.deepEqual(parallel.map((r) => r.status), [201, 201, 201]);
  assert.equal(new Set(parallel.map((r) => r.body.studentId)).size, 1);
  assert.ok(parallel[0].body.registration._id);
  assert.ok(parallel[0].body.trackingId);

  const sibling = await register("Ravi Rao", email);
  assert.notEqual(sibling.body.studentId, parallel[0].body.studentId);
  assert.equal(await Student.countDocuments(), 2);
  assert.equal(await Journey.countDocuments({ event: "registration.created" }), 4);
  await assertNoLocksHeld();
});

test("concurrent registration and deletion never corrupts student identity", async () => {
  const email = `race${++counter}@example.com`;
  let current = String((await register("Race Student", email)).body.registration._id);

  for (let round = 0; round < 5; round++) {
    // Prepared first, so that both requests start together.
    const raceSeminar = await makeSeminar();
    const [deleted, created] = await Promise.all([
      remove([current]),
      register("Race Student", email, raceSeminar),
    ]);
    assert.ok([200, 409].includes(deleted.status), `delete ${deleted.status}`);
    assert.equal(created.status, 201);
    if (deleted.status === 409) assert.equal((await remove([current])).status, 200);

    // Exactly one registration remains and it points at a live student.
    const registrations = await Registration.find();
    assert.equal(registrations.length, 1);
    const students = await Student.find();
    assert.equal(students.length, 1);
    assert.equal(String(registrations[0].student), String(students[0]._id));
    assert.equal(registrations[0].studentId, students[0].studentId);

    // No history or log outlives its registration.
    current = String(registrations[0]._id);
    for (const model of [Journey, NotificationLog, CommunicationLog]) {
      assert.equal(
        await model.collection.countDocuments({
          registrationId: { $ne: registrations[0]._id },
        }),
        0,
        model.modelName
      );
    }
  }
  await assertNoLocksHeld();
});

test("deletes a full batch of 100", async () => {
  const students = await Student.insertMany(
    Array.from({ length: 100 }, (_, i) => ({
      studentId: `SS-BATCH-${i}`, studentName: `Batch ${i}`, studentNameNormalized: `batch ${i}`,
      email: `batch${i}@example.com`, emailNormalized: `batch${i}@example.com`, idYear: 2026,
    }))
  );
  const registrations = await Registration.insertMany(
    students.map((s, i) => ({
      trackingId: `SS-T-BATCH-${i}`, student: s._id, studentId: s.studentId,
      studentName: s.studentName, email: s.email, phone: "0", ...seminar,
    }))
  );
  const { status, body } = await remove(registrations.map((r) => String(r._id)));
  assert.equal(status, 200);
  assert.equal(body.deletedCount, 100);
  assert.equal(body.orphanedStudentsDeleted, 100);
  await assertNoLocksHeld();
});
