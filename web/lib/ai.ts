// AI analysis of a member's trades with the Claude API. Node only.
// The Anthropic API key is pasted in the app (Alerts → AI analysis) and stored in the database, encrypted with a key
// derived from SESSION_SECRET, so a database dump alone doesn't reveal it. ANTHROPIC_API_KEY in .env also works.
// Analyses are cached per member in member_analyses and only regenerated when the user asks, so a view costs nothing.
import Anthropic from "@anthropic-ai/sdk";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { analytics, one, pool, q } from "./db";
import type { Profile } from "./types";

export const MODEL = "claude-opus-5-5";
const KEY_NAME = "anthropic_api_key";

let ready: Promise<unknown> | null = null;
/** The worker's schema creates these too; this covers a web deploy that lands first. */
export function ensureTables() {
  ready ??= pool.query(`
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value JSONB NOT NULL);
    CREATE TABLE IF NOT EXISTS member_analyses (
      member_id    INT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
      model        TEXT NOT NULL,
      analysis     JSONB NOT NULL,
      trades_seen  INT NOT NULL,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    );`).catch((e) => { ready = null; throw e; });
  return ready;
}

// ---------- API key storage ----------

function cipherKey(): Buffer {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 16) throw new Error("SESSION_SECRET must be set (at least 16 characters)");
  return createHash("sha256").update("floor-ai-key:" + secret).digest();
}

function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", cipherKey(), iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), body.toString("base64")].join(".");
}

function decrypt(stored: string): string | null {
  try {
    const [v, iv, tag, body] = stored.split(".");
    if (v !== "v1") return null;
    const d = createDecipheriv("aes-256-gcm", cipherKey(), Buffer.from(iv, "base64"));
    d.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]).toString("utf8");
  } catch {
    return null; // SESSION_SECRET changed: treat as not set
  }
}

async function storedKey(): Promise<string | null> {
  await ensureTables();
  const row = await one<{ value: { enc?: string } }>("SELECT value FROM kv WHERE key = $1", [KEY_NAME]);
  return row?.value?.enc ? decrypt(row.value.enc) : null;
}

/** The key to use: the one saved in the app, else ANTHROPIC_API_KEY from .env. */
export async function apiKey(): Promise<{ key: string; source: "app" | "env" } | null> {
  const k = await storedKey();
  if (k) return { key: k, source: "app" };
  const env = process.env.ANTHROPIC_API_KEY;
  return env ? { key: env, source: "env" } : null;
}

export async function keyStatus() {
  const k = await apiKey();
  return { configured: !!k, source: k?.source ?? null, last4: k ? k.key.slice(-4) : null, model: MODEL };
}

export async function saveKey(key: string) {
  await ensureTables();
  await pool.query(
    `INSERT INTO kv (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [KEY_NAME, JSON.stringify({ enc: encrypt(key), saved_at: new Date().toISOString() })]);
}

export async function deleteKey() {
  await ensureTables();
  await pool.query("DELETE FROM kv WHERE key = $1", [KEY_NAME]);
}

/** Checks a key with a free call (model lookup) before it's saved. */
export async function checkKey(key: string): Promise<string | null> {
  try {
    await new Anthropic({ apiKey: key, maxRetries: 1, timeout: 20_000 }).models.retrieve(MODEL);
    return null;
  } catch (e) {
    return friendlyError(e);
  }
}

export function friendlyError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return "Anthropic rejected the API key. Check it and save it again.";
  if (e instanceof Anthropic.PermissionDeniedError) return "This API key isn't allowed to use the model.";
  if (e instanceof Anthropic.RateLimitError) return "Anthropic's rate limit was hit. Try again in a minute.";
  if (e instanceof Anthropic.APIConnectionError) return "Couldn't reach the Anthropic API.";
  if (e instanceof Anthropic.APIError) {
    const msg = (e.error as { error?: { message?: string } } | undefined)?.error?.message || e.message;
    if (/credit balance/i.test(msg)) return "Your Anthropic account is out of credits (console.anthropic.com → Billing).";
    return `Anthropic API error ${e.status ?? ""}: ${msg}`.slice(0, 300);
  }
  return String((e as Error)?.message || e).slice(0, 300);
}

// ---------- Analysis ----------

export interface Analysis {
  summary: string;
  trading_style: string;
  track_record: string;
  signals: { title: string; detail: string }[];
  opportunities: { ticker: string; idea: string; why: string; risks: string; conviction: "low" | "medium" | "high" }[];
  cautions: string[];
}

const str = { type: "string" };
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "trading_style", "track_record", "signals", "opportunities", "cautions"],
  properties: {
    summary: { type: "string", description: "3-5 sentences: who this member is as a trader and what stands out." },
    trading_style: { type: "string", description: "Frequency, size, buy/sell mix, sectors, owners (self/spouse), holding behaviour, filing lag." },
    track_record: { type: "string", description: "How the estimated returns compare with the S&P 500, and which trades worked or didn't." },
    signals: {
      type: "array",
      description: "Notable patterns: committee overlap, cluster buys with other members, late filings, timing, concentration.",
      items: { type: "object", additionalProperties: false, required: ["title", "detail"], properties: { title: str, detail: str } },
    },
    opportunities: {
      type: "array",
      description: "0-5 tickers worth researching further, based only on the disclosed data. Empty if nothing stands out.",
      items: {
        type: "object", additionalProperties: false, required: ["ticker", "idea", "why", "risks", "conviction"],
        properties: {
          ticker: str, idea: str, why: str, risks: str,
          conviction: { type: "string", enum: ["low", "medium", "high"] },
        },
      },
    },
    cautions: { type: "array", items: str, description: "Data limits and reasons to be careful with these ideas." },
  },
};

const SYSTEM = `You analyse U.S. Congress members' stock trades disclosed under the STOCK Act, for a private research app used by one person.
You get one member's disclosed trades and the app's estimates as JSON. Write a clear, specific analysis of that member and their trading,
then list potential opportunities: tickers worth researching further because of what this member (and others in Congress) did.

Ground every statement in the data you're given and cite specifics (tickers, dates, amounts, percentages). Don't invent facts,
news, prices or events that aren't in the data; if you mention general context, say it is general. Remember:
- Amounts are disclosed ranges, so returns and portfolio values are estimates from disclosed ranges.
- Trades are disclosed up to 45 days late (sometimes later), so a follower can only act from the disclosure date. Weigh how much a
  stock has already moved since the trade ("chg" is % from the first close on/after the trade date to the latest close).
- Trades with source "ocr" were read from scanned paper filings and may contain reading errors.
- Spouse or dependent trades may not reflect the member's own decisions.
- Committee overlap means the member trades in sectors their committees oversee; describe it neutrally, without implying wrongdoing.
- "clusters" lists tickers this member bought that other members also bought within 30 days. Cross-party clusters are more notable.
Opportunities should favour recent disclosures, positions still held, repeated buying, clusters and committee-relevant sectors.
Give an honest conviction level, and say so when nothing stands out. This is research, not investment advice; don't tell the user to buy.
Write in plain, direct English.`;

type Row = Record<string, unknown>;

async function gather(member: Row & { id: number }) {
  const [committees, profile, tickers, clusters, count] = await Promise.all([
    q(`SELECT c.name, mc.role, c.sectors FROM member_committees mc JOIN committees c ON c.id = mc.committee_id
       WHERE mc.member_id = $1 ORDER BY (mc.role IS NULL), c.name`, [member.id]),
    analytics<Profile>(`/member/${member.id}`).catch(() => null),
    // Every ticker they traded, summarised (covers members with more trades than fit in the recent list).
    q(`SELECT t.ticker, max(s.name) AS name, max(s.sector) AS sector,
              count(*) FILTER (WHERE t.type = 'buy') AS buys, count(*) FILTER (WHERE t.type = 'sell') AS sells,
              sum(CASE WHEN t.type = 'buy' THEN (coalesce(t.amount_low,0) + coalesce(t.amount_high,0)) / 2 ELSE 0 END)::bigint AS buy_mid,
              sum(CASE WHEN t.type = 'sell' THEN (coalesce(t.amount_low,0) + coalesce(t.amount_high,0)) / 2 ELSE 0 END)::bigint AS sell_mid,
              min(t.trade_date) AS first, max(t.trade_date) AS last
       FROM trades t LEFT JOIN securities s ON s.ticker = t.ticker
       WHERE t.member_id = $1 AND t.ticker IS NOT NULL
       GROUP BY t.ticker ORDER BY max(t.trade_date) DESC NULLS LAST LIMIT 150`, [member.id]),
    // Cluster buys: other members buying the same ticker within 30 days of this member's buys in the last year.
    q(`SELECT t.ticker, count(DISTINCT o.member_id) AS other_members,
              (array_agg(DISTINCT m2.full_name || ' (' || coalesce(m2.party, '?') || ')'))[1:8] AS who,
              min(t.trade_date) AS member_first_buy, max(t.trade_date) AS member_last_buy
       FROM trades t
       JOIN trades o ON o.ticker = t.ticker AND o.type = 'buy' AND o.member_id <> t.member_id
                    AND o.trade_date BETWEEN t.trade_date - 30 AND t.trade_date + 30
       JOIN members m2 ON m2.id = o.member_id
       WHERE t.member_id = $1 AND t.type = 'buy' AND t.ticker IS NOT NULL AND t.trade_date >= current_date - 365
       GROUP BY t.ticker ORDER BY other_members DESC, max(t.trade_date) DESC LIMIT 15`, [member.id]),
    one<{ n: number }>("SELECT count(*)::int AS n FROM trades WHERE member_id = $1", [member.id]),
  ]);
  const p = profile;
  const data = {
    today: new Date().toISOString().slice(0, 10),
    member: { name: member.full_name, party: member.party, state: member.state, chamber: member.chamber,
      district: member.district, in_office: member.in_office },
    committees,
    estimates: p && {
      note: "estimates from disclosed ranges; returns are % and simulate buys/sells at range midpoints",
      trades_12m: p.trades_12m, trades_total: p.trades_total, avg_filing_lag_days: p.avg_lag, late_filings_12m: p.late_12m,
      member_return: p.ret, sp500_return: p.spy, est_portfolio_low: p.est_low, est_portfolio_high: p.est_high,
      top_holdings: p.holdings, sectors: p.sectors, sector_basis: p.sector_basis, committee_overlap: p.overlap, priced_as_of: p.as_of,
    },
    clusters,
    tickers,
    recent_trades: (p?.history || []).slice(0, 200).map((h) => ({
      ticker: h.ticker, asset: h.ticker ? undefined : h.asset, type: h.type, owner: h.owner, low: h.low, high: h.high,
      traded: h.traded, disclosed: h.disclosed, lag: h.lag, chg: h.chg, source: h.source === "ocr" ? "ocr" : undefined,
    })),
  };
  return { data, tradeCount: count?.n ?? 0 };
}

/** Runs a new analysis and caches it. */
export async function analyze(member: Row & { id: number }): Promise<{ analysis: Analysis; created_at: string; trades_seen: number }> {
  const k = await apiKey();
  if (!k) throw new Error("Add your Anthropic API key first (Alerts → AI analysis).");
  const { data, tradeCount } = await gather(member);
  const client = new Anthropic({ apiKey: k.key, timeout: 5 * 60_000 });
  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 32000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    thinking: { type: "adaptive" },
    output_config: { effort: "high", format: { type: "json_schema", schema: SCHEMA } },
    system: SYSTEM,
    messages: [{ role: "user", content: `Analyse this member.\n\n${JSON.stringify(data)}` }],
  });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === "refusal") throw new Error("Claude declined to analyse this member. Try again later.");
  if (msg.stop_reason === "max_tokens") throw new Error("The analysis was cut off. Try again.");
  const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  let analysis: Analysis;
  try {
    analysis = JSON.parse(text);
  } catch {
    throw new Error("Claude returned an unreadable analysis. Try again.");
  }
  const row = await one<{ created_at: string }>(
    `INSERT INTO member_analyses (member_id, model, analysis, trades_seen, created_at) VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (member_id) DO UPDATE SET model = EXCLUDED.model, analysis = EXCLUDED.analysis,
       trades_seen = EXCLUDED.trades_seen, created_at = EXCLUDED.created_at
     RETURNING created_at`,
    [member.id, msg.model || MODEL, JSON.stringify(analysis), tradeCount]);
  return { analysis, created_at: row!.created_at, trades_seen: tradeCount };
}

export async function cached(memberId: number) {
  await ensureTables();
  const [row, count] = await Promise.all([
    one<{ analysis: Analysis; created_at: string; trades_seen: number; model: string }>(
      "SELECT analysis, created_at, trades_seen, model FROM member_analyses WHERE member_id = $1", [memberId]),
    one<{ n: number }>("SELECT count(*)::int AS n FROM trades WHERE member_id = $1", [memberId]),
  ]);
  if (!row) return null;
  return { ...row, new_trades: Math.max(0, (count?.n ?? 0) - row.trades_seen) };
}
