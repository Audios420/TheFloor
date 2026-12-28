// Daily candles with volume underneath, earnings report dates as dashed lines, and members' trades as dots on the day
// each trade became public. Days without an open/high/low (older rows) draw as a short tick at the close.
export interface Candle { d: string; close: number; open: number | null; high: number | null; low: number | null; volume: number | null }
export interface CandleDot { i: number; kind: "buy" | "sell"; label?: string }

export default function CandleChart({ rows, dots = [], earnings = [], label }: { rows: Candle[]; dots?: CandleDot[]; earnings?: string[]; label: string }) {
  const W = 320, PH = 150, VH = 34, GAP = 6, H = PH + GAP + VH;
  if (rows.length < 2) return <p className="v-muted v-chart__empty">Not enough data to draw this chart yet.</p>;
  const hi = rows.map((r) => r.high ?? r.close), lo = rows.map((r) => r.low ?? r.close);
  const mx = Math.max(...hi), mn = Math.min(...lo), span = mx - mn || 1;
  const n = rows.length, step = W / n, body = Math.max(1, Math.min(7, step * 0.62));
  const X = (i: number) => step * i + step / 2;
  const Y = (v: number) => 6 + (1 - (v - mn) / span) * (PH - 12);
  const vmax = Math.max(1, ...rows.map((r) => r.volume || 0));
  const hasVol = rows.some((r) => r.volume);
  const eIdx = earnings.map((e) => ({ e, i: rows.findIndex((r) => r.d >= e) })).filter((x) => x.i >= 0 && rows[0].d <= x.e);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="v-chart v-candles" role="img" aria-label={label} preserveAspectRatio="none">
      {[0.25, 0.5, 0.75].map((f) => <line key={f} x1="0" x2={W} y1={PH * f} y2={PH * f} className="v-chart__grid" />)}
      {eIdx.map(({ e, i }) => (
        <g key={e} className="v-candles__earn">
          <line x1={X(i)} x2={X(i)} y1={0} y2={PH} />
          <title>{`Earnings report filed ${e}`}</title>
        </g>
      ))}
      {rows.map((r, i) => {
        const up = r.open === null ? true : r.close >= r.open;
        const cls = up ? "v-candles__up" : "v-candles__down";
        const x = X(i);
        if (r.open === null || r.high === null || r.low === null) {
          return <line key={r.d} x1={x - body / 2} x2={x + body / 2} y1={Y(r.close)} y2={Y(r.close)} className={`v-candles__tick ${cls}`} />;
        }
        const top = Y(Math.max(r.open, r.close)), bot = Y(Math.min(r.open, r.close));
        return (
          <g key={r.d} className={cls}>
            <line x1={x} x2={x} y1={Y(r.high)} y2={Y(r.low)} className="v-candles__wick" />
            <rect x={x - body / 2} y={top} width={body} height={Math.max(0.8, bot - top)} rx={0.6} />
          </g>
        );
      })}
      {hasVol && rows.map((r, i) => {
        if (!r.volume) return null;
        const h = (r.volume / vmax) * VH;
        const up = r.open === null ? true : r.close >= r.open;
        return <rect key={"v" + r.d} x={X(i) - body / 2} y={H - h} width={body} height={h} className={`v-candles__vol ${up ? "v-candles__up" : "v-candles__down"}`} />;
      })}
      {dots.filter((d) => d.i >= 0 && d.i < n).map((d, k) => (
        <circle key={k} cx={X(d.i)} cy={Y(rows[d.i].close)} r={3.8} className={`v-chart__dot ${d.kind}`}><title>{d.label}</title></circle>
      ))}
    </svg>
  );
}
