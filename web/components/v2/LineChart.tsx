"use client";
// A two-line chart (main series in gold with a soft fill, comparison dashed) with optional event dots. It draws in
// from left to right, and a finger, the mouse or the arrow keys read off any point (see useChartScrub below).
import { useEffect, useId, useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { lineReadout, nearestIndex, pointFraction, seriesSig, stepIndex, type Readout, type Unit } from "@/lib/v2/chartCore";
import "./charts.css";

export interface Dot { i: number; kind: "buy" | "sell"; label?: string }

export interface LineChartProps {
  a: number[];
  b?: number[];
  dots?: Dot[];
  height?: number;
  label: string;
  /** A date per point of a (YYYY-MM-DD or a timestamp), shown in the readout. */
  dates?: string[];
  /** "usd" for prices, "pct" when the values are already percent changes, "num" otherwise (the default). */
  unit?: Unit;
  /** Formats the main value in the readout; overrides unit for it. */
  format?: (v: number) => string;
  /** Names for the two lines in the readout, e.g. "Portfolio" and "S&P 500". */
  aName?: string;
  bName?: string;
}

export default function LineChart({ a, b, dots = [], height = 160, label, dates, unit, format, aName, bName }: LineChartProps) {
  const W = 320, H = height;
  const vals = a.concat(b || []).filter((v) => Number.isFinite(v));
  const ok = a.length >= 2 && vals.length > 0;
  const mn = ok ? Math.min(...vals) : 0, mx = ok ? Math.max(...vals) : 1;
  const span = mx - mn || 1;
  const X = (i: number, n: number) => (i / (n - 1)) * W;
  const Y = (v: number) => H - 8 - ((v - mn) / span) * (H - 16);
  const okDots = dots.filter((d) => d.i >= 0 && d.i < a.length);
  const sig = seriesSig(a, `|${b ? seriesSig(b) : ""}|${H}`);
  const scrub = useChartScrub({
    n: ok ? a.length : 0, band: false, W, H, guideTop: 0, guideBottom: H, sig,
    pointY: (i) => Y(a[i]),
    read: (i) => lineReadout(a, b, i, dates, { unit, format, aName, bName, notes: okDots.filter((d) => d.i === i && d.label).map((d) => d.label!) }),
  });
  if (!ok) return <p className="v-muted v-chart__empty">Not enough data to draw this chart yet.</p>;
  const path = (arr: number[]) => arr.map((v, i) => `${i ? "L" : "M"}${X(i, arr.length).toFixed(1)} ${Y(v).toFixed(1)}`).join(" ");
  const area = `${path(a)} L${W} ${H} L0 ${H} Z`;
  return scrub.wrap(
    <svg viewBox={`0 0 ${W} ${H}`} className="v-chart" role="img" aria-label={label} preserveAspectRatio="none" {...scrub.svgProps}>
      <defs>
        <linearGradient id="v-area" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#D4A64A" stopOpacity="0.32" />
          <stop offset="1" stopColor="#D4A64A" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[0.25, 0.5, 0.75].map((f) => <line key={f} x1="0" x2={W} y1={H * f} y2={H * f} className="v-chart__grid" />)}
      {/* Keyed on the data, so a new series (another period or range) draws in again; re-renders with the same data don't. */}
      <g key={sig}>
        <path d={area} fill="url(#v-area)" className="v-chart__area" />
        {b && b.length > 1 && <path d={path(b)} className="v-chart__b" pathLength={1} />}
        <path d={path(a)} className="v-chart__a" pathLength={1} />
        {okDots.map((d, k) => (
          <circle key={k} cx={X(d.i, a.length)} cy={Y(a[d.i])} r={3.6} className={`v-chart__dot ${d.kind}`}><title>{d.label}</title></circle>
        ))}
      </g>
      {scrub.layer}
    </svg>,
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Scrubbing, shared with CandleChart. Dragging a finger sideways (or moving the mouse) shows a thin guide, a dot on
// the point and a small readout; vertical swipes still scroll the page (touch-action: pan-y). Moves are batched into
// one requestAnimationFrame and written straight to the SVG and the readout, so React doesn't re-render per move and
// nothing is laid out again: the readout moves with transform only. The chart is focusable; left and right arrows
// move the point. Screen readers hear the value when a drag ends or the keys stop, not on every move.

export interface ScrubOptions {
  /** Number of points; 0 turns scrubbing off. */
  n: number;
  /** Candles sit in the middle of equal slots; line points run edge to edge. */
  band: boolean;
  W: number;
  H: number;
  /** The guide runs between these y values (viewBox units). */
  guideTop: number;
  guideBottom: number;
  /** Changes when the data changes; any readout is put away then. */
  sig: string;
  pointY: (i: number) => number;
  read: (i: number) => Readout;
  /** Where the readout sits when it moves below the point, as a CSS length from the bottom (candles keep clear of volume). */
  lowBottom?: string;
}

const ROWS = 3, NOTES = 2;

export function useChartScrub(opts: ScrubOptions): { wrap: (svg: ReactNode) => ReactNode; svgProps: Record<string, unknown>; layer: ReactNode } {
  const o = useRef(opts);
  o.current = opts;
  const wrapRef = useRef<HTMLDivElement>(null);
  const gRef = useRef<SVGGElement>(null);
  const dotRef = useRef<SVGCircleElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const liveRef = useRef<HTMLSpanElement>(null);
  const hintId = useId();
  const st = useRef({ i: -1, x: 0, y: 0, raf: 0, hideT: 0 as ReturnType<typeof setTimeout> | 0, sayT: 0 as ReturnType<typeof setTimeout> | 0,
    rect: null as DOMRect | null, down: false, touch: false, low: false });

  const rect = () => {
    const s = st.current;
    if (!s.rect && wrapRef.current) s.rect = wrapRef.current.getBoundingClientRect();
    return s.rect;
  };
  const clearHide = () => { const s = st.current; if (s.hideT) { clearTimeout(s.hideT); s.hideT = 0; } };
  const hide = (ms: number) => {
    clearHide();
    const s = st.current;
    const go = () => { s.hideT = 0; s.i = -1; wrapRef.current?.classList.remove("is-scrub"); };
    if (ms <= 0) go(); else s.hideT = setTimeout(go, ms);
  };
  const say = (ms: number) => {
    const s = st.current;
    if (s.sayT) clearTimeout(s.sayT);
    const i = s.i;
    s.sayT = setTimeout(() => {
      s.sayT = 0;
      if (i >= 0 && i < o.current.n && liveRef.current) liveRef.current.textContent = o.current.read(i).speech;
    }, ms);
  };
  const show = (i: number, byFinger: boolean) => {
    const { n, band, W, H, pointY, read } = o.current;
    const g = gRef.current, dot = dotRef.current, tip = tipRef.current, wrap = wrapRef.current;
    if (!g || !dot || !tip || !wrap || i < 0 || i >= n) return;
    const s = st.current;
    s.i = i;
    const f = pointFraction(i, n, band);
    const py = pointY(i);
    g.setAttribute("transform", `translate(${(f * W).toFixed(2)} 0)`);
    dot.setAttribute("cy", py.toFixed(2));
    const r = read(i);
    const kids = tip.children;
    (kids[0] as HTMLElement).textContent = r.when;
    (kids[1] as HTMLElement).textContent = r.main;
    for (let k = 0; k < ROWS; k++) { const el = kids[2 + k] as HTMLElement; el.textContent = r.rows[k] || ""; el.hidden = !r.rows[k]; }
    for (let k = 0; k < NOTES; k++) { const el = kids[2 + ROWS + k] as HTMLElement; el.textContent = r.notes[k] || ""; el.hidden = !r.notes[k]; }
    const box = rect();
    const w = box ? box.width : 0;
    // Keep the readout inside the chart without measuring it: at the left edge it hangs right of the point, at the right
    // edge left of it, and in between it slides across in proportion.
    tip.style.transform = `translate3d(${(f * w).toFixed(1)}px,0,0) translateX(${(-f * 100).toFixed(1)}%)`;
    // Move it below when the point (or, on a phone, the finger) is near the top, so it doesn't cover what's being read.
    const low = byFinger && box ? (s.y - box.top) / box.height < 0.45 : py / H < 0.42;
    if (low !== s.low) { s.low = low; tip.classList.toggle("is-low", low); }
    if (!wrap.classList.contains("is-scrub")) wrap.classList.add("is-scrub");
  };
  const frame = () => {
    const s = st.current;
    s.raf = 0;
    const box = rect();
    if (!box || !box.width) return;
    const i = nearestIndex((s.x - box.left) / box.width, o.current.n, o.current.band);
    show(i, s.touch);
  };
  const queue = (e: PointerEvent) => {
    const s = st.current;
    s.x = e.clientX; s.y = e.clientY;
    if (!s.raf) s.raf = requestAnimationFrame(frame);
  };

  const sig = opts.sig;
  useEffect(() => {
    hide(0);
    if (liveRef.current) liveRef.current.textContent = "";
  }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const s = st.current;
    const onResize = () => { s.rect = null; if (s.i >= 0) show(s.i, false); };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (s.raf) cancelAnimationFrame(s.raf);
      if (s.hideT) clearTimeout(s.hideT);
      if (s.sayT) clearTimeout(s.sayT);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const on = opts.n > 0;
  // Draw in when the chart scrolls into view (on a phone the trade chart starts below the fold), not unseen on load.
  // Before that the draw-in waits at its first frame; without IntersectionObserver it just plays.
  useLayoutEffect(() => {
    const w = wrapRef.current;
    if (!on || !w || typeof IntersectionObserver === "undefined") return;
    w.classList.add("is-wait");
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) { w.classList.remove("is-wait"); io.disconnect(); }
    }, { threshold: 0.2 });
    io.observe(w);
    return () => { io.disconnect(); w.classList.remove("is-wait"); };
  }, [on]);
  const handlers = on ? {
    onPointerEnter: () => { st.current.rect = null; },
    onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const s = st.current;
      s.rect = null; s.down = true; s.touch = e.pointerType !== "mouse";
      clearHide();
      if (e.pointerType === "mouse") { try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* not capturable */ } }
      queue(e);
    },
    onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
      const s = st.current;
      if (e.pointerType !== "mouse" && !s.down) return;
      if (e.pointerType === "mouse") { s.touch = false; clearHide(); }
      queue(e);
    },
    onPointerUp: (e: PointerEvent<HTMLDivElement>) => {
      const s = st.current;
      s.down = false;
      say(150);
      // A finger lifts: the readout stays a moment, then fades. The mouse keeps it until it leaves.
      if (e.pointerType !== "mouse") hide(1400);
    },
    onPointerCancel: () => { st.current.down = false; hide(500); },
    onPointerLeave: (e: PointerEvent<HTMLDivElement>) => { if (e.pointerType === "mouse" && !st.current.down) hide(700); },
  } : {};
  const svgProps = on ? {
    tabIndex: 0,
    "aria-describedby": hintId,
    onKeyDown: (e: KeyboardEvent<SVGSVGElement>) => {
      const s = st.current;
      if (e.key === "Escape") { hide(0); return; }
      const next = stepIndex(s.i, e.key, o.current.n, e.shiftKey);
      if (next === null) return;
      e.preventDefault();
      clearHide();
      s.rect = null; s.touch = false;
      show(next, false);
      say(350);
    },
    onBlur: () => hide(0),
  } : {};

  const layer = on ? (
    <g ref={gRef} className="vc-scrub" aria-hidden="true">
      <line x1={0} x2={0} y1={opts.guideTop} y2={opts.guideBottom} className="vc-scrub__guide" />
      <circle ref={dotRef} cx={0} cy={0} r={4.2} className="vc-scrub__dot" />
    </g>
  ) : null;

  const wrap = (svg: ReactNode) => (
    <div ref={wrapRef} className="vc" style={opts.lowBottom ? ({ "--vc-low": opts.lowBottom } as CSSProperties) : undefined} {...handlers}>
      {svg}
      {on && (
        <>
          <div ref={tipRef} className="vc-tip" aria-hidden="true">
            <span className="vc-tip__when" />
            <b className="vc-tip__main" />
            {Array.from({ length: ROWS }, (_, k) => <span key={"r" + k} className="vc-tip__row" hidden />)}
            {Array.from({ length: NOTES }, (_, k) => <span key={"n" + k} className="vc-tip__row vc-tip__note" hidden />)}
          </div>
          <span ref={liveRef} className="vc-sr" aria-live="polite" />
          <span id={hintId} className="vc-sr">Drag across the chart, or use the left and right arrow keys, to read each point.</span>
        </>
      )}
    </div>
  );
  return { wrap, svgProps, layer };
}
