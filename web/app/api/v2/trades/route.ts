import { NextRequest, NextResponse } from "next/server";
import { feedRows, isSort } from "@/lib/feed";
import { closeNote } from "@/lib/search";
import { scoreContext } from "@/lib/v2/score";
import { withScores } from "@/lib/v2/withScores";
import { topScores } from "@/lib/v2/topScores";
import { attachFlags } from "@/lib/v2/flags";
import { chamberLine } from "@/lib/v2/sources";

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
  // Said on the first page of a Senate or House view when that chamber's trades aren't loading.
  const notes = offset ? [] : await Promise.all([f === "senate" || f === "house" ? chamberLine(f === "senate" ? "Senate" : "House") : null, closeNote(query)]);
  const note = notes.filter(Boolean).join(" ") || null;
  if (sort === "score") {
    // Highest score first among all buys disclosed in the last 60 days (scores rest on recent signals). Sells have no score.
    if (f === "sell") return NextResponse.json({ trades: [], more: false, next: 0, note: "Sells have no Floor Score, so this list is empty. Pick another sort to see sells." });
    const scored = await topScores({ f, query, days: 60 });
    const page = scored.slice(offset, offset + PAGE);
    return NextResponse.json({ trades: await attachFlags(page), more: offset + PAGE < scored.length, next: offset + PAGE, note });
  }
  if (!isSort(sort)) return NextResponse.json({ error: "bad sort" }, { status: 400 });
  const [rows, ctx] = await Promise.all([feedRows({ f, sort, query, limit: PAGE + 1, offset }), scoreContext()]);
  const trades = await withScores(rows.slice(0, PAGE), ctx);
  return NextResponse.json({ trades: await attachFlags(trades), more: rows.length > PAGE, next: offset + PAGE, note });
}
