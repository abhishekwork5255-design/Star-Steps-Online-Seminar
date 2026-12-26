// Personal admin accounts: sign-in, sessions, roles, password reset, migration and audit log.
import assert from "node:assert/strict";
import { test } from "node:test";
import bcrypt from "bcryptjs";
import Admin from "../models/Admin.js";
import AdminSession from "../models/AdminSession.js";
import AuditLog from "../models/AuditLog.js";
import { safeMetadata } from "../services/admin/audit.service.js";
import { setUpSuperAdmin } from "../services/admin/admin-account.service.js";
import { createAdminCookie } from "../test-utils/adminCookie.js";
import { ORIGIN, eventually, startApiFixture } from "../test-utils/apiFixture.js";

const { state, request, admin } = startApiFixture("accounts");

const PASSWORD = "correct horse battery";
let visitor = 0;
/** Every call comes from its own address, so the login limit does not matter here. */
const from = () => ({ origin: ORIGIN, "x-forwarded-for": `203.0.113.${++visitor % 250}` });
const login = (body: object, headers = {}) => request("POST", "/admin/auth/login", body, { ...from(), ...headers });
const cookieOf = (reply: { headers: Headers }) => (reply.headers.get("set-cookie") ?? "").split(";")[0];
const me = (cookie: string) => request("GET", "/admin/auth/me", undefined, { cookie });
const makeAdmin = async (changes: Record<string, unknown> = {}) => Admin.create({
  name: "Asha Rao", email: "asha@example.com", role: "admin", permissions: ["seminars"],
  passwordHash: await bcrypt.hash(PASSWORD, 4), ...changes,
} as any);
const signIn = async (email = "asha@example.com", password = PASSWORD) => {
  const reply = await login({ email, password });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return cookieOf(reply);
};
const actions = async () => (await AuditLog.find().sort({ _id: 1 })).map((entry) => entry.action);
const linkToken = () => /reset-password#([a-f0-9]{64})/.exec(state.emails.at(-1)!.html)![1];

test("a personal account signs in with a protected cookie and learns its own permissions", async () => {
  await makeAdmin();
  const reply = await login({ email: " Asha@Example.com ", password: PASSWORD });
  assert.equal(reply.status, 200);
  assert.match(reply.headers.get("set-cookie")!, /HttpOnly/);
  assert.match(reply.headers.get("set-cookie")!, /SameSite=Lax/);
  const { body } = await me(cookieOf(reply));
  assert.deepEqual([body.admin.name, body.admin.role, body.admin.permissions, body.admin.shared], ["Asha Rao", "admin", ["seminars"], false]);
  assert.doesNotMatch(JSON.stringify(body), /hash|token/i);

  // Only a hash of the cookie value is stored.
  const value = cookieOf(reply).split("=")[1];
  assert.equal(await AdminSession.countDocuments({ tokenHash: value }), 0);
  assert.ok((await Admin.findOne({ email: "asha@example.com" }))!.lastLoginAt);
});

test("wrong passwords, unknown and deactivated accounts get the same answer", async () => {
  await makeAdmin();
  await makeAdmin({ email: "gone@example.com", active: false });
  await makeAdmin({ email: "invited@example.com", passwordHash: "" });
  const replies = [
    await login({ email: "asha@example.com", password: "wrong" }),
    await login({ email: "nobody@example.com", password: PASSWORD }),
    await login({ email: "gone@example.com", password: PASSWORD }),
    await login({ email: "invited@example.com", password: "" + PASSWORD }),
  ];
  assert.deepEqual(replies.map((reply) => reply.status), [401, 401, 401, 401]);
  assert.equal(new Set(replies.map((reply) => reply.body.message)).size, 1);
  assert.equal((await login({ email: { $ne: "" }, password: PASSWORD })).status, 400);
  const failed = await AuditLog.find({ action: "auth.login_failed" });
  assert.equal(failed.length, 4);
  assert.doesNotMatch(JSON.stringify(failed), /nobody|correct horse/);
});

test("five failed logins block the address, and foreign websites cannot sign in", async () => {
  await makeAdmin();
  const headers = { origin: ORIGIN, "x-forwarded-for": "198.51.100.77" };
  for (let i = 0; i < 5; i++) {
    assert.equal((await request("POST", "/admin/auth/login", { email: "asha@example.com", password: "x" }, headers)).status, 401);
  }
  assert.equal((await request("POST", "/admin/auth/login", { email: "asha@example.com", password: PASSWORD }, headers)).status, 429);
  assert.equal((await login({ email: "asha@example.com", password: PASSWORD }, { origin: "https://evil.example" })).status, 403);
});

test("logout ends the session on the server, so a copied cookie is useless", async () => {
  await makeAdmin();
  const cookie = await signIn();
  const copied = cookie;
  const other = await signIn();
  assert.equal((await me(copied)).status, 200);
  assert.equal((await request("POST", "/admin/auth/logout", {}, { origin: ORIGIN, cookie })).status, 200);
  assert.equal((await me(copied)).status, 401);
  assert.equal((await admin("GET", "/admin/seminars", undefined, copied)).status, 401);
  assert.equal((await me(other)).status, 200); // Another browser stays signed in.
  assert.deepEqual((await actions()).slice(-1), ["auth.logout"]);
});

test("sessions end after eight hours, after two idle hours, and with another secret", async () => {
  await makeAdmin();
  const cookie = await signIn();
  await AdminSession.updateMany({}, { lastUsedAt: new Date(Date.now() - 121 * 60_000) });
  assert.equal((await me(cookie)).status, 401);
  await AdminSession.updateMany({}, { lastUsedAt: new Date(), expiresAt: new Date(Date.now() - 1000) });
  assert.equal((await me(cookie)).status, 401);
  await AdminSession.updateMany({}, { expiresAt: new Date(Date.now() + 60_000) });
  assert.equal((await me(cookie)).status, 200);
  const secret = process.env.ADMIN_SESSION_SECRET;
  process.env.ADMIN_SESSION_SECRET = "another-secret-another-secret-another";
  assert.equal((await me(cookie)).status, 401);
  process.env.ADMIN_SESSION_SECRET = secret;
});

test("an administrator sees and ends only their own sessions", async () => {
  await makeAdmin();
  const [first, second] = [await signIn(), await signIn()];
  const { sessions } = (await admin("GET", "/admin/auth/sessions", undefined, first)).body;
  assert.deepEqual([sessions.length, sessions.filter((item: any) => item.current).length], [2, 1]);
  const foreign = await AdminSession.findOne({ admin: { $ne: (await Admin.findOne({ email: "asha@example.com" }))!._id } });
  assert.equal((await admin("DELETE", `/admin/auth/sessions/${foreign!._id}`, undefined, first)).body.ended, 0);
  assert.equal((await admin("DELETE", "/admin/auth/sessions/others", undefined, first)).body.ended, 1);
  assert.deepEqual([(await me(first)).status, (await me(second)).status, (await me(state.adminCookie)).status], [200, 401, 200]);
});

test("changing the password needs the current one and ends every other session", async () => {
  await makeAdmin();
  const [mine, other] = [await signIn(), await signIn()];
  const change = (body: object) => admin("POST", "/admin/auth/change-password", body, mine);
  assert.equal((await change({ currentPassword: "wrong", newPassword: "another long password" })).status, 401);
  for (const weak of ["short", "aaaaaaaaaaaaaaaa", "x".repeat(60) + "é".repeat(10), "asha-2027-secret"]) {
    assert.equal((await change({ currentPassword: PASSWORD, newPassword: weak })).status, 400, weak);
  }
  const reply = await change({ currentPassword: PASSWORD, newPassword: "another long password" });
  assert.equal(reply.status, 200);
  assert.deepEqual([(await me(cookieOf(reply))).status, (await me(mine)).status, (await me(other)).status], [200, 401, 401]);
  assert.equal((await login({ email: "asha@example.com", password: PASSWORD })).status, 401);
  await signIn("asha@example.com", "another long password");
});

test("a password reset link works once, expires, and signs out every session", async () => {
  await makeAdmin();
  const cookie = await signIn();
  const ask = (email: string) => request("POST", "/admin/auth/request-reset", { email }, from());
  const [known, unknown] = [await ask("asha@example.com"), await ask("nobody@example.com")];
  assert.deepEqual([known.status, known.body], [unknown.status, unknown.body]);
  await eventually(() => state.emails.length === 1);
  assert.equal(state.emails[0].to, "asha@example.com");
  const token = linkToken();
  assert.equal(await Admin.countDocuments({ resetTokenHash: token }), 0); // Stored as a hash only.

  const reset = (value: string, password = "a completely new one") =>
    request("POST", "/admin/auth/reset-password", { token: value, password }, from());
  assert.equal((await reset("0".repeat(64))).status, 400);
  assert.equal((await reset(token, "short")).status, 400); // The link stays usable.
  const replies = await Promise.all([reset(token), reset(token)]);
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 400]);
  assert.equal((await me(cookie)).status, 401);
  assert.equal((await reset(token)).status, 400);
  await signIn("asha@example.com", "a completely new one");

  await ask("asha@example.com");
  await eventually(() => state.emails.length === 2);
  await Admin.updateOne({ email: "asha@example.com" }, { resetTokenExpiresAt: new Date(Date.now() - 1) });
  assert.equal((await reset(linkToken())).status, 400);
  const log = JSON.stringify(await AuditLog.find());
  assert.doesNotMatch(log, new RegExp(`${token}|completely new|asha@`));
});

test("a Super Admin invites an administrator, who gets only the chosen permissions", async () => {
  const invite = { name: "Ravi", email: "Ravi@Example.com", role: "admin", permissions: ["seminars"] };
  const reply = await admin("POST", "/admin/accounts", invite);
  assert.deepEqual([reply.status, reply.body.invited, reply.body.account.hasPassword], [201, true, false]);
  assert.equal((await admin("POST", "/admin/accounts", { ...invite, email: "ravi@example.com" })).status, 409);
  assert.equal((await admin("POST", "/admin/accounts", { ...invite, email: "x@example.com", permissions: ["everything"] })).status, 400);
  assert.equal((await admin("POST", "/admin/accounts", { ...invite, email: "x@example.com", passwordHash: "x" })).status, 400);

  assert.equal((await request("POST", "/admin/auth/reset-password", { token: linkToken(), password: PASSWORD }, from())).status, 200);
  const cookie = await signIn("ravi@example.com");
  for (const [method, path, status] of [
    ["GET", "/admin/seminars", 200], ["GET", "/registrations", 403], ["PUT", "/payments/settings", 403],
    ["PUT", "/notifications/settings", 403], ["GET", "/admin/accounts", 403], ["GET", "/admin/audit-log", 403],
    ["POST", "/registrations/bulk-delete", 403],
  ] as const) {
    assert.equal((await admin(method, path, method === "GET" ? undefined : {}, cookie)).status, status, path);
  }
  // Nobody can raise their own rights.
  const superAdmin = await Admin.findOne({ role: "super_admin" });
  assert.equal((await admin("POST", "/admin/accounts", { ...invite, email: "y@example.com", role: "super_admin" }, cookie)).status, 403);
  assert.equal((await admin("PATCH", `/admin/accounts/${reply.body.account.id}`, { role: "super_admin" }, cookie)).status, 403);
  assert.equal((await admin("PATCH", `/admin/accounts/${superAdmin!._id}`, { active: false }, cookie)).status, 403);
  await admin("PATCH", "/admin/auth/profile", { name: "Ravi K", role: "super_admin" }, cookie);
  const ravi = (await Admin.findOne({ email: "ravi@example.com" }))!;
  assert.deepEqual([ravi.name, ravi.role], ["Ravi K", "admin"]);

  // A changed permission applies to the open session at once.
  await admin("PATCH", `/admin/accounts/${ravi._id}`, { permissions: ["registrations"] });
  assert.equal((await admin("GET", "/admin/seminars", undefined, cookie)).status, 403);
  assert.equal((await admin("GET", "/registrations", undefined, cookie)).status, 200);
});

test("an invitation that could not be sent is reported and can be repeated", async () => {
  state.emailStatus = 500;
  const reply = await admin("POST", "/admin/accounts", { name: "Ravi", email: "ravi@example.com", role: "admin", permissions: [] });
  assert.deepEqual([reply.status, reply.body.invited], [201, false]);
  assert.equal((await admin("POST", `/admin/accounts/${reply.body.account.id}/send-link`)).status, 502);
  state.emailStatus = 200;
  assert.equal((await admin("POST", `/admin/accounts/${reply.body.account.id}/send-link`)).status, 200);
  assert.equal(state.emails.length, 1);
});

test("deactivation ends open sessions, and they do not return with a reactivation", async () => {
  const { _id } = await makeAdmin();
  const cookie = await signIn();
  assert.equal((await admin("PATCH", `/admin/accounts/${_id}`, { active: false })).status, 200);
  assert.equal((await me(cookie)).status, 401);
  assert.equal((await login({ email: "asha@example.com", password: PASSWORD })).status, 401);
  assert.equal((await admin("POST", `/admin/accounts/${_id}/send-link`)).status, 409);
  assert.equal((await admin("PATCH", `/admin/accounts/${_id}`, { active: true })).status, 200);
  assert.equal((await me(cookie)).status, 401);
  await signIn();
});

test("one active Super Admin always remains, also with simultaneous changes", async () => {
  const own = (await me(state.adminCookie)).body.admin.id;
  assert.equal((await admin("PATCH", `/admin/accounts/${own}`, { role: "admin" })).status, 409);
  const second = await createAdminCookie();
  const secondId = (await me(second)).body.admin.id;
  const replies = await Promise.all([
    admin("PATCH", `/admin/accounts/${secondId}`, { active: false }),
    admin("PATCH", `/admin/accounts/${own}`, { role: "admin" }, second),
  ]);
  assert.ok(replies.some((reply) => reply.status === 200), JSON.stringify(replies.map((reply) => reply.status)));
  assert.equal(await Admin.countDocuments({ role: "super_admin", active: true }), 1);
});

test("the shared password works until the first Super Admin exists, and never again", async () => {
  await Admin.deleteMany({});
  process.env.ADMIN_PASSWORD_HASH = bcrypt.hashSync("the shared password", 4);
  assert.equal((await login({ password: "wrong" })).status, 401);
  const shared = cookieOf(await login({ password: "the shared password" }));
  const { admin: identity } = (await me(shared)).body;
  assert.deepEqual([identity.shared, identity.role], [true, "admin"]);
  assert.equal((await admin("GET", "/registrations", undefined, shared)).status, 200); // Nobody is locked out.
  assert.equal((await admin("POST", "/admin/accounts", {}, shared)).status, 403);

  const { admin: owner, created } = await setUpSuperAdmin({ name: "Owner", email: "Owner@Example.com", password: PASSWORD });
  assert.deepEqual([created, owner.role, owner.email], [true, "super_admin", "owner@example.com"]);
  assert.equal((await me(shared)).status, 401);
  assert.equal((await login({ password: "the shared password" })).status, 400);
  await signIn("owner@example.com");

  // The command also repairs an account that is locked out.
  await Admin.updateOne({ _id: owner._id }, { active: false });
  assert.equal((await setUpSuperAdmin({ name: "", email: "owner@example.com", password: "the replacement one" })).created, false);
  await signIn("owner@example.com", "the replacement one");
  assert.equal((await login({ password: "the shared password" })).status, 400);
  await assert.rejects(setUpSuperAdmin({ name: "X", email: "x@example.com", password: "short" }), /12 characters/);
});

test("administrative changes are logged with actor and target, but without secrets", async () => {
  const { id } = (await admin("POST", "/admin/seminars", {
    title: "Audited Seminar", date: "2027-02-15", startTime: "11:00", endTime: "13:00", capacity: 5,
  })).body.seminar;
  await admin("POST", `/admin/seminars/${id}/publish`);
  await admin("PATCH", `/admin/seminars/${id}`, { description: "Changed" });
  await admin("POST", `/admin/seminars/${id}/cancel`, { reason: "Call asha@example.com or 9876543210" });
  await admin("PUT", "/payments/settings", { seminarFee: 120 });
  await admin("PUT", "/notifications/settings", { emailSubject: "Hello", emailEnabled: true });
  const { id: actor } = (await me(state.adminCookie)).body.admin;

  const { entries } = (await admin("GET", "/admin/audit-log")).body;
  assert.deepEqual(entries.map((entry: any) => entry.action), [
    "notifications.settings_changed", "payment.fee_changed", "seminar.cancelled", "seminar.updated", "seminar.published", "seminar.created",
  ]);
  assert.ok(entries.every((entry: any) => entry.actorId === actor && entry.createdAt));
  assert.equal(entries[2].targetId, id);
  assert.equal(entries[2].metadata.reason, "Call [email] or [phone]");
  const filtered = (await admin("GET", `/admin/audit-log?action=payment&actor=${actor}`)).body.entries;
  assert.deepEqual(filtered.map((entry: any) => entry.metadata.to), [120]);
  assert.equal((await admin("GET", `/admin/audit-log?before=${entries[2].id}`)).body.entries.length, 3);
  for (const method of ["POST", "PUT", "DELETE"]) assert.equal((await admin(method, "/admin/audit-log", {})).status, 404);

  assert.deepEqual(safeMetadata({
    password: "p", newPassword: "p", otp: "1", accessToken: "t", api_key: "k", nested: { clientSecret: "s", card: "4111", kept: 1 },
    link: `https://x/pay/${"ab".repeat(32)}`, authorization: "Bearer x",
  }), { nested: { kept: 1 }, link: "https://x/pay/[token]" });
});
