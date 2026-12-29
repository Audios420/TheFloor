// Tests for lib/format.ts: the shared percent and the mid-sentence label.
import { test } from "node:test";
import assert from "node:assert/strict";
import { midSentence, pct, shortMoney, shortRange } from "../lib/format.ts";

test("a percent that rounds to zero has no sign", () => {
  assert.equal(pct(-0.04), "0.0%");
  assert.equal(pct(-0), "0.0%");
  assert.equal(pct(0.04), "0.0%");
  assert.equal(pct(-0.06), "−0.1%");
  assert.equal(pct(4.25), "+4.3%");
  assert.equal(pct(-0.04, 2), "−0.04%");
  assert.equal(pct(null), "—");
});

test("an option label mid-sentence keeps the month's capital", () => {
  assert.equal(midSentence("Call option · $335 strike · expires Dec 18"), "call option · $335 strike · expires Dec 18");
  assert.equal(midSentence("Put option"), "put option");
  assert.equal(midSentence(""), "");
});

test("billions are written with B (same cases as worker/tests/test_alerts_more.py)", () => {
  const cases = [[13962607042, "$14B"], [6787481998, "$6.8B"], [1e9, "$1B"], [999.95e6, "$1B"], [999.5e6, "$1B"], [9.96e9, "$10B"],
    [999.4e6, "$999M"], [290197623, "$290M"], [5e6, "$5M"], [1.5e6, "$1.5M"], [15000, "$15K"]];
  for (const [n, want] of cases) assert.equal(shortMoney(n), want, String(n));
  assert.equal(shortRange(1000001, 5000000), "$1M–$5M");
  assert.equal(shortRange(50000001, null), ">$50M");
});
