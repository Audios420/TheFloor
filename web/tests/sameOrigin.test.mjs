// Tests for lib/sameOrigin.ts, the consent form's origin check.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sameOriginPost } from "../lib/sameOrigin.ts";

const base = "https://chamberalpha.com";

test("the site's own origin passes and other sites don't", () => {
  assert.equal(sameOriginPost(base, "same-origin", base), true);
  assert.equal(sameOriginPost("https://evil.example", "cross-site", base), false);
  assert.equal(sameOriginPost("https://evil.example", "same-origin", base), false);
  assert.equal(sameOriginPost("http://chamberalpha.com", "same-site", base), false);
});

test("Origin: null passes only when the browser says the post came from the same origin", () => {
  assert.equal(sameOriginPost("null", "same-origin", base), true); // a no-referrer page posting to itself
  assert.equal(sameOriginPost("null", "cross-site", base), false);
  assert.equal(sameOriginPost("null", "same-site", base), false);
  assert.equal(sameOriginPost("null", "none", base), false);
  assert.equal(sameOriginPost("null", null, base), false); // a sandboxed frame or a client without Fetch Metadata
});

test("a post with no Origin header is allowed as before", () => {
  assert.equal(sameOriginPost(null, null, base), true);
});
