// Starts the real API with a database of its own. Providers are replaced at
// their network boundary, so no test can reach Razorpay, Resend, Meta or LiveKit.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, mock } from "node:test";
import mongoose from "mongoose";
import { RoomServiceClient } from "livekit-server-sdk";
import { createAdminCookie } from "./adminCookie.js";

export const ORIGIN = "http://localhost:5173";
const KEY_SECRET = "fixture-razorpay-secret";
const WEBHOOK_SECRET = "fixture-webhook-secret";

type Reply = { status: number; body: any; headers: Headers };
type RemotePayment = { id: string; order_id: string; amount: number; status: string; created_at: number };

export const startApiFixture = (name: string) => {
  const uri = process.env.MONGODB_TEST_URI || "";
  const baseName = uri && new URL(uri).pathname.replace("/", "");
  if (!/[_-]test$/i.test(baseName)) throw new Error("MONGODB_TEST_URI must name a dedicated test database.");
  const dbName = `${baseName.replace(/[_-]test$/i, "")}_${name}_${process.pid}_test`;

  Object.assign(process.env, {
    NODE_ENV: "test",
    ADMIN_SESSION_SECRET: "fixture-admin-session-secret-0123456789",
    SEMINAR_STUDENT_SESSION_SECRET: "fixture-student-session-secret-012345",
    ADMIN_FRONTEND_ORIGINS: ORIGIN,
    RAZORPAY_KEY_ID: "rzp_test_fixture", RAZORPAY_KEY_SECRET: KEY_SECRET, RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
    RESEND_API_KEY: "re_fixture",
    LIVEKIT_URL: "wss://livekit.invalid", LIVEKIT_API_KEY: "fixture-key", LIVEKIT_API_SECRET: "fixture-livekit-secret",
    META_WHATSAPP_ACCESS_TOKEN: "fixture", META_WHATSAPP_PHONE_NUMBER_ID: "1", META_WHATSAPP_API_VERSION: "v23.0",
    META_WHATSAPP_APP_SECRET: "fixture-meta-secret",
  });

  let baseUrl = "";
  let server: Server;
  let counter = 0;

  const state = {
    adminCookie: "",
    emails: [] as { to: string; subject: string; html: string }[],
    whatsapps: [] as any[],
    emailStatus: 200,
    razorpayDown: false,
    /** What Razorpay knows. */
    payments: [] as RemotePayment[],
    refunds: [] as { id: string; payment_id: string; amount: number; status: string; created_at: number }[],
    inRoom: new Set<string>(),
    removed: [] as string[],
  };

  const request = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> => {
    const response = await fetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: text.startsWith("{") ? JSON.parse(text) : text };
  };
  const admin = (method: string, path: string, body?: unknown, cookie = state.adminCookie) =>
    request(method, path, body, { origin: ORIGIN, cookie });

  const makeSeminar = async (changes: Record<string, unknown> = {}) => {
    const reply = await admin("POST", "/admin/seminars", {
      title: `Fixture Seminar ${++counter}`, description: "", date: "2027-02-15", startTime: "11:00", endTime: "13:00",
      timezone: "Asia/Kolkata", capacity: 10, ...changes,
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    assert.equal((await admin("POST", `/admin/seminars/${reply.body.seminar.id}/publish`)).status, 200);
    return reply.body.seminar as { id: string; title: string; schedule: string };
  };
  const register = (seminarId: string, changes: Record<string, unknown> = {}) => {
    const n = ++counter;
    return request("POST", "/registrations", {
      seminarId, studentName: `Student ${n}`, email: `student${n}@example.com`, phone: "+919876543210", ...changes,
    });
  };
  const registerId = async (seminarId: string, changes = {}) => {
    const reply = await register(seminarId, changes);
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return reply.body.registration._id as string;
  };
  const createOrder = (registrationId: string) => request("POST", "/payments/create-order", { registrationId });

  /** The student pays at Razorpay. The API does not know it yet. */
  const payRemotely = (orderId: string, status = "captured") => {
    const payment = { id: `pay_${++counter}`, order_id: orderId, amount: 9900, status, created_at: Math.floor(Date.now() / 1000) };
    state.payments.push(payment);
    return payment.id;
  };
  const verify = (orderId: string, paymentId: string) => request("POST", "/payments/verify", {
    razorpay_order_id: orderId, razorpay_payment_id: paymentId,
    razorpay_signature: crypto.createHmac("sha256", KEY_SECRET).update(`${orderId}|${paymentId}`).digest("hex"),
  });
  const registerAndPay = async (seminarId: string, changes = {}) => {
    const registrationId = await registerId(seminarId, changes);
    const { orderId } = (await createOrder(registrationId)).body;
    const paymentId = payRemotely(orderId);
    assert.equal((await verify(orderId, paymentId)).status, 200);
    return { registrationId, orderId, paymentId };
  };
  const razorpayWebhook = (event: string, payload: object, eventId = `evt_${++counter}`) => {
    const body = JSON.stringify({ event, payload });
    return request("POST", "/payments/webhook", body, {
      "x-razorpay-event-id": eventId,
      "x-razorpay-signature": crypto.createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex"),
    });
  };

  before(async () => {
    await mongoose.connect(uri, { dbName, serverSelectionTimeoutMS: 10_000 });
    const { app } = await import("../server.js");
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const level of ["log", "warn", "error"] as const) mock.method(console, level, () => {});

    const razorpay = createRequire(__filename)("razorpay/dist/api").prototype;
    const orders = new Map<string, number>();
    mock.method(razorpay, "post", async ({ url, data }: any) => {
      assert.match(url, /orders$/, "Only orders may be created. Refunds are never started by the API.");
      const id = `order_${++counter}`;
      orders.set(id, data.amount);
      return { id, amount: data.amount, currency: "INR", status: "created" };
    });
    mock.method(razorpay, "get", async ({ url }: any) => {
      if (state.razorpayDown) throw new Error("connect ETIMEDOUT");
      const [, kind, id, list] = url.match(/(orders|payments)\/([^/]+)(?:\/(payments|refunds))?$/);
      if (list === "refunds") return { items: state.refunds.filter((item) => item.payment_id === id) };
      if (list === "payments") return { items: state.payments.filter((item) => item.order_id === id) };
      if (kind === "orders") return { id, amount: orders.get(id), currency: "INR", status: "created" };
      return { currency: "INR", method: "upi", ...state.payments.find((item) => item.id === id) };
    });
    mock.method(RoomServiceClient.prototype, "listRooms", async () => []);
    mock.method(RoomServiceClient.prototype, "createRoom", async () => ({}));
    mock.method(RoomServiceClient.prototype, "listParticipants", async () => [...state.inRoom].map((identity) => ({ identity })));
    mock.method(RoomServiceClient.prototype, "removeParticipant", async (_room: string, identity: string) => {
      state.inRoom.delete(identity);
      state.removed.push(identity);
    });
    const realFetch = globalThis.fetch;
    mock.method(globalThis, "fetch", async (target: any, init?: any) => {
      const url = String(target?.url ?? target);
      if (url.startsWith(baseUrl)) return realFetch(target, init);
      if (url.startsWith("https://api.resend.com")) {
        if (state.emailStatus !== 200) {
          return Response.json({ name: "error", message: "refused", statusCode: state.emailStatus }, { status: state.emailStatus });
        }
        state.emails.push(JSON.parse(init.body));
        return Response.json({ id: "email" });
      }
      if (url.startsWith("https://graph.facebook.com")) {
        state.whatsapps.push(JSON.parse(init.body));
        return Response.json({ messages: [{ id: `wamid.${++counter}` }] });
      }
      throw new Error(`Unexpected request to ${url}`);
    });
  });

  beforeEach(async () => {
    Object.assign(state, {
      emails: [], whatsapps: [], payments: [], refunds: [], removed: [], inRoom: new Set(), emailStatus: 200, razorpayDown: false,
    });
    process.env.WHATSAPP_DRY_RUN = "true";
    await Promise.all(Object.values(mongoose.models).map((model) => model.deleteMany({})));
    state.adminCookie = await createAdminCookie();
  });

  after(async () => {
    mock.restoreAll();
    if (server) await new Promise((resolve) => server.close(resolve));
    if (mongoose.connection.db?.databaseName === dbName) await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  });

  return {
    state, request, admin, makeSeminar, register, registerId, createOrder, payRemotely, verify, registerAndPay, razorpayWebhook,
    port: () => (server.address() as AddressInfo).port,
  };
};

/** Waits for background work, such as emails sent after the answer. */
export const eventually = async (check: () => unknown, timeoutMs = 5000) => {
  for (const end = Date.now() + timeoutMs; ; await new Promise((resolve) => setTimeout(resolve, 25))) {
    if (await check()) return;
    if (Date.now() > end) assert.fail("The expected change did not happen in time.");
  }
};
