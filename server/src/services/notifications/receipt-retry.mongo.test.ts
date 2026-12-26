// Receipts that could not be delivered: retries, limits and the admin list.
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import crypto from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import type { Server } from "node:http";
import fs from "node:fs";
import os from "node:os";
import type { AddressInfo } from "node:net";
import { S3Client } from "@aws-sdk/client-s3";
import dotenv from "dotenv";
import { createAdminCookie } from "../../test-utils/adminCookie.js";
import mongoose, { Types } from "mongoose";
import { retryDelayMs } from "./automation-defaults.service.js";
import CommunicationLog from "../../models/CommunicationLog.js";
import Payment from "../../models/Payment.js";
import Registration from "../../models/Registration.js";
import { paymentOrderLock } from "../paymentOrderLock.instance.js";
import {
  MAX_RECEIPT_ATTEMPTS,
  processDueReceipt,
  startReceiptRetryScheduler,
  stopReceiptRetryScheduler,
} from "./receipt-retry.service.js";

dotenv.config();

const uri = process.env.MONGODB_TEST_URI || "";
if (!uri) throw new Error("MONGODB_TEST_URI is required.");
const baseName = new URL(uri).pathname.replace("/", "");
if (!/[_-]test$/i.test(baseName)) {
  throw new Error("Refusing to run outside a dedicated test database.");
}
const databaseName = `${baseName.replace(/[_-]test$/i, "")}_receipt_retry_${process.pid}_test`;

const ORIGIN = "http://localhost:5173";
const adminSecret = "receipt-retry-admin-http-test-secret";
const keySecret = "receipt-retry-razorpay-test-secret";
Object.assign(process.env, {
  NODE_ENV: "test", ADMIN_SESSION_SECRET: adminSecret, ADMIN_FRONTEND_ORIGINS: ORIGIN,
  RAZORPAY_KEY_ID: "rzp_test_receipts", RAZORPAY_KEY_SECRET: keySecret,
  RESEND_API_KEY: "re_test", WHATSAPP_DRY_RUN: "false", META_WHATSAPP_ACCESS_TOKEN: "test",
  META_WHATSAPP_PHONE_NUMBER_ID: "1", META_WHATSAPP_API_VERSION: "v1",
  R2_ACCOUNT_ID: "test", R2_ACCESS_KEY_ID: "test", R2_SECRET_ACCESS_KEY: "test",
  R2_ENDPOINT: "http://127.0.0.1:9", R2_BUCKET_NAME: "test",
  ENABLE_RECEIPT_RETRY_SCHEDULER: "",
});

let server: Server;
let baseUrl = "";
let counter = 0;
let emails: any[] = [];
let whatsapps: any[] = [];
let razorpayWrites = 0;
const down = { email: 0, whatsapp: 0, razorpay: false, storage: false };
let remoteStatus = "captured";

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const makeOrder = async () => {
  const registration = await Registration.create({
    studentName: "Asha", email: `asha${++counter}@example.com`, phone: "9876543210",
    seminarName: "Seminar", seminarDate: "2099-02-15", seminarTime: "11:00", seminarSlot: "Weekend",
  });
  const payment = await Payment.create({
    registrationId: registration._id, razorpayOrderId: `order_receipt_${counter}`, amount: 99, status: "created",
  });
  return { registration, payment };
};
const paymentIdOf = (payment: { razorpayOrderId: string }) => payment.razorpayOrderId.replace("order", "pay");
const verify = async (payment: { razorpayOrderId: string }) => {
  const body = { razorpay_order_id: payment.razorpayOrderId, razorpay_payment_id: paymentIdOf(payment) };
  const response = await fetch(`${baseUrl}/api/v1/payments/verify`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...body,
      razorpay_signature: crypto.createHmac("sha256", keySecret)
        .update(`${body.razorpay_order_id}|${body.razorpay_payment_id}`).digest("hex"),
    }),
  });
  // The API answers just before it releases the payment lock.
  for (let i = 0; i < 100 && (await Registration.exists({ paymentOrderLockToken: { $nin: ["", null] } })); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(response.status, 200);
};
const admin = async (method: string, path = "", body?: unknown) => {
  const response = await fetch(`${baseUrl}/api/v1/payments/receipt-reviews${path}`, {
    method,
    headers: {
      "content-type": "application/json", origin: ORIGIN,
      cookie: await createAdminCookie(),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: (await response.json()) as any };
};
const read = async (id: unknown) => (await Payment.findById(id).lean())!;
/** The stored financial facts, and updatedAt, which is shown as the paid date. */
const financial = async (id: unknown) => {
  const { status, amount, currency, razorpayOrderId, razorpayPaymentId, registrationId, updatedAt } = await read(id);
  return { status, amount, currency, razorpayOrderId, razorpayPaymentId, registrationId: String(registrationId), updatedAt };
};
const makeDue = (id: unknown) =>
  Payment.updateOne(
    { _id: id, receiptNextAttemptAt: { $ne: null } },
    { receiptNextAttemptAt: new Date(Date.now() - 1000) },
    { timestamps: false }
  );
const failAll = (status = 500) => { down.email = status; down.whatsapp = status; };
const recover = () => { down.email = 0; down.whatsapp = 0; };

/** A paid payment whose receipt failed on both channels. */
const failedReceipt = async () => {
  const order = await makeOrder();
  failAll();
  await verify(order.payment);
  recover();
  return order;
};

before(async () => {
  await mongoose.connect(uri, { dbName: databaseName, serverSelectionTimeoutMS: 10000 });
  const { app } = await import("../../server.js");
  await Promise.all([Payment, Registration, CommunicationLog].map((model) => (model as any).init()));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  for (const level of ["log", "warn", "error"] as const) mock.method(console, level, () => {});
  const razorpay = createRequire(__filename)("razorpay/dist/api").prototype;
  for (const method of ["post", "put", "patch", "delete"]) {
    if (razorpay[method]) mock.method(razorpay, method, async () => { razorpayWrites++; return {}; });
  }
  mock.method(razorpay, "get", async ({ url }: any) => {
    if (down.razorpay) throw new Error("Razorpay unavailable");
    const id = url.split("/").pop();
    return {
      id, order_id: id.replace("pay", "order"), amount: 9900, currency: "INR",
      status: remoteStatus, created_at: 1_798_000_000, method: "upi",
    };
  });
  mock.method(S3Client.prototype, "send", async (command: any) => {
    command.input.Body?.destroy?.();
    if (down.storage) throw new Error("R2 unavailable");
    return {};
  });
  const realFetch = globalThis.fetch;
  mock.method(globalThis, "fetch", async (input: any, init?: any) => {
    const url = String(input?.url ?? input);
    if (url.startsWith(baseUrl)) return realFetch(input, init);
    if (url.startsWith("https://api.resend.com")) {
      if (down.email) return reply(down.email, { name: "error", message: "rejected", statusCode: down.email });
      emails.push(JSON.parse(init.body));
      return reply(200, { id: "email" });
    }
    if (url.startsWith("https://graph.facebook.com")) {
      if (down.whatsapp) return reply(down.whatsapp, { error: { message: "rejected", code: down.whatsapp === 400 ? 132001 : 1 } });
      whatsapps.push(JSON.parse(init.body));
      return reply(200, { messages: [{ id: "wamid" }] });
    }
    throw new Error(`Unexpected request to ${url}`);
  });
});

beforeEach(async () => {
  emails = [];
  whatsapps = [];
  razorpayWrites = 0;
  recover();
  down.razorpay = false;
  down.storage = false;
  remoteStatus = "captured";
  await Promise.all([Payment, Registration, CommunicationLog].map((model) => (model as any).deleteMany({})));
});

after(async () => {
  await stopReceiptRetryScheduler();
  mock.restoreAll();
  if (server) await new Promise((resolve) => server.close(resolve));
  assert.equal(mongoose.connection.db?.databaseName, databaseName);
  await mongoose.connection.db!.dropDatabase();
  await mongoose.disconnect();
});

test("a delivered receipt leaves nothing to retry or review", async () => {
  const { payment } = await makeOrder();
  await verify(payment);
  const saved = await read(payment._id);
  assert.deepEqual([saved.receiptSent, saved.receiptNextAttemptAt, saved.receiptAttempts], [true, null, 0]);
  assert.equal(await processDueReceipt(), false);
  assert.deepEqual((await admin("GET")).body.reviews, []);
});

test("a failed receipt is listed at once, retried, delivered once and closed", async () => {
  const { registration, payment } = await failedReceipt();
  const before = await financial(payment._id);
  assert.equal(before.status, "paid");
  const { body } = await admin("GET");
  assert.equal(body.automaticRetries, false);
  assert.equal(body.reviews.length, 1);
  assert.equal(body.reviews[0].registrationId.email, registration.email);
  assert.equal(await processDueReceipt(), false, "not before the planned time");

  await makeDue(payment._id);
  assert.equal(await processDueReceipt(), true);
  assert.deepEqual([emails.length, whatsapps.length], [1, 1]);
  const saved = await read(payment._id);
  assert.deepEqual(
    [saved.receiptSent, saved.receiptNextAttemptAt, saved.receiptAttempts, saved.receiptReviewResolution],
    [true, null, 2, "receipt_sent"]
  );
  assert.deepEqual((await admin("GET")).body.reviews, []);
  assert.deepEqual(await financial(payment._id), before);
  assert.equal(razorpayWrites, 0);

  await verify(payment);
  assert.equal(await processDueReceipt(), false);
  assert.deepEqual([emails.length, whatsapps.length], [1, 1]);
});

test("only the failed channel is sent again", async () => {
  const { payment } = await makeOrder();
  down.whatsapp = 500;
  await verify(payment);
  assert.deepEqual((await admin("GET")).body.reviews, [], "the student already has a receipt");
  recover();
  await makeDue(payment._id);
  await processDueReceipt();
  assert.deepEqual([emails.length, whatsapps.length], [1, 1]);
  assert.equal((await read(payment._id)).receiptSent, true);
});

test("a failed R2 upload delays only WhatsApp", async () => {
  const { payment } = await makeOrder();
  down.storage = true;
  await verify(payment);
  assert.deepEqual([emails.length, whatsapps.length], [1, 0]);
  await makeDue(payment._id);
  await processDueReceipt();
  assert.equal((await read(payment._id)).receiptAttempts, 2);
  down.storage = false;
  await makeDue(payment._id);
  await processDueReceipt();
  assert.deepEqual([emails.length, whatsapps.length], [1, 1]);
  assert.equal((await read(payment._id)).receiptSent, true);
});

test("parallel PDFs of one payment are separate, and a missing file is an ordinary error", async () => {
  const { generatePaymentReceipt } = await import("./receipt.service.js");
  const { uploadReceiptToR2 } = await import("./r2.service.js");
  const data = {
    studentName: "Asha", seminarName: "Seminar", seminarSlot: "Weekend", amount: 99, paymentId: "pay_same",
    registrationId: "r", studentId: "s", email: "asha@example.com",
    paidAt: new Date(1_798_000_000_000),
  };
  const [first, second] = await Promise.all([generatePaymentReceipt(data), generatePaymentReceipt(data)]);
  assert.notEqual(first, second);
  // Equal content lets Resend recognize a repeated email.
  assert.ok(fs.readFileSync(first).equals(fs.readFileSync(second)));
  fs.unlinkSync(first);
  await uploadReceiptToR2(second, "pay_same");
  fs.unlinkSync(second);
  await assert.rejects(uploadReceiptToR2(second, "pay_same"), /ENOENT/);
});

test("a PDF that cannot be created leaves the payment paid, and is retried", async () => {
  const { payment } = await makeOrder();
  const noFolder = mock.method(os, "tmpdir", () => "/nonexistent-receipt-folder");
  await verify(payment).finally(() => noFolder.mock.restore());
  const before = await financial(payment._id);
  assert.equal(before.status, "paid");
  assert.equal(emails.length + whatsapps.length, 0);
  assert.equal((await admin("GET")).body.reviews.length, 1);
  await makeDue(payment._id);
  await processDueReceipt();
  assert.deepEqual([emails.length, whatsapps.length], [1, 1]);
  assert.deepEqual(await financial(payment._id), before);
});

test("a send interrupted by a crash is finished after the restart", async () => {
  const { payment } = await failedReceipt();
  // The old process held both channels when it was killed.
  const held = (until: Date) => Payment.updateOne({ _id: payment._id }, {
    receiptEmailClaimToken: "old", receiptEmailLeaseUntil: until,
    receiptWhatsAppClaimToken: "old", receiptWhatsAppLeaseUntil: until,
    receiptNextAttemptAt: new Date(Date.now() - 1000),
  });
  await held(new Date(Date.now() + 60_000));
  await processDueReceipt();
  assert.equal(emails.length + whatsapps.length, 0, "still claimed");
  assert.ok((await read(payment._id)).receiptNextAttemptAt! > new Date());
  await held(new Date(Date.now() - 1000));
  await processDueReceipt();
  assert.deepEqual([emails.length, whatsapps.length], [1, 1]);
});

test("retries wait longer each time, stop at the limit and stay listed", async () => {
  const { payment } = await failedReceipt();
  const before = await financial(payment._id);
  failAll();
  for (let attempt = 1; attempt < MAX_RECEIPT_ATTEMPTS; attempt++) {
    const saved = await read(payment._id);
    assert.equal(saved.receiptAttempts, attempt);
    const wait = saved.receiptNextAttemptAt!.getTime() - Date.now();
    assert.ok(Math.abs(wait - retryDelayMs(attempt, 300)) < 10_000, `attempt ${attempt}: ${wait}`);
    await makeDue(payment._id);
    assert.equal(await processDueReceipt(), true);
  }
  const saved = await read(payment._id);
  assert.deepEqual(
    [saved.receiptAttempts, saved.receiptNextAttemptAt, saved.receiptReviewStatus],
    [MAX_RECEIPT_ATTEMPTS, null, "pending"]
  );
  assert.equal(await processDueReceipt(), false);
  assert.equal(await CommunicationLog.countDocuments({ channel: "email" }), MAX_RECEIPT_ATTEMPTS);
  assert.equal((await admin("GET")).body.reviews.length, 1);
  assert.deepEqual(await financial(payment._id), before);
  assert.equal(razorpayWrites, 0);
});

test("a message the providers reject for good is not retried", async () => {
  const { payment } = await makeOrder();
  down.email = 422;
  down.whatsapp = 400;
  await verify(payment);
  const saved = await read(payment._id);
  assert.deepEqual([saved.receiptNextAttemptAt, saved.receiptReviewStatus], [null, "pending"]);
  assert.equal(await processDueReceipt(), false);
});

test("a payment refunded since gets no receipt and waits for an admin", async () => {
  const { payment } = await failedReceipt();
  remoteStatus = "refunded";
  await makeDue(payment._id);
  await processDueReceipt();
  const saved = await read(payment._id);
  assert.deepEqual([saved.status, saved.receiptNextAttemptAt, saved.receiptReviewStatus], ["paid", null, "pending"]);
  assert.equal(emails.length + whatsapps.length, 0);
});

test("an unreachable Razorpay delays the receipt", async () => {
  const { payment } = await failedReceipt();
  down.razorpay = true;
  await makeDue(payment._id);
  await processDueReceipt();
  assert.ok((await read(payment._id)).receiptNextAttemptAt! > new Date());
  down.razorpay = false;
  await makeDue(payment._id);
  await processDueReceipt();
  assert.deepEqual([emails.length, whatsapps.length], [1, 1]);
});

test("parallel workers, a repeated verification and an admin send one receipt", async () => {
  const { payment } = await failedReceipt();
  await makeDue(payment._id);
  await Promise.all([
    ...Array.from({ length: 5 }, () => processDueReceipt()),
    verify(payment).catch(() => undefined), // 409 while the worker holds the lock.
    admin("POST", `/${payment._id}/send`, {
      studentName: "Asha", seminar: "Weekend", email: "asha@example.com", phone: "9876543210",
    }),
  ]);
  await makeDue(payment._id);
  await processDueReceipt();
  assert.deepEqual([emails.length, whatsapps.length], [1, 1]);
  assert.equal((await read(payment._id)).receiptSent, true);
});

test("a crash before the first delivery is noticed; repeated crashes end in review", async () => {
  // Paid was saved, then the server stopped: no attempt was recorded.
  const { payment } = await makeOrder();
  await Payment.updateOne({ _id: payment._id }, {
    status: "paid", razorpayPaymentId: paymentIdOf(payment), receiptNextAttemptAt: new Date(Date.now() - 1000),
  });
  assert.equal((await admin("GET")).body.reviews.length, 1);
  await processDueReceipt();
  assert.deepEqual([emails.length, whatsapps.length], [1, 1]);

  const { payment: crashing } = await failedReceipt();
  await Payment.updateOne({ _id: crashing._id }, { receiptAttempts: MAX_RECEIPT_ATTEMPTS });
  await makeDue(crashing._id);
  await processDueReceipt();
  const saved = await read(crashing._id);
  assert.deepEqual([saved.receiptNextAttemptAt, saved.receiptReviewStatus], [null, "pending"]);
  assert.equal(emails.length, 1);
});

test("a busy registration waits without using up an attempt; a deleted one goes to review", async () => {
  const { registration, payment } = await failedReceipt();
  const lock = await paymentOrderLock.acquire(registration._id);
  await makeDue(payment._id);
  await processDueReceipt();
  let saved = await read(payment._id);
  assert.equal(saved.receiptAttempts, 1);
  assert.ok(saved.receiptNextAttemptAt! > new Date());
  await paymentOrderLock.release(registration._id, lock!);

  await Registration.deleteOne({ _id: registration._id });
  await makeDue(payment._id);
  await processDueReceipt();
  saved = await read(payment._id);
  assert.deepEqual([saved.receiptNextAttemptAt, saved.receiptReviewStatus], [null, "pending"]);
  assert.equal(emails.length + whatsapps.length, 0);
});

test("an admin decision ends automatic retries, also for payments from before this feature", async () => {
  const { payment } = await failedReceipt();
  assert.equal((await admin("POST", `/${payment._id}/resolve`, {})).status, 200);
  assert.equal((await read(payment._id)).receiptNextAttemptAt, null);
  await verify(payment); // Repeated webhook: may deliver, but reopens nothing.
  assert.deepEqual((await admin("GET")).body.reviews, []);

  const { registration, payment: old } = await makeOrder();
  await Payment.collection.updateOne({ _id: old._id }, {
    $set: { status: "paid", razorpayPaymentId: paymentIdOf(old) },
    $unset: { receiptAttempts: "", receiptNextAttemptAt: "", receiptReviewStatus: "" },
  });
  assert.equal(await processDueReceipt(), false, "old payments are not sent automatically");
  assert.equal((await admin("GET")).body.reviews.length, 1);
  const sent = await admin("POST", `/${old._id}/send`, {
    studentName: "Asha", seminar: "Weekend", email: registration.email,
  });
  assert.equal(sent.status, 200);
  assert.deepEqual((await admin("GET")).body.reviews, []);
  assert.equal(await CommunicationLog.countDocuments({ paymentId: old._id, recipient: registration.email }), 1);
  assert.equal((await admin("POST", `/${new Types.ObjectId()}/resolve`, {})).status, 404);
});

test("restarting the scheduler neither repeats nor loses a receipt", async () => {
  const waitFor = async (count: number) => {
    for (let i = 0; i < 100 && whatsapps.length < count; i++) await new Promise((r) => setTimeout(r, 20));
    await stopReceiptRetryScheduler();
  };
  const { payment } = await failedReceipt();
  await makeDue(payment._id); // Became due while the server was off.
  startReceiptRetryScheduler();
  startReceiptRetryScheduler();
  await waitFor(1);
  assert.equal((await read(payment._id)).receiptSent, true, "stopping waits for the result");

  startReceiptRetryScheduler();
  await new Promise((r) => setTimeout(r, 200));
  await stopReceiptRetryScheduler();
  assert.deepEqual([emails.length, whatsapps.length], [1, 1]);
});
