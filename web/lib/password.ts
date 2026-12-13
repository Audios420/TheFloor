// Login password stored in the database (set from the app), so it can change without editing the server's .env.
// Until it's set, the login uses APP_PASSWORD from .env. Node only: not imported by middleware.
import { randomBytes, scrypt as _scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { checkPassword } from "./auth";
import { one, pool, userId } from "./db";

const scrypt = promisify(_scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const N = 16384, R = 8, P = 1, LEN = 64;
export const MIN_LENGTH = 12;

let ready: Promise<unknown> | null = null;
function ensureColumn() {
  // The worker's schema adds it too; this covers a web deploy that lands first.
  ready ??= pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT").catch((e) => { ready = null; throw e; });
  return ready;
}

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const h = await scrypt(pw, salt, LEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${h.toString("base64")}`;
}

async function verifyHash(pw: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64");
  const got = await scrypt(pw, Buffer.from(salt, "base64"), want.length, { N: +n, r: +r, p: +p });
  return got.length === want.length && timingSafeEqual(got, want);
}

async function storedHash(): Promise<string | null> {
  await ensureColumn();
  const uid = await userId();
  const row = await one<{ password_hash: string | null }>("SELECT password_hash FROM users WHERE id = $1", [uid]);
  return row?.password_hash ?? null;
}

/** Username and password check for the login form. */
export async function verifyLogin(user: string, pass: string): Promise<boolean> {
  const stored = await storedHash();
  if (!stored) return checkPassword(user, pass);
  const okPass = await verifyHash(pass, stored); // always run it, so a wrong username takes as long
  return okPass && user === (process.env.APP_USERNAME || "admin");
}

/** Password alone (the user is already signed in), for the Change password form. */
export async function verifyCurrent(pass: string): Promise<boolean> {
  const stored = await storedHash();
  if (stored) return verifyHash(pass, stored);
  return checkPassword(process.env.APP_USERNAME || "admin", pass);
}

export async function setPassword(pass: string): Promise<void> {
  await ensureColumn();
  const uid = await userId();
  await pool.query("UPDATE users SET password_hash = $2 WHERE id = $1", [uid, await hashPassword(pass)]);
}
