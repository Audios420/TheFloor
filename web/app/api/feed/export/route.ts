// CSV of the Feed with the same filter, search and sort (up to 5,000 rows).
import { NextRequest, NextResponse } from "next/server";
import { feedRows, isSort } from "@/lib/feed";

export const dynamic = "force-dynamic";
const MAX = 5000;

const COLS: [string, (r: any) => unknown][] = [
  ["disclosure_date", (r) => r.disclosure_date], ["trade_date", (r) => r.trade_date],
  ["member", (r) => r.full_name], ["party", (r) => r.party], ["state", (r) => r.state], ["chamber", (r) => r.chamber],
  ["owner", (r) => r.owner], ["type", (r) => r.type], ["ticker", (r) => r.ticker], ["asset", (r) => r.company || r.asset],
  ["option", (r) => r.option_kind], ["amount_low", (r) => r.amount_low], ["amount_high", (r) => r.amount_high],
  ["filing_lag_days", (r) => r.filing_lag_days], ["pct_since_trade_est", (r) => r.chg], ["pct_since_disclosure_est", (r) => r.chg_disc],
  ["spy_since_disclosure", (r) => r.spy_disc], ["committee_sector", (r) => (r.committee_hit ? "yes" : "")],
  ["source", (r) => r.source], ["filing_url", (r) => r.source_url],
];

function cell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  // Keep spreadsheet apps from running a cell as a formula.
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const sort = sp.get("sort") || "new";
  if (!isSort(sort)) return NextResponse.json({ error: "bad sort" }, { status: 400 });
  const rows = await feedRows({ f: sp.get("f") || "all", sort, query: (sp.get("q") || "").trim(), limit: MAX, offset: 0 });
  const lines = [COLS.map(([h]) => h).join(","), ...rows.map((r) => COLS.map(([, get]) => cell(get(r))).join(","))];
  const note = "# Estimates from disclosed ranges. Data from public STOCK Act disclosures. Not investment advice.";
  const date = new Date().toISOString().slice(0, 10);
  return new NextResponse([note, ...lines].join("\r\n") + "\r\n", {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="floor-report-${date}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
