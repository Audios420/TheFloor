// Same-site check for form posts. No "@/" imports here, so web/tests can load this file directly with Node.
//
// A browser sends "Origin: null" on a form post from a page whose referrer policy is no-referrer, even to the same
// site, and the standalone Caddy proxy sets that policy on every page. Sec-Fetch-Site is set by the browser itself and
// can't be written by a page, so "null" counts only together with Sec-Fetch-Site: same-origin. No Origin at all is
// allowed, as before (older clients; SameSite=Lax already keeps the session cookie off cross-site posts).

export function sameOriginPost(origin: string | null, secFetchSite: string | null, base: string): boolean {
  if (origin === null) return true;
  if (origin === "null") return secFetchSite === "same-origin";
  return origin === base;
}
