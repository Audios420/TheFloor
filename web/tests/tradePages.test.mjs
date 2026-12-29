// Tests for the ranking, trade-page and missing-data helpers: lib/v2/rankCore.ts, tradeCore.ts, gapsCore.ts,
// breakdown() in scoreCore.ts and the home-page check in callsPlan.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FOLD_AT, rankScored } from "../lib/v2/rankCore.ts";
import { closeOn, filingLink, moves, saleMove } from "../lib/v2/tradeCore.ts";
import { chamberNote, senateFileLine, sourceLines, stockGaps } from "../lib/v2/gapsCore.ts";
import { BASE, WEIGHT, breakdown } from "../lib/v2/scoreCore.ts";
import { safeLink } from "../lib/callsPlan.ts";

test("one giant filing becomes one card, and an older single buy still makes the top", () => {
  // A Dec 22 filing with 300 scored buys at 80 to 90, and Newhouse's NVDA buy (Dec 18) at 76.
  const big = Array.from({ length: 300 }, (_, i) => ({ id: 1000 + i, filing_id: 9, floor_score: 80 + (i % 11), disclosure_date: "2026-12-22" }));
  const nvda = { id: 55, filing_id: 4, floor_score: 76, disclosure_date: "2026-12-18" };
  const other = { id: 60, filing_id: 5, floor_score: 70, disclosure_date: "2026-12-20" };
  const out = rankScored([...big, nvda, other, { id: 61, filing_id: 6, floor_score: null }]);
  assert.equal(out.length, 3);
  assert.equal(out[0].floor_score, 90);
  assert.deepEqual(out[0].filing_group, { filing_id: 9, count: 300 });
  assert.deepEqual(out.slice(1).map((r) => r.id), [55, 60]);
  assert.equal(out[1].filing_group, undefined);
});

test("a small filing keeps each buy, and ties go to the newer disclosure", () => {
  const rows = Array.from({ length: FOLD_AT }, (_, i) => ({ id: i + 1, filing_id: 3, floor_score: 60, disclosure_date: `2026-12-0${i + 1}` }));
  assert.deepEqual(rankScored(rows).map((r) => r.id), [3, 2, 1]);
});

test("the score breakdown adds the base and each reason, and says why some trades have none", () => {
  const b = breakdown({ type: "buy", trade_date: "2026-12-01", disclosure_date: "2026-12-10" }, ["cluster", "size"], 76);
  assert.deepEqual(b.parts, [{ reason: "base", points: BASE }, { reason: "cluster", points: WEIGHT.cluster }, { reason: "size", points: WEIGHT.size }]);
  assert.equal(b.total, 76);
  assert.match(breakdown({ type: "sell" }, [], null).none, /Only buys/);
  assert.match(breakdown({ type: "buy", option_kind: "put" }, [], null).none, /put/);
  assert.match(breakdown({ type: "buy", trade_date: "2026-01-01", disclosure_date: "2026-12-01" }, [], null).none, /too old/);
});

test("moves before and after disclosure, against the S&P 500", () => {
  const stock = [{ d: "2026-12-01", close: 100 }, { d: "2026-12-10", close: 110 }, { d: "2026-12-26", close: 121 }];
  const spy = [{ d: "2026-12-01", close: 500 }, { d: "2026-12-10", close: 505 }, { d: "2026-12-26", close: 510 }];
  const m = moves(stock, spy, "2026-11-29", "2026-12-10");
  assert.deepEqual(m.before, { from: "2026-12-01", to: "2026-12-10", pct: 10, spy_pct: 1 });
  assert.equal(m.after.pct, 10);
  assert.equal(closeOn(stock, "2026-12-20"), stock[2]);
  assert.equal(closeOn(stock, "2026-12-27"), null);
  assert.equal(moves([], [], "2026-12-01", "2026-12-10").before, null);
});

test("a sale says how the stock moved after it, from the trade date first", () => {
  assert.deepEqual(saleMove(11, 4), { pct: 11, dir: "up", word: "Up 11.0%", label: "after they sold" });
  assert.deepEqual(saleMove(-4.21, null), { pct: -4.21, dir: "down", word: "Down 4.2%", label: "after they sold" });
  assert.deepEqual(saleMove(null, 7.3), { pct: 7.3, dir: "up", word: "Up 7.3%", label: "since the sale was disclosed" });
  assert.equal(saleMove(undefined, -3).word, "Down 3.0%");
});

test("a sale whose move rounds to zero says No change, and one with no price says nothing", () => {
  assert.equal(saleMove(0, 5).word, "No change");
  assert.equal(saleMove(0.04, null).word, "No change");
  assert.equal(saleMove(-0.04, null).dir, "flat");
  assert.equal(saleMove(-0.06, null).word, "Down 0.1%");
  assert.equal(saleMove(null, null), null);
  assert.equal(saleMove(undefined, undefined), null);
  assert.equal(saleMove(NaN, null), null);
});

test("filing links only go to the House Clerk's or the Senate's site over https", () => {
  assert.equal(filingLink("https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20033.pdf").host, "disclosures-clerk.house.gov");
  assert.ok(filingLink("https://efdsearch.senate.gov/search/view/ptr/abc/"));
  assert.equal(filingLink("http://disclosures-clerk.house.gov/x.pdf"), null);
  assert.equal(filingLink("https://disclosures-clerk.house.gov.evil.example/x.pdf"), null);
  assert.equal(filingLink("javascript:alert(1)"), null);
});

test("a bare home page is marked, so it isn't offered as Listen", () => {
  assert.equal(safeLink("https://www.jpmorganchase.com").home, true);
  assert.equal(safeLink("https://www.jpmorganchase.com/").home, true);
  assert.equal(safeLink("https://www.jpmorganchase.com/ir").home, false);
});

test("empty panels say whether data is still loading or the company has none", () => {
  const none = { financials: 0, calls: 0, earnings: 0 };
  const loading = stockGaps({ secLoaded: false, hasCik: false, finStatus: null, eventFilings: 0, eventFilingsRead: 0 }, none);
  assert.match(loading.financials, /Not loaded yet/);
  assert.match(loading.calls, /Not loaded yet/);
  const etf = stockGaps({ secLoaded: true, hasCik: false, finStatus: null, eventFilings: 0, eventFilingsRead: 0 }, none);
  assert.match(etf.financials, /doesn't file with the SEC/);
  const read = stockGaps({ secLoaded: true, hasCik: true, finStatus: "none", eventFilings: 4, eventFilingsRead: 4 }, none);
  assert.match(read.financials, /no quarterly figures/);
  assert.match(read.calls, /None of this company's recent SEC filings/);
  assert.match(stockGaps({ secLoaded: true, hasCik: true, finStatus: "ok", eventFilings: 4, eventFilingsRead: 1 }, none).calls, /Still reading/);
  assert.deepEqual(stockGaps({ secLoaded: true, hasCik: true, finStatus: "ok", eventFilings: 4, eventFilingsRead: 4 }, { financials: 8, calls: 2, earnings: 4 }), {});
});

test("a chamber whose site refuses the server says so plainly", () => {
  const refused = { ok: false, at: "2026-12-28T13:00:00Z", since: "2026-12-27T20:00:00Z", refused: true, error: "403" };
  assert.equal(chamberNote("Senate", 0, refused),
    "Senate trades aren't available right now. The Senate's disclosure site is refusing this server, so none have loaded.");
  assert.match(chamberNote("Senate", 0, { ...refused, refused: false }), /last try .* failed/);
  assert.match(chamberNote("Senate", 0, null), /haven't loaded yet|No Senate trades have loaded yet/);
  assert.equal(chamberNote("House", 1200, { ok: true, at: "x" }), null);
});

test("with a Senate trades file loaded, the Senate line says the trades come from it", () => {
  const refused = { ok: false, at: "2026-12-28T13:00:00Z", since: "2026-12-27T20:00:00Z", refused: true, error: "403" };
  const file = { loaded_at: "2026-12-28T18:05:00Z", filename: "senate_trades.csv", reports: 277, trades: 2412, newest_filing: "2026-12-22", upload_id: 3 };
  const line = "Senate trades come from the file uploaded on Dec 28, 2026, newest filing Dec 22, 2026. New ones arrive when a newer file is uploaded, because the Senate's disclosure site refuses this server.";
  assert.equal(chamberNote("Senate", 2412, refused, file), line);
  assert.equal(chamberNote("Senate", 0, refused, file), line);
  assert.deepEqual(sourceLines({ Senate: refused }, file), [line]);
  // Without a file, today's wording stays; the House line ignores the file.
  assert.match(sourceLines({ Senate: refused })[0], /^Senate trades aren't loading: the Senate's disclosure site is refusing this server since 2026-12-27/);
  assert.match(chamberNote("House", 0, refused, file), /^House trades aren't available right now/);
  // If the Senate's site works again, there's nothing to explain.
  assert.equal(chamberNote("Senate", 2412, { ok: true, at: "x" }, file), null);
  assert.deepEqual(sourceLines({ Senate: { ok: true, at: "x" } }, file), []);
  // Late evening in Phoenix is still that day there.
  assert.match(chamberNote("Senate", 1, refused, { ...file, loaded_at: "2026-12-29T05:30:00Z" }), /uploaded on Dec 28, 2026/);
  assert.equal(senateFileLine(file), "Senate trades last loaded from a file on Dec 28, 2026: 2,412 trades added, newest filing Dec 22, 2026.");
  assert.equal(senateFileLine(null), "No Senate trades file loaded yet.");
});
