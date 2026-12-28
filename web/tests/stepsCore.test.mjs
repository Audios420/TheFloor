// Tests for lib/v2/stepsCore.ts: what Settings says about outside data steps that failed or were skipped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isFailedLine, stepLines } from "../lib/v2/stepsCore.ts";

const at = "2026-12-28T17:20:00Z";
const skipped = (why) => ({ state: "skipped", at, why });

test("steps that share a missing setting share one line", () => {
  assert.deepEqual(stepLines({ donors: skipped("data_key"), hearings: skipped("data_key"), lobbying: { state: "ok", at } }),
    ["Committee hearings and company PAC gifts are skipped: the free api.data.gov key (DATA_GOV_API_KEY) isn't set on the server."]);
  assert.deepEqual(stepLines({ insiders: skipped("sec_contact"), calls: skipped("sec_contact"), financials: skipped("sec_contact") }),
    ["Insider purchases and earnings dates, shareholder calls and company finances are skipped: the contact name and email the SEC asks for (SEC_USER_AGENT) aren't set on the server."]);
});

test("a failed step says since when in Phoenix, and never the raw error", () => {
  // 05:30 UTC on Dec 29 is still Dec 28 in Phoenix.
  const lines = stepLines({ contracts: { state: "error", at, since: "2026-12-29T05:30:00Z", error: "403 for https://api.example.gov/?api_key=SECRET" } });
  assert.deepEqual(lines, ["Government contracts didn't load on the last sync, failing since Dec 28. The next sync tries again."]);
  assert.deepEqual(stepLines({ lobbying: { state: "error", at, error: "SECRET" } }), ["Lobbying reports didn't load on the last sync. The next sync tries again."]);
  assert.deepEqual(stepLines({ lobbying: { state: "error", since: "SECRET" } }), ["Lobbying reports didn't load on the last sync. The next sync tries again."]);
});

test("ok and off say nothing; a skip without a known reason is still said, without repeating the reason", () => {
  assert.deepEqual(stepLines({ insiders: { state: "ok", at }, donors: skipped("off") }), []);
  assert.deepEqual(stepLines({ donors: skipped("SECRET"), lobbying: { state: "skipped", at } }), ["Company PAC gifts and lobbying reports were skipped on the last sync."]);
});

test("a missing or odd value gives no lines", () => {
  for (const v of [null, undefined, "x", 3, [], [{ state: "error" }], {}, { hearings: null, donors: "error", calls: 1, unknown: { state: "error" } }]) assert.deepEqual(stepLines(v), []);
});

test("only failures are marked as failures", () => {
  const lines = stepLines({ hearings: skipped("data_key"), donors: skipped("x"), contracts: { state: "error", at } });
  assert.deepEqual(lines.map(isFailedLine), [false, false, true]);
});
