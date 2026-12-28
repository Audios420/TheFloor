// Tests for lib/v2/pulseCore.ts (the pulse endpoint and the live bits of the v2 screens).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COUNT_CAP, countFrame, cursorOf, delayText, freshIds, moveOf, newTradesLabel, parseCursor, priceKind,
  priceRefreshMs, pulseDelay, stageLine, ttlCache,
} from "../lib/v2/pulseCore.ts";

test("cursors round-trip and reject junk", () => {
  assert.equal(cursorOf("2026-12-22", 3497), "2026-12-22.3497");
  assert.deepEqual(parseCursor("2026-12-22.3497"), { date: "2026-12-22", id: 3497 });
  for (const bad of [null, "", "3497", "2026-12-22", "2026-12-22.x", "2026-13-45.1", "'; drop table trades;--", "2026-12-22.1.2"]) {
    assert.equal(parseCursor(bad), null, String(bad));
  }
});

test("new-trades label", () => {
  assert.equal(newTradesLabel(1), "1 new trade");
  assert.equal(newTradesLabel(3), "3 new trades");
  assert.equal(newTradesLabel(COUNT_CAP), "999+ new trades");
});

test("stage line is plain and leaves out the extra detail", () => {
  assert.equal(stageLine("House filings · also reading Prices, Form 4"), "reading House filings");
  assert.equal(stageLine("Senate filings"), "reading Senate filings");
  assert.equal(stageLine("Returns and scores"), "working out returns and scores");
  assert.equal(stageLine("Paper trading splits and dividends"), "updating paper trading");
  assert.equal(stageLine("Starting"), "starting");
  assert.equal(stageLine(null), "working");
  assert.equal(stageLine("Something new"), "working");
});

test("pulse waits a minute, 10 s during a sync, and never while hidden", () => {
  assert.equal(pulseDelay(true, false), 60_000);
  assert.equal(pulseDelay(true, true), 10_000);
  assert.equal(pulseDelay(false, true), null);
  assert.equal(pulseDelay(false, false), null);
});

test("price refresh never beats the server's cache and stops when closed", () => {
  assert.equal(priceRefreshMs("closed"), null);
  assert.ok(priceRefreshMs("regular", "1D") >= 60_000);
  assert.ok(priceRefreshMs("pre", "1D") >= 5 * 60_000);
  assert.ok(priceRefreshMs("after", "1D") >= 5 * 60_000);
  assert.ok(priceRefreshMs("regular", "1W") >= 5 * 60_000);
});

test("ttl cache shares loads and expires", async () => {
  const c = ttlCache(15_000, 2);
  let n = 0;
  const load = () => Promise.resolve(++n);
  assert.equal(await c.get("a", 0, load), 1);
  assert.equal(await c.get("a", 14_999, load), 1);
  assert.equal(await c.get("a", 15_000, load), 2);
  // In-flight loads are shared.
  let calls = 0;
  const slow = () => { calls++; return new Promise((r) => setTimeout(() => r("x"), 5)); };
  await Promise.all([c.get("b", 0, slow), c.get("b", 1, slow), c.get("b", 2, slow)]);
  assert.equal(calls, 1);
  // Bounded size.
  await c.get("c", 0, load);
  assert.ok(c.size <= 2);
  // A failed load isn't kept.
  await assert.rejects(c.get("d", 0, () => Promise.reject(new Error("db down"))));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(await c.get("d", 1, () => Promise.resolve("ok")), "ok");
});

// December: New York is UTC-5.
const NOW = new Date("2026-12-16T19:42:00Z"); // Wed 2:42 PM ET, regular session

test("real time only for a real-time feed in the regular session with a recent trade", () => {
  const k = priceKind({ source: "alpaca_iex", delay_min: 0, session: "regular", as_of: "2026-12-16T19:40:00Z" }, NOW);
  assert.deepEqual(k, { label: "Real time", live: true, asOf: "2026-12-16T19:40:00.000Z" });
  // The newest candle's end can be ahead of now: never show a time later than now.
  assert.equal(priceKind({ source: "alpaca_iex", delay_min: 0, session: "regular", as_of: "2026-12-16T19:45:00Z" }, NOW).asOf, NOW.toISOString());
  // A real-time feed that hasn't traded for a while: still real-time data, but no live dot.
  assert.equal(priceKind({ source: "alpaca_iex", delay_min: 0, session: "regular", as_of: "2026-12-16T19:20:00Z" }, NOW).live, false);
});

test("delayed prices say how delayed, and never look live", () => {
  const sip = priceKind({ source: "alpaca_sip", delay_min: 15, session: "regular", as_of: "2026-12-16T19:25:00Z" }, NOW);
  assert.equal(sip.label, "15 min delayed");
  assert.equal(sip.live, false);
  const y = priceKind({ source: "yahoo", delay_min: 15, session: "regular", as_of: "2026-12-16T19:40:00Z" }, NOW);
  assert.equal(y.label, "Up to 15 min delayed");
  assert.equal(y.live, false);
  assert.equal(delayText("alpaca_sip", 20), "20 min delayed");
  assert.equal(delayText("alpaca_iex", 0), "Real time");
});

test("outside the regular session, or with yesterday's price, it's a closing price", () => {
  for (const session of ["pre", "after", "closed"]) {
    const k = priceKind({ source: "alpaca_iex", delay_min: 0, session, as_of: "2026-12-16T21:00:00Z" }, new Date("2026-12-16T22:00:00Z"));
    assert.equal(k.label, "At close", session);
    assert.equal(k.live, false, session);
  }
  // 9:35 AM with the 15-minute feed: the newest regular price is still yesterday's close.
  const early = priceKind({ source: "alpaca_sip", delay_min: 15, session: "regular", as_of: "2026-12-15T21:00:00Z" }, new Date("2026-12-16T14:35:00Z"));
  assert.equal(early.label, "At close");
});

test("fresh ids and moves", () => {
  assert.deepEqual(freshIds([1, 2, 3], [5, 4, 1, 2]), [5, 4]);
  assert.deepEqual(freshIds([], [1]), [1]);
  assert.equal(moveOf(10, 11), "up");
  assert.equal(moveOf(10, 9.5), "down");
  assert.equal(moveOf(10, 10), null);
  assert.equal(moveOf(undefined, 10), null);
});

test("count frames go from the current value to the new one", () => {
  assert.equal(countFrame(100, 120, 0), 100);
  assert.equal(countFrame(100, 120, 1), 120);
  const mid = countFrame(100, 120, 0.5);
  assert.ok(mid > 110 && mid < 120, String(mid)); // eased out: past halfway at half time
  assert.equal(countFrame(187.42, 187.9, 1, 2), 187.9);
  assert.equal(countFrame(187.42, 187.9, 0.3, 2), Math.round((187.42 + 0.48 * (1 - 0.7 ** 3)) * 100) / 100);
  assert.equal(countFrame(50, 40, 2), 40);
});
