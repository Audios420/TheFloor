// Paper trading accounts (pretend money): GET lists the signed-in user's accounts with today's values,
// POST { name, starting_cash } opens one. Each user sees only their own.
import { NextRequest, NextResponse } from "next/server";
import { accountsFor, createAccount, fromThisSite, spyNow, summary } from "@/lib/paper";
import { parseCash, parseName } from "@/lib/paperCore";
import { currentUser } from "@/lib/users";

export const dynamic = "force-dynamic";

export async function GET() {
  const me = await currentUser();
  const rows = await accountsFor(me.id);
  const spy = rows.length ? await spyNow(me.owner) : null;
  const accounts = await Promise.all(rows.map((a) => summary(a, me.owner, spy)));
  return NextResponse.json({ accounts }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: NextRequest) {
  if (!fromThisSite(req)) return NextResponse.json({ error: "Bad origin" }, { status: 403 });
  const me = await currentUser();
  const b = await req.json().catch(() => ({}));
  const cash = parseCash(b.starting_cash);
  if (!cash) return NextResponse.json({ error: "Starting cash must be between $1,000 and $100,000,000." }, { status: 400 });
  try {
    const r = await createAccount(me.id, parseName(b.name, "Paper account"), cash, me.owner);
    return NextResponse.json({ id: r?.id });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
