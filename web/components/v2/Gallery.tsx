"use client";
// The Gallery: the Chamber as a lit room. Every member in office is a chair seen from behind the dais, with depth and a
// warm light from above. Chairs of members who disclosed trades this week glow in their party's colour, the best-scored
// ones gold, and a soft ripple moves between the gold chairs. Tap a chair to zoom in and open that member.
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { arrange, GOLD_AT, type Seat } from "./Chamber";

const W = 400, H = 270, CX = 200, BASE = 256, R0 = 52, R1 = 187, D = 240;
const COLOR: Record<string, string> = { D: "var(--dem)", R: "var(--rep)", I: "var(--ind)" };
const GOLD = "#D4A64A";

interface Chair extends Seat { a: number; r: number; x: number; y: number; k: number; z: number; lit: boolean; gold: boolean }

/** World seat (angle, radius) to screen: farther rows sit higher and smaller. */
function project(a: number, r: number) {
  const x = r * Math.cos(a), z = r * Math.sin(a);
  const k = D / (D + z * 1.15);
  return { x: CX + x * k, y: BASE - z * k * 2, k, z };
}

const fillOf = (c: Chair) => (c.gold ? GOLD : c.lit ? COLOR[c.party || "I"] : "url(#vg-dark)");

function ChairShape({ c, dim }: { c: Chair; dim: boolean }) {
  const w = 9.4 * c.k, h = 8.4 * c.k, rot = -Math.cos(c.a) * 22;
  const fill = fillOf(c);
  const on = c.lit || c.gold;
  return (
    <g transform={`translate(${c.x.toFixed(1)} ${c.y.toFixed(1)}) rotate(${rot.toFixed(1)})`}
      className={`v-chair${on ? " is-on" : ""}${dim ? " is-faded" : ""}`} style={on ? { animationDelay: `${((1 - c.a / Math.PI) * 1.1 + 0.15).toFixed(2)}s` } : undefined}>
      <rect x={-w / 2} y={-h * 1.05} width={w} height={h * 0.78} rx={1.5 * c.k} fill={fill} opacity={on ? 1 : 0.9} />
      <path d={`M${-w * 0.62} ${-h * 0.18}L${w * 0.62} ${-h * 0.18}L${w * 0.5} ${h * 0.32}L${-w * 0.5} ${h * 0.32}Z`} fill={fill} opacity={on ? 0.78 : 0.7} />
      <rect x={-w / 2 + 0.6 * c.k} y={-h * 1.02} width={w - 1.2 * c.k} height={c.k} rx={0.5} fill="#fff" opacity={on ? 0.5 : 0.1} />
    </g>
  );
}

export default function Gallery({ seats, still = false }: { seats: Seat[]; still?: boolean }) {
  const chairs = useMemo<Chair[]>(() => arrange(seats, R0, R1)
    .map((s) => ({ ...s, ...project(s.a, s.r), lit: s.trades7 > 0, gold: s.top_score !== null && s.top_score >= GOLD_AT }))
    .sort((p, q) => q.z - p.z), [seats]);
  const svg = useRef<SVGSVGElement>(null);
  const [pick, setPick] = useState<Chair | null>(null);
  const [vb, setVb] = useState([0, 0, W, H]);
  const [ripple, setRipple] = useState<{ c: Chair; n: number } | null>(null);
  const anim = useRef(0);
  const vbRef = useRef(vb);
  vbRef.current = vb;

  const zoomTo = (to: number[]) => {
    cancelAnimationFrame(anim.current);
    const from = vbRef.current.slice(), t0 = performance.now();
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const step = (t: number) => {
      const p = reduce ? 1 : Math.min(1, (t - t0) / 650), e = 1 - Math.pow(1 - p, 3);
      setVb(from.map((v, i) => v + (to[i] - v) * e));
      if (p < 1) anim.current = requestAnimationFrame(step);
    };
    anim.current = requestAnimationFrame(step);
  };

  // A soft ripple moves between this week's gold chairs, then the other lit ones if there are no gold ones.
  useEffect(() => {
    if (still) { setRipple(null); return; }
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const hot = chairs.filter((c) => c.gold);
    const pool = hot.length ? hot : chairs.filter((c) => c.lit);
    if (!pool.length) return;
    let i = 0;
    const id = window.setInterval(() => { setRipple({ c: pool[i % pool.length], n: i }); i++; }, 2600);
    return () => window.clearInterval(id);
  }, [chairs, still]);

  const select = (c: Chair | null) => {
    setPick(c);
    if (!c) return zoomTo([0, 0, W, H]);
    const z = 2.3, w = W / z, h = H / z;
    zoomTo([Math.max(0, Math.min(W - w, c.x - w / 2)), Math.max(0, Math.min(H - h, c.y - h * 0.45)), w, h]);
  };

  const onClick = (e: React.MouseEvent) => {
    if (!svg.current) return;
    const pt = svg.current.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    const m = svg.current.getScreenCTM();
    if (!m) return;
    const p = pt.matrixTransform(m.inverse());
    let best: Chair | null = null, bd = 1e9;
    for (const c of chairs) {
      // A lit chair within reach wins over a closer dim one.
      const d = Math.hypot(c.x - p.x, c.y - 3 * c.k - p.y) - (c.lit ? 5 * c.k : 0);
      if (d < bd) { bd = d; best = c; }
    }
    const reach = 14 * (vb[2] / W) + 4;
    if (best && bd < reach) select(best);
    else if (pick) select(null);
  };

  const lit = chairs.filter((c) => c.lit).length;
  return (
    <div className="v-gallery">
      <svg ref={svg} viewBox={vb.map((v) => v.toFixed(2)).join(" ")} className="v-gallery__svg" onClick={onClick} role="img"
        aria-label={`${lit} of ${chairs.length} members disclosed trades this week. The same members are listed by name below.`}>
        <defs>
          <radialGradient id="vg-spot" cx="50%" cy="0%" r="85%">
            <stop offset="0" stopColor="#3a3324" stopOpacity="0.95" />
            <stop offset="0.45" stopColor="#141a2a" stopOpacity="0.9" />
            <stop offset="1" stopColor="#05070d" />
          </radialGradient>
          <radialGradient id="vg-floor" cx="50%" cy="100%" r="70%">
            <stop offset="0" stopColor="#2a2416" />
            <stop offset="1" stopColor="#05070d" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="vg-dark" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#2b3246" />
            <stop offset="1" stopColor="#121726" />
          </linearGradient>
          <filter id="vg-glow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="2.6" result="b" />
            <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
        </defs>
        <rect width={W} height={H} fill="url(#vg-spot)" />
        <ellipse cx={CX} cy={H - 8} rx={230} ry={110} fill="url(#vg-floor)" opacity={0.8} />
        <path d="M166 256 Q200 240 234 256 L240 272 Q200 258 160 272Z" fill="#3a3120" stroke={GOLD} strokeOpacity={0.5} strokeWidth={0.8} />
        <g>{chairs.filter((c) => !c.lit && !c.gold).map((c) => <ChairShape key={c.slug} c={c} dim={!!pick && pick.slug !== c.slug} />)}</g>
        <g filter="url(#vg-glow)">{chairs.filter((c) => c.lit || c.gold).map((c) => <ChairShape key={c.slug} c={c} dim={!!pick && pick.slug !== c.slug} />)}</g>
        {ripple && !pick && (
          <ellipse key={ripple.n} className="v-gallery__ripple" cx={ripple.c.x} cy={ripple.c.y - 2 * ripple.c.k}
            rx={30 * ripple.c.k} ry={14 * ripple.c.k} stroke={fillOf(ripple.c).startsWith("url") ? GOLD : fillOf(ripple.c)} />
        )}
        {pick && <ellipse cx={pick.x} cy={pick.y + 3 * pick.k} rx={9 * pick.k} ry={3.2 * pick.k} fill="#ffe7b0" opacity={0.25} />}
      </svg>
      {pick && (
        <div className="v-gallery__pick" role="status">
          <button className="v-gallery__close" aria-label="Close" onClick={() => select(null)}>×</button>
          <div>
            <b>{pick.chamber === "Senate" ? "Sen." : "Rep."} {pick.full_name}</b>
            <span className={`p-${pick.party || "I"}`}>{pick.party || "?"}{pick.state ? " · " + pick.state : ""} · {pick.chamber}</span>
            <small>{pick.trades7 ? `${pick.trades7} trade${pick.trades7 === 1 ? "" : "s"} disclosed this week` : "No trades disclosed this week"}
              {pick.top_score !== null ? ` · best Floor Score ${pick.top_score}` : ""}</small>
          </div>
          <Link href={`/m/${pick.slug}`} className="v-btn v-btn--gold">View</Link>
        </div>
      )}
    </div>
  );
}
