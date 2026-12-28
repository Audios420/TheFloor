// Tests for lib/callsPlan.ts: confirmed calls from filings, estimates for the next one, and link checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { plan, safeLink } from "../lib/callsPlan.ts";

const call = (d, extra = {}) => ({ kind: "earnings_call", event_date: d, time_text: "8:30 AM ET", starts_at: null, url: "https://www.lockheedmartin.com/investor", source_url: "https://www.sec.gov/Archives/edgar/data/936468/000093646826000040/ex991.htm", ...extra });
const meeting = (d, extra = {}) => ({ kind: "annual_meeting", event_date: d, time_text: "10:00 AM ET", starts_at: null, url: "https://www.virtualshareholdermeeting.com/LMT2026", source_url: "https://www.sec.gov/x.htm", ...extra });

test("a call a filing names is confirmed, with its link and host", () => {
  const r = plan([call("2027-01-27")], [], "2027-01-10");
  assert.equal(r.upcoming.length, 1);
  assert.deepEqual([r.upcoming[0].status, r.upcoming[0].host, r.upcoming[0].time], ["confirmed", "lockheedmartin.com", "8:30 AM ET"]);
});

test("the next call is estimated 52 weeks after the same quarter last year, linking last call's page", () => {
  const r = plan([call("2026-10-22")], ["2026-01-27", "2026-04-21", "2026-07-21", "2026-10-22"], "2026-12-28");
  const est = r.upcoming.find((u) => u.kind === "earnings_call");
  assert.equal(est.status, "estimated");
  assert.equal(est.date, "2027-01-26"); // 2026-01-27 plus 364 days: same weekday
  assert.match(est.basis, /same quarter last year/);
  assert.equal(est.host, "lockheedmartin.com");
  assert.equal(est.time, null);
  assert.equal(est.source_url, null);
});

test("without last year's date, it's about 13 weeks after the latest report", () => {
  const r = plan([], ["2026-10-22"], "2026-12-28");
  assert.equal(r.upcoming[0].date, "2027-01-21");
  assert.match(r.upcoming[0].basis, /three months/);
  assert.equal(r.upcoming[0].url, null);
});

test("no estimate when a confirmed call is coming, and none from nothing", () => {
  assert.equal(plan([call("2027-01-27")], ["2026-01-27"], "2027-01-10").upcoming.filter((u) => u.status === "estimated").length, 0);
  assert.deepEqual(plan([], [], "2026-12-28"), { upcoming: [], past: [] });
});

test("the annual meeting is estimated a year on, without reusing last year's meeting link", () => {
  const r = plan([meeting("2026-05-07")], [], "2026-12-28");
  const m = r.upcoming.find((u) => u.kind === "annual_meeting");
  assert.equal(m.date, "2027-05-06");
  assert.equal(m.url, null);
  assert.equal(r.past[0].kind, "annual_meeting");
  assert.equal(r.past[0].host, "virtualshareholdermeeting.com");
});

test("past calls: the last four, newest first, plus the last meeting", () => {
  const ev = ["2025-10-21", "2026-01-27", "2026-04-21", "2026-07-21", "2026-10-22"].map((d) => call(d)).concat([meeting("2026-05-07")]);
  const r = plan(ev, [], "2026-12-28");
  assert.deepEqual(r.past.map((p) => p.date), ["2026-10-22", "2026-07-21", "2026-05-07", "2026-04-21", "2026-01-27"]);
});

test("links from filings: https and a plain host only; sources only from sec.gov", () => {
  assert.deepEqual(safeLink("https://www.example.com/ir"), { url: "https://www.example.com/ir", host: "example.com", home: false });
  for (const bad of ["http://www.example.com/", "javascript:alert(1)", "https://user@example.com/", "https://example.com:8443/", "https://203.0.113.5/", "https://exa_mple.com/", null]) {
    assert.equal(safeLink(bad), null, String(bad));
  }
  const r = plan([call("2027-01-27", { url: "http://evil.example/x", source_url: "https://evil.example/fake" })], [], "2027-01-10");
  assert.equal(r.upcoming[0].url, null);
  assert.equal(r.upcoming[0].source_url, null);
});
