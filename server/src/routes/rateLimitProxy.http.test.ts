import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";
import Admin from "../models/Admin.js";
import AdminSession from "../models/AdminSession.js";
import AuditLog from "../models/AuditLog.js";

// No database connection: the few answers needed from it are given below.
const ORIGIN = "http://localhost:5173";
const PASSWORD = "rate-limit-test-password";
Object.assign(process.env, {
  NODE_ENV: "test",
  ADMIN_FRONTEND_ORIGINS: ORIGIN,
  ADMIN_SESSION_SECRET: "rate-limit-http-test-secret",
  ADMIN_PASSWORD_HASH: bcrypt.hashSync(PASSWORD, 4),
});

let server: Server;
let baseUrl = "";

before(async () => {
  mock.method(Admin, "exists", async () => null); // The shared password still works.
  mock.method(AdminSession, "create", async () => []);
  mock.method(AuditLog, "create", async () => ({}));
  const { app } = await import("../server.js");
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const post = async (path: string, body: object, forwardedFor?: string) => {
  const response = await fetch(baseUrl + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: ORIGIN,
      ...(forwardedFor ? { "x-forwarded-for": forwardedFor } : {}),
    },
    body: JSON.stringify(body),
  });
  await response.arrayBuffer();
  return response;
};

const login = (forwardedFor?: string, password = "wrong-password") =>
  post("/admin/auth/login", { password }, forwardedFor);

const statuses = async (count: number, send: () => Promise<Response>) => {
  const result: number[] = [];
  for (let i = 0; i < count; i++) result.push((await send()).status);
  return result;
};

test("one visitor's failed logins do not block another visitor", async () => {
  const errors = mock.method(console, "error", () => {});
  try {
    assert.deepEqual(
      await statuses(6, () => login("203.0.113.10")),
      [401, 401, 401, 401, 401, 429]
    );
    assert.equal((await login("203.0.113.11")).status, 401);

    const success = await login("203.0.113.12", PASSWORD);
    assert.equal(success.status, 200);
    assert.match(success.headers.get("set-cookie") ?? "", /HttpOnly/);

    // express-rate-limit reports an untrusted X-Forwarded-For through console.error.
    assert.equal(errors.mock.callCount(), 0);
  } finally {
    errors.mock.restore();
  }
});

test("a visitor cannot avoid the limit by adding forwarded addresses", async () => {
  let attempt = 0;
  assert.deepEqual(
    await statuses(6, () => login(`198.51.100.${++attempt}, 203.0.113.20`)),
    [401, 401, 401, 401, 401, 429]
  );
});

test("direct connections without a proxy header are still limited", async () => {
  assert.deepEqual(await statuses(6, () => login()), [401, 401, 401, 401, 401, 429]);
});

test("student login code limits are counted per visitor", async () => {
  const requestCode = (ip: string) =>
    post("/seminar-portal/auth/request-otp", { email: "not-an-email" }, ip);
  assert.deepEqual(
    await statuses(201, () => requestCode("203.0.113.30")),
    [...Array(200).fill(400), 429]
  );
  assert.equal((await requestCode("203.0.113.31")).status, 400);

  const verifyCode = (ip: string, email = "a@example.com") =>
    post("/seminar-portal/auth/verify-otp", { email, otp: "x" }, ip);
  assert.deepEqual(
    await statuses(11, () => verifyCode("203.0.113.32")),
    [...Array(10).fill(400), 429]
  );
  assert.equal((await verifyCode("203.0.113.33")).status, 400);
  assert.equal((await verifyCode("203.0.113.32", "b@example.com")).status, 400);
});
