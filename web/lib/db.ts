import { headers } from "next/headers";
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
/** The owner's user id (APP_USERNAME, also created by the worker). MCP clients act as the owner. */
export async function ownerId(): Promise<number> {
  if (uid) return uid;
  const name = process.env.APP_USERNAME || "admin";
  await pool.query("INSERT INTO users (username) VALUES ($1) ON CONFLICT (username) DO NOTHING", [name]);
  const r = await one<{ id: number }>("SELECT id FROM users WHERE username = $1", [name]);
  uid = r!.id;
  await pool.query("INSERT INTO alert_settings (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [uid]);
  return uid;
}

/** The signed-in user's id, from the header the middleware sets after checking the session cookie. */
export async function userId(): Promise<number> {
  const name = (await headers()).get("x-floor-user");
  if (!name) throw new Error("Not signed in");
  const owner = process.env.APP_USERNAME || "admin";
  if (name.toLowerCase() === owner.toLowerCase()) return ownerId();
  const r = await one<{ id: number }>("SELECT id FROM users WHERE username = $1", [name]);
  if (!r) throw new Error("Not signed in");
  return r.id;
}

export async function analytics<T = any>(path: string): Promise<T> {
  const base = process.env.ANALYTICS_URL || "http://analytics:8000";
  const r = await fetch(base + path, { cache: "no-store" });
  if (!r.ok) throw new Error(`analytics ${r.status}: ${await r.text()}`);
  return r.json() as Promise<T>;
}
