// Owner only: list, add and remove other logins, and reset their passwords. The middleware also blocks this path
// for everyone but the owner.
import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { MIN_LENGTH, hashPassword } from "@/lib/password";
import { bumpSessionGen, currentUser, ensureUserDefaults, findUser, isOwner, listUsers, validUsername } from "@/lib/users";

export const dynamic = "force-dynamic";

async function ownerOnly() {
  const me = await currentUser();
  return me.owner ? null : NextResponse.json({ error: "Only the owner can manage users." }, { status: 403 });
}

function checkPassword(pw: string): string | null {
  if (pw.length < MIN_LENGTH) return `Use at least ${MIN_LENGTH} characters.`;
  if (pw.length > 200) return "That password is too long.";
  return null;
}

export async function GET() {
  const deny = await ownerOnly();
  if (deny) return deny;
  return NextResponse.json({ users: await listUsers() });
}

/** Add a user: { username, password }. */
export async function POST(req: NextRequest) {
  const deny = await ownerOnly();
  if (deny) return deny;
  const b = await req.json().catch(() => ({}));
  const username = String(b.username || "").trim(), password = String(b.password || "");
  const bad = validUsername(username) || checkPassword(password);
  if (bad) return NextResponse.json({ error: bad }, { status: 400 });
  if (isOwner(username) || (await findUser(username))) {
    return NextResponse.json({ error: "That username is taken." }, { status: 409 });
  }
  const r = await pool.query<{ id: number }>(
    "INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id", [username, await hashPassword(password)]);
  await ensureUserDefaults(r.rows[0].id);
  return NextResponse.json({ ok: true, id: r.rows[0].id });
}

/** Reset a user's password: { id, password }. */
export async function PATCH(req: NextRequest) {
  const deny = await ownerOnly();
  if (deny) return deny;
  const b = await req.json().catch(() => ({}));
  const password = String(b.password || "");
  const bad = checkPassword(password);
  if (bad) return NextResponse.json({ error: bad }, { status: 400 });
  const u = (await listUsers()).find((x) => x.id === Number(b.id));
  if (!u) return NextResponse.json({ error: "No such user." }, { status: 404 });
  if (u.owner) return NextResponse.json({ error: "Change your own password with the form below." }, { status: 400 });
  await pool.query("UPDATE users SET password_hash = $2 WHERE id = $1", [u.id, await hashPassword(password)]);
  await bumpSessionGen(u.id); // signs them out everywhere; they sign in with the new password
  return NextResponse.json({ ok: true });
}

/** Remove a user (?id=). Their follows, alerts and portfolios go with them; they're signed out on their next request. */
export async function DELETE(req: NextRequest) {
  const deny = await ownerOnly();
  if (deny) return deny;
  const id = Number(req.nextUrl.searchParams.get("id"));
  const u = (await listUsers()).find((x) => x.id === id);
  if (!u) return NextResponse.json({ error: "No such user." }, { status: 404 });
  if (u.owner) return NextResponse.json({ error: "The owner can't be removed." }, { status: 400 });
  await pool.query("DELETE FROM users WHERE id = $1", [id]);
  return NextResponse.json({ ok: true });
}
