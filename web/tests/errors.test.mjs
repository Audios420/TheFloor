// Tests for lib/errorsCore.ts: the words shown when a page or a button fails.
import { test } from "node:test";
import assert from "node:assert/strict";
import { crashHelp, fromFailure, fromStatus, helpFor } from "../lib/errorsCore.ts";

test("the server's own sentence shows for a mistake, never for a crash", () => {
  assert.equal(fromStatus(400, "Pick a member").message, "Pick a member");
  assert.equal(fromStatus(404, "Member not found").message, "Member not found");
  assert.equal(fromStatus(500, 'relation "trades" does not exist').message, "Something went wrong on the site.");
  assert.equal(fromStatus(502).kind, "busy");
});

test("no answer is a connection problem or a slow site", () => {
  assert.equal(fromFailure(new TypeError("Failed to fetch")).kind, "offline");
  assert.equal(fromFailure(Object.assign(new Error("x"), { name: "AbortError" })).kind, "timeout");
  const e = fromStatus(404);
  assert.equal(fromFailure(e), e);
});

test("trying again is offered only when it can help", () => {
  assert.equal(helpFor(fromStatus(404)).retry, false);
  assert.equal(helpFor(fromStatus(403)).retry, false);
  assert.equal(helpFor(fromStatus(503)).retry, true);
});

test("a page left open through an update says to reload", () => {
  assert.equal(crashHelp({ name: "ChunkLoadError", message: "Loading chunk 12 failed." }).reload, true);
  assert.equal(crashHelp(new Error("x is undefined")).reload, false);
});
