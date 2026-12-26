import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Router } from "express";
import jwt from "jsonwebtoken";
import { Types } from "mongoose";
import { ADMIN_COOKIE, requireAdminSession, requireSuperAdmin } from "../middleware/adminAuth.middleware.js";
import Admin from "../models/Admin.js";
import AdminSession from "../models/AdminSession.js";
import type { Permission } from "../config/permissions.js";
import { requireSeminarStudent } from "../middleware/seminarPortalAuth.middleware.js";
import registrationRouter from "./registration.routes.js";
import notificationRouter from "./notification.routes.js";
import paymentRouter from "./payment.routes.js";
import adminAuthRouter from "./adminAuth.routes.js";
import adminAccountRouter, { auditLogRouter } from "./adminAccounts.routes.js";
import adminAccessRouter from "./adminAccess.routes.js";
import studentJourneyRouter from "./studentJourney.routes.js";
import seminarPortalAuthRouter from "./seminarPortalAuth.routes.js";
import seminarLiveRouter from "./seminarLive.routes.js";
import adminSeminarRouter, { publicSeminarRouter } from "./seminar.routes.js";
import seminarModerationRouter from "./seminarModeration.routes.js";

// No database connection: every request must be rejected before reaching one.
const secret = "admin-authorization-http-test-secret";
const ORIGIN = "http://localhost:5173";
Object.assign(process.env, {
  NODE_ENV: "test",
  ADMIN_SESSION_SECRET: secret,
  ADMIN_FRONTEND_ORIGINS: ORIGIN,
});

type Guard = "admin" | "student" | "public";
type FoundRoute = {
  method: string; path: string; guard: Guard;
  /** Permissions of which one is needed. "super" for Super Admins only. */
  needs?: Permission[] | "super";
};

const routers: [string, Router][] = [
  ["/registrations", registrationRouter],
  ["/notifications", notificationRouter],
  ["/payments", paymentRouter],
  ["/seminars", publicSeminarRouter],
  ["/admin/seminars", adminSeminarRouter],
  ["/admin/auth", adminAuthRouter],
  ["/admin/accounts", adminAccountRouter],
  ["/admin/audit-log", auditLogRouter],
  ["/admin/access", adminAccessRouter],
  ["/admin/student-journey", studentJourneyRouter],
  ["/seminar-portal/auth", seminarPortalAuthRouter],
  ["/seminar-portal/live", seminarLiveRouter],
  ["/seminar-portal/live", seminarModerationRouter],
];

const guardOf = (handlers: unknown[]): Guard =>
  handlers.includes(requireAdminSession)
    ? "admin"
    : handlers.includes(requireSeminarStudent)
      ? "student"
      : "public";

/** Reads the registered routes, so newly added routes are covered too. */
const findRoutes = () => {
  const routes: FoundRoute[] = [];
  for (const [prefix, router] of routers) {
    const routerLevel: unknown[] = [];
    for (const layer of router.stack) {
      if (!layer.route) {
        routerLevel.push(layer.handle);
        continue;
      }
      const handlers = [...routerLevel, ...layer.route.stack.map((item) => item.handle)];
      for (const method of new Set(layer.route.stack.map((item) => item.method))) {
        const path = layer.route.path === "/" ? "" : layer.route.path;
        routes.push({
          method: method.toUpperCase(),
          path: prefix + path,
          guard: guardOf(handlers),
          needs: handlers.includes(requireSuperAdmin) ? "super"
            : (handlers as { permissions?: Permission[] }[]).find((handler) => handler.permissions)?.permissions,
        });
      }
    }
  }
  return routes;
};

let server: Server;
let baseUrl = "";

before(async () => {
  const { app } = await import("../server.js");
  server = app.listen(0);
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const request = (route: FoundRoute, headers: Record<string, string>) =>
  fetch(baseUrl + route.path.replace(/:\w+/g, "507f1f77bcf86cd799439011"), {
    method: route.method,
    headers: { "content-type": "application/json", ...headers },
    ...(route.method === "GET" ? {} : { body: "{}" }),
  });

/** Answers the session lookup as the database would, for any well-formed cookie value. */
const signIn = (admin: { role: string; permissions: Permission[]; active?: boolean } | null) => {
  const now = new Date();
  const id = new Types.ObjectId();
  mock.method(AdminSession, "findOne", () => ({
    lean: async () => (admin ? { _id: id, admin: id, createdAt: now, lastUsedAt: now } : null),
  }));
  mock.method(Admin, "findById", () => ({ lean: async () => ({ _id: id, name: "A", email: "a@example.com", active: true, ...admin }) }));
  return `${ADMIN_COOKIE}=${"a1".repeat(32)}`;
};

const cookie = (payload: object, key = secret, expiresIn: "5m" | "-1m" = "5m") =>
  `${ADMIN_COOKIE}=${jwt.sign(payload, key, { expiresIn })}`;

test("only the expected routes are public", async () => {
  const publicRoutes = findRoutes()
    .filter((route) => route.guard === "public")
    .map((route) => `${route.method} ${route.path}`)
    .sort();
  assert.deepEqual(publicRoutes, [
    "GET /payments/fee",
    "GET /seminars",
    "POST /admin/auth/login",
    "POST /admin/auth/logout",
    "POST /admin/auth/request-reset",
    "POST /admin/auth/reset-password",
    "POST /payments/create-order",
    "POST /payments/resume/:token/create-order",
    "POST /payments/verify",
    "POST /payments/webhook",
    "POST /registrations",
    "POST /seminar-portal/auth/logout",
    "POST /seminar-portal/auth/request-otp",
    "POST /seminar-portal/auth/verify-otp",
    "POST /seminar-portal/live/webhook",
  ]);
});

test("every admin route rejects missing, forged, expired and non-admin sessions", async () => {
  const routes = findRoutes().filter((route) => route.guard === "admin");
  const names = routes.map((route) => `${route.method} ${route.path}`);
  assert.ok(names.includes("GET /registrations"));
  assert.ok(names.includes("POST /admin/seminars"));
  assert.ok(names.includes("DELETE /admin/seminars/:seminarId"));
  assert.ok(names.includes("POST /registrations/bulk-delete"));

  const attempts: Record<string, Record<string, string>> = {
    missing: {},
    // Accepted before sessions were stored in the database.
    "former signed": { cookie: cookie({ role: "admin" }) },
    unknown: { cookie: signIn(null) },
    forged: { cookie: cookie({ role: "admin" }, "another-secret") },
    expired: { cookie: cookie({ role: "admin" }, secret, "-1m") },
    student: { cookie: cookie({ role: "seminar_student" }) },
    "legacy API key": { "x-admin-api-key": "any-value" },
  };
  for (const [name, headers] of Object.entries(attempts)) {
    await Promise.all(
      routes.map(async (route) => {
        const response = await request(route, { origin: ORIGIN, ...headers });
        assert.equal(response.status, 401, `${name}: ${route.method} ${route.path}`);
      })
    );
  }
});

test("sensitive admin changes reject foreign and missing origins", async () => {
  const routes = findRoutes().filter(
    (route) =>
      route.guard === "admin" &&
      route.method !== "GET" &&
      !route.path.startsWith("/admin/auth/")
  );
  const session = signIn({ role: "super_admin", permissions: [] });
  assert.ok(routes.length >= 7);
  await Promise.all(
    routes.flatMap((route) =>
      [{ origin: "https://evil.example" }, {}].map(async (headers) => {
        const response = await request(route, {
          cookie: session,
          ...(headers as Record<string, string>),
        });
        assert.equal(response.status, 403, `${route.method} ${route.path}`);
      })
    )
  );
});

test("every admin route names the permission it needs, and the server enforces it", async () => {
  const routes = findRoutes().filter((route) => route.guard === "admin" && !route.path.startsWith("/admin/auth/"));
  assert.deepEqual(routes.filter((route) => !route.needs).map((route) => `${route.method} ${route.path}`), []);
  const needs = (name: string) => routes.find((route) => `${route.method} ${route.path}` === name)?.needs;
  assert.equal(needs("POST /admin/accounts"), "super");
  assert.equal(needs("GET /admin/audit-log"), "super");
  assert.deepEqual(needs("PUT /payments/settings"), ["settings"]);
  assert.deepEqual(needs("POST /registrations/bulk-delete"), ["registrations.delete"]);

  const all: Permission[] = ["seminars", "registrations", "registrations.delete", "payments", "messages", "live", "access", "settings"];
  for (const route of routes) {
    // Everything except what the route asks for.
    const session = signIn({ role: "admin", permissions: all.filter((item) => route.needs === "super" || !route.needs!.includes(item)) });
    const response = await request(route, { origin: ORIGIN, cookie: session });
    assert.equal(response.status, 403, `${route.method} ${route.path}`);
    assert.match(((await response.json()) as { message: string }).message, /not allowed to do this/);
  }
});

test("a deactivated administrator is refused although the session still exists", async () => {
  const session = signIn({ role: "super_admin", permissions: [], active: false });
  const response = await fetch(`${baseUrl}/admin/auth/me`, { headers: { cookie: session } });
  assert.equal(response.status, 401);
  assert.match(response.headers.get("set-cookie") ?? "", /starsteps_admin_session=;/);
});
