// Renders the real components with Vite, which the project already uses.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite;
let PaymentSuccessPage;
let SeminarPicker;
let PaymentFailedPage;

before(async () => {
  vite = await createServer({
    configFile: false, appType: "custom", logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true },
  });
  ({ default: PaymentSuccessPage } = await vite.ssrLoadModule("/src/PaymentSuccessPage.tsx"));
  ({ default: PaymentFailedPage } = await vite.ssrLoadModule("/src/PaymentFailedPage.tsx"));
  ({ default: SeminarPicker } = await vite.ssrLoadModule("/src/components/seminar/SeminarPicker.tsx"));
});

after(() => vite?.close());

const confirmation = {
  registrationId: "r1", studentId: "SS-2026-000001", studentName: "Asha Rao", email: "asha@example.com",
  phone: "+919876543210", seminarName: "Sandbox Seminar", seminarSlot: "15 Feb 2027, 11:00 AM – 1:00 PM IST",
  amount: 99, currency: "INR", paymentId: "pay_1", status: "paid",
};
const showConfirmation = (value) => {
  globalThis.sessionStorage = { getItem: () => value === undefined ? null : JSON.stringify(value) };
  return renderToStaticMarkup(createElement(PaymentSuccessPage));
};

test("the confirmation page shows the seminar that was selected", () => {
  const html = showConfirmation(confirmation);
  assert.match(html, /<h3>Sandbox Seminar<\/h3><p>15 Feb 2027, 11:00 AM/);
  assert.match(html, /officially registered/);
  assert.doesNotMatch(html, /Airline|Ground Staff/);
});

test("a payment that arrives after the cancellation is not shown as a confirmed seat", () => {
  const html = showConfirmation({ ...confirmation, registrationCancelled: true });
  assert.match(html, /Payment received/);
  assert.match(html, /was cancelled/);
  assert.doesNotMatch(html, /officially registered|Paid · Confirmed/);
});

test("without a seminar name no other seminar is invented", () => {
  const html = showConfirmation({ ...confirmation, seminarName: undefined });
  assert.match(html, /<h3>Star Steps Seminar<\/h3><p>15 Feb 2027/);
  assert.match(showConfirmation(undefined), /Confirmation not available/);
});

const seminar = (id, availability, seatsLeft = 20) => ({
  id, title: `Seminar ${id}`, description: "", schedule: "15 Feb 2027", seatsLeft, availability,
});
const showPicker = (props) => renderToStaticMarkup(createElement(SeminarPicker, {
  seminars: [], failed: false, selectedId: "", booked: false, onSelect() {}, onRetry() {}, ...props,
}));

test("only seminars that are open can be selected", () => {
  const html = showPicker({
    seminars: [seminar("a", "open", 3), seminar("b", "full", 0), seminar("c", "closed")], selectedId: "a",
  });
  const input = (id) => html.match(new RegExp(`<input[^>]*value="${id}"[^>]*>`))[0];
  assert.match(input("a"), /checked/);
  assert.doesNotMatch(input("a"), /disabled/);
  assert.match(input("b"), /disabled/);
  assert.match(input("c"), /disabled/);
  for (const text of [/3 seats left/, />Full</, /Registration closed/]) assert.match(html, text);
});

test("an empty list and a failed request are explained", () => {
  assert.match(showPicker({}), /No seminars are open/);
  assert.match(showPicker({ seminars: null }), /Loading/);
  assert.match(showPicker({ seminars: null, failed: true }), /could not be loaded.*Try again/);
});

const showFailure = (value) => {
  globalThis.sessionStorage = { getItem: () => value === undefined ? null : JSON.stringify(value) };
  return renderToStaticMarkup(createElement(PaymentFailedPage));
};

test("a failed payment can be tried again with the same registration", () => {
  const html = showFailure({ kind: "failed", registrationId: "r1", seminarName: "Sandbox Seminar", reason: "Card declined" });
  assert.match(html, /did not go through/);
  assert.match(html, /Card declined/);
  assert.match(html, /<h3>Sandbox Seminar<\/h3>/);
  assert.match(html, /href="\/#register"/);
});

test("a payment that is not confirmed yet does not invite a second payment", () => {
  const html = showFailure({ kind: "unconfirmed", registrationId: "r1", paymentId: "pay_1" });
  assert.match(html, /do not pay again/);
  assert.match(html, /pay_1/);
  assert.doesNotMatch(html, /Try payment again|did not go through/);
  assert.doesNotMatch(showFailure(undefined), /Try payment again/);
});

test("a payment without a seat is never shown as a confirmed registration", () => {
  const page = showConfirmation({ ...confirmation, seatConfirmed: false });
  assert.match(page, /Payment received/);
  assert.match(page, /Seat not confirmed/);
  assert.match(page, /do not pay again/);
  assert.doesNotMatch(page, /officially registered/);
  assert.match(showConfirmation({ ...confirmation, seatConfirmed: true }), /officially registered/);
});

test("the dashboard shows an administrator only what the permissions allow", async () => {
  const { mayDo, describeNotices } = await vite.ssrLoadModule("/src/adminTypes.ts");
  const admin = { role: "admin", permissions: ["seminars"] };
  assert.deepEqual([mayDo(admin, "seminars"), mayDo(admin, "payments", "seminars"), mayDo(admin, "payments")], [true, true, false]);
  assert.equal(mayDo({ role: "super_admin", permissions: [] }, "settings"), true);
  assert.match(describeNotices({ students: 2, email: 2, whatsapp: 0, notes: ["No WhatsApp messages: x."] }), /Informing 2 students: 2 emails\..*No WhatsApp/);
  assert.match(describeNotices({ students: 1, email: 0, whatsapp: 0, notes: [] }), /1 student is not informed/);
});

test("the sign-in page offers a password reset and never stores a session in the browser", async () => {
  const { default: AdminLogin } = await vite.ssrLoadModule("/src/AdminLogin.tsx");
  const page = renderToStaticMarkup(createElement(AdminLogin, { request: async () => ({}), checking: false, connectionError: "", onSignedIn: async () => {} }));
  assert.match(page, /type="email"/);
  assert.match(page, /Forgot password/);
  const { readdirSync, readFileSync } = await import("node:fs");
  for (const file of readdirSync("src").filter((name) => /^Admin.*\.tsx$/.test(name))) {
    assert.doesNotMatch(readFileSync(`src/${file}`, "utf8"), /localStorage|sessionStorage|document\.cookie/, file);
  }
});
