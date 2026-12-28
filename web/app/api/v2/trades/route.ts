import { NextRequest, NextResponse } from "next/server";
import { feedRows, isSort } from "@/lib/feed";
import { scoreContext } from "@/lib/v2/score";
import { withScores } from "@/lib/v2/withScores";
import { attachFlags } from "@/lib/v2/flags";

export const dynamic = "force-dynamic";

const PAGE = 30;
const FILTERS = new Set(["all", "buy", "sell", "senate", "house", "big", "committee", "family", "flagged"]);

/** The Feed with Floor Scores. ?f=&sort=(feed sorts or "score")&q=&offset= */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const f = FILTERS.has(sp.get("f") || "") ? sp.get("f")! : "all";
  const sort = sp.get("sort") || "new";
  const query = (sp.get("q") || "").trim().slice(0, 60);
  const offset = Math.max(0, Math.min(5000, Number(sp.get("offset")) || 0));
  const ctx = await scoreContext();
  if (sort === "score") {
    // Highest score first among buys disclosed lately (scores rest on recent signals).
    const rows = await feedRows({ f: f === "sell" ? "sell" : f, sort: "new", query, limit: 800, offset: 0 });
    const cutoff = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
    const scored = (await withScores(rows.filter((r: any) => r.disclosure_date >= cutoff), ctx))
      .filter((r) => r.floor_score !== null)
      .sort((a, b) => (b.floor_score! - a.floor_score!) || String(b.disclosure_date).localeCompare(String(a.disclosure_date)));
    const page = scored.slice(offset, offset + PAGE);
    return NextResponse.json({ trades: await attachFlags(page), more: offset + PAGE < scored.length, next: offset + PAGE });
  }
  if (!isSort(sort)) return NextResponse.json({ error: "bad sort" }, { status: 400 });
  const rows = await feedRows({ f, sort, query, limit: PAGE + 1, offset });
  const trades = await withScores(rows.slice(0, PAGE), ctx);
  return NextResponse.json({ trades: await attachFlags(trades), more: rows.length > PAGE, next: offset + PAGE });
}
