// Search matching and ranking for members and stocks. No "@/" imports here, so web/tests can load this file with Node.
//
// Each member or stock gets the strength of its best match, and results go strongest first, then most trades. Before,
// anything that contained the letters counted the same, so "ford" listed Hartford above Ford.

export interface MemberEntry { id: number; full_name: string; last_name?: string | null; trades: number; in_office?: boolean }
export interface StockEntry { ticker: string; name: string | null; trades: number }
/** `level` says how the match was made: whole words, letters inside a word, or a close spelling. */
export type Level = "word" | "inside" | "close";
export interface Hit<T> { row: T; score: number; level: Level }

const TITLES = new Set(["rep", "reps", "representative", "sen", "senator", "congressman", "congresswoman", "mr", "mrs", "ms", "dr"]);
/** Everyday names that aren't in the company's registered name. */
const ALIASES: Record<string, string[]> = {
  google: ["GOOGL", "GOOG"], youtube: ["GOOGL", "GOOG"], facebook: ["META"], instagram: ["META"], whatsapp: ["META"],
};

/** Lower case, no accents, no apostrophes or dots, everything else that isn't a letter or digit is a space. */
export function normalize(s: string | null | undefined): string {
  return (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/['\u2018\u2019`.]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}
export const words = (s: string | null | undefined): string[] => normalize(s).split(" ").filter(Boolean);
const squash = (s: string | null | undefined) => normalize(s).replace(/ /g, "");

/** The words of a member search, without a title in front ("Sen. Scott" is "scott"). */
export function memberWords(q: string): string[] {
  const w = words(q);
  const kept = w.filter((x) => !TITLES.has(x));
  return kept.length ? kept : w;
}

/** Every search word starts a different word of the name. */
function startsWords(tokens: string[], name: string[]): boolean {
  const left = [...name];
  // Longest first, so "j" can't take the word that "johnson" needs.
  return [...tokens].sort((a, b) => b.length - a.length).every((t) => {
    const i = left.findIndex((n) => n.startsWith(t));
    if (i < 0) return false;
    left.splice(i, 1);
    return true;
  });
}
const wholeWords = (tokens: string[], name: string[]) => tokens.every((t) => name.includes(t));

/** Edits (letters added, dropped, changed or swapped) between two words, giving up above `max`. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2: number[] = [], prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + same);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], prev2[j - 2] + 1);
    }
    if (Math.min(...cur) > max) return max + 1;
    prev2 = prev; prev = cur;
  }
  return prev[b.length];
}
/** Short words must be right; one slip is allowed from 4 letters and two from 8. */
const slips = (t: string) => (t.length >= 8 ? 2 : t.length >= 4 ? 1 : 0);
const closeWords = (tokens: string[], name: string[]) =>
  tokens.some((t) => slips(t) > 0) && tokens.every((t) => name.some((n) => editDistance(t, n, slips(t)) <= slips(t)));

function sorted<T extends { trades: number }>(hits: Hit<T>[], tie: (a: T, b: T) => number): Hit<T>[] {
  return hits.sort((a, b) => b.score - a.score || b.row.trades - a.row.trades || tie(a.row, b.row));
}
/** Close spellings only when nothing matched as typed. */
function withClose<T extends { trades: number }>(hits: Hit<T>[], rows: T[], tokens: string[], nameOf: (r: T) => string[], tie: (a: T, b: T) => number): Hit<T>[] {
  if (hits.length) return sorted(hits, tie);
  return sorted(rows.filter((r) => closeWords(tokens, nameOf(r))).map((row) => ({ row, score: 10, level: "close" as const })), tie);
}

export function rankMembers<T extends MemberEntry>(q: string, rows: T[]): Hit<T>[] {
  const tokens = memberWords(q);
  if (!tokens.length) return [];
  const phrase = tokens.join(" "), solid = tokens.join("");
  const hits: Hit<T>[] = [];
  for (const row of rows) {
    const name = words(row.full_name), full = name.join(" "), last = normalize(row.last_name) || name[name.length - 1] || "";
    let score = 0, level: Level = "word";
    if (full === phrase) score = 100;
    else if (last === phrase || last.replace(/ /g, "") === solid) score = 90;
    else if (wholeWords(tokens, name)) score = tokens.length > 1 ? 85 : 70;
    else if (last.startsWith(phrase)) score = 65;
    else if (startsWords(tokens, name)) score = 60;
    else if (phrase.length >= 3 && full.includes(phrase)) { score = 30; level = "inside"; }
    if (score) hits.push({ row, score, level });
  }
  return withClose(hits, rows, tokens, (r) => words(r.full_name), (a, b) => Number(!!b.in_office) - Number(!!a.in_office) || a.full_name.localeCompare(b.full_name));
}

export function rankStocks<T extends StockEntry>(q: string, rows: T[]): Hit<T>[] {
  const tokens = words(q);
  if (!tokens.length) return [];
  const phrase = tokens.join(" "), solid = tokens.join("");
  const alias = ALIASES[phrase] || [];
  const hits: Hit<T>[] = [];
  for (const row of rows) {
    const tick = squash(row.ticker), name = words(row.name).filter((w, i) => i > 0 || w !== "the"), full = name.join(" ");
    let score = 0, level: Level = "word";
    if (tick === solid) score = 100;
    else if (alias.includes(row.ticker)) score = 95;
    else if (full === phrase) score = 90;
    // "Ford" is the first whole word of Ford Motor Company.
    else if (full.startsWith(phrase + " ")) score = 85;
    else if (full.startsWith(phrase)) score = 75;
    else if (tick.startsWith(solid)) score = 70;
    else if (wholeWords(tokens, name)) score = 65;
    else if (startsWords(tokens, name)) score = 60;
    // "JP Morgan" for JPMorgan, "Coca cola" however it's written.
    else if (solid.length >= 4 && name.join("").startsWith(solid)) score = 60;
    else if (phrase.length >= 3 && full.includes(phrase)) { score = 30; level = "inside"; }
    if (score) hits.push({ row, score, level });
  }
  return withClose(hits, rows, tokens, (r) => words(r.name), (a, b) => a.ticker.localeCompare(b.ticker));
}

export interface FeedMatch {
  members: number[];
  tickers: string[];
  /** Patterns (word starts) that an asset without a ticker, such as a bond, must all match. Empty: don't look. */
  assetWords: string[];
  /** The names used when only a close spelling matched, to say so. */
  close: string[];
  /** Nothing matched on whole words or word starts. */
  weak: boolean;
}

/**
 * Which members and stocks a Trades search means. That list keeps the order the person chose, so weak matches can't be
 * ranked down; they're left out when a better kind of match exists. A search that is a ticker ("F") means that stock,
 * and members only when a whole word of their name is the same.
 */
export function feedMatch(q: string, members: MemberEntry[], stocks: StockEntry[]): FeedMatch {
  const m = rankMembers(q, members), s = rankStocks(q, stocks);
  const tokens = words(q);
  const exact = s.filter((h) => h.score === 100);
  if (exact.length) return { members: m.filter((h) => h.score >= 70 && h.level === "word").map((h) => h.row.id), tickers: exact.map((h) => h.row.ticker), assetWords: [], close: [], weak: false };
  // A member's whole name (the link on a member page) means that member alone.
  const named = m.filter((h) => h.score === 100);
  if (named.length) return { members: named.map((h) => h.row.id), tickers: [], assetWords: [], close: [], weak: false };
  for (const level of ["word", "inside"] as const) {
    const mm = m.filter((h) => h.level === level), ss = s.filter((h) => h.level === level);
    if (mm.length || ss.length) return { members: mm.map((h) => h.row.id), tickers: ss.map((h) => h.row.ticker), assetWords: tokens, close: [], weak: level === "inside" };
  }
  return { members: m.map((h) => h.row.id), tickers: s.map((h) => h.row.ticker), assetWords: tokens, weak: true,
    close: [...m.map((h) => h.row.full_name), ...s.map((h) => h.row.name || h.row.ticker)] };
}
