// Tests for lib/paperCore.ts: when a paper order fills, at what price, and input checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyShares, decideFill, parseCash, parseId, parseName, partShares, parseShares, roundPrice } from "../lib/paperCore.ts";

const now = new Date("2026-12-28T17:00:00Z"); // a Monday, 12:00 in New York
const ago = (min) => new Date(now.getTime() - min * 60e3).toISOString();

test("market open: fills at the latest price when it's recent", () => {
  const f = decideFill({ price: 101.25, as_of: ago(16), session: "regular", source: "alpaca-sip" }, now);
  assert.equal(f.ok, true);
  assert.equal(f.price, 101.25);
});

test("market open: refuses a price over 30 minutes old", () => {
  const f = decideFill({ price: 101.25, as_of: ago(31), session: "regular", source: "yahoo" }, now);
  assert.equal(f.ok, false);
  assert.match(f.error, /30 minutes old/);
});

test("market closed: fills at the last close, even from the day before", () => {
  const f = decideFill({ price: 99, as_of: ago(60 * 20), session: "closed", source: "yahoo" }, now);
  assert.equal(f.ok, true);
  assert.match(f.note, /last close/);
});

test("market closed: refuses a close more than five days old", () => {
  assert.equal(decideFill({ price: 99, as_of: ago(60 * 24 * 6), session: "after", source: "yahoo" }, now).ok, false);
});

test("no price or a zero price never fills", () => {
  assert.equal(decideFill(null, now).ok, false);
  assert.equal(decideFill({ price: null, as_of: null, session: "regular", source: "yahoo" }, now).ok, false);
  assert.equal(decideFill({ price: 0, as_of: ago(1), session: "regular", source: "yahoo" }, now).ok, false);
});

test("shares are whole numbers from 1 to a million", () => {
  assert.equal(parseShares("10"), 10);
  for (const bad of ["1.5", "0", "-3", "abc", 2e6, null]) assert.equal(parseShares(bad), null);
});

test("starting cash and names", () => {
  assert.equal(parseCash("$25,000"), "25000.00");
  assert.equal(parseCash("500"), null);
  assert.equal(parseName("  My   test  ", "x"), "My test");
  assert.equal(parseName("", "Paper account"), "Paper account");
});

test("copying a trade suggests the middle of its range at today's price, within cash", () => {
  assert.equal(copyShares(1001, 15000, 100, 100000), 80);
  assert.equal(copyShares(1001, 15000, 100, 2500), 25);
  assert.equal(copyShares(null, null, 100, 2500), 1);
});

test("prices are rounded to the cent, or a hundredth of a cent under $1", () => {
  assert.equal(roundPrice(483.1744527), 483.17);
  assert.equal(roundPrice(0.123456), 0.1235);
  assert.equal(decideFill({ price: 101.256, as_of: ago(1), session: "regular", source: "yahoo" }, now).price, 101.26);
});

test("just after the open, with only yesterday's price, it says so instead of filling", () => {
  const f = decideFill({ price: 99, as_of: ago(60 * 20), session: "regular", source: "yahoo", open_min: 5 }, now);
  assert.equal(f.ok, false);
  assert.match(f.error, /just opened/);
});

test("after hours, a price from before the closing minutes isn't called the close", () => {
  const q = { price: 99, as_of: ago(20), session: "after", source: "yahoo" };
  assert.match(decideFill({ ...q, at_close: false }, now).note, /last price before the close/);
  assert.match(decideFill({ ...q, at_close: true }, now).note, /at the last close/);
});

test("account ids: only what the database can hold", () => {
  assert.equal(parseId("12"), 12);
  for (const bad of ["99999999999", "abc", "-1", "1.5", undefined]) assert.equal(parseId(bad), 0);
});

test("quick sizes never cost more than the cash or sell more than is held", () => {
  assert.equal(partShares("buy", 1, 33.33, 100, 0), 3);
  assert.equal(partShares("buy", 1, 33.34, 100, 0), 2);
  assert.equal(partShares("buy", 0.25, 100, 1000, 0), 2);
  assert.equal(partShares("buy", 1, null, 1000, 0), 0);
  assert.equal(partShares("buy", 1, 0.1, 0.3, 0), 3);
  assert.equal(partShares("sell", 0.25, 10, 0, 3), 1);
  assert.equal(partShares("sell", 1, null, 0, 7), 7);
  assert.equal(partShares("sell", 1, 10, 0, 0), 0);
});
