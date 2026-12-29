// Read-only MCP tools over the site's database. Every estimate is labeled as such.
import { analytics, one, ownerId, q } from "./db";
import { CHG_SQL, TRADE_COLS } from "./sql";
import { ANALYSIS_GUIDE, clusterBuys, memberAnalysisData } from "./analysis";
import { SITE_NAME } from "./site";
import { MIN_RANKED, parseHorizon, trackRecords } from "./signals";
import { V2_TOOLS } from "./mcp-v2";
import { attachFlags } from "./v2/flags";
import { flagText, type TradeFlag } from "@/components/v2/flags";
import { chamberLine } from "./v2/sources";

type Json = Record<string, unknown>;
interface Tool {
  name: string;
  description: string;
  inputSchema: Json;
  run: (a: any) => Promise<unknown>;
}

const NOTE = "Estimates from disclosed ranges. Trades with source \"ocr\" were read by OCR from scanned paper filings and may contain reading errors. Data from public STOCK Act disclosures. Not investment advice.";
const clamp = (n: unknown, lo: number, hi: number, d: number) => Math.min(hi, Math.max(lo, Number.isFinite(Number(n)) ? Number(n) : d));

async function findMember(name: string) {
  const s = String(name || "").trim().toLowerCase();
  if (!s) throw new Error("member is required");
  return one(`
    SELECT m.id, m.slug, m.full_name, m.party, m.state, m.district, m.chamber, m.in_office
    FROM members m WHERE m.slug = $1 OR lower(m.full_name) LIKE $2
    ORDER BY (m.slug = $1) DESC, (SELECT count(*) FROM trades t WHERE t.member_id = m.id) DESC LIMIT 1`,
    [s, "%" + s + "%"]);
}

export const TOOLS: Tool[] = [
  {
    name: "latest_trades",
    description: "Latest congressional stock trade disclosures, newest disclosure first, with any context flags. Optional search (member name, ticker or company) and filter.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Member name, ticker or company" },
        filter: { type: "string", enum: ["all", "buy", "sell", "senate", "house", "big"], description: "big = over $50K" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
      },
    },
    run: async (a) => {
      const where = ["t.disclosure_date IS NOT NULL"];
      const params: unknown[] = [];
      const f = a.filter || "all";
      if (f === "buy" || f === "sell") where.push(`t.type = '${f}'`);
      if (f === "senate") where.push("m.chamber = 'Senate'");
      if (f === "house") where.push("m.chamber = 'House'");
      if (f === "big") where.push("t.amount_low > 50000");
      if (a.query) {
        params.push(String(a.query).toUpperCase(), "%" + String(a.query).toLowerCase() + "%");
        where.push(`(t.ticker = $1 OR lower(m.full_name) LIKE $2 OR lower(coalesce(s.name, t.asset)) LIKE $2)`);
      }
      params.push(clamp(a.limit, 1, 100, 20));
      const rows = await q(`SELECT ${TRADE_COLS}, ${CHG_SQL} FROM trades t JOIN members m ON m.id = t.member_id
        LEFT JOIN securities s ON s.ticker = t.ticker
        WHERE ${where.join(" AND ")} ORDER BY t.disclosure_date DESC, t.id DESC LIMIT $${params.length}`, params);
      const flagged = await attachFlags(rows);
      const data_note = f === "senate" || f === "house" ? await chamberLine(f === "senate" ? "Senate" : "House") : null;
      return { ...(data_note ? { data_note } : {}), trades: flagged.map((r) => ({ ...r, flags: r.flags.map((f: TradeFlag) => ({ kind: f.kind, text: flagText(f) })), pct_since_trade: r.chg, pct_since_disclosure: r.chg_disc, spy_since_disclosure: r.spy_disc,
        chg: undefined, chg_disc: undefined, spy_disc: undefined })), note: NOTE };
    },
  },
  {
    name: "search_members",
    description: "Find members of Congress by name. Returns slug, party, state, chamber and trade count.",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    run: async (a) => ({
      members: await q(`SELECT m.slug, m.full_name, m.party, m.state, m.chamber, m.in_office,
          (SELECT count(*)::int FROM trades t WHERE t.member_id = m.id) AS trades
        FROM members m WHERE lower(m.full_name) LIKE $1 ORDER BY trades DESC LIMIT 15`, ["%" + String(a.query || "").toLowerCase() + "%"]),
    }),
  },
  {
    name: "member_profile",
    description: "A member's committees, estimated portfolio and returns vs the S&P 500, top holdings, sectors, committee overlap and recent trades.",
    inputSchema: {
      type: "object",
      properties: { member: { type: "string", description: "Name or slug, e.g. 'Nancy Pelosi'" }, history_limit: { type: "integer", default: 20, maximum: 150 } },
      required: ["member"],
    },
    run: async (a) => {
      const m = await findMember(a.member);
      if (!m) throw new Error(`No member matches "${a.member}"`);
      const committees = await q(`SELECT c.name, mc.role FROM member_committees mc JOIN committees c ON c.id = mc.committee_id WHERE mc.member_id = $1`, [m.id]);
      const p = await analytics<any>(`/member/${m.id}`);
      return {
        member: m, committees,
        estimates: {
          portfolio_low: p.est_low, portfolio_high: p.est_high, return_pct: p.ret, sp500_pct: p.spy,
          holdings: p.holdings, sectors: p.sectors, sector_basis: p.sector_basis, committee_overlap: p.overlap,
        },
        trades_12m: p.trades_12m, avg_filing_lag_days: p.avg_lag, late_filings_12m: p.late_12m,
        history: (p.history || []).slice(0, clamp(a.history_limit, 1, 150, 20)),
        priced_as_of: p.as_of, note: NOTE,
      };
    },
  },
  {
    name: "analyze_member",
    description: "Use this when asked to analyze a member of Congress, summarize their trading, or find opportunities from their trades. " +
      "Returns everything needed in one call: committees, estimated returns vs the S&P 500, holdings, sectors, committee overlap, filing lag " +
      "and late filings, cluster buys (other members buying the same ticker within 30 days), a summary of every ticker traded and the recent " +
      "trades, plus instructions for writing the analysis. Follow the returned instructions.",
    inputSchema: {
      type: "object",
      properties: { member: { type: "string", description: "Name or slug, e.g. 'Nancy Pelosi'" } },
      required: ["member"],
    },
    run: async (a) => {
      const m = await findMember(a.member);
      if (!m) throw new Error(`No member matches "${a.member}". Try search_members.`);
      return { instructions: ANALYSIS_GUIDE, ...(await memberAnalysisData(m)), note: NOTE };
    },
  },
  {
    name: "cluster_buys",
    description: "Tickers that several members of Congress bought within the same 30 days, with at least one buy disclosed recently. " +
      "Shows members, party split (bipartisan or not), combined amount range, dates and % change since the latest disclosure. " +
      "Use it to find what Congress is buying together across all members.",
    inputSchema: {
      type: "object",
      properties: {
        min_members: { type: "integer", default: 3, minimum: 2, maximum: 10, description: "Distinct members needed for a cluster" },
        disclosed_within_days: { type: "integer", default: 60, minimum: 7, maximum: 365, description: "At least one buy disclosed this recently" },
        limit: { type: "integer", default: 25, maximum: 100 },
      },
    },
    run: async (a) => ({
      clusters: await clusterBuys(clamp(a.min_members, 2, 10, 3), clamp(a.disclosed_within_days, 7, 365, 60), clamp(a.limit, 1, 100, 25)),
      note: NOTE,
    }),
  },
  {
    name: "top_traders",
    description: "Members ranked by how their stock buys did for someone who copied them on the DISCLOSURE date: excess return vs " +
      `the S&P 500 after 30, 90 or 180 days, hit rate, and a shrunk score (mean * n / (n + 10)). Members need ${MIN_RANKED}+ measured buys ` +
      "to be ranked (ranked: false otherwise). Options are excluded.",
    inputSchema: {
      type: "object",
      properties: {
        horizon_days: { type: "integer", enum: [30, 90, 180], default: 90 },
        limit: { type: "integer", default: 25, maximum: 100 },
      },
    },
    run: async (a) => ({
      horizon_days: parseHorizon(a.horizon_days),
      members: await trackRecords(parseHorizon(a.horizon_days), clamp(a.limit, 1, 100, 25)),
      note: "Excess returns are in percentage points vs SPY, entering at the first close on/after disclosure. " + NOTE,
    }),
  },
  {
    name: "leaderboard",
    description: "Rank members: best estimated returns, most active, latest filers or biggest trades, over 3M or 1Y.",
    inputSchema: {
      type: "object",
      properties: {
        ranking: { type: "string", enum: ["ret", "active", "latest", "big"], default: "ret" },
        period: { type: "string", enum: ["3M", "1Y"], default: "1Y" },
        limit: { type: "integer", default: 15, maximum: 100 },
      },
    },
    run: async (a) => {
      const order = { ret: "s.est_return DESC NULLS LAST", active: "s.trades DESC", latest: "s.last_filed DESC NULLS LAST", big: "s.biggest_low DESC NULLS LAST" }[a.ranking as string] || "s.est_return DESC NULLS LAST";
      const filter = { ret: "s.est_return IS NOT NULL", active: "s.trades > 0", latest: "s.last_filed IS NOT NULL", big: "s.biggest_low IS NOT NULL" }[a.ranking as string] || "s.est_return IS NOT NULL";
      const rows = await q(`SELECT m.slug, m.full_name, m.party, m.state, m.chamber, round(s.est_return::numeric, 2) AS est_return_pct,
          round(s.spy_return::numeric, 2) AS sp500_pct, s.trades, s.last_filed, s.biggest_low, s.biggest_high
        FROM member_stats s JOIN members m ON m.id = s.member_id WHERE s.period = $1 AND ${filter} ORDER BY ${order} LIMIT $2`,
        [a.period === "3M" ? "3M" : "1Y", clamp(a.limit, 1, 100, 15)]);
      return { rows, note: NOTE };
    },
  },
  {
    name: "stock_activity",
    description: "Congressional activity in one ticker: latest price, buys vs sells in the last 90 days by chamber, and recent trades.",
    inputSchema: { type: "object", properties: { ticker: { type: "string" } }, required: ["ticker"] },
    run: async (a) => {
      const t = String(a.ticker || "").toUpperCase().trim();
      const [sec, price, counts, trades] = await Promise.all([
        one(`SELECT name, sector, industry FROM securities WHERE ticker = $1`, [t]),
        one(`SELECT d, round(close::numeric, 2) AS close FROM prices WHERE ticker = $1 ORDER BY d DESC LIMIT 1`, [t]),
        q(`SELECT m.chamber, count(*) FILTER (WHERE t.type='buy')::int AS buys, count(*) FILTER (WHERE t.type='sell')::int AS sells
           FROM trades t JOIN members m ON m.id = t.member_id WHERE t.ticker = $1 AND t.trade_date >= current_date - 90 GROUP BY 1`, [t]),
        q(`SELECT t.type, t.amount_low, t.amount_high, t.trade_date, t.disclosure_date, t.owner, m.full_name, m.party, m.state, m.chamber
           FROM trades t JOIN members m ON m.id = t.member_id WHERE t.ticker = $1 ORDER BY t.trade_date DESC NULLS LAST LIMIT 25`, [t]),
      ]);
      return { ticker: t, security: sec, latest_price: price, last_90_days: counts, recent_trades: trades, note: NOTE };
    },
  },
  {
    name: "my_alerts",
    description: `Your ${SITE_NAME} alert notifications (newest first), plus followed members and watched tickers.`,
    inputSchema: { type: "object", properties: { unread_only: { type: "boolean", default: false }, limit: { type: "integer", default: 20, maximum: 100 } } },
    run: async (a) => {
      const uid = await ownerId();
      const [notifications, follows, watches] = await Promise.all([
        q(`SELECT kind, title, body, created_at, read_at IS NOT NULL AS read FROM notifications WHERE user_id = $1 ${a.unread_only ? "AND read_at IS NULL" : ""}
           ORDER BY created_at DESC LIMIT $2`, [uid, clamp(a.limit, 1, 100, 20)]),
        q(`SELECT m.full_name, m.chamber, f.bell FROM follows f JOIN members m ON m.id = f.member_id WHERE f.user_id = $1`, [uid]),
        q(`SELECT ticker, enabled FROM ticker_watches WHERE user_id = $1`, [uid]),
      ]);
      return { notifications, follows, watches };
    },
  },
  {
    name: "my_portfolios",
    description: "Your paper-trading mirrors: virtual amount, current simulated value and return from disclosure dates vs the member's return from trade dates.",
    inputSchema: { type: "object", properties: {} },
    run: async () => {
      const uid = await ownerId();
      const rows = await q(`SELECT p.id, p.amount, p.start_date, p.active, p.paused_at, m.id AS member_id, m.full_name, m.chamber
        FROM paper_portfolios p JOIN members m ON m.id = p.member_id WHERE p.user_id = $1 ORDER BY p.created_at DESC`, [uid]);
      const out = await Promise.all(rows.map(async (r) => {
        const qs = new URLSearchParams({ member_id: String(r.member_id), amount: String(r.amount), start: r.start_date });
        if (r.paused_at) qs.set("paused_at", r.paused_at);
        const sim = await analytics<any>(`/mirror?${qs}`).catch(() => null);
        return { ...r, value: sim?.value, return_pct: sim?.ret, member_return_from_trade_dates_pct: sim?.member_ret, sp500_pct: sim?.spy_ret, trades_copied: sim?.copied };
      }));
      return { portfolios: out, note: "Paper trading only. " + NOTE };
    },
  },
  ...V2_TOOLS,
];

/** MCP prompts: shown in claude.ai's "+" menu for this connector. */
export const PROMPTS = [
  {
    name: "analyze-member",
    title: "Analyze a member of Congress",
    description: "Summary of a member's trading, track record, signals and potential opportunities to research.",
    arguments: [{ name: "member", description: "Name, e.g. Nancy Pelosi", required: true }],
    text: (args: Record<string, string>) =>
      `Use the ${SITE_NAME} analyze_member tool for "${args.member || ""}" and write the analysis it describes: a summary, trading style, ` +
      `track record vs the S&P 500, notable signals, potential opportunities to research (with why, risks and conviction), and caveats.`,
  },
  {
    name: "congress-opportunities",
    title: "What is Congress buying together?",
    description: "Cluster buys across all members, and which ones look worth researching.",
    arguments: [],
    text: () =>
      `Use the ${SITE_NAME} cluster_buys tool, then analyze_member for the two or three members behind the most notable clusters. ` +
      "Tell me which tickers look worth researching and why, with risks, how much each has already moved since disclosure, and caveats. " +
      "Estimates come from disclosed ranges; this is research, not investment advice.",
  },
];
