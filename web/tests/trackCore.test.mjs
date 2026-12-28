// Tests for why a member's result is empty and when the first one is due (lib/v2/trackCore.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { accountGap, boxDue, dueDay, gradeGap, leftOut, neverReason, portfolioGap, waitingNote } from "../lib/v2/trackCore.ts";

const TODAY = "2026-12-28";
const counts = (o = {}) => ({ trades: 20, buys: 12, stock_buys: 12, option_buys: 0, other_buys: 0, ...o });
const row = (o = {}) => ({ horizon: 90, n: 0, hits: 0, mean_excess: null, waiting: 0, next_due: null, grade_due: null, unpriced: 0, too_old: 0, ...o });
// McBath: everything became public on December 22.
const late = [[30, "2027-01-21"], [90, "2027-03-22"], [180, "2027-06-20"]].map(([horizon, d]) => row({ horizon, waiting: 1500, next_due: d, grade_due: d }));

test("everything disclosed last week: each box has its date and the grade comes with the 90 day one", () => {
  assert.deepEqual(late.map((r) => boxDue(r, TODAY).big), ["Jan 21", "Mar 22", "Jun 20"]);
  const g = gradeGap(counts({ stock_buys: 1500, buys: 1500, trades: 3013 }), late[1], TODAY);
  assert.equal(g.title, "First result from Mar 22");
  assert.match(g.text, /1,500 stock buys are still waiting\. The grade comes with it\./);
  assert.match(waitingNote(late), /1,500 stock buys became public too recently/);
});

test("a due date that has come says soon, not a date in the past", () => {
  const r = row({ waiting: 1, next_due: "2026-12-27", grade_due: null });
  assert.deepEqual(boxDue(r, TODAY), { big: "Soon", small: "due any day" });
  const g = gradeGap(counts({ stock_buys: 1 }), r, TODAY);
  assert.equal(g.title, "First result any day now");
  assert.match(g.text, /1 stock buy is still waiting/);
  assert.match(g.text, /haven't bought enough/);
});

test("some measured: the count so far and the date of the tenth", () => {
  const g = gradeGap(counts(), row({ n: 4, hits: 2, mean_excess: 1, waiting: 6, next_due: "2027-01-04", grade_due: "2027-02-10" }), TODAY);
  assert.equal(g.measured, 4);
  assert.match(g.text, /they have 4\. It is due from Feb 10\./);
  assert.equal(gradeGap(counts(), row({ n: 10, hits: 5, mean_excess: 1 }), TODAY), null);
});

test("each reason that waiting won't fix is its own sentence, with no date", () => {
  const why = (c, r = undefined) => { const g = gradeGap(counts(c), r, TODAY); assert.equal(g.due, null); assert.equal(g.title, "Nothing to grade"); return g.text; };
  const none = { buys: 0, stock_buys: 0 };
  assert.match(why({ trades: 0, ...none }), /No trades are on file/);
  assert.match(why(none), /None of their 20 reported trades is a buy/);
  assert.match(why({ trades: 1, ...none }), /one trade they reported isn't a buy/);
  assert.match(why({ stock_buys: 0, option_buys: 12 }), /Every buy they reported is an option/);
  assert.match(why({ stock_buys: 0, other_buys: 12 }), /bonds, funds/);
  assert.match(why({ stock_buys: 0, other_buys: 5, option_buys: 7 }), /options, or holdings/);
  assert.match(why({}, row({ unpriced: 12 })), /no prices for the stocks/);
  assert.match(why({}, row({ too_old: 12 })), /became public before January 2024/);
  assert.match(why({}), /next sync/);
});

test("the member's own results say what they leave out, and use the day of the buy", () => {
  assert.equal(neverReason(counts(), row({ n: 3 }), "bought"), null);
  assert.match(neverReason(counts(), row({ too_old: 12 }), "bought"), /were made before January 2024/);
  assert.equal(leftOut(row({ too_old: 1200, unpriced: 3 })), "Left out: 1,200 from before January 2024, where the price history starts, and 3 with no prices.");
  assert.equal(leftOut(row()), null);
});

test("only the waiting boxes are explained when others have a figure", () => {
  assert.match(waitingNote([row({ horizon: 30, n: 5 }), late[1], late[2]]), /Where a box shows a date/);
  assert.equal(waitingNote([row({ n: 5 })]), null);
});

test("the portfolio and account lines", () => {
  assert.match(portfolioGap(counts(), row({ n: 3 }), "1Y", true), /held none of the stocks/);
  assert.match(portfolioGap(counts({ stock_buys: 0, other_buys: 12 }), undefined, "1Y", false), /bonds, funds/);
  assert.equal(accountGap({ buys: 0, stock_buys: 0 }), "no buys");
  assert.match(accountGap({ buys: 2, stock_buys: 0 }), /no stock buys/);
  assert.equal(dueDay("2027-06-20"), "Jun 20");
});
