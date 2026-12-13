"use client";
// Chart.js styled like the mockup's Hark chart theme (white story line, grey comparison, no built-in animation:
// GSAP draws lines in by clipping the canvas).
import { useEffect, useRef } from "react";
import {
  BarController, BarElement, CategoryScale, Chart, Filler, LinearScale, LineController, LineElement, PointElement, Tooltip,
  type Plugin,
} from "chart.js";
import { drawIn } from "@/lib/motion";

Chart.register(LineController, LineElement, PointElement, LinearScale, CategoryScale, BarController, BarElement, Filler, Tooltip);

const SANS = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", system-ui, sans-serif';
const MONO = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace';
const INK = "#f5f5f7", INK2 = "rgba(245,245,247,0.5)", GRID = "rgba(245,245,247,0.07)", REF = "rgba(245,245,247,0.14)";

Chart.defaults.font.family = SANS;
Chart.defaults.font.size = 12;
Chart.defaults.color = INK2;
Chart.defaults.borderColor = GRID;
Chart.defaults.animation = false;
Chart.defaults.maintainAspectRatio = false;
Object.assign(Chart.defaults.plugins.tooltip, {
  backgroundColor: INK, titleColor: "#1d1d1f", bodyColor: "#1d1d1f", cornerRadius: 8, padding: 10,
  titleFont: { family: SANS, size: 12, weight: "500" }, bodyFont: { family: MONO, size: 12 }, displayColors: true, boxPadding: 4,
});

const baseline: Plugin = {
  id: "frBaseline",
  afterDatasetsDraw(chart) {
    const y = chart.scales.y, a = chart.chartArea;
    if (!y || !a || (chart.options.scales?.y as any)?.display === false) return;
    const at = y.min <= 0 && y.max >= 0 ? y.getPixelForValue(0) : a.bottom;
    const c = chart.ctx;
    c.save(); c.strokeStyle = REF; c.lineWidth = 1; c.beginPath();
    c.moveTo(a.left, Math.round(at) + 0.5); c.lineTo(a.right, Math.round(at) + 0.5); c.stroke(); c.restore();
  },
};

const barValues: Plugin = {
  id: "frBarValues",
  afterDatasetsDraw(chart) {
    if ((chart.config as any).type !== "bar") return;
    const c = chart.ctx;
    c.save(); c.font = `12px ${MONO}`; c.fillStyle = INK2; c.textAlign = "center"; c.textBaseline = "bottom";
    chart.data.datasets.forEach((ds, i) => {
      chart.getDatasetMeta(i).data.forEach((el: any, j) => {
        const v = ds.data[j] as number;
        if (v) c.fillText(String(v), el.x, el.y - 3);
      });
    });
    c.restore();
  },
};

function useChart(make: (el: HTMLCanvasElement) => Chart, update: (ch: Chart) => void, deps: unknown[], draw: boolean) {
  const ref = useRef<HTMLCanvasElement>(null);
  const ch = useRef<Chart | null>(null);
  useEffect(() => {
    if (!ref.current) return;
    ch.current = make(ref.current);
    return () => { ch.current?.destroy(); ch.current = null; };
  }, []); // eslint-disable-line
  useEffect(() => {
    if (!ch.current) return;
    update(ch.current);
    ch.current.update();
    if (draw) drawIn(ref.current);
  }, deps); // eslint-disable-line
  return ref;
}

export function LineVsSpy({ labels, a, b, aLabel, ariaLabel, drawKey }: {
  labels: string[]; a: number[]; b: number[]; aLabel: string; ariaLabel: string; drawKey: string;
}) {
  const ref = useChart(
    (el) => new Chart(el, {
      type: "line",
      data: { labels: [], datasets: [
        { label: aLabel, data: [], borderColor: INK, borderWidth: 2, pointRadius: 0, cubicInterpolationMode: "monotone", pointHoverRadius: 4 },
        { label: "S&P 500", data: [], borderColor: INK2, borderWidth: 1.5, pointRadius: 0, cubicInterpolationMode: "monotone", pointHoverRadius: 4 },
      ] },
      options: {
        interaction: { mode: "index", intersect: false },
        scales: {
          x: { grid: { display: false }, border: { display: false }, ticks: { maxTicksLimit: 4, maxRotation: 0, autoSkip: true, padding: 8 } },
          y: { grid: { color: GRID, drawTicks: false }, border: { display: false }, ticks: { maxTicksLimit: 5, padding: 8, font: { family: MONO, size: 12 } } },
        },
        plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label} ${(c.raw as number).toFixed(1)}` } } },
      },
      plugins: [baseline],
    }),
    (ch) => {
      ch.data.labels = labels;
      ch.data.datasets[0].data = a;
      ch.data.datasets[0].label = aLabel;
      ch.data.datasets[1].data = b;
    },
    [drawKey, labels.length, a[a.length - 1]],
    true,
  );
  return <div className="x-cv"><canvas ref={ref} role="img" aria-label={ariaLabel} /></div>;
}

export function Spark({ data, ariaLabel, drawKey }: { data: number[]; ariaLabel: string; drawKey: string }) {
  const ref = useChart(
    (el) => new Chart(el, {
      type: "line",
      data: { labels: [], datasets: [{ data: [], borderColor: INK, borderWidth: 1.5, pointRadius: 0, cubicInterpolationMode: "monotone", fill: true,
        backgroundColor: (ctx) => {
          const { chart } = ctx;
          const a = chart.chartArea;
          if (!a) return "rgba(245,245,247,0.08)";
          const gr = chart.ctx.createLinearGradient(0, a.top, 0, a.bottom);
          gr.addColorStop(0, "rgba(245,245,247,0.16)"); gr.addColorStop(1, "rgba(245,245,247,0)");
          return gr;
        } }] },
      options: { scales: { x: { display: false }, y: { display: false } }, plugins: { tooltip: { enabled: false } } },
    }),
    (ch) => { ch.data.labels = data.map((_, i) => i); ch.data.datasets[0].data = data; },
    [drawKey, data.length, data[data.length - 1]],
    true,
  );
  return <div className="x-cv x-cv--sm"><canvas ref={ref} role="img" aria-label={ariaLabel} /></div>;
}

export function BuySellBars({ labels, buys, sells, ariaLabel }: { labels: string[]; buys: number[]; sells: number[]; ariaLabel: string }) {
  const ref = useChart(
    (el) => new Chart(el, {
      type: "bar",
      data: { labels: [], datasets: [
        { label: "Buys", data: [], backgroundColor: "#30D158", borderRadius: 3 },
        { label: "Sells", data: [], backgroundColor: "#FF453A", borderRadius: 3 },
      ] },
      options: {
        layout: { padding: { top: 16 } },
        scales: {
          x: { grid: { display: false }, border: { display: false }, ticks: { maxRotation: 0, autoSkip: true } },
          y: { beginAtZero: true, grid: { color: GRID, drawTicks: false }, border: { display: false }, ticks: { precision: 0, maxTicksLimit: 5, padding: 8, font: { family: MONO, size: 12 } } },
        },
      },
      plugins: [baseline, barValues],
    }),
    (ch) => { ch.data.labels = labels; ch.data.datasets[0].data = buys; ch.data.datasets[1].data = sells; },
    [labels.join(), buys.join(), sells.join()],
    false,
  );
  return <div className="x-cv"><canvas ref={ref} role="img" aria-label={ariaLabel} /></div>;
}
