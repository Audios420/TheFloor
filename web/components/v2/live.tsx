"use client";
// Live bits of the v2 screens: a cheap pulse (/api/v2/pulse) that says when new trades arrived or a sync runs, a pill
// that offers them without moving the list under someone's finger, and a stock price that refreshes at the server's
// cache time and always says what kind of price it is. Nothing polls while the tab is hidden.
import { useCallback, useEffect, useRef, useState } from "react";
import { useCountUp } from "./data";
import { delayText, freshIds, moveOf, newTradesLabel, parseCursor, priceKind, pulseDelay, type Session, type Source } from "@/lib/v2/pulseCore";
import "./live.css";

const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** True while the tab is on screen (document.visibilityState). */
export function useVisible(): boolean {
  const [v, setV] = useState(true);
  useEffect(() => {
    const on = () => setV(document.visibilityState === "visible");
    on();
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return v;
}

export interface Pulse {
  newest: { id: number; disclosure_date: string; cursor: string } | null;
  sync: { running: boolean; line: string | null; last_finished: string | null };
  since: string | null;
  new_count: number | null;
  checked_at: string;
}

/**
 * Asks /api/v2/pulse about every 60 s while the tab is visible, every 10 s while a sync runs, and at once when the tab
 * comes back. The first answer sets the baseline (what the screen shows now); `fresh` counts trades above it, and stays
 * 0 while a sync runs, so new trades are offered once their scores are worked out. accept() moves the baseline up.
 */
export function usePulse() {
  const visible = useVisible();
  const [pulse, setPulse] = useState<Pulse | null>(null);
  const [base, setBase] = useState<string | null>(null);
  const baseRef = useRef<string | null>(null);
  baseRef.current = base;
  const last = useRef(0);
  const busy = useRef(false);

  const check = useCallback(async (): Promise<Pulse | null> => {
    if (busy.current) return null;
    busy.current = true;
    try {
      const since = baseRef.current;
      // Plain fetch, not api(): a background check never sends anyone to the login page on its own.
      const r = await fetch("/api/v2/pulse" + (since ? "?since=" + encodeURIComponent(since) : ""), { cache: "no-store" });
      if (!r.ok) return null;
      const p = (await r.json()) as Pulse;
      if (!baseRef.current && p.newest) { baseRef.current = p.newest.cursor; setBase(p.newest.cursor); }
      setPulse(p);
      return p;
    } catch {
      return null;
    } finally {
      busy.current = false;
      last.current = Date.now();
    }
  }, []);

  const running = !!pulse?.sync.running;
  useEffect(() => {
    if (!visible) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop = false;
    const loop = async (first: boolean) => {
      const wait = pulseDelay(true, running)!;
      // Coming back to the tab (or opening the screen): check now unless the last check was a moment ago.
      if (!first || Date.now() - last.current > 5000) await check();
      if (!stop) timer = setTimeout(() => loop(false), wait);
    };
    loop(true);
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, [visible, running, check]);

  // A count for an older baseline (the answer crossed an accept()) doesn't count.
  const counted = pulse && pulse.since === base ? pulse.new_count || 0 : 0;
  const accept = useCallback((p?: Pulse | null) => {
    const top = (p || pulse)?.newest?.cursor;
    if (top) { baseRef.current = top; setBase(top); }
  }, [pulse]);
  /** The id of the top trade the screen showed: trades above it with a higher id are the new ones. */
  const baseId = parseCursor(base)?.id ?? null;
  return { pulse, running, line: pulse?.sync.line || null, fresh: running ? 0 : counted, accept, check, baseId };
}

/** Back to the top of the screen after showing new trades (no smooth scroll under Reduce Motion). */
export function toTop() {
  if (typeof window === "undefined" || window.scrollY < 40) return;
  window.scrollTo({ top: 0, behavior: reduced() ? "auto" : "smooth" });
}

/**
 * Items that arrived with a refresh get class v-new (v2.css: shown at once with a soft gold glow that fades by itself).
 * Marks are kept for the life of the screen: taking the class off would restart the cards' entry animation.
 */
export function useMarks<K>() {
  const [marked, setMarked] = useState<Set<K>>(() => new Set());
  const mark = useCallback((prev: K[], next: K[]) => {
    const ids = freshIds(prev, next);
    if (ids.length) setMarked((m) => new Set([...m, ...ids]));
  }, []);
  return { marked, mark, is: (k: K) => marked.has(k) };
}

/**
 * The quiet line while a sync runs ("Updating trades · reading House filings"), then the "3 new trades · Show" pill.
 * onShow refreshes the screen; the pill waits for it, then moves the baseline up.
 */
export function LiveBar({ live, onShow }: { live: ReturnType<typeof usePulse>; onShow: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const show = async () => {
    const p = live.pulse;
    setBusy(true);
    try { await onShow(); live.accept(p); } finally { setBusy(false); }
  };
  return (
    <div className={`v-livebar${live.running ? " is-sync" : ""}`} role="status" aria-live="polite">
      {live.running ? (
        <p className="v-syncline"><i aria-hidden="true" />Updating trades · {live.line || "working"}</p>
      ) : live.fresh > 0 ? (
        <button type="button" className="v-pill" onClick={show} disabled={busy}>
          {newTradesLabel(live.fresh)} · <b>{busy ? "Loading" : "Show"}</b>
        </button>
      ) : null}
    </div>
  );
}

/**
 * Calls reload every `ms` while the tab is visible, and at once when it comes back if that much time has passed.
 * ms null (market closed, nothing to wait for) stops it.
 */
export function useRefreshWhile(reload: () => unknown, ms: number | null) {
  const visible = useVisible();
  const last = useRef(Date.now());
  const fn = useRef(reload);
  fn.current = reload;
  useEffect(() => {
    if (!visible || !ms) return;
    const run = () => { last.current = Date.now(); fn.current(); };
    const due = Math.max(0, ms - (Date.now() - last.current));
    let iv: ReturnType<typeof setInterval> | undefined;
    const first = setTimeout(() => { run(); iv = setInterval(run, ms); }, due);
    return () => { clearTimeout(first); if (iv) clearInterval(iv); };
  }, [visible, ms]);
}

/** A price that counts to each new value and flashes green or red for a moment; under Reduce Motion it just changes. */
export function PriceFigure({ value, decimals = 2 }: { value: number; decimals?: number }) {
  const shown = useCountUp(value, 600, { decimals, fromZero: false });
  const prev = useRef(value);
  const [flash, setFlash] = useState<{ dir: "up" | "down"; n: number } | null>(null);
  useEffect(() => {
    const dir = moveOf(prev.current, value);
    prev.current = value;
    if (!dir || reduced()) { setFlash(null); return; }
    setFlash((f) => ({ dir, n: (f?.n || 0) + 1 }));
    const t = setTimeout(() => setFlash(null), 1300);
    return () => clearTimeout(t);
  }, [value]);
  return (
    <span key={flash?.n || 0} className={`v-pricefig${flash ? " is-" + flash.dir : ""}`}>
      ${shown.toFixed(decimals)}
    </span>
  );
}

const SESSION: Record<Session, string> = { pre: "Pre-market", regular: "Market open", after: "After hours", closed: "Market closed" };

export interface LiveQuote { source: Source; delay_min: number; price: number | null; as_of: string | null; session: Session;
  ext_price: number | null; ext_as_of: string | null; ext_session: "pre" | "after" | null }

/**
 * What kind of price this is, beside it: "Real time" (with a live dot) only for a real-time feed in the regular session
 * with a recent trade; otherwise "15 min delayed", "Up to 15 min delayed" or "At close", with its "as of" time.
 */
export function PriceTag({ v, fmt }: { v: LiveQuote; fmt: (iso: string) => string }) {
  if (!v.as_of) return null;
  const k = priceKind({ source: v.source, delay_min: v.delay_min, session: v.session, as_of: v.as_of }, new Date());
  return (
    <p className="v-live__meta">
      <span className={`v-live__dot${k.live ? " v-live__dot--regular v-live__dot--on" : v.session === "pre" || v.session === "after" ? " v-live__dot--" + v.session : ""}`} aria-hidden="true" />
      <span>{SESSION[v.session]} · <b className={`v-pricetag${k.live ? " is-live" : ""}`}>{k.label}</b> · as of <span className="v-nowrap">{fmt(k.asOf)}</span></span>
    </p>
  );
}

/** The pre-market or after-hours line: its own price, how delayed it is, and when. */
export function ExtLine({ v, fmt }: { v: LiveQuote; fmt: (iso: string) => string }) {
  if (v.ext_price === null || !v.ext_as_of || !v.ext_session) return null;
  const at = new Date(Math.min(Date.parse(v.ext_as_of), Date.now())).toISOString();
  return (
    <p className="v-live__meta">
      <span>{v.ext_session === "pre" ? "Pre-market" : "After hours"} <PriceFigure value={v.ext_price} /> · {delayText(v.source, v.delay_min).toLowerCase()} · <span className="v-nowrap">{fmt(at)}</span></span>
    </p>
  );
}
