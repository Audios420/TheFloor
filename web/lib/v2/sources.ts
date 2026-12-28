// How each disclosure source fared on the last sync (kv 'sources', written by worker/floor/sources.py), and the plain
// lines the screens and the connector show when a chamber has no trades because of it.
import { one } from "@/lib/db";
import { chamberNote, type SourceState } from "./gapsCore";

export type Sources = Partial<Record<"House" | "Senate", SourceState>>;

export async function sources(): Promise<Sources> {
  const r = await one<{ value: Sources | null }>(`SELECT value FROM kv WHERE key = 'sources'`);
  return r?.value || {};
}

/** The line for a Senate or House view, or null when that chamber's trades are loading normally. */
export async function chamberLine(chamber: "House" | "Senate"): Promise<string | null> {
  const [st, n] = await Promise.all([
    sources(),
    one<{ n: number }>(`SELECT count(*)::int AS n FROM trades t JOIN members m ON m.id = t.member_id WHERE m.chamber = $1`, [chamber]),
  ]);
  return chamberNote(chamber, n?.n || 0, st[chamber]);
}

/** Lines for every source that's failing, for the status banner and Settings > Data. */
export function sourceIssues(st: Sources): string[] {
  const out: string[] = [];
  for (const name of ["House", "Senate"] as const) {
    const s = st[name];
    if (!s || s.ok) continue;
    const since = s.since ? ` since ${s.since.slice(0, 10)}` : "";
    out.push(s.refused
      ? `${name} trades aren't loading: the ${name}'s disclosure site is refusing this server${since}. Nothing on your side fixes this; the server asks once each sync.`
      : `${name} trades didn't load on the last sync${since}. The next sync tries again.`);
  }
  return out;
}
