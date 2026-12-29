// Tests for lib/searchCore.ts: which members and stocks a search finds, and in what order.
import { test } from "node:test";
import assert from "node:assert/strict";
import { editDistance, feedMatch, normalize, rankMembers, rankStocks } from "../lib/searchCore.ts";

const M = [
  ["Nancy Pelosi", "Pelosi", 150], ["Scott Peters", "Peters", 400], ["Scott Franklin", "Franklin", 300], ["Rick Scott", "Scott", 40], ["Tim Scott", "Scott", 5],
  ["Ben Ray Luján", "Luján", 3], ["Mike Rogers", "Rogers", 20], ["Ro Khanna", "Khanna", 900], ["Debbie Wasserman Schultz", "Wasserman Schultz", 30],
  ["Dave McCormick", "McCormick", 60], ["Cathy McMorris Rodgers", "McMorris Rodgers", 10], ["Josh Gottheimer", "Gottheimer", 500],
].map(([full_name, last_name, trades], i) => ({ id: i + 1, full_name, last_name, trades }));
const S = [
  ["HIG", "The Hartford Insurance Group", 109], ["F", "Ford Motor Company", 2], ["AAPL", "Apple Inc.", 80], ["APP", "AppLovin Corporation", 12], ["GOOGL", "Alphabet Inc.", 70],
  ["META", "Meta Platforms, Inc.", 60], ["JPM", "JPMorgan Chase & Co.", 50], ["MS", "Morgan Stanley", 40], ["BRK.B", "Berkshire Hathaway Inc.", 30], ["T", "AT&T Inc.", 20],
  ["ORLY", "O'Reilly Automotive, Inc.", 9], ["KO", "The Coca-Cola Company", 25], ["MSFT", "Microsoft Corporation", 90], ["CAT", "Caterpillar Inc.", 15], ["DAVE", "Dave Inc.", 3],
].map(([ticker, name, trades]) => ({ ticker, name, trades }));
const names = (q) => rankMembers(q, M).map((h) => h.row.full_name);
const ticks = (q) => rankStocks(q, S).map((h) => h.row.ticker);
const feed = (q) => { const r = feedMatch(q, M, S); return { m: r.members.map((id) => M[id - 1].full_name), t: r.tickers, close: r.close }; };

test("a last name comes before the same first name, however many trades", () => {
  assert.deepEqual(names("scott"), ["Rick Scott", "Tim Scott", "Scott Peters", "Scott Franklin"]);
  assert.equal(names("ro")[0], "Ro Khanna");
  assert.equal(names("wasserman schultz")[0], "Debbie Wasserman Schultz");
});

test("titles, accents, order and commas don't matter", () => {
  for (const q of ["Pelosi, Nancy", "Rep. Pelosi", "nancy p", "PELOSI"]) assert.deepEqual(names(q), ["Nancy Pelosi"], q);
  assert.deepEqual(names("Sen Rick Scott"), ["Rick Scott"]);
  assert.deepEqual(names("lujan"), ["Ben Ray Luján"]);
  assert.equal(normalize("O’Reilly & Sons, J.P."), "oreilly sons jp");
});

test("a slip in spelling still finds the member, but only when nothing matches as typed", () => {
  const r = rankMembers("gotheimer", M);
  assert.deepEqual([r[0].row.full_name, r[0].level], ["Josh Gottheimer", "close"]);
  assert.deepEqual(names("pelsoi"), ["Nancy Pelosi"]);
  assert.deepEqual(names("zzqx"), []);
  assert.equal(editDistance("abcd", "abdc", 2), 1);
});

test("the company itself comes before names that only contain the letters", () => {
  assert.deepEqual(ticks("ford"), ["F", "HIG"]);
  assert.equal(ticks("f")[0], "F");
  assert.equal(ticks("app")[0], "APP");
  assert.equal(ticks("app")[1], "AAPL");
  assert.equal(ticks("soft")[0], "MSFT");
  assert.equal(ticks("hartford")[0], "HIG");
});

test("company names however they're written", () => {
  for (const [q, t] of [["jp morgan", "JPM"], ["brkb", "BRK.B"], ["BRK-B", "BRK.B"], ["at&t", "T"], ["oreilly", "ORLY"], ["o'reilly", "ORLY"], ["coca cola", "KO"], ["cocacola", "KO"], ["google", "GOOGL"], ["facebook", "META"], ["micorsoft", "MSFT"]])
    assert.equal(ticks(q)[0], t, q);
});

test("Trades: a ticker means that stock, not every name with the letter", () => {
  assert.deepEqual(feed("f"), { m: [], t: ["F"], close: [] });
  assert.deepEqual(feed("cat"), { m: [], t: ["CAT"], close: [] });
  assert.deepEqual(feed("dave"), { m: ["Dave McCormick"], t: ["DAVE"], close: [] });
});

test("Trades: ford leaves Hartford out, and a full name means that member", () => {
  assert.deepEqual(feed("ford").t, ["F"]);
  assert.deepEqual(feed("Rick Scott"), { m: ["Rick Scott"], t: [], close: [] });
  assert.deepEqual(feed("pelosy"), { m: ["Nancy Pelosi"], t: [], close: ["Nancy Pelosi"] });
  assert.deepEqual(feed("!!!"), { m: [], t: [], close: [] });
});
