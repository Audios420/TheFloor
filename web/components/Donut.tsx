"use client";
// Sector donut: SVG arcs that draw in clockwise (GSAP), with tap-to-pop slices. Ported from the mockup.
import { useEffect, useRef } from "react";
import { G } from "@/lib/motion";

export const SECTOR_COLORS: Record<string, [string, string]> = {
  Technology: ["#0A84FF", "#64D2FF"],
  Defense: ["#BF5AF2", "#D98CFF"],
  Energy: ["#FF9F0A", "#FFC45C"],
  Healthcare: ["#30D158", "#66E8A0"],
  Financials: ["#FF375F", "#FF7A93"],
  Industrials: ["#5E5CE6", "#8E8CFF"],
  Consumer: ["#FFD60A", "#FFE766"],
  Other: ["#8E8E93", "#AEAEB2"],
};
const col = (n: string) => SECTOR_COLORS[n] || SECTOR_COLORS.Other;
const NS = "http://www.w3.org/2000/svg", SR = 80, SW = 18, SC = 2 * Math.PI * SR, SGAP = 2;

function el(t: string, a: Record<string, string | number>) {
  const e = document.createElementNS(NS, t);
  for (const k in a) e.setAttribute(k, String(a[k]));
  return e;
}

type Seg = { g: SVGGElement; c: SVGCircleElement; L: number; dx: number; dy: number };

export default function Donut({ list, uid }: { list: [string, number][]; uid: string }) {
  const defs = useRef<SVGDefsElement>(null);
  const arcs = useRef<SVGGElement>(null);
  const legend = useRef<HTMLUListElement>(null);
  const center = useRef<HTMLDivElement>(null);
  const pctEl = useRef<HTMLElement>(null);
  const nameEl = useRef<HTMLSpanElement>(null);
  const st = useRef<{ segs: Seg[]; act: number; tl: gsap.core.Timeline | null; count: gsap.core.Tween | null }>({ segs: [], act: -1, tl: null, count: null });

  const setCenter = (n: string, v: number) => {
    if (nameEl.current) nameEl.current.textContent = n;
    if (pctEl.current) pctEl.current.textContent = v + "%";
  };

  const swapCenter = (n: string, v: number) => {
    const g = G(), c = center.current;
    if (st.current.count) { st.current.count.kill(); st.current.count = null; }
    if (!g || !c) { setCenter(n, v); return; }
    g.killTweensOf(c);
    g.to(c, { opacity: 0, scale: 0.92, duration: 0.12, ease: "power2.in", onComplete: () => {
      setCenter(n, v);
      g.to(c, { opacity: 1, scale: 1, duration: 0.22, ease: "power3.out" });
    } });
  };

  const select = (i: number, quiet = false) => {
    const s = st.current;
    s.act = s.act === i ? -1 : i;
    const a = s.act, g = G();
    const rows = legend.current?.querySelectorAll(".x-donut__row") || [];
    s.segs.forEach((sg, j) => {
      const on = j === a, dim = a > -1 && !on, x = on ? sg.dx : 0, y = on ? sg.dy : 0;
      sg.g.setAttribute("filter", `url(#${uid}-glow${on ? "-on" : ""})`);
      if (g) {
        g.to(sg.g, { x, y, opacity: dim ? 0.35 : 1, duration: quiet ? 0 : 0.38, ease: "power3.out", overwrite: "auto" });
        g.to(sg.c, { attr: { "stroke-width": on ? SW + 3 : SW }, duration: quiet ? 0 : 0.38, ease: "power3.out", overwrite: "auto" });
      } else {
        sg.g.setAttribute("transform", `translate(${x} ${y})`);
        sg.g.style.opacity = dim ? "0.35" : "1";
        sg.c.setAttribute("stroke-width", String(on ? SW + 3 : SW));
      }
      const r = rows[j] as HTMLElement | undefined;
      if (r) { r.setAttribute("aria-pressed", on ? "true" : "false"); r.classList.toggle("is-dim", dim); }
    });
    const pick = list[a > -1 ? a : 0];
    if (pick) (quiet ? setCenter : swapCenter)(pick[0], pick[1]);
  };

  useEffect(() => {
    const s = st.current;
    s.tl?.kill(); s.count?.kill(); s.tl = null; s.count = null; s.act = -1;
    const d = defs.current!, ar = arcs.current!;
    d.querySelectorAll("linearGradient").forEach((n) => n.remove());
    ar.textContent = "";
    if (!list.length) { s.segs = []; return; }
    const tot = list.reduce((x, v) => x + v[1], 0);
    const capDeg = ((SW / 2 + SGAP / 2) / SC) * 360;
    let start = 0;
    s.segs = list.map((it, i) => {
      const c = col(it[0]), frac = it[1] / tot;
      const L = Math.max(0.01, frac * SC - SW - SGAP), th = L / SR;
      const gr = el("linearGradient", { id: `${uid}-g${i}`, gradientUnits: "userSpaceOnUse", x1: 100 + SR, y1: 100,
        x2: (100 + SR * Math.cos(th)).toFixed(2), y2: (100 + SR * Math.sin(th)).toFixed(2) });
      gr.appendChild(el("stop", { offset: 0, "stop-color": c[0] }));
      gr.appendChild(el("stop", { offset: 1, "stop-color": c[1] }));
      d.appendChild(gr);
      const mid = ((-90 + (start + frac / 2) * 360) * Math.PI) / 180;
      const g = el("g", { class: "x-donut__seg", "data-i": i, filter: `url(#${uid}-glow)` }) as SVGGElement;
      const circ = el("circle", { cx: 100, cy: 100, r: SR, fill: "none", stroke: `url(#${uid}-g${i})`, "stroke-width": SW,
        "stroke-linecap": "round", "stroke-dasharray": `${L.toFixed(2)} ${SC.toFixed(2)}`, "stroke-dashoffset": 0,
        transform: `rotate(${(-90 + start * 360 + capDeg).toFixed(2)} 100 100)` }) as SVGCircleElement;
      g.appendChild(circ); ar.appendChild(g);
      start += frac;
      return { g, c: circ, L, dx: +(Math.cos(mid) * 6).toFixed(2), dy: +(Math.sin(mid) * 6).toFixed(2) };
    });
    setCenter(list[0][0], list[0][1]);
    // Intro: arcs draw in clockwise one after another, the centre counts up, legend bars grow.
    const g = G();
    if (!g) return;
    const tl = g.timeline(), o = { v: 0 };
    s.segs.forEach((sg, i) => {
      g.set(sg.c, { opacity: 0, attr: { "stroke-dashoffset": sg.L } });
      tl.to(sg.c, { opacity: 1, duration: 0.06 }, i * 0.12);
      tl.to(sg.c, { attr: { "stroke-dashoffset": 0 }, duration: 0.75, ease: "power3.out" }, i * 0.12);
    });
    if (pctEl.current) pctEl.current.textContent = "0%";
    s.count = g.to(o, { v: list[0][1], duration: 1, ease: "power3.out", delay: 0.1,
      onUpdate: () => { if (pctEl.current) pctEl.current.textContent = Math.round(o.v) + "%"; },
      onComplete: () => { s.count = null; } });
    const rows = legend.current!.querySelectorAll(".x-donut__row"), bars = legend.current!.querySelectorAll(".x-donut__bar i");
    tl.fromTo(rows, { opacity: 0, x: -10 }, { opacity: 1, x: 0, duration: 0.45, stagger: 0.07, ease: "power3.out", clearProps: "transform,opacity" }, 0.1);
    tl.fromTo(bars, { scaleX: 0 }, { scaleX: 1, duration: 0.8, stagger: 0.07, ease: "power3.out", clearProps: "transform" }, 0.2);
    s.tl = tl;
    return () => { tl.kill(); };
  }, [list, uid]); // eslint-disable-line

  const max = Math.max(1, ...list.map((s) => s[1]));
  return (
    <div className="x-donut" role="group" aria-label={"Sectors: " + list.map((s) => `${s[0]} ${s[1]}%`).join(", ")}>
      <div className="x-donut__ring">
        <svg viewBox="0 0 200 200" aria-hidden="true" focusable="false">
          <defs ref={defs}>
            <filter id={`${uid}-glow`} x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur in="SourceGraphic" stdDeviation="3" result="b" />
              <feComponentTransfer in="b" result="g"><feFuncA type="linear" slope="0.4" /></feComponentTransfer>
              <feMerge><feMergeNode in="g" /><feMergeNode in="SourceGraphic" /></feMerge>
            </filter>
            <filter id={`${uid}-glow-on`} x="-35%" y="-35%" width="170%" height="170%">
              <feGaussianBlur in="SourceGraphic" stdDeviation="6" result="b" />
              <feComponentTransfer in="b" result="g"><feFuncA type="linear" slope="0.85" /></feComponentTransfer>
              <feMerge><feMergeNode in="g" /><feMergeNode in="SourceGraphic" /></feMerge>
            </filter>
          </defs>
          <g ref={arcs} onClick={(e) => {
            const g = (e.target as Element).closest(".x-donut__seg");
            if (g) select(Number(g.getAttribute("data-i")));
          }} />
        </svg>
        <div className="x-donut__center" ref={center} aria-live="polite"><b ref={pctEl}>{list[0]?.[1] ?? 0}%</b><span ref={nameEl}>{list[0]?.[0] ?? ""}</span></div>
      </div>
      <ul className="x-donut__legend" ref={legend}>
        {list.map((s, i) => {
          const c = col(s[0]);
          return (
            <li key={s[0]}>
              <button type="button" className="x-donut__row" aria-pressed="false" onClick={() => select(i)}>
                <span className="x-donut__dot" style={{ background: `linear-gradient(135deg,${c[0]},${c[1]})`, boxShadow: `0 0 8px ${c[0]}80` }} />
                <span>{s[0]}</span><b>{s[1]}%</b>
                <span className="x-donut__bar"><i style={{ width: `${((s[1] / max) * 100).toFixed(1)}%`, background: `linear-gradient(90deg,${c[0]},${c[1]})` }} /></span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
