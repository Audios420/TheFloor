// Tests for lib/v2/chartCore.ts: which point a finger or the arrow keys land on, and the words in the chart readout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { alignIndex, candleReadout, changeSince, fmtPct, fmtValue, fmtVolume, fmtWhen, lineReadout, nearestIndex, pointFraction, seriesSig, stepIndex } from "../lib/v2/chartCore.ts";

test("nearest point: lines run edge to edge, candles sit in slots, and the edges clamp", () => {
  assert.equal(nearestIndex(0, 5), 0);
  assert.equal(nearestIndex(1, 5), 4);
  assert.equal(nearestIndex(0.5, 5), 2);
  assert.equal(nearestIndex(0.36, 5), 1);
  assert.equal(nearestIndex(0.39, 5), 2);
  assert.equal(nearestIndex(-0.3, 5), 0);
  assert.equal(nearestIndex(1.4, 5), 4);
  assert.equal(nearestIndex(Number.NaN, 5), 0);
  assert.equal(nearestIndex(0.5, 0), -1);
  // Candles: four slots of 25% each.
  assert.equal(nearestIndex(0.24, 4, true), 0);
  assert.equal(nearestIndex(0.26, 4, true), 1);
  assert.equal(nearestIndex(1, 4, true), 3);
  assert.equal(pointFraction(0, 4, true), 0.125);
  assert.equal(pointFraction(3, 4), 1);
  assert.equal(pointFraction(0, 1), 0.5);
});

test("a comparison series of another length lines up by position", () => {
  assert.equal(alignIndex(0, 10, 5), 0);
  assert.equal(alignIndex(9, 10, 5), 4);
  assert.equal(alignIndex(5, 11, 21), 10);
  assert.equal(alignIndex(3, 10, 10), 3);
  assert.equal(alignIndex(3, 10, 0), -1);
});

test("keys: arrows step, Shift and Page keys jump, Home and End go to the ends, up and down stay with the page", () => {
  assert.equal(stepIndex(-1, "ArrowLeft", 50), 49, "starts at the latest point");
  assert.equal(stepIndex(-1, "Home", 50), 0);
  assert.equal(stepIndex(10, "ArrowLeft", 50), 9);
  assert.equal(stepIndex(10, "ArrowRight", 50), 11);
  assert.equal(stepIndex(0, "ArrowLeft", 50), 0);
  assert.equal(stepIndex(49, "ArrowRight", 50), 49);
  assert.equal(stepIndex(10, "ArrowRight", 50, true), 15);
  assert.equal(stepIndex(10, "PageDown", 50), 5);
  assert.equal(stepIndex(10, "End", 50), 49);
  assert.equal(stepIndex(10, "ArrowUp", 50), null);
  assert.equal(stepIndex(10, "ArrowDown", 50), null);
  assert.equal(stepIndex(10, "a", 50), null);
  assert.equal(stepIndex(-1, "ArrowLeft", 0), null);
});

test("signature changes with the data, not with a new array of the same numbers", () => {
  assert.equal(seriesSig([1, 2, 3]), seriesSig([1, 2, 3].slice()));
  assert.notEqual(seriesSig([1, 2, 3]), seriesSig([1, 2, 4]));
  assert.notEqual(seriesSig([1, 2, 3]), seriesSig([1, 2, 3], "|x"));
  assert.notEqual(seriesSig([1, 5, 3]), seriesSig([1, 6, 3]));
});

test("numbers, percents, volume and dates", () => {
  assert.equal(fmtPct(4.24), "+4.2%");
  assert.equal(fmtPct(-1), "\u22121.0%");
  assert.equal(fmtPct(0.01), "0.0%");
  assert.equal(fmtPct(null), "–");
  assert.equal(fmtValue(1234.5, "usd"), "$1,234.50");
  assert.equal(fmtValue(0.1234, "usd"), "$0.1234");
  assert.equal(fmtValue(-3.456), "\u22123.46");
  assert.equal(fmtValue(2.5, "pct"), "+2.5%");
  assert.equal(fmtValue(Number.NaN), "–");
  assert.equal(fmtVolume(950), "950");
  assert.equal(fmtVolume(12_400), "12.4K");
  assert.equal(fmtVolume(3_000_000), "3M");
  assert.equal(fmtVolume(152_300_000), "152M");
  assert.equal(fmtVolume(null), "");
  assert.equal(changeSince(110, 100).toFixed(6), "10.000000");
  assert.equal(changeSince(5, 0), null);
  assert.equal(fmtWhen("2026-12-12"), "Dec 12, 2026");
  assert.equal(fmtWhen("2026-01-02", true), "Jan 2");
  // 15:35 UTC in December is 10:35 AM in New York.
  assert.equal(fmtWhen("2026-12-11T15:35:00.000Z"), "Dec 11, 10:35 AM ET");
  assert.equal(fmtWhen("Q3"), "Q3");
  assert.equal(fmtWhen(undefined), "");
});

test("line readout for prices: value, change since the first day, and the S&P 500 over the same days", () => {
  const a = [100, 104, 110];
  const b = [200, 201, 202];
  const r = lineReadout(a, b, 2, ["2026-11-02", "2026-11-03", "2026-11-04"], { unit: "usd", bName: "S&P 500" });
  assert.equal(r.when, "Nov 4, 2026");
  assert.equal(r.main, "$110.00");
  assert.deepEqual(r.rows, ["+10.0% since Nov 2", "S&P 500 +1.0%"]);
  assert.deepEqual(r.notes, []);
  assert.equal(r.speech, "Nov 4, 2026: $110.00, +10.0% since Nov 2, S&P 500 +1.0%");
  // The first point has no change to show.
  assert.deepEqual(lineReadout(a, b, 0, undefined, { unit: "usd", bName: "S&P 500" }).rows, ["S&P 500 0.0%"]);
});

test("line readout when values are already percent changes (member portfolio)", () => {
  const r = lineReadout([0, 3.2, -1.5], [0, 1, 2], 2, undefined, { unit: "pct", aName: "Portfolio", bName: "S&P 500" });
  assert.equal(r.when, "");
  assert.equal(r.main, "Portfolio \u22121.5%");
  assert.deepEqual(r.rows, ["S&P 500 +2.0%"]);
  assert.equal(r.speech, "Portfolio \u22121.5%, S&P 500 +2.0%");
});

test("line readout with no options still reads sensibly, and notes come from the dots", () => {
  const r = lineReadout([0, 3.2], [0, 1], 1, undefined, { notes: ["Traded Dec 3", "Disclosed Dec 20"] });
  assert.equal(r.main, "3.20");
  assert.deepEqual(r.rows, ["Dashed line 1.00"]);
  assert.deepEqual(r.notes, ["Traded Dec 3", "+1 more"]);
  assert.match(r.speech, /Traded Dec 3, Disclosed Dec 20$/);
  const f = lineReadout([10, 20], undefined, 1, undefined, { format: (v) => `${v} pts` });
  assert.equal(f.main, "20 pts");
  assert.deepEqual(f.rows, ["+100.0% from the start"]);
});

test("candle readout: close, open/high/low, volume; close-only days say so", () => {
  const r = candleReadout({ d: "2026-12-11", open: 120.5, high: 125, low: 119.25, close: 124.5, volume: 3_100_000 }, ["A. Member: buy $1K–$15K"]);
  assert.equal(r.when, "Dec 11, 2026");
  assert.equal(r.main, "$124.50");
  assert.deepEqual(r.rows, ["O 120.50  H 125.00  L 119.25", "Vol 3.1M"]);
  assert.deepEqual(r.notes, ["A. Member: buy $1K–$15K"]);
  assert.equal(r.speech, "Dec 11, 2026: open 120.50, high 125.00, low 119.25, close 124.50, volume 3.1M, A. Member: buy $1K–$15K");
  const c = candleReadout({ d: "2025-03-03", open: null, high: null, low: null, close: 40, volume: null });
  assert.deepEqual(c.rows, ["Close only"]);
  assert.equal(c.speech, "Mar 3, 2025: close 40.00");
});
