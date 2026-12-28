// Top Floor Scores, shared by the Trades screen (sort by score), Today and the MCP tool. See rankCore.ts.
import { feedRows } from "../feed";
import { rankScored } from "./rankCore";
import { scoreContext } from "./score";
import { withScores } from "./withScores";

/** Every buy disclosed in the last `days` days that matches the filter, scored and ranked, big filings folded. */
export async function topScores(opts: { f: string; query?: string; days: number }) {
  const since = new Date(Date.now() - opts.days * 864e5).toISOString().slice(0, 10);
  const f = opts.f === "buy" || opts.f === "sell" ? "all" : opts.f;
  const [ctx, rows] = await Promise.all([
    scoreContext(),
    // A cap only as a guard: a normal 60 days holds a few thousand buys.
    feedRows({ f, sort: "new", query: opts.query || "", limit: 50000, offset: 0, since, buys: true }),
  ]);
  return rankScored((await withScores(rows, ctx)) as any[]);
}
