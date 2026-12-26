import assert from "node:assert/strict";
import { test } from "node:test";
import { describeSchedule, isTimeZone, localToMoment } from "./seminar-time.js";

const iso = (date: string, time: string, zone: string) => localToMoment(date, time, zone)?.toISOString();

test("local times become exact moments, including across clock changes", () => {
  assert.equal(iso("2027-02-15", "11:00", "Asia/Kolkata"), "2027-02-15T05:30:00.000Z");
  assert.equal(iso("2027-02-15", "00:15", "Asia/Kolkata"), "2027-02-14T18:45:00.000Z");
  assert.equal(iso("2027-01-10", "09:00", "America/New_York"), "2027-01-10T14:00:00.000Z");
  assert.equal(iso("2027-07-10", "09:00", "America/New_York"), "2027-07-10T13:00:00.000Z");
  // The hours around the change on 14 March 2027.
  assert.equal(iso("2027-03-14", "01:30", "America/New_York"), "2027-03-14T06:30:00.000Z");
  assert.equal(iso("2027-03-14", "03:30", "America/New_York"), "2027-03-14T07:30:00.000Z");
});

test("dates and times that do not exist are refused", () => {
  assert.equal(localToMoment("2027-02-30", "11:00", "Asia/Kolkata"), null);
  assert.equal(localToMoment("2027-13-01", "11:00", "Asia/Kolkata"), null);
  assert.equal(localToMoment("2027-02-15", "24:00", "Asia/Kolkata"), null);
  assert.equal(localToMoment("2027-03-14", "02:30", "America/New_York"), null); // Skipped hour.
});

test("only named timezones are accepted", () => {
  for (const zone of ["Asia/Kolkata", "UTC", "America/Argentina/Buenos_Aires"]) assert.ok(isTimeZone(zone), zone);
  for (const zone of ["", "+05:30", "India", "Asia/Nowhere", "../etc"]) assert.ok(!isTimeZone(zone), zone);
});

test("the schedule is readable", () => {
  const seminar = { date: "2027-02-15", startTime: "11:00", endTime: "13:05", timezone: "Asia/Kolkata" };
  assert.equal(
    describeSchedule({ ...seminar, startsAt: localToMoment("2027-02-15", "11:00", "Asia/Kolkata")! }),
    "15 Feb 2027, 11:00 AM – 1:05 PM IST"
  );
});
