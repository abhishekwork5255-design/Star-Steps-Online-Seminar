import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";
import dotenv from "dotenv";
import { productionEnv } from "./config/productionEnv.fixture.js";
import mongoose, { Types } from "mongoose";
import Payment from "./models/Payment.js";
import RazorpayWebhookEvent from "./models/RazorpayWebhookEvent.js";

const uri = process.env.MONGODB_TEST_URI || dotenv.config().parsed?.MONGODB_TEST_URI || "";
if (!uri) throw new Error("MONGODB_TEST_URI is required.");

const databaseName = `starsteps_startup_${process.pid}_test`;
const testUri = new URL(uri);
testUri.pathname = `/${databaseName}`;

// Reports when MongoDB is closed. LISTEN_FAULT changes how opening the port behaves.
const testSetup = `data:text/javascript,${encodeURIComponent(`
  import { createRequire } from "node:module";
  import net from "node:net";
  const mongoose = createRequire(process.cwd() + "/package.json")("mongoose");
  mongoose.set("autoIndex", false);
  mongoose.set("autoCreate", false);
  const disconnect = mongoose.disconnect.bind(mongoose);
  mongoose.disconnect = async () => {
    await disconnect();
    console.log("MONGODB_CLOSED state=" + mongoose.connection.readyState);
  };
  const listen = net.Server.prototype.listen;
  if (process.env.LISTEN_FAULT === "EACCES") {
    net.Server.prototype.listen = function () {
      const error = Object.assign(new Error("listen EACCES: permission denied"), { code: "EACCES" });
      setImmediate(() => this.emit("error", error));
      return this;
    };
  }
  if (process.env.LISTEN_FAULT === "SLOW") {
    net.Server.prototype.listen = function (...args) {
      console.log("OPENING_PORT");
      setTimeout(() => listen.apply(this, args), 500);
      return this;
    };
  }
`)}`;

const NOT_STARTED = /API running|scheduler started|worker started/;
const EVENT_ID = "evt_startup_test";

let occupant: Server;
let occupantRequests = 0;
let occupiedPort = 0;
let paymentId: Types.ObjectId;

const freePort = async () => {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
};

/** Starts the real server with both background jobs on, and waits until it exits. */
const run = async (
  port: string | number,
  options: { fault?: string; env?: Record<string, string>; onOutput?: (output: string, stop: () => void) => void } = {}
) => {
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
        PORT: String(port),
        MONGODB_URI: testUri.toString(),
        ENABLE_PAYMENT_REMINDER_SCHEDULER: "true",
        ENABLE_RECEIPT_RETRY_SCHEDULER: "true",
        LISTEN_FAULT: options.fault ?? "",
        ...options.env,
      },
    }
  );
  let output = "";
  const read = (chunk: Buffer) => {
    output += chunk;
    options.onOutput?.(output, () => child.kill("SIGTERM"));
  };
  child.stdout.on("data", read);
  child.stderr.on("data", read);
  const timeout = setTimeout(() => child.kill("SIGKILL"), 30_000);
  const [code, killedBy] = await once(child, "close");
  clearTimeout(timeout);
  return { code, killedBy, output };
};

/** The waiting reminder and webhook must be exactly as they were. */
const assertNoJobsRan = async () => {
  const payment = await Payment.collection.findOne({ _id: paymentId });
  assert.equal(payment?.reminderCount, 0);
  assert.equal(payment?.reminderLeaseUntil, null);
  const event = await RazorpayWebhookEvent.findOne({ eventId: EVENT_ID }).lean();
  assert.equal(event?.status, "pending");
};

const assertCleanFailure = async (result: Awaited<ReturnType<typeof run>>) => {
  assert.equal(result.killedBy, null, result.output);
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /MongoDB connected successfully/);
  assert.match(result.output, /API failed to start/);
  assert.match(result.output, /MONGODB_CLOSED state=0/);
  assert.doesNotMatch(result.output, NOT_STARTED);
  await assertNoJobsRan();
};

before(async () => {
  await mongoose.connect(testUri.toString(), { autoIndex: false, autoCreate: false });
  await RazorpayWebhookEvent.create({
    eventId: EVENT_ID,
    event: "payment.authorized",
    paymentId: "pay_startup_test",
    orderId: "order_startup_test",
  });
  ({ insertedId: paymentId } = await Payment.collection.insertOne({
    registrationId: new Types.ObjectId(),
    razorpayOrderId: "order_startup_test",
    amount: 99,
    status: "created",
    remindersStopped: false,
    reminderNextAt: new Date(Date.now() - 1000),
    reminderLeaseUntil: null,
    reminderCount: 0,
    createdAt: new Date(),
  }));

  occupant = createServer((_req, res) => {
    occupantRequests++;
    res.end("another program");
  }).listen(0, "127.0.0.1");
  await once(occupant, "listening");
  occupiedPort = (occupant.address() as AddressInfo).port;
});

after(async () => {
  await new Promise((resolve) => occupant.close(resolve));
  assert.equal(mongoose.connection.name, databaseName);
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("an occupied port stops the start with a clear message", async () => {
  const result = await run(occupiedPort);
  await assertCleanFailure(result);
  assert.match(result.output, new RegExp(`127\\.0\\.0\\.1:${occupiedPort} is already in use`));
  assert.equal(occupantRequests, 0);
});

test("a missing permission stops the start and names the error", async () => {
  const result = await run(await freePort(), { fault: "EACCES" });
  await assertCleanFailure(result);
  assert.match(result.output, /EACCES/);
  assert.doesNotMatch(result.output, /already in use/);
});

test("incomplete production settings stop the start before the database is opened", async () => {
  const result = await run(await freePort(), { env: { ADMIN_SESSION_SECRET: "too-short-value", RAZORPAY_MODE: "live" } });
  assert.equal(result.code, 1);
  assert.match(result.output, /ADMIN_SESSION_SECRET must have at least 32 characters/);
  assert.match(result.output, /RAZORPAY_KEY_ID does not belong to RAZORPAY_MODE=live/);
  assert.doesNotMatch(result.output, /too-short-value|MongoDB connected|API running/);
});

test("an invalid port stops the start and names the error", async () => {
  const result = await run("70000");
  await assertCleanFailure(result);
  assert.match(result.output, /ERR_SOCKET_BAD_PORT/);

  const text = await run("not-a-port");
  assert.equal(text.code, 1);
  assert.match(text.output, /PORT must be a number/);
  assert.doesNotMatch(text.output, /MongoDB connected|API running/);
});

test("a stop signal while the port is opening starts no jobs", async () => {
  let stopped = false;
  const result = await run(await freePort(), {
    fault: "SLOW",
    onOutput: (output, stop) => {
      if (stopped || !output.includes("OPENING_PORT")) return;
      stopped = true;
      stop();
    },
  });
  assert.equal(result.killedBy, null, result.output);
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /Graceful shutdown completed/);
  assert.doesNotMatch(result.output, NOT_STARTED);
  await assertNoJobsRan();
});

test("in production both schedulers stay off unless set to exactly true", async () => {
  for (const value of ["", "false", "1", "TRUE"]) {
    let stopped = false;
    const result = await run(await freePort(), {
      env: { ENABLE_PAYMENT_REMINDER_SCHEDULER: value, ENABLE_RECEIPT_RETRY_SCHEDULER: value, ENABLE_RAZORPAY_WEBHOOK_WORKER: "false" },
      onOutput: (output, stop) => {
        if (stopped || !output.includes("worker disabled")) return;
        stopped = true; // A second signal would end the process at once.
        stop();
      },
    });
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /Payment reminder scheduler disabled/);
    assert.match(result.output, /Receipt retry scheduler disabled/);
    assert.doesNotMatch(result.output, /scheduler started/);
  }
  await assertNoJobsRan();
});

// Last, because this start does process the waiting jobs.
test("a normal start reports the API first, then starts the jobs", async () => {
  const port = await freePort();
  let health: Promise<number> | undefined;
  const result = await run(port, {
    onOutput: (output, stop) => {
      if (health || !output.includes("API running")) return;
      // Asked as soon as the message appears: the API must already answer.
      health = fetch(`http://127.0.0.1:${port}/api/v1/health`).then((response) => response.status);
      void health.catch(() => 0).then(async () => {
        for (let i = 0; i < 100; i++) {
          const event = await RazorpayWebhookEvent.findOne({ eventId: EVENT_ID }).lean();
          if (event?.status === "processed") break;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        stop();
      });
    },
  });
  assert.equal(await health, 200);
  assert.equal(result.killedBy, null, result.output);
  assert.equal(result.code, 0, result.output);
  const order = ["API running", "reminder scheduler started", "retry scheduler started", "worker started", "MONGODB_CLOSED state=0"].map(
    (text) => result.output.indexOf(text)
  );
  assert.ok(order.every((position) => position >= 0), result.output);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), result.output);
  assert.doesNotMatch(result.output, /failed to start/);
  assert.equal((await RazorpayWebhookEvent.findOne({ eventId: EVENT_ID }).lean())?.status, "processed");
});
