// Tests for components/v2/tabsCore.ts: which bottom tab (and so where the sliding gold mark sits) each page belongs to.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TAB_HREFS, activeTab } from "../components/v2/tabsCore.ts";

test("each tab's own page lights that tab", () => {
  TAB_HREFS.forEach((href, i) => assert.equal(activeTab(href), i));
  assert.equal(activeTab(null), 0);
});

test("detail pages light the tab they belong to", () => {
  assert.equal(activeTab("/trades?party=D"), 1);
  assert.equal(activeTab("/m/nancy-pelosi"), 2);
  assert.equal(activeTab("/s/NVDA"), 3);
  assert.equal(activeTab("/settings"), 4);
});

test("pages under no tab hide the mark", () => {
  assert.equal(activeTab("/t/123"), -1);
  assert.equal(activeTab("/f/9"), -1);
  assert.equal(activeTab("/paper"), -1);
  assert.equal(activeTab("/m"), -1);
});
