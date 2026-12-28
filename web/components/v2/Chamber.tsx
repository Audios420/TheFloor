"use client";
// The Chamber: every member in office as a seat, Senate inside, House around it. Seats of members who disclosed
// trades this week light up in their party's colour; the best-scored ones glow gold.
import Link from "next/link";
import { useMemo, useRef, useState } from "react";

export interface Seat {
  slug: string; full_name: string; party: "D" | "R" | "I" | null; state: string | null; chamber: "House" | "Senate";
  trades7: number; top_score: number | null;
}
interface Placed extends Seat { x: number; y: number; a: number }

const W = 358, H = 196, CX = W / 2, CY = 188, R0 = 50, R1 = 172, ROWS = 12, SENATE_ROWS = 4;
const ORDER: Record<string, number> = { D: 0, I: 1, R: 2 };
export const GOLD_AT = 70;

function place(seats: Seat[]): Placed[] {
  const radii = Array.from({ length: ROWS }, (_, i) => R0 + ((R1 - R0) * i) / (ROWS - 1));
  const out: Placed[] = [];
  for (const [chamber, rows] of [["Senate", radii.slice(0, SENATE_ROWS)], ["House", radii.slice(SENATE_ROWS)]] as const) {
    const group = seats.filter((s) => s.chamber === chamber)
      .sort((a, b) => (ORDER[a.party || "I"] - ORDER[b.party || "I"]) || String(a.state).localeCompare(String(b.state)) || a.full_name.localeCompare(b.full_name));
    const n = group.length;
    if (!n) continue;
    const sum = rows.reduce((s, r) => s + r, 0);
    let left = n;
    const pts: { a: number; r: number }[] = [];
    rows.forEach((r, k) => {
      const k_n = k === rows.length - 1 ? left : Math.round((n * r) / sum);
      left -= k_n;
      for (let j = 0; j < k_n; j++) pts.push({ a: Math.PI - ((j + 0.5) / k_n) * Math.PI, r });
    });
    pts.sort((p, q) => q.a - p.a);
    group.forEach((s, i) => {
      const p = pts[i];
      out.push({ ...s, a: p.a, x: CX + p.r * Math.cos(p.a), y: CY - p.r * Math.sin(p.a) });
    });
  }
  return out;
}

export default function Chamber({ seats, highlight, interactive = true }: { seats: Seat[]; highlight?: string; interactive?: boolean }) {
  const placed = useMemo(() => place(seats), [seats]);
  const svg = useRef<SVGSVGElement>(null);
  const [pick, setPick] = useState<Placed | null>(null);

  const onClick = (e: React.MouseEvent) => {
    if (!interactive || !svg.current) return;
    const pt = svg.current.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    const m = svg.current.getScreenCTM();
    if (!m) return;
    const p = pt.matrixTransform(m.inverse());
    let best: Placed | null = null, bd = 1e9;
    for (const s of placed) {
      // Prefer seats with trades: a lit seat within reach wins over a closer dim one.
      const d = Math.hypot(s.x - p.x, s.y - p.y) - (s.trades7 > 0 ? 6 : 0);
      if (d < bd) { bd = d; best = s; }
    }
    setPick(best && bd < 16 ? best : null);
  };

  return (
    <div className="v-chamber">
      <svg ref={svg} viewBox={`0 0 ${W} ${H}`} className="v-chamber__svg" onClick={onClick} role="img"
        aria-label={`${seats.filter((s) => s.trades7 > 0).length} of ${seats.length} members disclosed trades this week`}>
        <defs>
          <radialGradient id="v-sweep" cx="50%" cy="100%" r="70%">
            <stop offset="0" stopColor="#D4A64A" stopOpacity="0.22" />
            <stop offset="1" stopColor="#D4A64A" stopOpacity="0" />
          </radialGradient>
        </defs>
        <ellipse cx={CX} cy={CY} rx={170} ry={150} fill="url(#v-sweep)" className="v-chamber__glow" />
        {placed.map((s) => {
          const hl = highlight === s.slug;
          const gold = !highlight && s.top_score !== null && s.top_score >= GOLD_AT;
          const lit = !highlight && s.trades7 > 0;
          const cls = hl ? "is-hl" : gold ? "is-gold" : lit ? "is-lit" : "is-dim";
          const delay = `${((1 - s.a / Math.PI) * 1.1 + 0.15).toFixed(2)}s`;
          return (
            <circle key={s.slug} cx={s.x} cy={s.y} r={hl ? 5.2 : 3.2} className={`v-seat p-${s.party || "I"} ${cls}${pick?.slug === s.slug ? " is-pick" : ""}`}
              style={lit || gold ? { animationDelay: delay } : undefined} />
          );
        })}
      </svg>
      {pick && (
        <div className="v-chamber__pick" role="status">
          <div>
            <b>{pick.chamber === "Senate" ? "Sen." : "Rep."} {pick.full_name}</b>
            <span className={`p-${pick.party || "I"}`}>{pick.party || "?"}{pick.state ? " · " + pick.state : ""}</span>
            <small>{pick.trades7 ? `${pick.trades7} trade${pick.trades7 === 1 ? "" : "s"} disclosed this week` : "No trades disclosed this week"}</small>
          </div>
          <Link href={`/m/${pick.slug}`} className="v-btn v-btn--gold">View</Link>
        </div>
      )}
    </div>
  );
}
