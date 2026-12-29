// Tests for lib/format.ts: the shared percent and the mid-sentence label.
import { test } from "node:test";
import assert from "node:assert/strict";
import { midSentence, pct } from "../lib/format.ts";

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
