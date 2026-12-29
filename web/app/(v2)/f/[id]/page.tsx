"use client";
// One filing and every trade in it, best Floor Score first. A folded card on Today or Trades opens this.
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import TradeCard, { type V2Trade } from "@/components/v2/TradeCard";
import { useAction, useData, usePageTitle } from "@/components/v2/data";
import { ErrorLine, Footer, LoadError, Skeleton } from "@/components/v2/ui";
import { day } from "@/lib/format";

interface Filing { id: number; chamber: string; filing_date: string | null; status: string; slug: string | null; full_name: string | null; party: string | null; state: string | null;
  link: { url: string; host: string } | null; trades: number; scored: number }
interface Page { filing: Filing; trades: V2Trade[]; more: boolean; next: number }

export default function FilingPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const filing = useData<Page>(`/api/v2/filings/${id}`);
  const { data, error } = filing;
  const [rows, setRows] = useState<V2Trade[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const { busy, error: moreErr, run } = useAction();
  useEffect(() => { if (data) { setRows(data.trades); setNext(data.more ? data.next : null); } }, [data]);
  const more = () => run(async () => {
    if (next === null) return;
    const p = await api<Page>(`/api/v2/filings/${id}?offset=${next}`); setRows((r) => [...r, ...p.trades]); setNext(p.more ? p.next : null);
  });
  const f = data?.filing;
  usePageTitle(f ? `Filing by ${f.full_name || "a member"}` : "Filing");
  return (
    <>
      <div className="v-row" style={{ marginTop: 0 }}>
        <button type="button" className="v-back" onClick={() => (history.length > 1 ? router.back() : router.push("/trades"))}>‹ Back</button>
      </div>
      <LoadError page of={[filing]} links={[{ href: "/trades", label: "All trades" }]} />
      {!f ? !error && <div className="v-stack"><Skeleton n={3} /></div> : (
        <>
          <header className="v-head">
            <p className="v-eyebrow">{f.chamber} filing · {day(f.filing_date)}</p>
            <h1 className="v-title">{f.slug ? <Link href={`/m/${f.slug}`}>{f.full_name}</Link> : f.full_name}</h1>
            <p className="v-muted" style={{ margin: "4px 0 0" }}>{f.trades} trades{f.scored ? `, ${f.scored} with a Floor Score` : ""}. Best score first.</p>
          </header>
          {f.link && <div className="v-row" style={{ marginTop: 0 }}><a className="v-btn" href={f.link.url} target="_blank" rel="noopener noreferrer nofollow">Official filing ↗</a><span className="v-note">Opens {f.link.host}</span></div>}
          <div className="v-stack v-stack--wide">{rows.map((t) => <TradeCard key={t.id} t={t} hideMember />)}</div>
          <ErrorLine error={moreErr} />
          {next !== null && <div className="v-row"><button type="button" className="v-btn" onClick={more} disabled={busy}>{busy ? "Loading…" : "Show more"}</button></div>}
        </>
      )}
      <Footer />
    </>
  );
}
