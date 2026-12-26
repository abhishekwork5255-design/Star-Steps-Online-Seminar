// Input from visitors must not become a database query or email HTML.
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import { once } from "node:events";
import { createRequire } from "node:module";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import dotenv from "dotenv";
import { createAdminCookie } from "../test-utils/adminCookie.js";
import mongoose from "mongoose";
import NotificationSettings from "../models/NotificationSettings.js";
import Payment from "../models/Payment.js";
import Registration from "../models/Registration.js";
import Seminar from "../models/Seminar.js";
import {
  escapeHtml,
  renderHtmlTemplate,
  renderTemplate,
} from "../services/notifications/template.service.js";

dotenv.config();

const uri = process.env.MONGODB_TEST_URI || "";
if (!uri) throw new Error("MONGODB_TEST_URI is required.");
const baseName = new URL(uri).pathname.replace("/", "");
if (!/[_-]test$/i.test(baseName)) {
  throw new Error("Refusing to run outside a dedicated test database.");
}
const databaseName = `${baseName.replace(/[_-]test$/i, "")}_public_input_${process.pid}_test`;

const ORIGIN = "http://localhost:5173";
const adminSecret = "public-input-admin-http-test-secret";
Object.assign(process.env, {
  NODE_ENV: "test",
  ADMIN_SESSION_SECRET: adminSecret,
  ADMIN_FRONTEND_ORIGINS: ORIGIN,
  RAZORPAY_KEY_ID: "rzp_test_input",
  RAZORPAY_KEY_SECRET: "input-test-secret",
  RESEND_API_KEY: "re_test",
});

let server: Server;
let baseUrl = "";
let orders = 0;
let emails: { to: string; subject: string; html: string }[] = [];

const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
  const response = await fetch(`${baseUrl}/api/v1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
};

const details = {
  studentName: "Asha Rao",
  parentName: "Ravi Rao",
  phone: "9876543210",
  email: "asha@example.com",
  grade: "10",
  seminarName: "Seminar",
  seminarDate: "2027-02-15",
  seminarTime: "11:00",
  seminarSlot: "Weekend Seminar",
};

/** What a visitor sends: the seminar is chosen, never typed. */
const registrationInput = async (title = details.seminarName) => {
  const seminar = await Seminar.create({
    title, date: "2027-02-15", startTime: "11:00", endTime: "13:00",
    startsAt: new Date("2027-02-15T05:30:00Z"), endsAt: new Date("2027-02-15T07:30:00Z"),
    capacity: 10, published: true,
  });
  const { studentName, parentName, phone, email, grade } = details;
  return { seminarId: String(seminar._id), studentName, parentName, phone, email, grade };
};

before(async () => {
  await mongoose.connect(uri, { dbName: databaseName, serverSelectionTimeoutMS: 10000 });
  const { app } = await import("../server.js");
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // No provider is reachable: orders and emails are answered here.
  mock.method(createRequire(__filename)("razorpay/dist/api").prototype, "post", async (request: any) => ({
    id: `order_input_${++orders}`,
    amount: request.data.amount,
    currency: "INR",
    status: "created",
  }));
  const realFetch = globalThis.fetch;
  mock.method(globalThis, "fetch", async (input: any, init?: any) => {
    const url = String(input?.url ?? input);
    if (url.startsWith(baseUrl)) return realFetch(input, init);
    if (!url.startsWith("https://api.resend.com")) throw new Error(`Unexpected request: ${url}`);
    emails.push(JSON.parse(init.body));
    return Response.json({ id: "email_test" });
  });
});

beforeEach(async () => {
  orders = 0;
  emails = [];
  await Promise.all(Object.values(mongoose.models).map((model) => model.deleteMany({})));
});

after(async () => {
  mock.restoreAll();
  if (server) await new Promise((resolve) => server.close(resolve));
  if (mongoose.connection.db?.databaseName === databaseName) {
    await mongoose.connection.db.dropDatabase();
  }
  await mongoose.disconnect();
});

test("order creation accepts only a registration ID, never a query", async () => {
  const registration = await Registration.create(details);
  const id = String(registration._id);
  const invalid: unknown[] = [
    { $ne: null }, { $gt: "" }, { $nin: [] }, { $in: [id] }, { _id: id }, [id], [], {},
    123, 0, true, null, "", " ", "abc", "abcdefghijkl", `${id}0`, `${id}\n`, ` ${id}`,
  ];
  for (const registrationId of invalid) {
    const reply = await post("/payments/create-order", { registrationId });
    assert.equal(reply.status, 400, JSON.stringify(registrationId));
    assert.equal(reply.body.message, "A valid registration ID is required");
  }
  assert.equal((await post("/payments/create-order", {})).status, 400);
  assert.equal(orders, 0);
  assert.equal(await Payment.countDocuments(), 0);
});

test("order creation still works for a real ID and reports an unknown one", async () => {
  const registration = await Registration.create(details);
  const unknown = await post("/payments/create-order", {
    registrationId: String(new mongoose.Types.ObjectId()),
  });
  assert.equal(unknown.status, 404);

  const reply = await post("/payments/create-order", { registrationId: String(registration._id) });
  assert.equal(reply.status, 200);
  assert.equal(reply.body.amount, 9900);
  const payment = await Payment.findOne();
  assert.equal(String(payment?.registrationId), String(registration._id));
  assert.equal(payment?.razorpayOrderId, reply.body.orderId);
});

test("HTML values are shown as text and the template's own HTML is kept", () => {
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  assert.equal(
    renderHtmlTemplate("<p>{{name}} {{ age }} {{missing}}{{empty}}</p>", {
      name: "<b>A & B</b>", age: 12, empty: null,
    }),
    "<p>&lt;b&gt;A &amp; B&lt;/b&gt; 12 </p>"
  );
  // Values are inserted once: a value that looks like a placeholder stays text.
  assert.equal(renderHtmlTemplate("{{a}}", { a: "{{b}}", b: "secret" }), "{{b}}");
  assert.equal(renderTemplate("Hi {{name}}", { name: "O'Brien & Co" }), "Hi O'Brien & Co");
});

test("registration email shows HTML from any field as text", async () => {
  const attack = `<a href="https://evil.example/">Claim refund</a><img src=x onerror="x()">`;
  const reply = await post("/registrations", {
    ...(await registrationInput(`L ${attack}`)),
    studentName: `S ${attack}`,
    parentName: `P ${attack}`,
    grade: `G ${attack}`,
  });
  assert.equal(reply.status, 201);
  assert.equal(emails.length, 1);
  assert.doesNotMatch(emails[0].html, /<a |<img/);
  assert.equal(emails[0].html.split(escapeHtml(attack)).length - 1, 5); // The name appears twice.
  // Stored data is not altered, only its presentation.
  assert.equal((await Registration.findOne())?.studentName, `S ${attack}`);
});

test("registration rejects malformed input and typed seminar details", async () => {
  const valid = await registrationInput();
  const invalid: Record<string, unknown>[] = [
    { ...details },
    { seminarId: { $ne: null } }, { seminarId: "abc" }, { seminarId: undefined },
    { studentName: "" }, { studentName: "x".repeat(121) }, { studentName: { $gt: "" } }, { studentName: 5 },
    { email: "not-an-email" }, { email: ["a@example.com"] }, { email: `${"a".repeat(260)}@example.com` },
    { phone: "12" }, { phone: "call me" }, { age: "12" }, { age: 2000 },
  ].map((change, index) => (index === 0 ? change : { ...valid, ...change }));
  for (const body of invalid) {
    const reply = await post("/registrations", body);
    assert.equal(reply.status, 400, JSON.stringify(body).slice(0, 200));
    assert.ok(reply.body.message);
  }
  assert.equal(await Registration.countDocuments(), 0);
  assert.equal(emails.length, 0);
});

test("a request that cannot be read is refused without logging its body", async () => {
  const log = mock.method(console, "error", () => undefined);
  const response = await fetch(`${baseUrl}/api/v1/registrations`, {
    method: "POST", headers: { "content-type": "application/json" }, body: `{"email":"private@example.com",`,
  });
  const logged = JSON.stringify(log.mock.calls.map((call) => call.arguments));
  log.mock.restore();
  assert.equal(response.status, 400);
  assert.equal((await response.json() as any).message, "The request could not be read.");
  assert.doesNotMatch(logged, /private@/);
});

test("ordinary names and an administrator's template and subject still work", async () => {
  await NotificationSettings.create({
    emailSubject: "Welcome {{studentName}}",
    emailTemplate: `<h1 class="x">{{studentName}}</h1><p>{{parentName}}</p>`,
  });
  await post("/registrations", { ...(await registrationInput()), studentName: "Mary O'Brien", parentName: "A & B" });
  assert.equal(emails[0].subject, "Welcome Mary O'Brien");
  assert.equal(emails[0].html, `<h1 class="x">Mary O&#39;Brien</h1><p>A &amp; B</p>`);
});

test("the administrator's manual email shows HTML as text", async () => {
  const registration = await Registration.create({
    ...details, studentName: "<b>S</b>", parentName: "<i>P</i>", seminarSlot: "<u>L</u>",
  });
  const cookie = await createAdminCookie();
  const reply = await post(
    `/notifications/automations/registration_confirmation/send/${registration._id}`,
    {},
    { cookie, origin: ORIGIN }
  );
  assert.equal(reply.status, 200);
  assert.doesNotMatch(emails[0].html, /<[biu]>/);
  for (const text of ["&lt;b&gt;S", "&lt;i&gt;P", "&lt;u&gt;L"]) assert.ok(emails[0].html.includes(text));
});
