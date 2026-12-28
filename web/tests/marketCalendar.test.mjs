// The NYSE calendar in lib/quotes.ts: weekday holidays read as closed, early closes end the regular session at 1 PM.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EARLY_CLOSES, HOLIDAYS, barEnd, hoursOn, inRegular, sessionAt, shape } from "../lib/quotes.ts";

test("a weekday market holiday is closed all day", () => {
  assert.equal(sessionAt("2027-01-01T15:00:00Z"), "closed"); // New Year's Day, Friday 10 AM
  assert.equal(sessionAt("2027-07-05T14:00:00Z"), "closed"); // Independence Day observed, Monday
  assert.equal(sessionAt("2028-07-04T16:00:00Z"), "closed");
  assert.equal(inRegular("2027-11-25T15:00:00Z"), false); // Thanksgiving
});

test("an early close ends the regular session at 1 PM and after hours at 5 PM", () => {
  assert.equal(sessionAt("2027-11-26T17:30:00Z"), "regular"); // 12:30 PM EST
  assert.equal(sessionAt("2027-11-26T18:30:00Z"), "after"); // 1:30 PM
  assert.equal(sessionAt("2027-11-26T22:30:00Z"), "closed"); // 5:30 PM
  assert.equal(inRegular("2026-12-24T18:00:00Z"), false); // 1:00 PM, Christmas Eve
  assert.equal(barEnd("2026-12-24T17:55:00Z", 30), "2026-12-24T18:00:00.000Z");
});

test("Jan 1, 2028 is a Saturday, so no holiday is observed on the Friday before", () => {
  assert.equal(HOLIDAYS.has("2027-12-31"), false);
  assert.equal(sessionAt("2027-12-31T15:00:00Z"), "regular");
});

test("every listed date is a weekday", () => {
  for (const d of [...HOLIDAYS, ...EARLY_CLOSES]) {
    const dow = new Date(d + "T12:00:00Z").getUTCDay();
    assert.ok(dow > 0 && dow < 6, d);
  }
  assert.equal(hoursOn("2027-01-02", 6), null);
});

test("on an early close day the price is the 1 PM close, not an after-hours trade", () => {
  const bars = [];
  for (let t = Date.parse("2026-12-24T14:30:00Z"); t < Date.parse("2026-12-24T21:00:00Z"); t += 300e3)
    bars.push({ d: new Date(t).toISOString(), open: 1, high: 1, low: 1, close: t < Date.parse("2026-12-24T18:00:00Z") ? 100 : 101, volume: 1 });
  const v = shape("ABC", "1D", "yahoo", bars, new Date("2026-12-28T06:00:00Z"));
  assert.equal(v.price, 100);
  assert.equal(v.as_of, "2026-12-24T18:00:00.000Z");
  assert.equal(v.ext_price, 101);
  assert.equal(v.ext_session, "after");
});

test("a paper order on a weekday holiday fills at the last close instead of being refused", async () => {
  const { decideFill } = await import("../lib/paperCore.ts");
  const bars = [];
  for (let t = Date.parse("2026-12-31T14:30:00Z"); t < Date.parse("2026-12-31T21:00:00Z"); t += 300e3)
    bars.push({ d: new Date(t).toISOString(), open: 50, high: 50, low: 50, close: 50.25, volume: 1 });
  const now = new Date("2027-01-01T15:30:00Z"); // New Year's Day, Friday 10:30 AM in New York
  const v = shape("ABC", "1D", "yahoo", bars, now);
  assert.equal(v.session, "closed");
  const f = decideFill({ price: v.price, as_of: v.as_of, session: v.session, source: v.source }, now);
  assert.equal(f.ok, true);
  assert.equal(f.price, 50.25);
  assert.match(f.note, /last close/);
  // The same price at 10:30 AM on an ordinary weekday would be too old.
  assert.equal(decideFill({ price: v.price, as_of: v.as_of, session: "regular", source: v.source }, now).ok, false);
});

test("after a 1 PM early close, a paper order fills at the 1 PM close", async () => {
  const { decideFill } = await import("../lib/paperCore.ts");
  const bars = [];
  for (let t = Date.parse("2027-11-26T14:30:00Z"); t < Date.parse("2027-11-26T21:00:00Z"); t += 300e3)
    bars.push({ d: new Date(t).toISOString(), open: 1, high: 1, low: 1, close: t < Date.parse("2027-11-26T18:00:00Z") ? 80 : 81, volume: 1 });
  const now = new Date("2027-11-26T19:30:00Z"); // 2:30 PM, after the early close
  const v = shape("ABC", "1D", "yahoo", bars, now);
  assert.equal(v.session, "after");
  const f = decideFill({ price: v.price, as_of: v.as_of, session: v.session, source: v.source }, now);
  assert.equal(f.ok && f.price, 80);
});
