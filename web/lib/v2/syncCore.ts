// Lines for the You screen's Data sync panel: how long the last sync took and where the time went, and what the
// background scan reader is doing (worker/floor/scans.py). No imports, so web/tests can load it.

export interface Scans { running: boolean; done?: number | null; total?: number | null; left?: number | null; finished_at?: string | null; refresh_due?: boolean; last?: { filings?: number; trades?: number } }

const mins = (s: number) => (s < 90 ? `${Math.max(1, Math.round(s))} sec` : `${Math.round(s / 60)} min`);
const AGGREGATE = "outside data (all, side by side)";

/** "Took 18 min. Longest: lobbying 9 min (alongside the rest), prices 4 min." or null without timings. */
export function timingLine(seconds: number | null | undefined, timings: Record<string, number> | null | undefined): string | null {
  if (!seconds || !timings) return null;
  const steps = Object.entries(timings)
    .filter(([k, v]) => k !== AGGREGATE && k !== "waiting for outside data" && v >= 5)
    .sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([k, v]) => `${k.startsWith("outside: ") ? k.slice(9) + " (alongside the rest)" : k} ${mins(v)}`);
  return `The last sync took ${mins(seconds)}.` + (steps.length ? ` Longest: ${steps.join(", ")}.` : "");
}

/** What the background scan reader is doing, or null when there's nothing to say. */
export function scansLine(s: Scans | null | undefined): string | null {
  if (!s) return null;
  if (s.running) {
    const round = s.total ? ` ${s.done ?? 0} of ${s.total} this round` : "";
    return `Reading scanned paper filings in the background:${round}${s.left ? `, ${s.left} left in all` : ""}.`;
  }
  if (s.left) return `${s.left} scanned paper filing${s.left === 1 ? "" : "s"} wait to be read. The background reader takes up to 40 every 30 minutes, apart from the sync.`;
  if (s.left === 0) return "Every scanned paper filing has been read.";
  return null;
}
