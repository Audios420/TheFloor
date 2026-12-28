// Floor Score (beta): the rules are in scoreCore.ts; this file builds their context from the database.
import { clusterBuys } from "../analysis";
import { topTraderIds } from "../signals";
import type { ScoreContext } from "./scoreCore";

export * from "./scoreCore";

const day = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);

export async function scoreContext(): Promise<ScoreContext> {
  const [cl, top] = await Promise.all([clusterBuys(3, 60, 300), topTraderIds()]);
  return { clusters: new Map(cl.map((c: any) => [c.ticker, { first: day(c.first_trade), last: day(c.last_trade) }])), topTraders: top };
}

