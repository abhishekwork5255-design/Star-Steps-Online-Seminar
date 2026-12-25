import assert from "node:assert/strict";
import crypto from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, mock, test } from "node:test";
import dotenv from "dotenv";
import mongoose from "mongoose";
import Registration from "../models/Registration.js";
import SeminarPortalOTP from "../models/SeminarPortalOTP.js";

const uri = process.env.MONGODB_TEST_URI || dotenv.config().parsed?.MONGODB_TEST_URI || "";
if (!uri) throw new Error("MONGODB_TEST_URI is required.");

// A database of its own, removed afterwards.
const databaseName = `starsteps_portal_limits_${process.pid}_test`;
const testUri = new URL(uri);
testUri.pathname = `/${databaseName}`;

Object.assign(process.env, {
  NODE_ENV: "test",
  SEMINAR_STUDENT_SESSION_SECRET: "portal-limits-session-secret",
  SEMINAR_OTP_SECRET: "portal-limits-otp-secret",
  RESEND_API_KEY: "re_fake_key",
});

const MINUTE = 60_000;
const codes = new Map<string, string>();
let emailFails = false;
let server: Server;
let baseUrl = "";

// Emails are never sent: the request to Resend is answered here and the code is kept.
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (!String(url).startsWith("https://api.resend.com/")) return realFetch(url, options);
  if (emailFails) {
    return Response.json({ name: "application_error", message: "Test failure" }, { status: 500 });
  }
  const { to, html } = JSON.parse(String(options?.body));
  codes.set(String(to), /<h1[^>]*>(\d{6})</.exec(html)![1]!);
  return Response.json({ id: "test-email" });
};

const register = (...emails: string[]) =>
  Registration.collection.insertMany(
    emails.map((email, i) => ({
      studentName: `Student ${i}`,
      studentId: `LIMITS-${email}`,
      phone: "9000000000",
      email,
      status: "registered",
    }))
  );

const post = async (path: string, body: object, ip: string) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    cookie: response.headers.get("set-cookie") ?? "",
    body: (await response.json()) as { message?: string },
  };
};
const request = (email: string, ip: string) => post("/request-otp", { email }, ip);
const verify = (email: string, otp: string, ip: string) => post("/verify-otp", { email, otp }, ip);
const wrong = (email: string) => (codes.get(email) === "111111" ? "222222" : "111111");
const advance = (ms: number) => mock.timers.setTime(Date.now() + ms);

before(async () => {
  await mongoose.connect(testUri.toString());
  await SeminarPortalOTP.init(); // the unique email index
  const { app } = await import("../server.js");
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/seminar-portal/auth`;
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
});

after(async () => {
  mock.timers.reset();
  globalThis.fetch = realFetch;
  await new Promise((resolve) => server.close(resolve));
  assert.equal(mongoose.connection.name, databaseName);
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("100 students on one school network can all sign in", async () => {
  const emails = Array.from({ length: 100 }, (_, i) => `class-${i}@example.com`);
  await register(...emails);
  for (let i = 0; i < emails.length; i += 25) {
    await Promise.all(
      emails.slice(i, i + 25).map(async (email) => {
        assert.equal((await request(email, "203.0.113.1")).status, 200);
        // One typing mistake each.
        assert.equal((await verify(email, wrong(email), "203.0.113.1")).status, 401);
        const login = await verify(email, codes.get(email)!, "203.0.113.1");
        assert.equal(login.status, 200);
        assert.match(login.cookie, /^starsteps_seminar_student=.+HttpOnly/);
      })
    );
  }
  assert.equal(await SeminarPortalOTP.countDocuments({ consumedAt: { $ne: null } }), 100);
});

test("a code works only once", async () => {
  await register("once@example.com");
  await request("once@example.com", "203.0.113.2");
  const code = codes.get("once@example.com")!;
  assert.equal((await verify("once@example.com", code, "203.0.113.2")).status, 200);
  assert.equal((await verify("once@example.com", code, "203.0.113.2")).status, 401);
});

test("one address cannot request codes without end", async () => {
  for (let i = 0; i < 200; i++) {
    assert.equal((await request(`flood-${i}@example.com`, "203.0.113.3")).status, 200);
  }
  assert.equal((await request("flood-x@example.com", "203.0.113.3")).status, 429);
  assert.equal((await request("flood-x@example.com", "203.0.113.4")).status, 200);
  advance(15 * MINUTE + 1000);
  assert.equal((await request("flood-y@example.com", "203.0.113.3")).status, 200);
});

test("a new code needs a 30-second wait, for that visitor and email only", async () => {
  const ip = "203.0.113.5";
  assert.equal((await request("wait@example.com", ip)).status, 200);
  const blocked = await request(" WAIT@example.com ", ip);
  assert.equal(blocked.status, 429);
  assert.match(blocked.body.message ?? "", /wait 30 seconds/);
  assert.equal((await request("corrected@example.com", ip)).status, 200);
  assert.equal((await request("wait@example.com", "203.0.113.6")).status, 200);
  advance(29_000);
  assert.equal((await request("wait@example.com", ip)).status, 429);
  advance(2_000);
  assert.equal((await request("wait@example.com", ip)).status, 200);
});

test("one visitor gets five codes per email in 15 minutes", async () => {
  const ip = "203.0.113.7";
  for (let i = 0; i < 5; i++) {
    assert.equal((await request("five@example.com", ip)).status, 200);
    advance(31_000);
  }
  const blocked = await request("five@example.com", ip);
  assert.equal(blocked.status, 429);
  assert.match(blocked.body.message ?? "", /Too many OTP requests/);
  assert.equal((await request("other@example.com", ip)).status, 200);
  assert.equal((await request("five@example.com", "203.0.113.8")).status, 200);
  advance(15 * MINUTE);
  assert.equal((await request("five@example.com", ip)).status, 200);
});

test("an email receives at most ten codes in 15 minutes from all visitors", async () => {
  for (let i = 0; i < 10; i++) {
    assert.equal((await request("target@example.com", `198.51.100.${i}`)).status, 200);
  }
  assert.equal((await request("target@example.com", "198.51.100.50")).status, 429);
  assert.equal((await request("someone-else@example.com", "198.51.100.50")).status, 200);
  advance(15 * MINUTE + 1000);
  assert.equal((await request("target@example.com", "198.51.100.50")).status, 200);
});

test("a code that could not be emailed does not count", async () => {
  await register("outage@example.com");
  const errors = mock.method(console, "error", () => {});
  emailFails = true;
  try {
    for (let i = 0; i < 6; i++) {
      assert.equal((await request("outage@example.com", "203.0.113.9")).status, 500);
    }
  } finally {
    emailFails = false;
    errors.mock.restore();
  }
  assert.equal((await request("outage@example.com", "203.0.113.9")).status, 200);
  assert.equal((await verify("outage@example.com", codes.get("outage@example.com")!, "203.0.113.9")).status, 200);
});

test("the fifth guess may be right, but a sixth is refused until a new code is sent", async () => {
  const email = "guess@example.com";
  const ip = "203.0.113.10";
  await register(email);
  await request(email, ip);
  for (let i = 0; i < 4; i++) assert.equal((await verify(email, wrong(email), ip)).status, 401);
  assert.equal((await verify(email, codes.get(email)!, ip)).status, 200);

  advance(31_000);
  await request(email, ip);
  for (let i = 0; i < 5; i++) assert.equal((await verify(email, wrong(email), ip)).status, 401);
  assert.equal((await verify(email, codes.get(email)!, "203.0.113.11")).status, 401);

  advance(31_000);
  await request(email, ip);
  assert.equal((await verify(email, codes.get(email)!, "203.0.113.11")).status, 200);
});

test("simultaneous guesses from many addresses cannot exceed five", async () => {
  const email = "parallel@example.com";
  await register(email);
  await request(email, "203.0.113.12");
  const comparisons = mock.method(crypto, "timingSafeEqual");
  const guesses = await Promise.all(
    Array.from({ length: 40 }, (_, i) => verify(email, wrong(email), `192.0.2.${i}`))
  );
  assert.ok(guesses.every(({ status }) => status === 401));
  const compared = comparisons.mock.callCount();
  comparisons.mock.restore();
  assert.equal(compared, 5);
  assert.equal((await verify(email, codes.get(email)!, "192.0.2.200")).status, 401);
});

test("an expired code is refused", async () => {
  const email = "late@example.com";
  await register(email);
  await request(email, "203.0.113.13");
  advance(5 * MINUTE + 1000);
  assert.equal((await verify(email, codes.get(email)!, "203.0.113.13")).status, 401);
});

test("one visitor gets ten checks per email in 15 minutes", async () => {
  const email = "checks@example.com";
  const ip = "203.0.113.14";
  await register(email);
  for (let i = 0; i < 10; i++) assert.equal((await verify(email, "123456", ip)).status, 401);
  assert.equal((await verify(email, "123456", ip)).status, 429);
  assert.equal((await verify("neighbour@example.com", "123456", ip)).status, 401);

  // The student is not blocked by a stranger's attempts.
  await request(email, "203.0.113.15");
  assert.equal((await verify(email, codes.get(email)!, "203.0.113.15")).status, 200);

  advance(15 * MINUTE + 1000);
  assert.equal((await verify(email, "123456", ip)).status, 401);
});

test("one address gets exactly 300 checks in 15 minutes, across all emails", async () => {
  const ip = "203.0.113.17";
  const email = "boundary@example.com";
  await register(email);
  await request(email, ip);
  const code = codes.get(email)!;

  // Different emails, so that only the limit per address applies.
  for (let i = 1; i <= 299; i++) {
    assert.equal((await verify(`spray-${i}@example.com`, "123456", ip)).status, 401, `check ${i}`);
  }
  assert.equal((await verify(email, wrong(email), ip)).status, 401, "check 300");

  // Even the right code is refused now, and the refused check does not use up the code.
  const blocked = await verify(email, code, ip);
  assert.equal(blocked.status, 429);
  assert.match(blocked.body.message ?? "", /Too many verification attempts/);
  assert.equal(blocked.cookie, "");
  assert.equal((await SeminarPortalOTP.findOne({ emailNormalized: email }))?.attempts, 1);

  // Another address is not affected, and requesting codes has its own limit.
  assert.equal((await verify(email, code, "203.0.113.18")).status, 200);
  assert.equal((await request("still-allowed@example.com", ip)).status, 200);

  advance(15 * MINUTE - 1000);
  assert.equal((await verify("spray-x@example.com", "123456", ip)).status, 429);
  advance(1000);
  assert.equal((await verify("spray-x@example.com", "123456", ip)).status, 401);
});

test("extra spaces do not avoid the limits", async () => {
  const padded = `padded@example.com${" ".repeat(300)}`;
  assert.equal((await verify(padded, "123456", "203.0.113.16")).status, 400);
  assert.equal((await request(padded, "203.0.113.16")).status, 400);
});

test("addresses in one IPv6 network count as one visitor", async () => {
  assert.equal((await request("ipv6@example.com", "2001:db8:1:1::1")).status, 200);
  assert.equal((await request("ipv6@example.com", "2001:db8:1:1::2")).status, 429);
  assert.equal((await request("ipv6@example.com", "2001:db8:2:1::1")).status, 200);
});
