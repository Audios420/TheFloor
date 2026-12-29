// Paper trading built into the site: pretend money only. Orders fill here, in the database, at a price the server
// fetches; nothing is ever sent to a brokerage. Money is NUMERIC and every sum that moves cash or cost runs in SQL.
import { one, pool, q } from "./db";
import { decideFill, roundPrice, type Fill } from "./paperCore";
import { hoursOn, live, nyParts } from "./quotes";
import { OrderError, placeOrderWith, type OrderIn, type OrderOut } from "./paperOrders";
import type { NextRequest } from "next/server";
import { baseUrl } from "./oauth";
import { sameOriginPost } from "./sameOrigin";

export interface Holding { ticker: string; name: string | null; shares: number; cost: number; price: number | null; price_at: string | null; value: number | null; gain: number | null; gain_pct: number | null }
export interface AccountSummary {
  id: number; name: string; starting_cash: number; cash: number; started_at: string; holdings_value: number; value: number;
  ret_pct: number; spy_ret_pct: number | null; positions: number;
}

let ready: Promise<unknown> | null = null;
/** The worker's schema adds this too; this covers a web deploy that lands first. */
function ensurePaperColumns() {
  ready ??= pool.query(`ALTER TABLE paper_orders ADD COLUMN IF NOT EXISTS gain NUMERIC(16, 2)`).catch((e) => { ready = null; throw e; });
  return ready;
}

/** Runs fn over a list, a few at a time, so an account with many holdings doesn't hit a price source's rate limit. */
async function few<T, R>(list: T[], fn: (x: T) => Promise<R>, at = 6): Promise<R[]> {
  const out: R[] = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(at, list.length) }, async () => { while (i < list.length) { const k = i++; out[k] = await fn(list[k]); } }));
  return out;
}

/** The price an order would fill at now: latest when the market is open, last close when it isn't. */
export async function quoteFor(ticker: string, owner: boolean, now = new Date()): Promise<{ fill: Fill; source: string | null; session: string | null; ext_price: number | null }> {
  const v = await live(ticker, "1D", owner).catch(() => null);
  if (!v) return { fill: decideFill(null, now), source: null, session: null, ext_price: null };
  const n = nyParts(now), open = hoursOn(n.date, n.dow)?.open;
  const p = v.as_of ? nyParts(v.as_of) : null, close = p && hoursOn(p.date, p.dow)?.close;
  return { fill: decideFill({ price: v.price, as_of: v.as_of, session: v.session, source: v.source,
    open_min: v.session === "regular" && open !== undefined ? n.min - open : null, at_close: !!p && p.min === close }, now), source: v.source, session: v.session, ext_price: v.ext_price };
}

/** A price to value a holding: the latest recent price, or the last stored daily close. */
async function markPrice(ticker: string, owner: boolean): Promise<{ price: number | null; at: string | null }> {
  const v = await live(ticker, "1D", owner).catch(() => null);
  if (v?.price) return { price: roundPrice(v.price), at: v.as_of };
  const r = await one<{ close: number; d: string }>(`SELECT close, d FROM prices WHERE ticker = $1 ORDER BY d DESC LIMIT 1`, [ticker]);
  return { price: r?.close ? roundPrice(r.close) : null, at: r?.d ?? null };
}

export async function spyNow(owner: boolean) {
  return (await markPrice("SPY", owner)).price;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export async function holdings(accountId: number, owner: boolean): Promise<Holding[]> {
  const rows = await q<{ ticker: string; shares: number; cost: number; name: string | null }>(
    `SELECT p.ticker, p.shares, p.cost, s.name FROM paper_positions p LEFT JOIN securities s ON s.ticker = p.ticker
     WHERE p.account_id = $1 ORDER BY p.cost DESC`, [accountId]);
  const marks = await few(rows, (r) => markPrice(r.ticker, owner));
  return rows.map((r, i) => {
    const { price, at } = marks[i];
    const value = price === null ? null : r2(r.shares * price);
    return { ticker: r.ticker, name: r.name, shares: Number(r.shares), cost: Number(r.cost), price, price_at: at, value,
      gain: value === null ? null : r2(value - r.cost), gain_pct: value === null || !r.cost ? null : r2((value / r.cost - 1) * 100) };
  });
}

export async function summary(a: { id: number; name: string; starting_cash: number; cash: number; started_at: string; start_spy: number | null }, owner: boolean, spy: number | null): Promise<AccountSummary & { holdings: Holding[] }> {
  const h = await holdings(a.id, owner);
  // A holding with no price at all counts at what was paid, so one missing quote doesn't sink the total.
  const hv = r2(h.reduce((s, x) => s + (x.value ?? x.cost), 0));
  const value = r2(Number(a.cash) + hv);
  return {
    id: a.id, name: a.name, starting_cash: Number(a.starting_cash), cash: Number(a.cash), started_at: a.started_at,
    holdings_value: hv, value, ret_pct: r2((value / Number(a.starting_cash) - 1) * 100),
    spy_ret_pct: spy && a.start_spy ? r2((spy / Number(a.start_spy) - 1) * 100) : null, positions: h.length, holdings: h,
  };
}

export async function accountsFor(uid: number) {
  return q<{ id: number; name: string; starting_cash: number; cash: number; started_at: string; start_spy: number | null }>(
    `SELECT id, name, starting_cash, cash, started_at, start_spy FROM paper_accounts WHERE user_id = $1 ORDER BY created_at`, [uid]);
}

export async function accountFor(uid: number, id: number) {
  return one<{ id: number; name: string; starting_cash: number; cash: number; started_at: string; start_spy: number | null }>(
    `SELECT id, name, starting_cash, cash, started_at, start_spy FROM paper_accounts WHERE id = $1 AND user_id = $2`, [id, uid]);
}

export async function createAccount(uid: number, name: string, cash: string, owner: boolean) {
  const spy = await spyNow(owner);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [uid]); // two requests at once can't both be the tenth
    const n = await c.query(`SELECT count(*)::int AS n FROM paper_accounts WHERE user_id = $1`, [uid]);
    if (n.rows[0].n >= 10) throw new OrderError("You can have up to 10 paper accounts.");
    const r = await c.query(`INSERT INTO paper_accounts (user_id, name, starting_cash, cash, start_spy) VALUES ($1, $2, $3::numeric, $3::numeric, $4) RETURNING id`,
      [uid, name, cash, spy]);
    await c.query("COMMIT");
    return r.rows[0] as { id: number };
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** Start an account over: holdings, orders and dividends go, cash goes back to the start (or a new amount). */
export async function resetAccount(uid: number, id: number, cash: string | null, owner: boolean) {
  const spy = await spyNow(owner);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const a = await c.query(`SELECT id FROM paper_accounts WHERE id = $1 AND user_id = $2 FOR UPDATE`, [id, uid]);
    if (!a.rowCount) throw new Error("Account not found");
    for (const t of ["paper_positions", "paper_orders", "paper_events"]) await c.query(`DELETE FROM ${t} WHERE account_id = $1`, [id]);
    await c.query(`UPDATE paper_accounts SET starting_cash = coalesce($2::numeric, starting_cash), cash = coalesce($2::numeric, starting_cash),
                   started_at = now(), start_spy = $3 WHERE id = $1`, [id, cash, spy]);
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export { OrderError } from "./paperOrders";
export type { OrderIn, OrderOut } from "./paperOrders";

/** Fill one order at a price the server fetches now (see lib/paperOrders.ts for the locking). */
export async function placeOrder(uid: number, accountId: number, o: OrderIn, owner: boolean, now = new Date()): Promise<OrderOut> {
  await ensurePaperColumns();
  return placeOrderWith(pool, uid, accountId, o, await quoteFor(o.ticker, owner, now));
}

/** What sales made or lost against what the shares cost, and dividends received, since the account started. */
export async function earned(accountId: number): Promise<{ sales: number; dividends: number }> {
  await ensurePaperColumns();
  const r = await one<{ sales: number; dividends: number }>(
    `SELECT (SELECT coalesce(sum(gain), 0) FROM paper_orders WHERE account_id = $1) AS sales,
            (SELECT coalesce(sum(cash), 0) FROM paper_events WHERE account_id = $1 AND kind = 'dividend') AS dividends`, [accountId]);
  return r ?? { sales: 0, dividends: 0 };
}

export async function orders(accountId: number, limit = 100) {
  await ensurePaperColumns();
  return q(`SELECT o.id, o.ticker, o.side, o.shares, o.price, o.amount, o.price_at, o.price_source, o.session, o.gain, o.created_at,
                   m.full_name AS copied_from, m.slug AS copied_slug
            FROM paper_orders o LEFT JOIN trades t ON t.id = o.source_trade_id LEFT JOIN members m ON m.id = t.member_id
            WHERE o.account_id = $1 ORDER BY o.created_at DESC, o.id DESC LIMIT $2`, [accountId, limit]);
}

export async function events(accountId: number) {
  return q(`SELECT ticker, kind, to_char(d, 'YYYY-MM-DD') AS d, ratio, per_share, shares, cash FROM paper_events WHERE account_id = $1 ORDER BY d DESC LIMIT 50`, [accountId]);
}

/** Only stocks the app already knows, so a signed-in user can't make the server look up anything at all. */
export async function knownTicker(raw: unknown): Promise<string | null> {
  const t = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(t)) return null;
  const k = await one(`SELECT 1 FROM securities WHERE ticker = $1 UNION ALL SELECT 1 FROM prices WHERE ticker = $1
                       UNION ALL SELECT 1 FROM trades WHERE ticker = $1 LIMIT 1`, [t]);
  return k ? t : null;
}

/** A change from this site's own pages only (second guard after the SameSite=Lax session cookie). */
export function fromThisSite(req: NextRequest): boolean {
  return sameOriginPost(req.headers.get("origin"), req.headers.get("sec-fetch-site"), baseUrl(req));
}
