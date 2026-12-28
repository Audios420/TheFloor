// How each disclosure source fared on the last sync (kv 'sources', written by worker/floor/sources.py), and the plain
// lines the screens and the connector show when a chamber has no trades because of it. kv 'senate_file' is the last
// Senate trades file the owner uploaded and the worker loaded (Settings > Data and updates).
import { one } from "@/lib/db";
import { chamberNote, sourceLines, type SenateFile, type SourceState } from "./gapsCore";

export type Sources = Partial<Record<"House" | "Senate", SourceState>>;

export async function sources(): Promise<Sources> {
  const r = await one<{ value: Sources | null }>(`SELECT value FROM kv WHERE key = 'sources'`);
  return r?.value || {};
}

export async function senateFile(): Promise<SenateFile | null> {
  const r = await one<{ value: SenateFile | null }>(`SELECT value FROM kv WHERE key = 'senate_file'`);
  return r?.value?.loaded_at ? r.value : null;
}

/** The line for a Senate or House view, or null when that chamber's trades are loading normally. */
export async function chamberLine(chamber: "House" | "Senate"): Promise<string | null> {
  const [st, n, file] = await Promise.all([
    sources(),
    one<{ n: number }>(`SELECT count(*)::int AS n FROM trades t JOIN members m ON m.id = t.member_id WHERE m.chamber = $1`, [chamber]),
    chamber === "Senate" ? senateFile() : Promise.resolve(null),
  ]);
  return chamberNote(chamber, n?.n || 0, st[chamber], file);
}

/** Lines for every source that's failing, for the status banner and Settings > Data. */
export function sourceIssues(st: Sources, file?: SenateFile | null): string[] {
  return sourceLines(st, file);
}
