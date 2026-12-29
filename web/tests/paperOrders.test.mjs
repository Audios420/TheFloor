// Paper orders against a real Postgres (lib/paperOrders.ts): exact cents, no overspending, no overselling, and a
// double tap fills once. Runs when TEST_DATABASE_URL is set (CI's web job has a database); skipped otherwise.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import pg from "pg";
import { placeOrderWith, OrderError } from "../lib/paperOrders.ts";

const url = process.env.TEST_DATABASE_URL;
const opts = { skip: url ? false : "TEST_DATABASE_URL not set" };
let pool, uid;

const at = (price, session = "regular") => ({ fill: { ok: true, price, as_of: new Date().toISOString(), note: "test" }, source: "test", session });
const newAccount = async (cash) => (await pool.query(`INSERT INTO paper_accounts (user_id, name, starting_cash, cash) VALUES ($1, 't', $2, $2) RETURNING id`, [uid, cash])).rows[0].id;
const cash = async (id) => (await pool.query(`SELECT cash::text FROM paper_accounts WHERE id = $1`, [id])).rows[0].cash;
const pos = async (id, t) => (await pool.query(`SELECT shares::float AS shares, cost::text FROM paper_positions WHERE account_id = $1 AND ticker = $2`, [id, t])).rows[0];
let n = 0;
const key = () => `k${Date.now()}x${n++}`;

before(async () => {
  if (!url) return;
  pool = new pg.Pool({ connectionString: url, max: 6 });
  await pool.query(readFileSync(new URL("../../worker/floor/schema.sql", import.meta.url), "utf8"));
  uid = (await pool.query(`INSERT INTO users (username) VALUES ('paper-test-' || md5(random()::text)) RETURNING id`)).rows[0].id;
});
after(async () => {
  if (!pool) return;
  await pool.query(`DELETE FROM users WHERE id = $1`, [uid]);
  await pool.end();
});

test("a buy takes exactly shares x price from cash, in cents", opts, async () => {
  const a = await newAccount("1000.00");
  const o = await placeOrderWith(pool, uid, a, { ticker: "ABC", side: "buy", shares: 3, clientKey: key(), fromTradeId: null }, at(33.3333));
  assert.equal(o.amount, 100);
  assert.equal(await cash(a), "900.00");
  assert.deepEqual(await pos(a, "ABC"), { shares: 3, cost: "100.00" });
});

test("selling part keeps the average cost; selling the rest empties the position", opts, async () => {
  const a = await newAccount("10000.00");
  await placeOrderWith(pool, uid, a, { ticker: "XYZ", side: "buy", shares: 3, clientKey: key(), fromTradeId: null }, at(10.01));
  await placeOrderWith(pool, uid, a, { ticker: "XYZ", side: "sell", shares: 1, clientKey: key(), fromTradeId: null }, at(12));
  assert.deepEqual(await pos(a, "XYZ"), { shares: 2, cost: "20.02" });
  await placeOrderWith(pool, uid, a, { ticker: "XYZ", side: "sell", shares: 2, clientKey: key(), fromTradeId: null }, at(9.5));
  assert.equal(await pos(a, "XYZ"), undefined);
  assert.equal(await cash(a), (10000 - 30.03 + 12 + 19).toFixed(2));
});

test("no spending more than the cash, and no selling more than is held", opts, async () => {
  const a = await newAccount("1000.00");
  await assert.rejects(placeOrderWith(pool, uid, a, { ticker: "ABC", side: "buy", shares: 11, clientKey: key(), fromTradeId: null }, at(100)), OrderError);
  await assert.rejects(placeOrderWith(pool, uid, a, { ticker: "ABC", side: "sell", shares: 1, clientKey: key(), fromTradeId: null }, at(100)), /holds no ABC/);
  await placeOrderWith(pool, uid, a, { ticker: "ABC", side: "buy", shares: 2, clientKey: key(), fromTradeId: null }, at(100));
  await assert.rejects(placeOrderWith(pool, uid, a, { ticker: "ABC", side: "sell", shares: 3, clientKey: key(), fromTradeId: null }, at(100)), /holds 2 shares/);
  assert.equal(await cash(a), "800.00");
});

test("a double tap (same confirm) fills once, even when both arrive together", opts, async () => {
  const a = await newAccount("1000.00");
  const k = key();
  const o = { ticker: "ABC", side: "buy", shares: 1, clientKey: k, fromTradeId: null };
  const [x, y] = await Promise.all([placeOrderWith(pool, uid, a, o, at(50)), placeOrderWith(pool, uid, a, o, at(50))]);
  assert.equal(x.id, y.id);
  assert.equal(await cash(a), "950.00");
});

test("two different orders at once can't both spend the same cash", opts, async () => {
  const a = await newAccount("1000.00");
  const tries = await Promise.allSettled([1, 2, 3].map(() =>
    placeOrderWith(pool, uid, a, { ticker: "ABC", side: "buy", shares: 6, clientKey: key(), fromTradeId: null }, at(100))));
  assert.equal(tries.filter((t) => t.status === "fulfilled").length, 1);
  assert.equal(await cash(a), "400.00");
});

test("another user's account can't be traded", opts, async () => {
  const a = await newAccount("1000.00");
  await assert.rejects(placeOrderWith(pool, uid + 100000, a, { ticker: "ABC", side: "buy", shares: 1, clientKey: key(), fromTradeId: null }, at(1)), /not found/);
});

test("no price means no fill, and nothing changes", opts, async () => {
  const a = await newAccount("1000.00");
  await assert.rejects(placeOrderWith(pool, uid, a, { ticker: "ABC", side: "buy", shares: 1, clientKey: key(), fromTradeId: null },
    { fill: { ok: false, error: "no price" }, source: null, session: null }), /no price/);
  assert.equal(await cash(a), "1000.00");
});

test("a sale records what it made against the average cost", opts, async () => {
  const a = await newAccount("10000.00");
  const go = (side, shares, price) => placeOrderWith(pool, uid, a, { ticker: "GAIN", side, shares, clientKey: key(), fromTradeId: null }, at(price));
  assert.equal((await go("buy", 3, 10.01)).gain, null);
  assert.equal((await go("sell", 1, 12)).gain, 1.99);
  assert.equal((await go("sell", 2, 9.5)).gain, -1.02);
  const r = await pool.query(`SELECT sum(gain)::text AS g FROM paper_orders WHERE account_id = $1`, [a]);
  assert.equal((Number(await cash(a)) - 10000).toFixed(2), r.rows[0].g); // everything sold: cash moved by the gains exactly
});

test("an order worth less than a cent is refused", opts, async () => {
  const a = await newAccount("1000.00");
  await assert.rejects(placeOrderWith(pool, uid, a, { ticker: "TINY", side: "buy", shares: 1, clientKey: key(), fromTradeId: null }, at(0.001)), /less than one cent/);
});
