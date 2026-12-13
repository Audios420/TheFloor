"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { day } from "@/lib/format";
import { stag } from "@/lib/motion";
import { useNav } from "./nav";

interface Analysis {
  summary: string;
  trading_style: string;
  track_record: string;
  signals: { title: string; detail: string }[];
  opportunities: { ticker: string; idea: string; why: string; risks: string; conviction: "low" | "medium" | "high" }[];
  cautions: string[];
}
interface State {
  cached: { analysis: Analysis; created_at: string; trades_seen: number; model: string; new_trades: number } | null;
  key_configured: boolean;
  running: boolean;
}

/** "AI analysis" card on a member page: shows the cached analysis, or runs a new one with Claude on request. */
export default function AiAnalysis({ slug, last }: { slug: string; last: string }) {
  const nav = useNav();
  const [s, setS] = useState<State | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [secs, setSecs] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    setS(null); setErr("");
    api<State>(`/api/members/${slug}/analysis`).then((d) => live && setS(d)).catch((e) => live && setErr(e.message));
    return () => { live = false; };
  }, [slug]);

  useEffect(() => {
    if (!busy) return;
    setSecs(0);
    const t = setInterval(() => setSecs((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [busy]);

  useEffect(() => {
    if (s?.cached && box.current) stag(box.current.querySelectorAll(".x-ai-sec"));
  }, [s?.cached?.created_at]);

  async function run() {
    setBusy(true); setErr("");
    try {
      setS(await api<State>(`/api/members/${slug}/analysis`, { json: {} }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const a = s?.cached?.analysis;
  return (
    <div className="x-card x-h" style={{ gap: 12 }} ref={box} aria-busy={busy}>
      <div className="x-row">
        <p className="x-h3 x-grow">AI analysis</p>
        {s?.key_configured && (
          <button type="button" className={"x-btn" + (a ? "" : " x-btn--solid")} onClick={run} disabled={busy}>
            {busy ? "Analyzing…" : a ? "Refresh" : "Analyze"}
          </button>
        )}
      </div>
      {!s && !err && <p className="x-muted">Loading…</p>}
      {s && !s.key_configured && (
        <>
          <p className="x-muted">Claude can summarize {last}&apos;s trading and point out tickers worth a closer look. Add your Anthropic API key first.</p>
          <button type="button" className="x-btn" onClick={() => nav.switchTab("alerts")}>Add API key (in Alerts)</button>
        </>
      )}
      {s?.key_configured && !a && !busy && (
        <p className="x-muted">Runs Claude on {last}&apos;s disclosed trades, track record, committee overlap and cluster buys with other members.
          Uses your API key (usually well under $1 per run) and takes about a minute. The result is saved, so viewing it again is free.</p>
      )}
      {busy && <p className="x-muted" role="status">Claude is reading {last}&apos;s trades… {secs}s (usually 30–120 seconds)</p>}
      {err && <p className="x-err" role="alert">{err}</p>}
      {a && (
        <>
          <p className="x-meta">
            Generated {day(s!.cached!.created_at.slice(0, 10))}
            {s!.cached!.new_trades > 0 ? <> · <span className="x-down">{s!.cached!.new_trades} new trade{s!.cached!.new_trades === 1 ? "" : "s"} since, tap Refresh</span></> : " · up to date"}
          </p>
          <div className="x-ai-sec x-h" style={{ gap: 6 }}><p>{a.summary}</p></div>
          <div className="x-ai-sec x-h" style={{ gap: 6 }}><p className="x-label">Trading style</p><p className="x-muted">{a.trading_style}</p></div>
          <div className="x-ai-sec x-h" style={{ gap: 6 }}><p className="x-label">Track record (estimates from disclosed ranges)</p><p className="x-muted">{a.track_record}</p></div>
          {a.signals.length > 0 && (
            <div className="x-ai-sec x-h" style={{ gap: 8 }}>
              <p className="x-label">Signals</p>
              <ul className="x-h" style={{ gap: 8, listStyle: "none", padding: 0, margin: 0 }}>
                {a.signals.map((g, i) => <li key={i}><b>{g.title}.</b> <span className="x-muted">{g.detail}</span></li>)}
              </ul>
            </div>
          )}
          <div className="x-ai-sec x-h" style={{ gap: 8 }}>
            <p className="x-label">Potential opportunities to research</p>
            {a.opportunities.length ? (
              <ul className="x-list">
                {a.opportunities.map((o, i) => (
                  <li key={i} style={{ display: "block" }}>
                    <div className="x-row" style={{ gap: 8 }}>
                      <button type="button" className="x-btn" style={{ minHeight: 44 }} onClick={() => nav.openStock(o.ticker)} aria-label={`Open ${o.ticker} stock page`}>{o.ticker}</button>
                      <span className="x-grow x-name">{o.idea}</span>
                      <span className={"x-meta " + (o.conviction === "high" ? "x-up" : "")}>{o.conviction} conviction</span>
                    </div>
                    <p className="x-muted" style={{ marginTop: 6 }}>{o.why}</p>
                    <p className="x-meta" style={{ marginTop: 4 }}>Risks: {o.risks}</p>
                  </li>
                ))}
              </ul>
            ) : <p className="x-empty">Nothing stands out right now.</p>}
          </div>
          {a.cautions.length > 0 && (
            <div className="x-ai-sec x-h" style={{ gap: 6 }}>
              <p className="x-label">Caveats</p>
              <ul style={{ margin: 0, paddingLeft: 18 }}>{a.cautions.map((c, i) => <li key={i} className="x-muted">{c}</li>)}</ul>
            </div>
          )}
        </>
      )}
      <p className="x-meta">AI-generated from public STOCK Act disclosures and may be wrong. Not investment advice.</p>
    </div>
  );
}
