// Signed session cookie. Uses Web Crypto so it runs in middleware (edge) and route handlers (node).
export const COOKIE = "fr_session";
const MAX_AGE = 60 * 60 * 24 * 30; // 30 days

const enc = new TextEncoder();

function b64url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(data: string): Promise<string> {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 16) throw new Error("SESSION_SECRET must be set (at least 16 characters)");
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

/** `gen` is the session generation (kv.session_gen); changing the password bumps it, which signs out other devices. */
export async function makeSession(user: string, gen = 0): Promise<string> {
  const payload = b64url(enc.encode(JSON.stringify({ u: user, g: gen, exp: Math.floor(Date.now() / 1000) + MAX_AGE })));
  return `${payload}.${await hmac(payload)}`;
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export async function verifySession(token: string | undefined, gen = 0): Promise<boolean> {
  if (!token) return false;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return false;
  if (!safeEqual(sig, await hmac(payload))) return false;
  try {
    const json = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    return json.u === (process.env.APP_USERNAME || "admin") && json.exp > Date.now() / 1000 && (json.g ?? 0) === gen;
  } catch {
    return false;
  }
}

export async function checkPassword(user: string, pass: string): Promise<boolean> {
  const u = process.env.APP_USERNAME || "admin";
  const p = process.env.APP_PASSWORD || "";
  if (!p) return false;
  // Compare HMACs so timing doesn't leak the length or content.
  const [a, b, c, d] = await Promise.all([hmac("u:" + user), hmac("u:" + u), hmac("p:" + pass), hmac("p:" + p)]);
  return safeEqual(a, b) && safeEqual(c, d);
}

export const cookieMaxAge = MAX_AGE;
