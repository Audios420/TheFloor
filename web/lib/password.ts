// Login passwords stored in the database as scrypt hashes. The owner (APP_USERNAME) can set one from the app; until
// then the owner's login uses APP_PASSWORD from .env. Other users always have a stored hash. Node only.
import { randomBytes, scrypt as _scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { checkPassword, ownerName } from "./auth";
import { one, pool } from "./db";
import { ensureUserColumns, findUser, isOwner } from "./users";

const scrypt = promisify(_scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const N = 16384, R = 8, P = 1, LEN = 64;
export const MIN_LENGTH = 12;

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

// A hash of nothing in particular, checked against when the username doesn't exist, so that takes as long.
let dummy: Promise<string> | null = null;

async function storedHash(uid: number): Promise<string | null> {
  await ensureUserColumns();
  const row = await one<{ password_hash: string | null }>("SELECT password_hash FROM users WHERE id = $1", [uid]);
  return row?.password_hash ?? null;
}

/** Username and password check for the login form. Returns the account's username as stored, or null. */
export async function verifyLogin(user: string, pass: string): Promise<string | null> {
  const row = await findUser(user);
  if (isOwner(user)) {
    const owner = ownerName();
    if (!row?.password_hash) return (await checkPassword(owner, pass)) ? owner : null;
    return (await verifyHash(pass, row.password_hash)) ? owner : null;
  }
  if (!row?.password_hash) {
    dummy ??= hashPassword(randomBytes(16).toString("hex"));
    await verifyHash(pass, await dummy);
    return null;
  }
  return (await verifyHash(pass, row.password_hash)) ? row.username : null;
}

/** Password alone (the user is already signed in), for the Change password form. */
export async function verifyCurrent(uid: number, username: string, pass: string): Promise<boolean> {
  const stored = await storedHash(uid);
  if (stored) return verifyHash(pass, stored);
  return isOwner(username) && checkPassword(ownerName(), pass);
}

export async function setPassword(uid: number, pass: string): Promise<void> {
  await ensureUserColumns();
  await pool.query("UPDATE users SET password_hash = $2 WHERE id = $1", [uid, await hashPassword(pass)]);
}
