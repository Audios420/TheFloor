"use client";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { MemberLite, Party, Trade } from "@/lib/types";
import { day, fullName, initials, lagLabel, partyTag, pct, range, verb } from "@/lib/format";
import { G } from "@/lib/motion";
import { useNav } from "./nav";

export const Chev = () => (
  <svg className="x-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
);

export const BellIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15Z" /><path d="M10 20.5a2 2 0 0 0 4 0" /></svg>
);

export const BackIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
);

export function Avatar({ m, lg }: { m: Pick<MemberLite, "full_name">; lg?: boolean }) {
  return <span className={"x-av" + (lg ? " x-av--lg" : "")} aria-hidden="true">{initials(m)}</span>;
}

export function PartyTag({ party, state }: { party: Party; state: string | null }) {
  return <span className="x-party">{partyTag(party, state)}</span>;
}

export function partyAttr(p: Party): string {
  return p || "I";
}

export function Switch({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" className="x-switch" role="switch" aria-checked={on} aria-label={label} disabled={disabled}
      onClick={() => onChange(!on)} />
  );
}

/** iOS segmented control with a GSAP sliding pill. */
export function Seg<T extends string>({ options, value, onChange, label }: {
  options: { v: T; label: string }[]; value: T; onChange: (v: T) => void; label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  const first = useRef(true);
  const place = useCallback((animate: boolean) => {
    const seg = ref.current, p = pill.current;
    if (!seg || !p) return;
    const b = seg.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    if (!b || !b.offsetWidth) return;
    const g = G();
    if (g && animate) g.to(p, { x: b.offsetLeft, width: b.offsetWidth, duration: 0.38, ease: "power3.out", overwrite: true });
    else { p.style.width = b.offsetWidth + "px"; p.style.transform = `translateX(${b.offsetLeft}px)`; }
  }, []);
  useLayoutEffect(() => { place(!first.current); first.current = false; }, [value, place]);
  useEffect(() => {
    const seg = ref.current;
    if (!seg) return;
    const ro = new ResizeObserver(() => place(false));
    ro.observe(seg);
    return () => ro.disconnect();
  }, [place]);
  return (
    <div className="x-seg x-seg--ready" ref={ref} role="group" aria-label={label}>
      <span className="x-seg__pill" ref={pill} aria-hidden="true" style={{ transition: "none" }} />
      {options.map((o) => (
        <button key={o.v} type="button" aria-pressed={o.v === value} onClick={() => onChange(o.v)}>{o.label}</button>
      ))}
    </div>
  );
}

export function Chips<T extends string>({ options, value, onChange, label }: {
  options: { v: T; label: string }[]; value: T; onChange: (v: T) => void; label: string;
}) {
  return (
    <div className="x-chips" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.v} className="x-chip" type="button" aria-pressed={o.v === value} onClick={() => onChange(o.v)}>{o.label}</button>
      ))}
    </div>
  );
}

export function Footer({ note }: { note?: string }) {
  return (
    <footer className="x-foot">
      {note && <p className="fineprint">{note}</p>}
      <p className="x-legal">Data from public STOCK Act disclosures. Not investment advice.</p>
    </footer>
  );
}

export function TopBar({ title, back, brand }: { title: string; back?: boolean; brand?: boolean }) {
  const nav = useNav();
  return (
    <header className={"x-topbar" + (brand ? " x-topbar--brand" : "")}>
      {back && (
        <button type="button" className="x-back" onClick={nav.back}>
          <BackIcon /><span className="x-back-label">Back</span>
        </button>
      )}
      <p className="x-topbar__title">{title}</p>
    </header>
  );
}

/** `note` is an optional extra line under the dates, e.g. the stat the feed is sorted by. */
export function TradeCard({ r, note }: { r: Trade; note?: string }) {
  const nav = useNav();
  const l = lagLabel(r.filing_lag_days);
  const cls = r.type === "buy" ? "buy" : "sell";
  return (
    <article className="x-trade" data-party={partyAttr(r.party)}>
      <div className="x-row">
        <button type="button" className="x-who" data-member={r.slug} onClick={() => nav.openMember(r.slug)} aria-label={`Open ${fullName(r)} profile`}>
          <Avatar m={r} />
          <span className="x-grow">
            <span className="x-name" style={{ display: "block" }}>{fullName(r)}</span>
            <span className="x-meta"><PartyTag party={r.party} state={r.state} /> {r.chamber}{r.owner !== "Self" ? ` · ${r.owner}` : ""}</span>
          </span>
        </button>
        <span className={"x-act x-act--" + cls}>{verb(r.type)}</span>
      </div>
      <div className="x-row">
        {r.ticker ? (
          <button type="button" className="x-who" data-push="stock" onClick={() => nav.openStock(r.ticker!)} aria-label={`Open ${r.ticker} stock page`}>
            <span className="x-grow"><span className="x-tk">{r.ticker}</span> <span className="x-meta">{r.company || r.asset}</span></span>
          </button>
        ) : (
          <span className="x-grow" style={{ minWidth: 0 }}><span className="x-asset">{r.asset}</span></span>
        )}
        <div style={{ textAlign: "right", flex: "none" }}>
          <p className="x-amt">{range(r.amount_low, r.amount_high)}</p>
          {r.chg !== null && r.chg !== undefined && (
            <p className={"x-meta " + (r.chg >= 0 ? "x-up" : "x-down")}>{pct(r.chg)} since trade</p>
          )}
          {r.chg_disc !== null && r.chg_disc !== undefined && (
            <p className={"x-meta " + (r.chg_disc >= 0 ? "x-up" : "x-down")}
              title={r.spy_disc != null ? `S&P 500 ${pct(r.spy_disc)} over the same days` : undefined}>
              {pct(r.chg_disc)} since disclosed{r.spy_disc != null ? ` · S&P ${pct(r.spy_disc)}` : ""}
            </p>
          )}
        </div>
      </div>
      <div className="x-dates">
        <span>Traded <b>{day(r.trade_date)}</b></span>
        <span>Disclosed <b>{day(r.disclosure_date)}</b></span>
        <span className={"x-lag" + (l.late ? " x-lag--late" : "")}>{l.text}</span>
        {r.committee_hit && (
          <span className="x-lag" title="The stock's sector is one a committee this member sits on oversees">Committee sector</span>
        )}
        {r.option_kind && (
          <span className="x-lag" title={r.option_kind === "put" ? "Put option: a bet that the stock falls. Not counted in return estimates." : "Option trade. Not counted in return estimates."}>
            {r.option_kind === "call" ? "Call option" : r.option_kind === "put" ? "Put option" : "Option"}
          </span>
        )}
        {r.source === "ocr" && (
          <span className="x-lag" title="Read by OCR from a scanned paper filing. Check the filing if it matters.">Scanned</span>
        )}
        <a className="x-src" href={r.source_url} target="_blank" rel="noopener noreferrer" style={{ marginLeft: "auto" }}>Filing ↗</a>
      </div>
      {note && <p className="x-meta">{note}</p>}
    </article>
  );
}

export function Skeleton({ kind, n = 3 }: { kind: "card" | "row" | "tile"; n?: number }) {
  return <>{Array.from({ length: n }, (_, i) => <div key={i} className={"x-skel x-skel--" + kind} aria-hidden="true" />)}</>;
}

/** Track the scroll position of a screen to frost its top bar. */
export function useScrolled(id: string) {
  useEffect(() => {
    const s = document.getElementById(id);
    if (!s) return;
    let t = false;
    const h = () => {
      if (t) return;
      t = true;
      requestAnimationFrame(() => { t = false; s.classList.toggle("is-scrolled", s.scrollTop > 28); });
    };
    s.addEventListener("scroll", h, { passive: true });
    return () => s.removeEventListener("scroll", h);
  }, [id]);
}
