// A two-line chart (main series in gold with a soft fill, comparison dashed) with optional event dots.
export interface Dot { i: number; kind: "buy" | "sell"; label?: string }

export default function LineChart({ a, b, dots = [], height = 160, label }: { a: number[]; b?: number[]; dots?: Dot[]; height?: number; label: string }) {
  const W = 320, H = height;
  const vals = a.concat(b || []).filter((v) => Number.isFinite(v));
  if (a.length < 2 || !vals.length) return <p className="v-muted v-chart__empty">Not enough data to draw this chart yet.</p>;
  const mn = Math.min(...vals), mx = Math.max(...vals);
  const span = mx - mn || 1;
  const X = (i: number, n: number) => (i / (n - 1)) * W;
  const Y = (v: number) => H - 8 - ((v - mn) / span) * (H - 16);
  const path = (arr: number[]) => arr.map((v, i) => `${i ? "L" : "M"}${X(i, arr.length).toFixed(1)} ${Y(v).toFixed(1)}`).join(" ");
  const area = `${path(a)} L${W} ${H} L0 ${H} Z`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="v-chart" role="img" aria-label={label} preserveAspectRatio="none">
      <defs>
        <linearGradient id="v-area" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#D4A64A" stopOpacity="0.32" />
          <stop offset="1" stopColor="#D4A64A" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[0.25, 0.5, 0.75].map((f) => <line key={f} x1="0" x2={W} y1={H * f} y2={H * f} className="v-chart__grid" />)}
      <path d={area} fill="url(#v-area)" className="v-chart__area" />
      {b && b.length > 1 && <path d={path(b)} className="v-chart__b" pathLength={1} />}
      <path d={path(a)} className="v-chart__a" pathLength={1} />
      {dots.filter((d) => d.i >= 0 && d.i < a.length).map((d, k) => (
        <circle key={k} cx={X(d.i, a.length)} cy={Y(a[d.i])} r={3.6} className={`v-chart__dot ${d.kind}`}><title>{d.label}</title></circle>
      ))}
    </svg>
  );
}
