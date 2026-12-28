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

/**
 * Seat order shared by the flat Chamber and the 3D Gallery: Senate on the inner rows, House around it, each sorted
 * Democrats → independents → Republicans from left to right. Returns each seat's angle (π = far left) and row radius.
 */
export function arrange<T extends Seat>(seats: T[], r0: number, r1: number, rows = ROWS, senateRows = SENATE_ROWS): (T & { a: number; r: number })[] {
  const radii = Array.from({ length: rows }, (_, i) => r0 + ((r1 - r0) * i) / (rows - 1));
  const out: (T & { a: number; r: number })[] = [];
  for (const [chamber, rowR] of [["Senate", radii.slice(0, senateRows)], ["House", radii.slice(senateRows)]] as const) {
    const group = seats.filter((s) => s.chamber === chamber)
      .sort((a, b) => (ORDER[a.party || "I"] - ORDER[b.party || "I"]) || String(a.state).localeCompare(String(b.state)) || a.full_name.localeCompare(b.full_name));
    const n = group.length;
    if (!n) continue;
    const sum = rowR.reduce((s, r) => s + r, 0);
    let left = n;
    const pts: { a: number; r: number }[] = [];
    rowR.forEach((r, k) => {
      const k_n = k === rowR.length - 1 ? left : Math.round((n * r) / sum);
      left -= k_n;
      for (let j = 0; j < k_n; j++) pts.push({ a: Math.PI - ((j + 0.5) / k_n) * Math.PI, r });
    });
    pts.sort((p, q) => q.a - p.a);
    group.forEach((s, i) => out.push({ ...s, a: pts[i].a, r: pts[i].r }));
  }
  return out;
}

function place(seats: Seat[]): Placed[] {
  return arrange(seats, R0, R1).map((s) => ({ ...s, x: CX + s.r * Math.cos(s.a), y: CY - s.r * Math.sin(s.a) }));
}

export default function Chamber({ seats, highlight, interactive = true }: { seats: Seat[]; highlight?: string; interactive?: boolean }) {
  const placed = useMemo(() => place(seats), [seats]);
  const svg = useRef<SVGSVGElement>(null);
  const [pick, setPick] = useState<Placed | null>(null);
  const hlSeat = highlight ? placed.find((s) => s.slug === highlight) : undefined;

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
        {/* A few slow rings around the member's own seat, then still; and one quick ring where a seat is tapped. */}
        {hlSeat && <circle cx={hlSeat.x} cy={hlSeat.y} r={14} className="v-chamber__ping" aria-hidden="true" />}
        {pick && <circle key={pick.slug} cx={pick.x} cy={pick.y} r={12} className="v-chamber__ping v-chamber__ping--tap" aria-hidden="true" />}
      </svg>
      {pick && (
        <div key={pick.slug} className="v-chamber__pick" role="status">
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
