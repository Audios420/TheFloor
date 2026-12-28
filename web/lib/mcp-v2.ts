// MCP tools for the v2 features: Floor Scores, context flags, account owners, money flow, options and company data.
// Read-only, like the tools in mcp.ts (paper_accounts reads paper trading; there is no tool that places an order). Each result says what its numbers can't show.
import { plan, type EventRow } from "./callsPlan";
import { one, ownerId, q } from "./db";
import { accountsFor, events, orders, spyNow, summary } from "./paper";
import { feedRows } from "./feed";
import { SCORE_NOTE, scoreContext } from "./v2/score";
import { withScores } from "./v2/withScores";
import { topScores } from "./v2/topScores";
import { attachFlags } from "./v2/flags";
import { moneyFlow } from "./v2/flow";
import { chamberLine } from "./v2/sources";
import { FLAG_CAVEAT, FLAG_LABEL, FLAGS_NOTE, flagText, type TradeFlag } from "@/components/v2/flags";

type Json = Record<string, unknown>;
export interface McpTool {
  name: string;
  description: string;
  inputSchema: Json;
  run: (a: any) => Promise<unknown>;
}

const NOTE = "Estimates from disclosed ranges. Data from public STOCK Act disclosures. Not investment advice.";
const clamp = (n: unknown, lo: number, hi: number, d: number) => Math.min(hi, Math.max(lo, Number.isFinite(Number(n)) ? Number(n) : d));
const FLAG_KINDS = Object.keys(FLAG_LABEL);

/** Flags in plain words, with the label, so a model never has to decode the detail JSON. */
function readableFlags(flags: TradeFlag[]) {
  return flags.map((f) => ({ kind: f.kind, label: FLAG_LABEL[f.kind] || f.kind, text: flagText(f), detail: f.detail }));
}

/** The caveats for the flag kinds that appear in a result, so every result carries what its flags can't show. */
function caveatsFor(rows: { flags?: TradeFlag[] }[]) {
  const kinds = new Set(rows.flatMap((r) => (r.flags || []).map((f) => f.kind)));
  return [...kinds].map((k) => FLAG_CAVEAT[k]).filter(Boolean);
}

function shape(rows: any[]) {
  return rows.map((r) => ({
    ...r,
    flags: readableFlags(r.flags || []),
    pct_since_trade: r.chg, pct_since_disclosure: r.chg_disc, spy_since_disclosure: r.spy_disc,
    chg: undefined, chg_disc: undefined, spy_disc: undefined,
  }));
}

export const V2_TOOLS: McpTool[] = [
  {
    name: "top_floor_scores",
    description: "Recent bullish buys (shares or calls) ranked by Floor Score (beta, 1-99), with the reasons behind each score " +
      "(cluster, top_trader, size, first_position, direct, committee, fast_filer, ran_up) and any context flags. " +
      "Use it to find the buys most worth researching right now. Context flags are shown but do not change the score. " +
      "Buys filed more than 90 days after the trade get no score and are left out (they are late filings, too old to act on). " +
      "A filing with many scored buys comes back once, for its best buy, with filing_group.count saying how many it holds.",
    inputSchema: {
      type: "object",
      properties: {
        disclosed_within_days: { type: "integer", minimum: 7, maximum: 120, default: 60 },
        min_score: { type: "integer", minimum: 1, maximum: 99, default: 50 },
        chamber: { type: "string", enum: ["all", "senate", "house"], default: "all" },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 15 },
      },
    },
    run: async (a) => {
      const days = clamp(a.disclosed_within_days, 7, 120, 60);
      const min = clamp(a.min_score, 1, 99, 50);
      const f = a.chamber === "senate" || a.chamber === "house" ? a.chamber : "all";
      // Every buy in the window is ranked; a filing with many scored buys comes back once, with filing_group.
      const scored = (await topScores({ f, days }))
        .filter((r) => r.floor_score! >= min)
        .slice(0, clamp(a.limit, 1, 50, 15));
      const withFlags = await attachFlags(scored);
      // When a chamber's trades aren't loading (the Senate's site refusing the server, say), the answer says so.
      const data_note = f === "all" ? null : await chamberLine(f === "senate" ? "Senate" : "House");
      return { trades: shape(withFlags), ...(data_note ? { data_note } : {}), score_note: SCORE_NOTE, flag_caveats: caveatsFor(withFlags), note: NOTE };
    },
  },
  {
    name: "flagged_trades",
    description: "Trades with context flags: timing or relationships worth a look, such as trading before a committee hearing " +
      "that names the company, before earnings, while company insiders bought, from a member whose campaign the company's PAC funds, " +
      "disclosed after the member's election, or before a jump in the company's lobbying or federal contracts. " +
      "Each flag comes with a plain sentence and a caveat saying what it can't show. Flags are not proof of inside knowledge.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["any", ...FLAG_KINDS], default: "any" },
        query: { type: "string", description: "Optional member name, ticker or company" },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
      },
    },
    run: async (a) => {
      const kind = FLAG_KINDS.includes(a.kind) ? a.kind : null;
      const limit = clamp(a.limit, 1, 50, 20);
      const rows = await feedRows({ f: "flagged", sort: "new", query: String(a.query || "").trim().slice(0, 60), limit: kind ? 400 : limit, offset: 0 });
      let withFlags = await attachFlags(rows);
      if (kind) withFlags = withFlags.filter((r) => r.flags.some((f: TradeFlag) => f.kind === kind));
      withFlags = withFlags.slice(0, limit);
      return { trades: shape(withFlags), flags_note: FLAGS_NOTE, flag_caveats: caveatsFor(withFlags), note: NOTE };
    },
  },
  {
    name: "member_accounts",
    description: "Whose account a member's trades were in over the last 12 months: their own, a spouse's, joint or a dependent child's. " +
      "Counts and estimated amounts (range midpoints) by owner, with the largest family-account trades. The STOCK Act covers all four.",
    inputSchema: {
      type: "object",
      properties: { member: { type: "string", description: "Name or slug, e.g. 'Nancy Pelosi'" } },
      required: ["member"],
    },
    run: async (a) => {
      const s = String(a.member || "").trim().toLowerCase();
      if (!s) throw new Error("member is required");
      const m = await one<{ id: number; slug: string; full_name: string }>(`
        SELECT m.id, m.slug, m.full_name FROM members m WHERE m.slug = $1 OR lower(m.full_name) LIKE $2
        ORDER BY (m.slug = $1) DESC, (SELECT count(*) FROM trades t WHERE t.member_id = m.id) DESC LIMIT 1`, [s, "%" + s + "%"]);
      if (!m) throw new Error(`No member matches "${a.member}". Try search_members.`);
      const [byOwner, family] = await Promise.all([
        q(`SELECT coalesce(t.owner, 'Self') AS owner, count(*)::int AS trades,
              round(sum((coalesce(t.amount_low, 0) + coalesce(t.amount_high, t.amount_low, 0)) / 2.0)::numeric) AS est_amount
           FROM trades t WHERE t.member_id = $1 AND t.trade_date > current_date - 365 GROUP BY 1 ORDER BY 2 DESC`, [m.id]),
        q(`SELECT t.ticker, t.asset, t.type, t.owner, t.amount_low, t.amount_high, t.trade_date, t.disclosure_date
           FROM trades t WHERE t.member_id = $1 AND t.trade_date > current_date - 365 AND t.owner IN ('Spouse', 'Joint', 'Dependent')
           ORDER BY t.amount_low DESC NULLS LAST, t.trade_date DESC LIMIT 10`, [m.id]),
      ]);
      return {
        member: { slug: m.slug, full_name: m.full_name },
        by_owner: byOwner,
        largest_family_trades: family,
        note: "Owner is as the filer wrote it; blank means the member's own account. " + NOTE,
      };
    },
  },
  {
    name: "money_flow",
    description: "Congress money flow by sector: estimated stock buying minus selling (range midpoints) by trade date over the last 30 or 90 days, " +
      "with how many members and trades, beside each sector's average stock move over the same days. Options are left out.",
    inputSchema: { type: "object", properties: { days: { type: "integer", enum: [30, 90], default: 90 } } },
    run: async (a) => {
      const days = Number(a.days) === 30 ? 30 : 90;
      return {
        days, sectors: await moneyFlow(days),
        note: "Recent weeks fill in as filings arrive (members have up to 45 days to disclose). Amounts are midpoints of disclosed ranges. " + NOTE,
      };
    },
  },
  {
    name: "options_trades",
    description: "Option trades by members of Congress (calls and puts), newest disclosure first, with strike and expiry where the filer " +
      "wrote them. short_dated = expires within 60 days of the trade. Optional ticker.",
    inputSchema: {
      type: "object",
      properties: {
        ticker: { type: "string" },
        kind: { type: "string", enum: ["any", "call", "put"], default: "any" },
        short_dated_only: { type: "boolean", default: false },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 25 },
      },
    },
    run: async (a) => {
      const where = ["t.option_kind IS NOT NULL", "t.disclosure_date IS NOT NULL"];
      const params: unknown[] = [];
      if (a.ticker) { params.push(String(a.ticker).toUpperCase().trim()); where.push(`t.ticker = $${params.length}`); }
      if (a.kind === "call" || a.kind === "put") { params.push(a.kind); where.push(`t.option_kind = $${params.length}`); }
      if (a.short_dated_only) where.push("t.option_expiry IS NOT NULL AND t.option_expiry - t.trade_date BETWEEN 0 AND 60");
      params.push(clamp(a.limit, 1, 100, 25));
      const rows = await q(`
        SELECT t.ticker, s.name AS company, t.type, t.option_kind, t.option_strike, t.option_expiry, t.owner,
               t.amount_low, t.amount_high, t.trade_date, t.disclosure_date, m.slug, m.full_name, m.party, m.chamber,
               (t.option_expiry IS NOT NULL AND t.option_expiry - t.trade_date BETWEEN 0 AND 60) AS short_dated
        FROM trades t JOIN members m ON m.id = t.member_id LEFT JOIN securities s ON s.ticker = t.ticker
        WHERE ${where.join(" AND ")} ORDER BY t.disclosure_date DESC, t.id DESC LIMIT $${params.length}`, params);
      return { trades: rows, note: "Strike and expiry come from the filing text and are missing when the filer left them out. Amounts are the option position's disclosed range. " + NOTE };
    },
  },
  {
    name: "company_context",
    description: "Public context on one company beside Congress's trades in it: quarterly lobbying spend and issues (LDA.gov), " +
      "federal contract awards by quarter (USAspending), recent earnings report dates (SEC 8-K item 2.02), " +
      "open-market insider buys in the last 180 days (SEC Form 4), quarterly cash, debt, revenue and net income (SEC XBRL company facts), " +
      "upcoming and recent earnings calls and annual shareholder meetings with links to the company's own page (SEC filings, some dates estimated) " +
      "and the latest flagged congressional trades in the ticker.",
    inputSchema: { type: "object", properties: { ticker: { type: "string" } }, required: ["ticker"] },
    run: async (a) => {
      const t = String(a.ticker || "").toUpperCase().trim();
      if (!t) throw new Error("ticker is required");
      const [sec, lobbying, contracts, earnings, insiders, flagged, fin, events, reports, finMeta] = await Promise.all([
        one(`SELECT name, sector, industry FROM securities WHERE ticker = $1`, [t]),
        q(`SELECT year, quarter, amount::float, filings, issues FROM lobbying WHERE ticker = $1 ORDER BY year DESC, quarter DESC LIMIT 8`, [t]),
        q(`SELECT q_start, fiscal_year, fiscal_q, amount::float FROM contract_awards WHERE ticker = $1 ORDER BY q_start DESC LIMIT 8`, [t]),
        q(`SELECT d FROM earnings_dates WHERE ticker = $1 ORDER BY d DESC LIMIT 6`, [t]),
        q(`SELECT insider, role, trade_date, shares, price, round((shares * price)::numeric) AS value
           FROM insider_buys WHERE ticker = $1 AND trade_date > current_date - 180 ORDER BY trade_date DESC LIMIT 20`, [t]),
        feedRows({ f: "flagged", sort: "new", query: t, limit: 10, offset: 0 }).then(attachFlags),
        q(`SELECT period, period_end, cash, debt, revenue, net_income FROM financials WHERE ticker = $1 ORDER BY period_end`, [t]),
        q<EventRow>(`SELECT kind, to_char(event_date, 'YYYY-MM-DD') AS event_date, time_text, starts_at, url, source_url
                     FROM company_events WHERE ticker = $1 AND event_date >= current_date - 400 ORDER BY event_date`, [t]),
        q<{ d: string }>(`SELECT to_char(d, 'YYYY-MM-DD') AS d FROM earnings_dates WHERE ticker = $1 AND d >= current_date - 400`, [t]),
        // to_jsonb, so this still works before the worker has added the column.
        one<{ bank: boolean | null }>(`SELECT (to_jsonb(m) ->> 'bank')::boolean AS bank FROM financials_meta m WHERE m.ticker = $1`, [t]),
      ]);
      const inTicker = flagged.filter((r: any) => r.ticker === t);
      return {
        ticker: t, security: sec,
        lobbying: lobbying.reverse(), contracts: contracts.reverse(), earnings_dates: earnings, insider_buys: insiders,
        quarterly_financials: fin, financials_bank: !!finMeta?.bank,
        calls: plan(events, reports.map((r) => r.d), new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date())),
        flagged_trades: shape(inTicker),
        flag_caveats: caveatsFor(inTicker),
        note: "Lobbying and contracts are matched to the company by name, so a subsidiary can be missed or a similar name counted. " +
          "Quarterly financials are labelled by the calendar quarter each company quarter mostly covers, and period_end is the company's own quarter end " +
          "(FedEx's quarters ended in August, November, February and May until 2026); a fiscal fourth quarter's flows are the fiscal year minus its first three. " +
          "A null figure means the company doesn't tag it in a standard way; financials_bank true means the company is a bank, which reports cash and debt differently. " +
          "Calls with status estimated follow last year's dates until the company files the real one; links open the company's or webcast host's page. " +
          "Each source fills in only after its sync has run; an empty list can mean no data yet. " + NOTE,
      };
    },
  },
  {
    name: "upcoming_hearings",
    description: "Scheduled congressional committee hearings and markups in the next days, with committees and witness organizations " +
      "(Congress.gov). Optional committee name search. Pair with stock_activity or company_context for companies on the witness list.",
    inputSchema: {
      type: "object",
      properties: {
        days_ahead: { type: "integer", minimum: 1, maximum: 60, default: 14 },
        committee: { type: "string", description: "Part of a committee name, e.g. 'Armed Services'" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 30 },
      },
    },
    run: async (a) => {
      const params: unknown[] = [clamp(a.days_ahead, 1, 60, 14)];
      const where = ["h.starts_at >= now()", "h.starts_at < now() + make_interval(days => $1::int)", "coalesce(h.status, '') NOT IN ('Canceled', 'Postponed')"];
      if (a.committee) { params.push("%" + String(a.committee).toLowerCase() + "%"); where.push(`lower(array_to_string(h.committees, ' | ')) LIKE $${params.length}`); }
      params.push(clamp(a.limit, 1, 100, 30));
      const rows = await q(`SELECT h.starts_at, h.chamber, h.committees, h.title, h.meeting_type, h.status, h.witness_orgs
        FROM hearings h WHERE ${where.join(" AND ")} ORDER BY h.starts_at LIMIT $${params.length}`, params);
      return { hearings: rows, note: "From Congress.gov committee schedules, which change often; check the committee's own page before relying on a date." };
    },
  },
  {
    name: "paper_accounts",
    description: "The owner's paper trading accounts on the site (pretend money, nothing goes to a broker): value, cash, return since " +
      "the account started against the S&P 500 (SPY price change), holdings with cost and gain, and recent orders, splits and dividends. " +
      "Read-only: orders can only be placed on the site, by the owner, with a confirm step. Pass account_id for one account's orders.",
    inputSchema: {
      type: "object",
      properties: {
        account_id: { type: "integer", description: "One account's id, from an earlier call; leave out for all accounts" },
        orders_limit: { type: "integer", minimum: 0, maximum: 200, default: 20 },
      },
    },
    run: async (a) => {
      const uid = await ownerId();
      let rows = await accountsFor(uid);
      if (a.account_id !== undefined) rows = rows.filter((r) => r.id === Number(a.account_id));
      const spy = rows.length ? await spyNow(true) : null;
      const n = clamp(a.orders_limit, 0, 200, 20);
      const accounts = await Promise.all(rows.map(async (r) => ({
        ...(await summary(r, true, spy)),
        recent_orders: n ? await orders(r.id, n) : [],
        splits_and_dividends: await events(r.id),
      })));
      return {
        accounts,
        note: "Pretend money. Returns are from the starting cash, including dividends; the S&P 500 figure is SPY's price change since the " +
          "account started, without its dividends. Holdings are valued at the latest price (about 15 minutes behind) or the last close. " +
          "Member-copying portfolios are in my_portfolios. Not investment advice.",
      };
    },
  },
];
