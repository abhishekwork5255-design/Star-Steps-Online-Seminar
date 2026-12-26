// Sorting of seminars into live, upcoming, completed and other, and what each group offers.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite, logic, StudentSeminars, SessionSections;
before(async () => {
  vite = await createServer({
    configFile: false, appType: "custom", logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true },
  });
  logic = await vite.ssrLoadModule("/src/seminarSessions.ts");
  ({ default: StudentSeminars } = await vite.ssrLoadModule("/src/components/seminar/StudentSeminars.tsx"));
  ({ default: SessionSections } = await vite.ssrLoadModule("/src/SessionSections.tsx"));
});
after(() => vite?.close());

let n = 0;
const seminar = (state, changes = {}) => ({
  registrationId: `r${++n}`, studentId: "SS-1", studentName: "Asha Rao", seminarName: `Seminar ${n}`, seminarDate: "2027-02-15",
  seminarTime: "11:00", seminarSlot: "15 Feb 2027, 11:00 AM – 1:00 PM IST", timezone: "Asia/Kolkata", startsAt: "2027-02-15T05:30:00Z",
  registrationStatus: "registered", access: "paid", state, canJoin: state === "live", sessionId: "s", runs: [], attendance: [], ...changes,
});
const visit = (runId, runNumber) => ({
  runId, runNumber, joinedAt: "2027-02-15T05:35:00Z", leftAt: "2027-02-15T06:35:00Z", durationSeconds: 3600, status: "left",
});
const run = (runId, runNumber, state) => ({ runId, runNumber, startedAt: "2027-02-15T05:30:00Z", endedAt: null, state });
const show = (items) => renderToStaticMarkup(createElement(StudentSeminars, { seminars: items, busy: false, onJoin() {} }));
const joins = (html) => html.match(/Join Live Seminar/g)?.length ?? 0;

test("each registration is in exactly one group", () => {
  const items = {
    live: [seminar("live"), seminar("live", { access: "granted" })],
    upcoming: [seminar("scheduled"), seminar("scheduled", { access: "unpaid" })],
    completed: [seminar("completed"), seminar("completed", { registrationStatus: "cancelled", attendance: [visit("a", 1)] })],
    other: [
      seminar("live", { access: "unpaid", canJoin: false }), seminar("cancelled"), seminar("not_held"),
      seminar("scheduled", { registrationStatus: "expired" }), seminar("scheduled", { registrationStatus: "cancelled" }),
    ],
  };
  const groups = logic.groupStudentSeminars(Object.values(items).flat().reverse());
  for (const name of Object.keys(items)) {
    assert.deepEqual(groups[name].map((s) => s.registrationId).sort(), items[name].map((s) => s.registrationId).sort(), name);
  }
});

test("Live now comes first, and only joinable seminars have a join button", () => {
  const html = show([seminar("completed"), seminar("scheduled"), seminar("cancelled"), seminar("live"), seminar("live")]);
  const order = ["Live now", "Upcoming seminars", "Completed seminars", "Cancelled and other"].map((title) => html.indexOf(title));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.equal(joins(html), 2);
  assert.equal(joins(show([seminar("completed"), seminar("cancelled"), seminar("scheduled"), seminar("live", { canJoin: false, access: "unpaid" })])), 0);
  assert.match(show([seminar("scheduled")]), /None of your seminars is live right now/);
});

test("visits belong to their run, and a run without a visit is not lost", () => {
  const item = seminar("live", { runs: [run("a", 1, "completed"), run("b", 2, "live")], attendance: [visit("a", 1), visit("a", 1)] });
  assert.deepEqual(logic.visitsByRun(item).map((r) => [r.runNumber, r.state, r.visits.length]), [[2, "live", 0], [1, "completed", 2]]);
});

test("moments use the timezone of the seminar, not of the device", () => {
  assert.match(logic.formatMoment("2027-02-15T05:30:00Z", "Asia/Kolkata"), /15 Feb 2027, 11:00\sAM IST/);
  assert.match(logic.formatMoment("2027-02-15T20:00:00Z", "Asia/Kolkata"), /16 Feb 2027, 1:30\sAM IST/);
  assert.equal(logic.formatMoment(null, "Asia/Kolkata"), "Not recorded");
});

test("the admin page never invents a participant count and offers only allowed actions", () => {
  const none = { students: 0, visits: 0, seconds: 0 };
  const base = {
    ...seminar("live"), roomName: "room", capacity: 101, seats: 100, published: true, registrationOpen: true, registered: 3,
    attendance: none, history: [], participantCount: null,
  };
  const session = (state, changes = {}) => ({ ...base, _id: `s${++n}`, state, ...changes });
  const render = (sessions, withoutSession = []) => renderToStaticMarkup(createElement(SessionSections, {
    sessions, withoutSession, loading: false, busy: false, onRefresh() {}, onCreate() {}, onStart() {}, onEnd() {}, onJoin() {}, onControl() {},
    roomControls: null, createForm: null,
  }));
  assert.match(render([session("live")]), /Students in the room<\/dt><dd>Not available/);
  assert.match(render([session("live", { participantCount: 0 })]), /Students in the room<\/dt><dd>0</);
  const empty = render([]);
  assert.match(empty, /No session is live[\s\S]*No upcoming sessions[\s\S]*No completed sessions/);
  assert.match(render([session("completed", { published: false })]), /disabled=""[^>]*>[\s\S]*Restart<\/button><small>Publish the seminar first/);
  const cancelled = render([], [{ ...base, seminarId: "c", state: "cancelled", cancelReason: "Venue closed" }]);
  assert.match(cancelled, /Venue closed/);
  assert.doesNotMatch(cancelled, /<button[^>]*>[^<]*(<svg[\s\S]*?<\/svg>)? ?(Start|Create session|Restart)</);
});
