// Tests for lib/v2/versionCore.ts: the site's version against GitHub, and Update now's progress in plain words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { compare, outdated, requestLine, versionLine } from "../lib/v2/versionCore.ts";

const latest = { sha: "ecec9c1d2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c", message: "Merge pull request #35", date: "2026-12-28T16:12:00Z" };

test("current only when the running version is the newest on main", () => {
  assert.equal(compare("ecec9c1", latest), "current");
  assert.equal(compare("7c5dbfb", latest), "behind");
});

test("never up to date when GitHub can't be reached or the version is unknown", () => {
  assert.equal(compare("ecec9c1", null), "unknown");
  assert.equal(compare(null, latest), "unknown");
  assert.equal(compare("ec", latest), "unknown");
  assert.match(versionLine("unknown", "ecec9c1", null, true), /Couldn't reach GitHub/);
  assert.match(versionLine("unknown", null, latest, false), /isn't known yet/);
});

test("progress lines, and a restart reads as expected", () => {
  const r = (status, note = null) => ({ id: 1, status, note, force: false, requested_at: "", finished_at: null, sha: null });
  assert.match(requestLine(r("pending"), false), /within a minute/);
  assert.equal(requestLine(r("waiting_sync", "Waiting for the data sync to finish (12 minutes so far). The update starts right after."), false),
    "Waiting for the data sync to finish (12 minutes so far). The update starts right after.");
  assert.match(requestLine(r("failed"), false), /previous version keeps running/);
  assert.match(requestLine(r("building"), true), /restarting/);
  assert.equal(requestLine(null, false), null);
});

test("a finished update isn't news once the site runs another version", () => {
  const r = (status, sha) => ({ id: 1, status, note: `Updated to version ${sha}.`, force: false, requested_at: "", finished_at: "", sha });
  assert.equal(requestLine(r("done", "85c0966"), false, "ebaf53e"), null);
  assert.equal(requestLine(r("up_to_date", "85c0966"), false, "ebaf53e"), null);
  assert.equal(requestLine(r("done", "ebaf53e"), false, "ebaf53e"), "Updated to version ebaf53e.");
  // A short and a full version of the same commit are the same.
  assert.equal(outdated(r("done", "ecec9c1"), latest.sha), false);
  // Unknown versions and unfinished or failed requests keep their line.
  assert.equal(outdated(r("done", null), "ebaf53e"), false);
  assert.equal(outdated(r("done", "85c0966"), null), false);
  assert.equal(outdated(r("building", "85c0966"), "ebaf53e"), false);
  assert.equal(outdated(r("failed", "85c0966"), "ebaf53e"), false);
});
