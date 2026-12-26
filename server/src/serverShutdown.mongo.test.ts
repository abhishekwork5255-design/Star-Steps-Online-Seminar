import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";
import dotenv from "dotenv";
import { productionEnv } from "./config/productionEnv.fixture.js";
import mongoose, { Types } from "mongoose";
import Automation from "./models/Automation.js";
import CommunicationLog from "./models/CommunicationLog.js";
import Payment from "./models/Payment.js";
import Registration from "./models/Registration.js";

const uri = dotenv.config().parsed?.MONGODB_TEST_URI || process.env.MONGODB_TEST_URI || "";
if (!uri) throw new Error("MONGODB_TEST_URI is required.");

// The real scheduler and worker run here, so they get a database of their own.
const databaseName = `starsteps_shutdown_${process.pid}_test`;
const testUri = new URL(uri);
testUri.pathname = `/${databaseName}`;

// Replaces the WhatsApp request: it reports the call and answers after a delay.
// Index builds are skipped because they are slow and do not matter here.
const testSetup = `data:text/javascript,${encodeURIComponent(`
  import { createRequire } from "node:module";
  const mongoose = createRequire(process.cwd() + "/package.json")("mongoose");
  mongoose.set("autoIndex", false);
  mongoose.set("autoCreate", false);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith("https://graph.facebook.com/")) return realFetch(url, options);
    console.log("WHATSAPP_REQUEST");
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return new Response(JSON.stringify({ messages: [{ id: "wamid.shutdown-test" }] }));
  };
`)}`;

const freePort = async () => {
  const probe = createServer().listen(0);
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
};

/** Starts the real server, sends the signal once the text is logged, and waits for exit. */
const runUntil = async (text: string, signal: "SIGTERM" | "SIGINT") => {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "--import", testSetup, path.resolve("src/server.ts")],
    {
      // Only these values: no provider credentials reach the process.
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        DOTENV_CONFIG_PATH: "/dev/null",
        ...productionEnv,
        PORT: String(await freePort()),
        MONGODB_URI: testUri.toString(),
        ENABLE_PAYMENT_REMINDER_SCHEDULER: "true",
        WHATSAPP_DRY_RUN: "false",
        META_WHATSAPP_ACCESS_TOKEN: "fake-token",
        META_WHATSAPP_PHONE_NUMBER_ID: "fake-number",
        META_WHATSAPP_API_VERSION: "v0",
        META_WHATSAPP_APP_SECRET: "fake-app-secret",
        META_WHATSAPP_WEBHOOK_VERIFY_TOKEN: "fake-verify-token",
      },
    }
  );
  let output = "";
  let signalled = false;
  const read = (chunk: Buffer) => {
    output += chunk;
    if (!signalled && output.includes(text)) {
      signalled = true;
      child.kill(signal);
    }
  };
  child.stdout.on("data", read);
  child.stderr.on("data", read);

  const timeout = setTimeout(() => child.kill("SIGKILL"), 45_000);
  const [code, killedBy] = await once(child, "close");
  clearTimeout(timeout);
  return { code, killedBy, output };
};

before(async () => {
  await mongoose.connect(testUri.toString(), { autoIndex: false, autoCreate: false });
});

after(async () => {
  assert.equal(mongoose.connection.name, databaseName);
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("SIGINT stops an idle server that has the scheduler enabled", async () => {
  const { code, killedBy, output } = await runUntil("webhook recovery worker started", "SIGINT");
  assert.equal(killedBy, null, output);
  assert.equal(code, 0, output);
  assert.match(output, /Payment reminder scheduler stopped/);
  assert.match(output, /Graceful shutdown completed/);
});

test("SIGTERM during a reminder records it, so it is not sent again", async () => {
  const registrationId = new Types.ObjectId();
  await Registration.collection.insertOne({
    _id: registrationId,
    studentName: "Shutdown Test",
    phone: "9999999999",
    email: "shutdown@example.com",
    status: "registered",
  });
  const { insertedId } = await Payment.collection.insertOne({
    registrationId,
    razorpayOrderId: "order_shutdown_test",
    amount: 99,
    status: "created",
    remindersStopped: false,
    reminderNextAt: new Date(Date.now() - 1000),
    reminderLeaseUntil: null,
    reminderCount: 0,
    createdAt: new Date(),
  });

  const { code, killedBy, output } = await runUntil("WHATSAPP_REQUEST", "SIGTERM");
  assert.equal(killedBy, null, output);
  assert.equal(code, 0, output);
  assert.equal(output.split("WHATSAPP_REQUEST").length - 1, 1);

  const payment = await Payment.findById(insertedId).lean();
  assert.equal(payment?.reminderCount, 1);
  assert.equal(payment?.reminderLeaseUntil, null);
  assert.ok(payment!.reminderNextAt!.getTime() > Date.now() + 60_000);
  assert.equal(await CommunicationLog.countDocuments({ paymentId: insertedId, status: "submitted" }), 1);
  assert.equal((await Automation.findOne({ key: "payment_reminder" }))?.successCount, 1);

  // The payment lock was released as well.
  const registration = await Registration.collection.findOne({ _id: registrationId });
  assert.ok(!registration?.paymentOrderLockToken);
});
