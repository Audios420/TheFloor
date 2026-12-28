// Tests for lib/v2/scoreCore.ts: late filings get no Floor Score, and "cluster" needs the trade inside the cluster's dates.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_LAG_DAYS, filingLag, scoreOne } from "../lib/v2/scoreCore.ts";

const ctx = { clusters: new Map([["MSFT", { first: "2026-11-04", last: "2026-11-20" }]]), topTraders: new Set([7]) };
const buy = (extra) => ({ member_id: 1, ticker: "MSFT", type: "buy", option_kind: null, unusual: null, committee_hit: false, chg_disc: 2, ...extra });

test("a buy inside the current cluster's dates gets the cluster reason", () => {
  const r = scoreOne(buy({ trade_date: "2026-11-10", disclosure_date: "2026-12-01" }), ctx);
  assert.deepEqual(r.reasons, ["cluster"]);
  assert.equal(r.floor_score, 50);
});

test("an old buy in the same ticker doesn't, even when it's disclosed now", () => {
  const r = scoreOne(buy({ trade_date: "2026-06-01", disclosure_date: "2026-07-10" }), ctx);
  assert.deepEqual(r.reasons, []);
  assert.equal(r.floor_score, 28);
});

test("a buy filed more than 90 days after the trade gets no score at all", () => {
  // Like the 2019 and 2023 trades disclosed on 2026-12-22.
  assert.deepEqual(scoreOne(buy({ member_id: 7, trade_date: "2019-08-01", disclosure_date: "2026-12-22" }), ctx), { floor_score: null, reasons: [] });
  assert.equal(scoreOne(buy({ trade_date: "2026-08-01", disclosure_date: "2026-11-15" }), ctx).floor_score, null); // 106 days
  assert.notEqual(scoreOne(buy({ trade_date: "2026-09-01", disclosure_date: "2026-11-30" }), ctx).floor_score, null); // 90 days: still scored
  assert.equal(MAX_LAG_DAYS, 90);
});

test("filing lag counts calendar days and copes with Date objects and missing dates", () => {
  assert.equal(filingLag({ trade_date: "2026-11-01", disclosure_date: "2026-12-01" }), 30);
  assert.equal(filingLag({ trade_date: new Date("2026-11-01T00:00:00Z"), disclosure_date: "2026-11-11" }), 10);
  assert.equal(filingLag({ trade_date: null, disclosure_date: "2026-11-11" }), null);
  // Without dates the old behavior holds: scored, and cluster by ticker.
  assert.deepEqual(scoreOne(buy({}), ctx).reasons, ["cluster"]);
});
