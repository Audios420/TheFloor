// Users other than the owner (APP_USERNAME). The owner adds them under Alerts → Users; each one signs in with
// their own password and has their own follows, alerts and paper portfolios. Node only.
import { headers } from "next/headers";
import { ownerName } from "./auth";
import { one, pool, q, userId } from "./db";

export const USER_HEADER = "x-floor-user"; // set by the middleware from the verified session, stripped from requests

let ready: Promise<unknown> | null = null;
/** The worker's schema adds these too; this covers a web deploy that lands first. */
export function ensureUserColumns() {
  ready ??= pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
                        ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();
                        ALTER TABLE users ADD COLUMN IF NOT EXISTS session_gen INT NOT NULL DEFAULT 0`)
    .catch((e) => { ready = null; throw e; });
  return ready;
}

export function isOwner(name: string): boolean {
  return name.toLowerCase() === ownerName().toLowerCase();
}

/** Look a user up by name, ignoring case. */
export async function findUser(name: string): Promise<{ id: number; username: string; password_hash: string | null; session_gen: number } | null> {
  await ensureUserColumns();
  return one("SELECT id, username, password_hash, session_gen FROM users WHERE lower(username) = lower($1) ORDER BY id LIMIT 1", [name]);
}

/** Sign out every session of a user (their cookies carry the old generation). Returns the new generation. */
export async function bumpSessionGen(uid: number): Promise<number> {
  await ensureUserColumns();
  const r = await one<{ session_gen: number }>("UPDATE users SET session_gen = session_gen + 1 WHERE id = $1 RETURNING session_gen", [uid]);
  return r?.session_gen ?? 0;
}

export function validUsername(name: string): string | null {
  if (!/^[A-Za-z0-9._-]{2,40}$/.test(name)) return "Use 2 to 40 letters, numbers, dots, dashes or underscores.";
  return null;
}

/** Same defaults the worker gives the owner (worker/floor/db.py migrate). */
export async function ensureUserDefaults(uid: number): Promise<void> {
  await pool.query("INSERT INTO alert_settings (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [uid]);
  await pool.query(`INSERT INTO alert_rules (user_id, rule, enabled, threshold) VALUES
      ($1, 'big_trade', true, 100000), ($1, 'committee_sector', true, NULL), ($1, 'late_filing', false, 45),
      ($1, 'cluster', true, NULL), ($1, 'top_trader', true, NULL), ($1, 'high_score', true, 70),
      ($1, 'watch_exit', true, NULL), ($1, 'flag_election', true, NULL), ($1, 'flag_hearing', true, NULL),
      ($1, 'flag_insider', true, NULL) ON CONFLICT DO NOTHING`, [uid]);
}

export async function listUsers(): Promise<{ id: number; username: string; created_at: string; owner: boolean }[]> {
  await ensureUserColumns();
  const rows = await q<{ id: number; username: string; created_at: string }>(
    "SELECT id, username, created_at FROM users ORDER BY id");
  return rows.map((r) => ({ ...r, owner: isOwner(r.username) }));
}

/** The signed-in user (from the middleware's header). */
export async function currentUser(): Promise<{ id: number; username: string; owner: boolean }> {
  const username = (await headers()).get(USER_HEADER) || "";
  const id = await userId();
  return { id, username, owner: isOwner(username) };
}
