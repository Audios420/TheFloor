// One paper account: GET its holdings, orders and dividends; PATCH { name } renames it, PATCH { reset: true,
// starting_cash? } starts it over; DELETE removes it. Only the account's own user can touch it.
import { NextRequest, NextResponse } from "next/server";
import { one } from "@/lib/db";
import { accountFor, earned, events, fromThisSite, orders, resetAccount, spyNow, summary } from "@/lib/paper";
import { parseCash, parseId, parseName } from "@/lib/paperCore";
import { currentUser } from "@/lib/users";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const me = await currentUser();
  const a = await accountFor(me.id, parseId((await params).id));
  if (!a) return NextResponse.json({ error: "Account not found" }, { status: 404 });
  const s = await summary(a, me.owner, await spyNow(me.owner));
  return NextResponse.json({ account: s, orders: await orders(a.id), events: await events(a.id), earned: await earned(a.id) }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  if (!fromThisSite(req)) return NextResponse.json({ error: "Bad origin" }, { status: 403 });
  const me = await currentUser();
  const id = parseId((await params).id);
  const a = await accountFor(me.id, id);
  if (!a) return NextResponse.json({ error: "Account not found" }, { status: 404 });
  const b = (await req.json().catch(() => null)) || {};
  if (b.reset) {
    const cash = b.starting_cash === undefined || b.starting_cash === null || b.starting_cash === "" ? null : parseCash(b.starting_cash);
    if (cash === null && b.starting_cash !== undefined && b.starting_cash !== null && b.starting_cash !== "") return NextResponse.json({ error: "Starting cash must be between $1,000 and $100,000,000." }, { status: 400 });
    await resetAccount(me.id, id, cash, me.owner);
  }
  if (typeof b.name === "string") await one(`UPDATE paper_accounts SET name = $3 WHERE id = $1 AND user_id = $2`, [id, me.id, parseName(b.name, a.name)]);
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  if (!fromThisSite(req)) return NextResponse.json({ error: "Bad origin" }, { status: 403 });
  const me = await currentUser();
  const r = await one(`DELETE FROM paper_accounts WHERE id = $1 AND user_id = $2 RETURNING id`, [parseId((await params).id), me.id]);
  return r ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Account not found" }, { status: 404 });
}
