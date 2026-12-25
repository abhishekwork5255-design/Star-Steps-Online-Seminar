import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import mongoose, { Types } from "mongoose";
import dotenv from "dotenv";
import { createPaymentOrderIdempotencyService, type ActivePaymentOrder } from "./paymentOrderIdempotency.service.js";

dotenv.config();

const uri = process.env.MONGODB_TEST_URI || "";
if (!uri) throw new Error("MONGODB_TEST_URI is required");

const databaseName = new URL(uri).pathname.replace("/", "").split("?")[0];
if (!/[_-]test$/i.test(databaseName)) {
  throw new Error("Refusing to run: database name must end in _test or -test");
}

const collection = () => mongoose.connection.collection("payments");
const registrationIds: Types.ObjectId[] = [];

const service = createPaymentOrderIdempotencyService({
  findActivePending: async (registrationId) =>
    await collection().findOne(
      {
        registrationId: registrationId as Types.ObjectId,
        status: "created",
        orderSuperseded: false,
      },
      { sort: { createdAt: -1 } }
    ) as unknown as ActivePaymentOrder | null,

  supersedePending: async (registrationId) => {
    await collection().updateMany(
      {
        registrationId: registrationId as Types.ObjectId,
        status: "created",
      },
      {
        $set: {
          remindersStopped: true,
          reminderNextAt: null,
          reminderLeaseUntil: null,
          reminderTokenHash: "",
          orderSuperseded: true,
        },
      }
    );
  },
});

async function insertPayment(registrationId: Types.ObjectId, suffix: string, overrides = {}) {
  const now = new Date();
  await collection().insertOne({
    _id: new Types.ObjectId(),
    registrationId,
    razorpayOrderId: `test_order_${suffix}_${new Types.ObjectId().toHexString()}`,
    razorpayPaymentId: "",
    amount: 10000,
    currency: "INR",
    status: "created",
    orderSuperseded: false,
    remindersStopped: false,
    reminderNextAt: now,
    reminderLeaseUntil: now,
    reminderTokenHash: "temporary-test-token",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });
}

before(async () => {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  await mongoose.connection.db!.admin().command({ ping: 1 });
  console.log(`Connected to isolated test database: ${databaseName}`);
});

after(async () => {
  if (registrationIds.length) {
    await collection().deleteMany({ registrationId: { $in: registrationIds } });
  }
  await mongoose.disconnect();
});

test("MongoDB adapter finds and reuses the latest active pending order", async () => {
  const id = new Types.ObjectId();
  registrationIds.push(id);

  await insertPayment(id, "older", { createdAt: new Date("2026-01-01") });
  await insertPayment(id, "newer", { createdAt: new Date("2026-01-02") });

  const result = await service.findReusableOrder(id);
  assert.ok(result);
  assert.match(result.razorpayOrderId, /newer/);
});

test("MongoDB adapter does not reuse paid or superseded orders", async () => {
  const id = new Types.ObjectId();
  registrationIds.push(id);

  await insertPayment(id, "paid", { status: "paid" });
  await insertPayment(id, "superseded", { orderSuperseded: true });

  const result = await service.findReusableOrder(id);
  assert.equal(result, null);
});

test("MongoDB adapter supersedes pending orders and clears reminder fields", async () => {
  const id = new Types.ObjectId();
  registrationIds.push(id);

  await insertPayment(id, "cleanup-one");
  await insertPayment(id, "cleanup-two");

  await service.supersedePreviousOrders(id);

  const records = await collection().find({ registrationId: id }).toArray();
  assert.equal(records.length, 2);

  for (const record of records) {
    assert.equal(record.orderSuperseded, true);
    assert.equal(record.remindersStopped, true);
    assert.equal(record.reminderNextAt, null);
    assert.equal(record.reminderLeaseUntil, null);
    assert.equal(record.reminderTokenHash, "");
  }
});

test("MongoDB adapter does not return another registration's order", async () => {
  const owner = new Types.ObjectId();
  const other = new Types.ObjectId();
  registrationIds.push(owner, other);

  await insertPayment(owner, "owner");

  const result = await service.findReusableOrder(other);
  assert.equal(result, null);
});
