import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import { connect, createServer, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import dotenv from "dotenv";
import mongoose, { Types } from "mongoose";
import Payment from "./models/Payment.js";
import RazorpayWebhookEvent from "./models/RazorpayWebhookEvent.js";
import Registration from "./models/Registration.js";

const uri = process.env.MONGODB_TEST_URI || dotenv.config().parsed?.MONGODB_TEST_URI || "";
if (!uri) throw new Error("MONGODB_TEST_URI is required.");

const databaseName = `starsteps_binding_${process.pid}_test`;
const testUri = new URL(uri);
testUri.pathname = `/${databaseName}`;

// Replaces the Razorpay client, so that no request leaves this computer.
const testSetup = `data:text/javascript,${encodeURIComponent(`
  import { createRequire } from "node:module";
  const require = createRequire(process.cwd() + "/package.json");
  const mongoose = require("mongoose");
  mongoose.set("autoIndex", false);
  mongoose.set("autoCreate", false);
  require("razorpay");
  class FakeRazorpay {
    payments = { fetch: async (id) => ({
      id, order_id: "order_binding_test", amount: 9900, currency: "INR", status: "captured",
    }) };
  }
  FakeRazorpay.default = FakeRazorpay;
  require.cache[require.resolve("razorpay")].exports = FakeRazorpay;
`)}`;

let child: ChildProcess;
let output = "";
let port = 0;
let paymentId: Types.ObjectId;

const canConnect = (host: string) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ host, port, timeout: 1000 });
    const finish = (result: boolean) => {
      socket.destroy();
      resolve(result);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.once("timeout", () => finish(false));
  });

const until = async (check: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`Timed out. Server output:\n${output}`);
};

before(async () => {
  await mongoose.connect(testUri.toString(), { autoIndex: false, autoCreate: false });

  // Waiting from before the start: the worker must finish it through the local API.
  const registrationId = new Types.ObjectId();
  await Registration.collection.insertOne({
    _id: registrationId,
    studentName: "Binding Test",
    phone: "9999999999",
    email: "binding@example.com",
    status: "registered",
  });
  ({ insertedId: paymentId } = await Payment.collection.insertOne({
    registrationId,
    razorpayOrderId: "order_binding_test",
    amount: 99,
    currency: "INR",
    status: "created",
    createdAt: new Date(),
  }));
  await RazorpayWebhookEvent.create({
    eventId: "evt_binding_test",
    event: "payment.captured",
    paymentId: "pay_binding_test",
    orderId: "order_binding_test",
  });

  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  port = (probe.address() as AddressInfo).port;
  await new Promise((resolve) => probe.close(resolve));

  child = spawn(
    process.execPath,
    ["--import", "tsx", "--import", testSetup, path.resolve("src/server.ts")],
    {
      // Only these values: no provider credentials reach the process.
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        DOTENV_CONFIG_PATH: "/dev/null",
        NODE_ENV: "production",
        PORT: String(port),
        MONGODB_URI: testUri.toString(),
        RAZORPAY_KEY_ID: "fake-id",
        RAZORPAY_KEY_SECRET: "fake-secret",
        RAZORPAY_WEBHOOK_SECRET: "fake-webhook-secret",
      },
    }
  );
  child.stdout!.on("data", (chunk) => (output += chunk));
  child.stderr!.on("data", (chunk) => (output += chunk));
  await until(() => output.includes("webhook recovery worker started") || child.exitCode !== null);
  assert.equal(child.exitCode, null, output);
});

after(async () => {
  if (child && child.exitCode === null) {
    const closed = once(child, "close");
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
    await closed;
    clearTimeout(timer);
  }
  assert.equal(mongoose.connection.name, databaseName);
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("the health check answers on 127.0.0.1", async () => {
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as { status: string }).status, "healthy");
});

test("no other address of this computer accepts connections", async () => {
  const others = Object.values(os.networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter(({ address }) => address !== "127.0.0.1" && !address.startsWith("fe80"))
    .map(({ address }) => address);
  assert.ok(others.length > 0, "This test needs another address, such as ::1");
  for (const address of others) assert.equal(await canConnect(address), false, address);
});

test("the webhook worker still completes payments through the local API", async () => {
  await until(async () => (await RazorpayWebhookEvent.findOne({ eventId: "evt_binding_test" }))?.status === "processed");
  const payment = await Payment.findById(paymentId).lean();
  assert.equal(payment?.status, "paid");
  assert.equal(payment?.razorpayPaymentId, "pay_binding_test");
});

test("a signed webhook is accepted on 127.0.0.1", async () => {
  const body = '{"event":"payment.authorized","payload":{}}';
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/payments/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-razorpay-event-id": "evt_binding_http",
      "x-razorpay-signature": crypto.createHmac("sha256", "fake-webhook-secret").update(body).digest("hex"),
    },
    body,
  });
  assert.equal(response.status, 202);
  assert.ok(await RazorpayWebhookEvent.exists({ eventId: "evt_binding_http" }));
});
