import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import mongoose, { Types } from "mongoose";
import dotenv from "dotenv";
import { createPaymentTokenRestorationService } from "./paymentTokenRestoration.service.js";

dotenv.config();

const uri = process.env.MONGODB_TEST_URI || "";
if (!uri) throw new Error("MONGODB_TEST_URI is required");

const databaseName = new URL(uri).pathname.replace("/", "").split("?")[0];
if (!/[_-]test$/i.test(databaseName)) {
  throw new Error("Refusing to run: database name must end in _test or -test");
}

const collection = () => mongoose.connection.collection("payments");
const registrationIds: Types.ObjectId[] = [];

const service = createPaymentTokenRestorationService({
  updateOne: async (filter, update) => {
    const mongoFilter = { ...filter };

    // Native MongoDB collections do not cast string IDs like Mongoose does.
    if (
      typeof mongoFilter._id === "string" &&
      Types.ObjectId.isValid(mongoFilter._id)
    ) {
      mongoFilter._id = new Types.ObjectId(mongoFilter._id);
    }

    return collection().updateOne(mongoFilter, update);
  },
});

const tokenHash = "a".repeat(64);

async function insertConsumedPayment(remindersStopped = false) {
  const registrationId = new Types.ObjectId();
  const paymentId = new Types.ObjectId();
  registrationIds.push(registrationId);

  const now = new Date();

  await collection().insertOne({
    _id: paymentId,
    registrationId,
    razorpayOrderId: `test_restore_${paymentId.toHexString()}`,
    razorpayPaymentId: "",
    amount: 10000,
    currency: "INR",
    status: "created",
    orderSuperseded: false,
    remindersStopped,
    reminderTokenHash: "",
    reminderNextAt: null,
    reminderLeaseUntil: null,
    reminderCount: 0,
    createdAt: now,
    updatedAt: now,
  });

  return paymentId;
}

before(async () => {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  await mongoose.connection.db!.admin().command({ ping: 1 });
  console.log(`Connected to isolated test database: ${databaseName}`);
});

after(async () => {
  if (registrationIds.length) {
    await collection().deleteMany({
      registrationId: { $in: registrationIds },
    });
  }
  await mongoose.disconnect();
});

test("MongoDB restores the consumed token hash", async () => {
  const paymentId = await insertConsumedPayment();

  await service.restore({
    paymentId: paymentId.toHexString(),
    tokenHash,
    now: new Date("2026-12-16T10:00:00.000Z"),
  });

  const record = await collection().findOne({ _id: paymentId });

  assert.equal(record?.reminderTokenHash, tokenHash);
});

test("MongoDB schedules retry exactly five minutes later and clears lease", async () => {
  const paymentId = await insertConsumedPayment();
  const now = new Date("2026-12-16T10:00:00.000Z");

  await service.restore({
    paymentId: paymentId.toHexString(),
    tokenHash,
    now,
  });

  const record = await collection().findOne({ _id: paymentId });

  assert.equal(
    new Date(record!.reminderNextAt).toISOString(),
    "2026-12-16T10:05:00.000Z"
  );
  assert.equal(record?.reminderLeaseUntil, null);
});

test("MongoDB does not restore token when reminders are stopped", async () => {
  const paymentId = await insertConsumedPayment(true);

  await service.restore({
    paymentId: paymentId.toHexString(),
    tokenHash,
    now: new Date("2026-12-16T10:00:00.000Z"),
  });

  const record = await collection().findOne({ _id: paymentId });

  assert.equal(record?.reminderTokenHash, "");
  assert.equal(record?.reminderNextAt, null);
});

test("MongoDB does not overwrite a token that has already been restored", async () => {
  const paymentId = await insertConsumedPayment();

  await collection().updateOne(
    { _id: paymentId },
    { $set: { reminderTokenHash: "b".repeat(64) } }
  );

  await service.restore({
    paymentId: paymentId.toHexString(),
    tokenHash,
    now: new Date("2026-12-16T10:00:00.000Z"),
  });

  const record = await collection().findOne({ _id: paymentId });

  assert.equal(record?.reminderTokenHash, "b".repeat(64));
});

test("MongoDB does not restore token for a different payment ID", async () => {
  const paymentId = await insertConsumedPayment();
  const differentPaymentId = new Types.ObjectId();

  await service.restore({
    paymentId: differentPaymentId.toHexString(),
    tokenHash,
    now: new Date("2026-12-16T10:00:00.000Z"),
  });

  const record = await collection().findOne({ _id: paymentId });

  assert.equal(record?.reminderTokenHash, "");
});
