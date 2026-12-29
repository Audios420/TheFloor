// Lines for the Data sync panel in Settings: how long the last sync took and where the time went, and what the
// background readers are doing: scanned filings (worker/floor/scans.py) and outside sites (worker/floor/outside.py). No imports, so web/tests can load it.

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

export interface OutsideSites { running: boolean; sites?: Record<string, { behind?: string[]; left?: number } | null> | null }

// In the order they're listed.
const OUTSIDE: [step: string, name: string][] = [["hearings", "committee hearings"], ["donors", "company PAC gifts"], ["lobbying", "lobbying reports"],
  ["contracts", "government contracts"], ["insiders", "insider purchases"], ["calls", "shareholder calls"], ["financials", "company finances"]];

/** Which outside sites still have a backlog, or null before the background reader's first run. */
export function outsideLine(o: OutsideSites | null | undefined): string | null {
  const sites = o?.sites ? Object.values(o.sites).filter((s) => !!s) : [];
  if (!sites.length) return o?.running ? "Reading hearings, donors, lobbying, contracts and SEC filings in the background." : null;
  const behind = new Set(sites.flatMap((s) => s!.behind ?? []));
  const left = o!.sites!.hearings?.left ?? 0;
  const names = OUTSIDE.filter(([k]) => behind.has(k))
    .map(([k, name]) => (k === "hearings" && left ? `${name} (${left.toLocaleString("en-US")} left)` : name));
  if (!names.length) return "Hearings, donors, lobbying, contracts and SEC filings: no backlog left to read.";
  const list = names.length < 2 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `Still catching up in the background: ${list}. Older trades get their flags as this fills in.`;
}
