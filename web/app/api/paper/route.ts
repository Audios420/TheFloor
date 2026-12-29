// Paper trading accounts (pretend money): GET lists the signed-in user's accounts with today's values,
// GET ?brief=1 skips the prices (the order sheet only needs names and cash).
// POST { name, starting_cash } opens one. Each user sees only their own.
import { NextRequest, NextResponse } from "next/server";
import { accountsFor, createAccount, fromThisSite, OrderError, spyNow, summary } from "@/lib/paper";
import { parseCash, parseName } from "@/lib/paperCore";
import { currentUser } from "@/lib/users";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const me = await currentUser();
  const rows = await accountsFor(me.id);
  if (req.nextUrl.searchParams.get("brief")) {
    return NextResponse.json({ accounts: rows.map((a) => ({ id: a.id, name: a.name, cash: Number(a.cash) })) }, { headers: { "Cache-Control": "private, no-store" } });
  }
  const spy = rows.length ? await spyNow(me.owner) : null;
  const accounts = await Promise.all(rows.map((a) => summary(a, me.owner, spy)));
  return NextResponse.json({ accounts }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: NextRequest) {
  if (!fromThisSite(req)) return NextResponse.json({ error: "Bad origin" }, { status: 403 });
  const me = await currentUser();
  const b = (await req.json().catch(() => null)) || {};
  const cash = parseCash(b.starting_cash);
  if (!cash) return NextResponse.json({ error: "Starting cash must be between $1,000 and $100,000,000." }, { status: 400 });
  try {
    const r = await createAccount(me.id, parseName(b.name, "Paper account"), cash, me.owner);
    return NextResponse.json({ id: r?.id });
  } catch (e) {
    if (!(e instanceof OrderError)) throw e;
    return NextResponse.json({ error: e.message }, { status: 400 });
  }
}
