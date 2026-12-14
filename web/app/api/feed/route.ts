import { NextRequest, NextResponse } from "next/server";
import { feedRows, isSort } from "@/lib/feed";

export const dynamic = "force-dynamic";
const PAGE = 30;

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const sort = sp.get("sort") || "new";
  if (!isSort(sort)) return NextResponse.json({ error: "bad sort" }, { status: 400 });
  const offset = Math.max(0, Number(sp.get("offset") || 0));
  const rows = await feedRows({ f: sp.get("f") || "all", sort, query: (sp.get("q") || "").trim(), limit: PAGE + 1, offset });
  return NextResponse.json({ trades: rows.slice(0, PAGE), more: rows.length > PAGE, next: offset + PAGE });
}
