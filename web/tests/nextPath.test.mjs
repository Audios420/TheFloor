// Tests for lib/nextPath.ts (where sign-in leads) and lib/v2/copyCore.ts (which trades offer Copy trade).
import { test } from "node:test";
import assert from "node:assert/strict";
import { loginPath, safeNext } from "../lib/nextPath.ts";
import { COPY_DAYS, canCopy } from "../lib/v2/copyCore.ts";

test("sign-in returns to the page someone opened, with its filters", () => {
  assert.equal(loginPath("/s/NVDA"), "/login?next=%2Fs%2FNVDA");
  assert.equal(loginPath("/trades", "?sort=score&q=a%26b"), "/login?next=" + encodeURIComponent("/trades?sort=score&q=a%26b"));
  assert.equal(safeNext("/trades?sort=score&q=a%26b"), "/trades?sort=score&q=a%26b");
  assert.equal(safeNext("/settings#alerts"), "/settings#alerts");
  assert.equal(loginPath("/m/tessa", "?_rsc=1abc"), "/login?next=%2Fm%2Ftessa");
  assert.equal(loginPath("/"), "/login");
  assert.equal(loginPath("/", "?_rsc=1abc"), "/login");
});

test("the connector consent screen keeps its whole request", () => {
  const search = "?client_id=x&redirect_uri=https%3A%2F%2Fclaude.ai%2Fapi%2Fcb&state=a%2Bb&code_challenge=c";
  const next = new URL("https://x.example" + loginPath("/oauth/authorize", search)).searchParams.get("next");
  assert.equal(new URL("https://x.example" + safeNext(next)).searchParams.get("redirect_uri"), "https://claude.ai/api/cb");
  assert.equal(new URL("https://x.example" + safeNext(next)).searchParams.get("state"), "a+b");
});

test("a next address can't lead to another site, back to sign-in or to an API", () => {
  for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "/\t/evil.example", "/\n/evil.example", "/.//evil.example",
    "/x/..//evil.example", "\\\\evil.example", "javascript:alert(1)", "/login", "/login?next=/x", "/api/logout", "", null, undefined]) {
    assert.equal(safeNext(bad), "/", JSON.stringify(bad));
  }
});

test("Copy trade shows on recent stock buys only", () => {
  const now = new Date(2026, 11, 29, 20, 0);
  const t = { type: "buy", ticker: "NVDA", option_kind: null, trade_date: "2026-12-11" };
  const ago = (n) => new Date(Date.UTC(2026, 11, 29) - n * 864e5).toISOString().slice(0, 10);
  assert.equal(canCopy(t, now), true);
  assert.equal(canCopy({ ...t, trade_date: ago(COPY_DAYS) }, now), true);
  assert.equal(canCopy({ ...t, trade_date: ago(COPY_DAYS + 1) }, now), false);
  assert.equal(canCopy({ ...t, trade_date: "2022-06-01" }, now), false); // filed years late
  assert.equal(canCopy({ ...t, trade_date: null }, now), false);
  assert.equal(canCopy({ ...t, type: "sell" }, now), false);
  assert.equal(canCopy({ ...t, type: "exchange" }, now), false);
  assert.equal(canCopy({ ...t, option_kind: "call" }, now), false);
  assert.equal(canCopy({ ...t, ticker: null }, now), false);
});
