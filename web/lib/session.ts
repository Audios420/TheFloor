// Session generation: a number in kv.session_gen that every session cookie carries. Changing the password bumps it,
// so cookies issued before the change stop working (other devices are signed out). Node only (uses the database).
import { one } from "./db";

let cached: { gen: number; at: number } | null = null;
const TTL = 15_000;

/** `fresh` skips the cache (the middleware is bundled apart from the API routes, so it has its own copy). */
export async function sessionGen(fresh = false): Promise<number> {
  if (!fresh && cached && Date.now() - cached.at < TTL) return cached.gen;
  try {
    const r = await one<{ value: unknown }>("SELECT value FROM kv WHERE key = 'session_gen'");
    cached = { gen: Number(r?.value ?? 0) || 0, at: Date.now() };
  } catch {
    // Database briefly unavailable: keep the last known value rather than signing everyone out.
    cached = { gen: cached?.gen ?? 0, at: Date.now() };
  }
  return cached.gen;
}

export async function bumpSessionGen(): Promise<number> {
  const r = await one<{ value: unknown }>(
    `INSERT INTO kv (key, value) VALUES ('session_gen', '1'::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = to_jsonb(coalesce((kv.value)::text::int, 0) + 1) RETURNING value`);
  const gen = Number(r?.value ?? 0) || 0;
  cached = { gen, at: Date.now() };
  return gen;
}

