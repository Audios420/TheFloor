// The paper order itself: one database transaction. No "@/" imports here, so web/tests can run it against Postgres.
// Pretend money only; nothing here talks to a brokerage.
import type { Pool, PoolClient } from "pg";
import type { Fill } from "./paperCore";

/** The server's price decision for this order (lib/paper.ts quoteFor). */
export interface Priced { fill: Fill; source: string | null; session: string | null }

export interface OrderIn { ticker: string; side: "buy" | "sell"; shares: number; clientKey: string; fromTradeId: number | null }
export interface OrderOut { id: number; ticker: string; side: string; shares: number; price: number; amount: number; price_at: string | null; price_source: string; session: string | null; note: string; cash: number; gain: number | null; duplicate?: boolean }

export class OrderError extends Error {}

/**
 * Fill one order. The account row is locked for the whole transaction, so two quick taps can't both spend the same
 * cash or sell the same shares, and a repeated confirm (same client key) returns the first fill instead of a second.
 */
export async function placeOrderWith(pool: Pool, uid: number, accountId: number, o: OrderIn, quote: Priced): Promise<OrderOut> {
  const c: PoolClient = await pool.connect();
  try {
    await c.query("BEGIN");
    const a = await c.query(`SELECT id, cash FROM paper_accounts WHERE id = $1 AND user_id = $2 FOR UPDATE`, [accountId, uid]);
    if (!a.rowCount) throw new OrderError("Account not found");
    const dup = await c.query(`SELECT * FROM paper_orders WHERE account_id = $1 AND client_key = $2`, [accountId, o.clientKey]);
    if (dup.rowCount) {
      await c.query("COMMIT");
      const d = dup.rows[0];
      return { id: Number(d.id), ticker: d.ticker, side: d.side, shares: Number(d.shares), price: Number(d.price), amount: Number(d.amount), price_at: d.price_at,
        price_source: d.price_source, session: d.session, note: "Your first tap had already gone through, so nothing was placed twice.", gain: d.gain == null ? null : Number(d.gain), cash: Number(a.rows[0].cash), duplicate: true };
    }
    if (!quote.fill.ok) throw new OrderError(quote.fill.error);
    const { price, as_of, note } = quote.fill;
    const m = await c.query(`SELECT round($1::numeric * $2::numeric, 2) AS amount`, [String(o.shares), String(price)]);
    const amount: string = String(m.rows[0].amount);
    if (!(Number(amount) > 0)) throw new OrderError("That order comes to less than one cent. Try more shares.");
    let gain: string | null = null; // a sale's money less what those shares cost
    if (o.side === "buy") {
      const ok = await c.query(`UPDATE paper_accounts SET cash = cash - $2::numeric WHERE id = $1 AND cash >= $2::numeric RETURNING cash`, [accountId, amount]);
      if (!ok.rowCount) throw new OrderError(`That costs $${Number(amount).toLocaleString("en-US", { minimumFractionDigits: 2 })}, more than the account's cash.`);
      await c.query(`INSERT INTO paper_positions (account_id, ticker, shares, cost) VALUES ($1, $2, $3::numeric, $4::numeric)
                     ON CONFLICT (account_id, ticker) DO UPDATE SET shares = paper_positions.shares + EXCLUDED.shares, cost = paper_positions.cost + EXCLUDED.cost`,
        [accountId, o.ticker, String(o.shares), amount]);
    } else {
      const pos = await c.query(`SELECT shares, cost FROM paper_positions WHERE account_id = $1 AND ticker = $2 FOR UPDATE`, [accountId, o.ticker]);
      const held = pos.rowCount ? Number(pos.rows[0].shares) : 0;
      if (held < o.shares) throw new OrderError(held ? `The account holds ${held} shares of ${o.ticker}, fewer than that.` : `The account holds no ${o.ticker}.`);
      // The cost of what's sold leaves the cost basis in proportion (average cost); selling everything closes it.
      const g = await c.query(`SELECT $4::numeric - CASE WHEN shares = $3::numeric THEN cost ELSE round(cost * $3::numeric / shares, 2) END AS gain
                               FROM paper_positions WHERE account_id = $1 AND ticker = $2`, [accountId, o.ticker, String(o.shares), amount]);
      gain = String(g.rows[0].gain);
      if (held === o.shares) await c.query(`DELETE FROM paper_positions WHERE account_id = $1 AND ticker = $2`, [accountId, o.ticker]);
      else await c.query(`UPDATE paper_positions SET cost = cost - round(cost * $3::numeric / shares, 2), shares = shares - $3::numeric
                          WHERE account_id = $1 AND ticker = $2`, [accountId, o.ticker, String(o.shares)]);
      await c.query(`UPDATE paper_accounts SET cash = cash + $2::numeric WHERE id = $1`, [accountId, amount]);
    }
    let from = null;
    if (o.fromTradeId) {
      const t = await c.query(`SELECT id FROM trades WHERE id = $1 AND ticker = $2 AND type = $3`, [o.fromTradeId, o.ticker, o.side]);
      from = t.rowCount ? o.fromTradeId : null;
    }
    const ins = await c.query(`INSERT INTO paper_orders (account_id, ticker, side, shares, price, amount, price_at, price_source, session, source_trade_id, client_key, gain)
                               VALUES ($1,$2,$3,$4::numeric,$5::numeric,$6::numeric,$7,$8,$9,$10,$11,$12::numeric) RETURNING id`,
      [accountId, o.ticker, o.side, String(o.shares), String(price), amount, as_of, quote.source || "unknown", quote.session, from, o.clientKey, gain]);
    const cash = await c.query(`SELECT cash FROM paper_accounts WHERE id = $1`, [accountId]);
    await c.query("COMMIT");
    return { id: Number(ins.rows[0].id), ticker: o.ticker, side: o.side, shares: o.shares, price, amount: Number(amount), price_at: as_of,
      price_source: quote.source || "unknown", session: quote.session, note, cash: Number(cash.rows[0].cash), gain: gain === null ? null : Number(gain) };
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

