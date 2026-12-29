// Where to go after signing in. The middleware puts the page a signed-out visitor opened in /login?next=…, and the
// sign-in page checks it again before using it, because anyone can write that address. No imports, so web/tests can load it.

/** A stand-in origin to resolve a path against, so an address that leads to another site is seen as one. */
const HERE = "https://site.invalid";

/**
 * A page on this site as a path ("/s/NVDA?paper=buy"), or "/" for anything else: another site, the sign-in page itself,
 * an API address. The browser's own URL parser decides, so tricks like "/\\evil.com" or a tab after the slash fail too.
 */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith("/")) return "/";
  let u: URL;
  try {
    u = new URL(next, HERE);
  } catch {
    return "/";
  }
  // "/.//evil.com" resolves to this site with the path "//evil.com", which would lead away when used on its own.
  if (u.origin !== HERE || u.pathname.startsWith("//")) return "/";
  if (u.pathname === "/login" || u.pathname === "/api" || u.pathname.startsWith("/api/")) return "/";
  return u.pathname + u.search + u.hash;
}

/** The sign-in address for a page someone opened signed out. Today needs no note: it's where sign-in leads anyway. */
export function loginPath(pathname: string, search = ""): string {
  const q = new URLSearchParams(search);
  q.delete("_rsc"); // Next adds this to its own background requests; it isn't part of the page's address.
  const next = safeNext(pathname + (q.size ? "?" + q.toString() : ""));
  return next === "/" ? "/login" : "/login?next=" + encodeURIComponent(next);
}
