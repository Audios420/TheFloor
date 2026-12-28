"use client";
// Tiny fetch cache: a screen you go back to shows its last data at once, then refreshes in the background.
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";

const cache = new Map<string, unknown>();

export function useData<T = any>(url: string | null) {
  const [data, setData] = useState<T | undefined>(() => (url ? (cache.get(url) as T | undefined) : undefined));
  const [error, setError] = useState("");
  const load = useCallback(() => {
    if (!url) return;
    api<T>(url)
      .then((d) => { cache.set(url, d); setData(d); setError(""); })
      .catch((e: Error) => setError(e.message));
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

/** Counts up to `to` once (skipped under Reduce Motion). */
export function useCountUp(to: number | undefined, ms = 900) {
  const [v, setV] = useState(0);
  useEffect(() => {
    if (to === undefined) return;
    if (typeof window === "undefined" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) { setV(to); return; }
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / ms);
      setV(Math.round(to * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [to, ms]);
  return v;
}
