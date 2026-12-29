// Tests for lib/v2/syncCore.ts: the You screen's lines on sync timings and background scans.
import { test } from "node:test";
import assert from "node:assert/strict";
import { outsideLine, scansLine, timingLine } from "../lib/v2/syncCore.ts";

test("the last sync's time and its longest steps", () => {
  const t = { members: 4, house: 120, prices: 240, "outside: lobbying": 540, "outside: insiders": 200, "waiting for outside data": 300,
    "outside data (all, side by side)": 560, alerts: 2 };
  assert.equal(timingLine(1080, t), "The last sync took 18 min. Longest: lobbying (alongside the rest) 9 min, prices 4 min, insiders (alongside the rest) 3 min.");
  assert.equal(timingLine(45, {}), "The last sync took 45 sec.");
  assert.equal(timingLine(null, t), null);
});

test("what the background scan reader is doing", () => {
  assert.equal(scansLine({ running: true, done: 3, total: 40, left: 150 }), "Reading scanned paper filings in the background: 3 of 40 this round, 150 left in all.");
  assert.match(scansLine({ running: false, left: 12 }), /^12 scanned paper filings wait to be read/);
  assert.equal(scansLine({ running: false, left: 0 }), "Every scanned paper filing has been read.");
  assert.equal(scansLine(null), null);
});

test("which outside sites still have a backlog", () => {
  const ok = { behind: [], left: 0 };
  assert.equal(outsideLine({ running: false, sites: { donors: { behind: ["donors"], left: 0 }, hearings: { behind: ["hearings"], left: 1234 }, contracts: ok } }),
    "Still catching up in the background: committee hearings (1,234 left) and company PAC gifts. Older trades get their flags as this fills in.");
  assert.match(outsideLine({ running: true, sites: { hearings: ok, "SEC filings": ok } }), /no backlog left/);
  assert.match(outsideLine({ running: true, sites: null }), /^Reading hearings/);
  assert.equal(outsideLine({ running: false, sites: null }), null);
  assert.equal(outsideLine(null), null);
});
