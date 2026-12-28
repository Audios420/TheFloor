"use client";
// Tiny fetch cache: a screen you go back to shows its last data at once, then refreshes in the background.
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { countFrame } from "@/lib/v2/pulseCore";

const cache = new Map<string, unknown>();

export function useData<T = any>(url: string | null) {
  const [data, setData] = useState<T | undefined>(() => (url ? (cache.get(url) as T | undefined) : undefined));
  const [error, setError] = useState("");
  const current = useRef(url);
  current.current = url;
  /** Fetch again; resolves with the new data (or undefined on an error or when the address changed meanwhile). */
  const load = useCallback((): Promise<T | undefined> => {
    if (!url) return Promise.resolve(undefined);
    return api<T>(url)
      .then((d) => {
        cache.set(url, d);
        if (current.current !== url) return undefined;
        setData(d); setError("");
        return d;
      })
      .catch((e: Error) => { if (current.current === url) setError(e.message); return undefined; });
  }, [url]);
  useEffect(() => {
    setData(url ? (cache.get(url) as T | undefined) : undefined);
    load();
  }, [url, load]);
  return { data, error, reload: load };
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
