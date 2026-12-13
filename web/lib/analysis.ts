// Data and instructions for analysing one member's trades. Served by the MCP tool analyze_member, so the analysis runs in the
// user's own Claude (claude.ai or Claude Code) with no API key or per-run cost in the app.
import { analytics, q } from "./db";
import { bullishBuy } from "./sql";

export const ANALYSIS_GUIDE = `Write an analysis of this member of Congress and their disclosed stock trades, then list potential opportunities:
tickers worth researching further because of what this member (and others in Congress) did. Sections:
1. Summary (3-5 sentences: who they are as a trader and what stands out).
2. Trading style: frequency, size, buy/sell mix, sectors, owner (self/spouse/joint), holding behaviour, filing lag and late filings.
3. Track record: estimated returns vs the S&P 500 over 1M/3M/1Y/All, and which trades worked or didn't ("chg").
4. Signals: committee overlap, cluster buys with other members (cross-party clusters are more notable), repeated buying, concentration, timing.
5. Potential opportunities to research (0-5): ticker, the idea, why, risks, and an honest conviction level (low/medium/high).
   Favour recent disclosures, positions still held, repeated buys, clusters and committee-relevant sectors. Say so if nothing stands out.
6. Caveats.

Ground every statement in this data and cite specifics (tickers, dates, amounts, %). Don't invent news, prices or events; label general context as general.
- Amounts are disclosed ranges, so returns and portfolio values are estimates from disclosed ranges.
- Trades are disclosed up to 45 days late (sometimes later). A follower can only act from the disclosure date, so weigh how much a stock has
  already moved: "chg" is % from the first close on/after the trade date to the latest close, and "chg_disc" is % from the first close
  on/after the disclosure date (what a follower could have earned).
- "option" marks option trades (call / put): a bought put is a bet against the stock. Options have no "chg" and aren't in the return estimates.
- Trades with source "ocr" were read from scanned paper filings and may contain reading errors.
- Spouse or dependent trades may not reflect the member's own decisions.
- Describe committee overlap neutrally, without implying wrongdoing.
End with: "Estimates from disclosed ranges. Data from public STOCK Act disclosures. Not investment advice."`;

type Member = { id: number; full_name: string; party: string | null; state: string | null; chamber: string; district?: number | null; in_office?: boolean };

export async function memberAnalysisData(m: Member) {
  const [committees, profile, tickers, clusters] = await Promise.all([
    q(`SELECT c.name, mc.role, c.sectors FROM member_committees mc JOIN committees c ON c.id = mc.committee_id
       WHERE mc.member_id = $1 ORDER BY (mc.role IS NULL), c.name`, [m.id]),
    analytics<any>(`/member/${m.id}`).catch(() => null),
    // Every ticker they traded, summarised (covers members with more trades than the recent list holds).
    q(`SELECT t.ticker, max(s.name) AS name, max(s.sector) AS sector,
              count(*) FILTER (WHERE t.type = 'buy') AS buys, count(*) FILTER (WHERE t.type = 'sell') AS sells,
              count(*) FILTER (WHERE t.option_kind = 'call') AS call_trades, count(*) FILTER (WHERE t.option_kind = 'put') AS put_trades,
              sum(CASE WHEN t.type = 'buy' THEN (coalesce(t.amount_low,0) + coalesce(t.amount_high,0)) / 2 ELSE 0 END)::bigint AS buy_mid,
              sum(CASE WHEN t.type = 'sell' THEN (coalesce(t.amount_low,0) + coalesce(t.amount_high,0)) / 2 ELSE 0 END)::bigint AS sell_mid,
              min(t.trade_date) AS first, max(t.trade_date) AS last
       FROM trades t LEFT JOIN securities s ON s.ticker = t.ticker
       WHERE t.member_id = $1 AND t.ticker IS NOT NULL
       GROUP BY t.ticker ORDER BY max(t.trade_date) DESC NULLS LAST LIMIT 150`, [m.id]),
    // Cluster buys: other members buying the same ticker within 30 days of this member's buys in the last year.
    q(`SELECT t.ticker, count(DISTINCT o.member_id) AS other_members,
              (array_agg(DISTINCT m2.full_name || ' (' || coalesce(m2.party, '?') || ')'))[1:8] AS who,
              min(t.trade_date) AS member_first_buy, max(t.trade_date) AS member_last_buy
       FROM trades t
       JOIN trades o ON o.ticker = t.ticker AND ${bullishBuy("o")} AND o.member_id <> t.member_id
                    AND o.trade_date BETWEEN t.trade_date - 30 AND t.trade_date + 30
       JOIN members m2 ON m2.id = o.member_id
       WHERE t.member_id = $1 AND ${bullishBuy("t")} AND t.ticker IS NOT NULL AND t.trade_date >= current_date - 365
       GROUP BY t.ticker ORDER BY other_members DESC, max(t.trade_date) DESC LIMIT 15`, [m.id]),
  ]);
  const p = profile;
  return {
    today: new Date().toISOString().slice(0, 10),
    member: { name: m.full_name, party: m.party, state: m.state, chamber: m.chamber, district: m.district ?? null, in_office: m.in_office ?? null },
    committees,
    estimates: p ? {
      trades_12m: p.trades_12m, trades_total: p.trades_total, avg_filing_lag_days: p.avg_lag, late_filings_12m: p.late_12m,
      return_pct: p.ret, sp500_pct: p.spy, portfolio_low: p.est_low, portfolio_high: p.est_high,
      top_holdings: p.holdings, sectors: p.sectors, sector_basis: p.sector_basis, committee_overlap: p.overlap, priced_as_of: p.as_of,
    } : "Estimates are unavailable right now (analytics service down); use the trades below.",
    cluster_buys: clusters,
    tickers,
    recent_trades: ((p?.history || []) as any[]).slice(0, 200).map((h) => ({
      ticker: h.ticker, asset: h.ticker ? undefined : h.asset, type: h.type, owner: h.owner, low: h.low, high: h.high,
      traded: h.traded, disclosed: h.disclosed, lag: h.lag, chg: h.chg, chg_disc: h.chg_disc, option: h.option || undefined, source: h.source === "ocr" ? "ocr" : undefined,
    })),
  };
}

/** Tickers bought by at least minMembers distinct members within a 30-day window, with a buy disclosed in the last `days`. */
export async function clusterBuys(minMembers: number, days: number, limit: number) {
  return q(`
    WITH recent AS (
      SELECT DISTINCT ticker FROM trades
      WHERE type = 'buy' AND option_kind IS DISTINCT FROM 'put' AND ticker IS NOT NULL AND disclosure_date >= current_date - $2::int
    ),
    anchor AS (  -- each recent buy anchors a 30-day window; keep the busiest window per ticker
      SELECT t.ticker, t.trade_date AS start, count(DISTINCT o.member_id) AS n
      FROM trades t JOIN recent r ON r.ticker = t.ticker
      JOIN trades o ON o.ticker = t.ticker AND ${bullishBuy("o")} AND o.trade_date BETWEEN t.trade_date AND t.trade_date + 30
      WHERE ${bullishBuy("t")} AND t.trade_date >= current_date - $2::int - 90
      GROUP BY t.ticker, t.trade_date
    ),
    best AS (SELECT DISTINCT ON (ticker) ticker, start, n FROM anchor WHERE n >= $1 ORDER BY ticker, n DESC, start DESC)
    SELECT b.ticker, max(s.name) AS company, max(s.sector) AS sector, count(DISTINCT t.member_id) AS members,
           count(DISTINCT t.member_id) FILTER (WHERE m.party = 'D') AS dem, count(DISTINCT t.member_id) FILTER (WHERE m.party = 'R') AS rep,
           count(DISTINCT t.member_id) FILTER (WHERE m.party = 'I') AS ind,
           (count(DISTINCT t.member_id) FILTER (WHERE m.party = 'D') > 0 AND count(DISTINCT t.member_id) FILTER (WHERE m.party = 'R') > 0) AS bipartisan,
           (array_agg(DISTINCT m.full_name || ' (' || coalesce(m.party, '?') || '-' || coalesce(m.state, '') || ')'))[1:12] AS who,
           sum(t.amount_low)::bigint AS amount_low, sum(t.amount_high)::bigint AS amount_high,
           min(t.trade_date) AS first_trade, max(t.trade_date) AS last_trade, max(t.disclosure_date) AS latest_disclosure,
           bool_or(t.source = 'ocr') AS includes_ocr,
           array_agg(DISTINCT t.member_id) AS member_ids,
           bool_or(t.unusual IS NOT NULL AND t.unusual <> '{top_trader}') AS any_unusual
    FROM best b
    JOIN trades t ON t.ticker = b.ticker AND ${bullishBuy("t")} AND t.trade_date BETWEEN b.start AND b.start + 30
    JOIN members m ON m.id = t.member_id
    LEFT JOIN securities s ON s.ticker = b.ticker
    GROUP BY b.ticker
    ORDER BY members DESC, (sum(t.amount_low) + sum(t.amount_high)) DESC
    LIMIT $3`, [minMembers, days, limit]).then((rows) => withMoves(rows));
}

/** % change from the close on/before the latest disclosure to the latest close. */
async function withMoves(rows: any[]) {
  if (!rows.length) return rows;
  const moves = await q<{ ticker: string; d: string; chg: number | null }>(`
    SELECT x.ticker, x.d,
      (SELECT close FROM prices WHERE ticker = x.ticker ORDER BY d DESC LIMIT 1) /
      nullif((SELECT p.close FROM prices p WHERE p.ticker = x.ticker AND p.d <= x.d ORDER BY p.d DESC LIMIT 1), 0) * 100 - 100 AS chg
    FROM unnest($1::text[], $2::date[]) AS x(ticker, d)`,
    [rows.map((r) => r.ticker), rows.map((r) => r.latest_disclosure)]);
  const by = new Map(moves.map((m) => [m.ticker, m.chg]));
  return rows.map((r) => ({ ...r, pct_since_latest_disclosure: by.get(r.ticker) != null ? Math.round(by.get(r.ticker)! * 10) / 10 : null }));
}
