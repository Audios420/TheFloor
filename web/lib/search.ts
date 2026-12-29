// Search over members and traded stocks, shared by the search boxes, the Trades list, its CSV and the connector.
// The two lists are small (hundreds of members, a few thousand stocks), so they're kept in memory for a minute and
// ranked in searchCore.ts.
import { q } from "./db";
import { feedMatch, rankMembers, rankStocks, type FeedMatch } from "./searchCore";

export interface MemberRow { id: number; slug: string; full_name: string; last_name: string | null; party: string | null; state: string | null; district: number | null;
  chamber: string; in_office: boolean; trades: number }
export interface StockRow { ticker: string; name: string | null; trades: number; last: string | null }

const KEEP_MS = 60_000;
let held: { at: number; load: Promise<{ members: MemberRow[]; stocks: StockRow[] }> } | null = null;

async function read() {
  const [members, stocks] = await Promise.all([
    q<MemberRow>(`SELECT m.id, m.slug, m.full_name, m.last_name, m.party, m.state, m.district, m.chamber, m.in_office, coalesce(n.n, 0)::int AS trades
       FROM members m LEFT JOIN (SELECT member_id, count(*) AS n FROM trades GROUP BY member_id) n ON n.member_id = m.id`),
    q<StockRow>(`SELECT x.ticker, coalesce(s.name, x.asset) AS name, x.trades, x.last
       FROM (SELECT ticker, max(asset) AS asset, count(*)::int AS trades, max(disclosure_date) AS last FROM trades WHERE ticker IS NOT NULL GROUP BY ticker) x
       LEFT JOIN securities s ON s.ticker = x.ticker`),
  ]);
  return { members, stocks };
}
function lists() {
  if (!held || Date.now() - held.at > KEEP_MS) {
    const mine = { at: Date.now(), load: read() };
    held = mine;
    // A failed read isn't kept: the next search asks again.
    mine.load.catch(() => { if (held === mine) held = null; });
  }
  return held.load;
}

/** Members matching a name, best match first. `close` is true when only near spellings matched. */
export async function searchMembers(query: string, limit: number) {
  const hits = rankMembers(query, (await lists()).members);
  return { members: hits.slice(0, limit).map((h) => h.row), close: hits[0]?.level === "close" };
}
/** Traded stocks matching a ticker or company, best match first. */
export async function searchStocks(query: string, limit: number) {
  const hits = rankStocks(query, (await lists()).stocks);
  return { stocks: hits.slice(0, limit).map((h) => h.row), close: hits[0]?.level === "close" };
}
/** One member by slug, else the best match for a name. Never a guess at a misspelling: the caller says it found nobody. */
export async function findMember(name: unknown): Promise<MemberRow | null> {
  const s = String(name || "").trim();
  if (!s) throw new Error("member is required");
  const { members } = await lists();
  return members.find((m) => m.slug === s.toLowerCase()) || rankMembers(s, members).find((h) => h.level !== "close")?.row || null;
}

export async function matchFeed(query: string): Promise<FeedMatch> {
  const { members, stocks } = await lists();
  const m = feedMatch(query, members, stocks);
  if (!m.weak || !m.assetWords.length) return m;
  // "Treasury" is a word in bond names, which have no ticker: that beats letters inside a name or a near spelling.
  const [bond] = await q(`SELECT 1 FROM trades t WHERE t.ticker IS NULL AND t.asset ~* ALL($1::text[]) LIMIT 1`, [m.assetWords.map(startOfWord)]);
  return bond ? { ...m, members: [], tickers: [], close: [] } : m;
}
/** normalize() leaves only letters and digits in search words, so they're safe inside a pattern. */
const startOfWord = (w: string) => "\\m" + w;

/** Said above the Trades list when only a near spelling matched. */
export async function closeNote(query: string): Promise<string | null> {
  if (!query) return null;
  const { close } = await matchFeed(query);
  if (!close.length) return null;
  return `Nothing matches "${query}" as typed. Showing ${close.slice(0, 3).join(", ")}${close.length > 3 ? ` and ${close.length - 3} more` : ""}.`;
}
/** The WHERE condition for a search over trades (alias t), adding its values to `params`. */
export async function feedSearchSql(query: string, params: unknown[]): Promise<string> {
  const m = await matchFeed(query);
  params.push(m.members, m.tickers);
  const parts = [`t.member_id = ANY($${params.length - 1}::int[])`, `t.ticker = ANY($${params.length}::text[])`];
  if (m.assetWords.length) {
    params.push(m.assetWords.map(startOfWord));
    parts.push(`(t.ticker IS NULL AND t.asset ~* ALL($${params.length}::text[]))`);
  }
  return `(${parts.join(" OR ")})`;
}
