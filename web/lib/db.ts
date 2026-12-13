import { Pool, types } from "pg";

// DATE columns come back as "YYYY-MM-DD" strings, not JS Dates shifted by the server time zone.
types.setTypeParser(1082, (v) => v);
// BIGINT (amount ranges) fit comfortably in a JS number.
types.setTypeParser(20, (v) => Number(v));
types.setTypeParser(1700, (v) => Number(v));

const g = globalThis as unknown as { __pool?: Pool };
export const pool = g.__pool ?? new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
g.__pool = pool;

export async function q<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  const r = await pool.query(text, params);
  return r.rows as T[];
}

export async function one<T = any>(text: string, params: unknown[] = []): Promise<T | null> {
  const r = await q<T>(text, params);
  return r[0] ?? null;
}

let uid: number | null = null;
/** The single app user (created by the worker from APP_USERNAME). */
export async function userId(): Promise<number> {
  if (uid) return uid;
  const name = process.env.APP_USERNAME || "admin";
  await pool.query("INSERT INTO users (username) VALUES ($1) ON CONFLICT (username) DO NOTHING", [name]);
  const r = await one<{ id: number }>("SELECT id FROM users WHERE username = $1", [name]);
  uid = r!.id;
  await pool.query("INSERT INTO alert_settings (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [uid]);
  return uid;
}

export async function analytics<T = any>(path: string): Promise<T> {
  const base = process.env.ANALYTICS_URL || "http://analytics:8000";
  const r = await fetch(base + path, { cache: "no-store" });
  if (!r.ok) throw new Error(`analytics ${r.status}: ${await r.text()}`);
  return r.json() as Promise<T>;
}
