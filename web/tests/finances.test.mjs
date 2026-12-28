// Tests for the company finances lines in lib/v2/gapsCore.ts: the bank note and the off-calendar quarter end.
import { test } from "node:test";
import assert from "node:assert/strict";
import { bankFinanceNote, offCalendarEnd } from "../lib/v2/gapsCore.ts";

test("a bank's missing cash or debt is explained, not dashed", () => {
  assert.equal(bankFinanceNote(true, true, false), "Banks report debt differently, so it isn't shown.");
  assert.equal(bankFinanceNote(true, false, false), "Banks report cash and debt differently, so these aren't shown.");
  assert.equal(bankFinanceNote(true, false, true), "Banks report cash differently, so it isn't shown.");
  assert.equal(bankFinanceNote(true, true, true), null);
  assert.equal(bankFinanceNote(false, false, false), null);   // not a bank: nothing to explain
});

test("a quarter that doesn't end with the calendar's shows its own end", () => {
  assert.equal(offCalendarEnd("CY2025Q3", "2025-08-31"), "Aug 31");     // FedEx
  assert.equal(offCalendarEnd("CY2026Q2", "2026-05-31"), "May 31");
  assert.equal(offCalendarEnd("CY2026Q3", "2026-09-30"), null);         // a calendar quarter
  assert.equal(offCalendarEnd("CY2025Q4", "2025-12-27"), null);         // Apple's 52-week quarter, within a week
  assert.equal(offCalendarEnd("CY2025Q1", "2025-02-28"), "Feb 28");
  assert.equal(offCalendarEnd("CY2025Q1", "nonsense"), null);
});
