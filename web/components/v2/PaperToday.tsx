"use client";
// Paper trading's place on Today: the user's accounts and how they're doing, or what it is and how to start.
import Link from "next/link";
import { useData } from "./data";
import type { PaperAcct } from "./PaperTrade";
import { LoadError, Section, Skeleton } from "./ui";
import { money, pct } from "@/lib/format";

const SHOWN = 2;

export default function PaperToday() {
  const acct = useData<{ accounts: PaperAcct[] }>("/api/paper");
  const { data, error } = acct;
  const all = data?.accounts || [];
  return (
    <Section title="Paper trading" action={all.length > SHOWN ? `All ${all.length} accounts ›` : "Open ›"} href="/paper">
      <LoadError of={[acct]} />
      <div className="v-list">
        {!data ? !error && <Skeleton n={1} h={70} /> : all.length ? all.slice(0, SHOWN).map((x) => (
          <Link key={x.id} href={`/paper/${x.id}`} className="v-card v-li">
            <div className="v-li__main"><b>{x.name}</b>
              <small>{x.positions} {x.positions === 1 ? "stock" : "stocks"} · pretend money{x.spy_ret_pct !== null ? ` · S&P 500 ${pct(x.spy_ret_pct)}` : ""}</small></div>
            <div className="v-li__end"><b className={x.ret_pct >= 0 ? "up" : "down"}>{pct(x.ret_pct)}</b>{money(x.value)}</div>
          </Link>
        )) : (
          <Link href="/paper" className="v-card v-li">
            <div className="v-li__main"><b>Try a trade with pretend money</b>
              <small>Open an account, then tap Copy trade on a recent buy. Nothing goes to a broker.</small></div>
            <div className="v-li__end">›</div>
          </Link>
        )}
      </div>
    </Section>
  );
}
