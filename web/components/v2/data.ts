"use client";
// Tiny fetch cache: a screen you go back to shows its last data at once, then refreshes in the background.
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { fromFailure, type ApiError } from "@/lib/errorsCore";
import { SITE_NAME } from "@/lib/site";
import { countFrame } from "@/lib/v2/pulseCore";

const cache = new Map<string, unknown>();

export function useData<T = any>(url: string | null) {
  const [data, setData] = useState<T | undefined>(() => (url ? (cache.get(url) as T | undefined) : undefined));
  const [error, setError] = useState<ApiError | null>(null);
  const current = useRef(url);
  current.current = url;
  /** Fetch again; resolves with the new data (or undefined on an error or when the address changed meanwhile). */
  const load = useCallback((): Promise<T | undefined> => {
    if (!url) return Promise.resolve(undefined);
    return api<T>(url)
      .then((d) => {
        cache.set(url, d);
        if (current.current !== url) return undefined;
        setData(d); setError(null);
        return d;
      })
      .catch((e: unknown) => { if (current.current === url) setError(fromFailure(e)); return undefined; });
  }, [url]);
  useEffect(() => {
    setData(url ? (cache.get(url) as T | undefined) : undefined);
    setError(null);
    load();
  }, [url, load]);
  // Back online after a failure: load again without being asked.
  const failed = !!error;
  useEffect(() => {
    if (!failed) return;
    window.addEventListener("online", load);
    return () => window.removeEventListener("online", load);
  }, [failed, load]);
  return { data, error, reload: load };
}

/**
 * Results for a search box, asked for a moment after typing stops. An answer to an older search never replaces a newer
 * one, and a failure is reported instead of looking like "nothing found". `found` is null while the box is empty.
 */
export function useSearch<T = any>(url: (q: string) => string, min = 1) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [tries, setTries] = useState(0);
  const build = useRef(url);
  build.current = url;
  const term = q.trim();
  const active = term.length >= min;
  useEffect(() => {
    setError(null);
    if (term.length < min) { setFound(null); setBusy(false); return; }
    let live = true;
    setBusy(true);
    const t = setTimeout(() => {
      api<T>(build.current(encodeURIComponent(term)))
        .then((d) => { if (live) setFound(d); })
        .catch((e: unknown) => { if (live) { setFound(null); setError(fromFailure(e)); } })
        .finally(() => { if (live) setBusy(false); });
    }, 200);
    return () => { live = false; clearTimeout(t); };
  }, [term, min, tries]);
  return { q, setQ, term, active, found, error, busy, reload: () => setTries((n) => n + 1) };
}

/** Runs a button's change: `busy` while it goes, and `error` (in plain words) if it fails, instead of failing silently. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(fromFailure(e)); } finally { setBusy(false); }
  }, []);
  return { busy, error, run };
}

/** The page's name in the browser tab and for screen readers, e.g. "Trades · ChamberAlpha". */
export function usePageTitle(title: string | null | undefined) {
  useEffect(() => {
    if (!title) return;
    const want = `${title} · ${SITE_NAME}`;
    const set = () => { if (document.title !== want) document.title = want; };
    set();
    // Next writes the site-wide title a moment after a page opens, so put this page's back when that happens.
    const mo = new MutationObserver(set);
    mo.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => mo.disconnect();
  }, [title]);
}

export function forget(prefix: string) {
  for (const k of cache.keys()) if (k.startsWith(prefix)) cache.delete(k);
}

const reduced = () => typeof window === "undefined" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A number that counts to `to`: from 0 the first time (or from the first value with fromZero false), then from
 * wherever it shows now to each new value. Reduce Motion jumps straight to the value.
 */
export function useCountUp(to: number | undefined, ms = 900, opts: { decimals?: number; fromZero?: boolean } = {}) {
  const { decimals = 0, fromZero = true } = opts;
  const [v, setV] = useState(() => (to !== undefined && !fromZero ? to : 0));
  const shown = useRef(v);
  shown.current = v;
  const seen = useRef(to !== undefined);
  useEffect(() => {
    if (to === undefined) return;
    const first = !seen.current;
    seen.current = true;
    const from = shown.current;
    if (from === to) return;
    if (reduced() || (first && !fromZero)) { setV(to); return; }
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / ms);
      setV(countFrame(from, to, p, decimals));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    // Cut off mid-count (a newer value): the next count starts from what was on screen.
    return () => cancelAnimationFrame(raf);
  }, [to, ms, decimals, fromZero]);
  return v;
}
