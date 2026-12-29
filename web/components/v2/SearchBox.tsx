"use client";
// The search box on Members and Stocks, with what a sighted person and a screen reader both need to know: how many
// matched, that only a close spelling did, that nothing did (and where else to look), or that the search itself failed.
import Link from "next/link";
import type { useSearch } from "./data";
import { LoadError } from "./ui";

const OTHER = { members: { href: "/members", label: "Members" }, stocks: { href: "/stocks", label: "Stocks" } };

export default function SearchBox({ s, label, count, close, empty, elsewhere }: {
  s: ReturnType<typeof useSearch>; label: string; count: number | undefined; close?: boolean; empty: string; elsewhere: keyof typeof OTHER;
}) {
  const settled = s.active && !s.busy && !s.error && count !== undefined;
  const none = settled && count === 0;
  return (
    <>
      <input className="v-search" type="search" placeholder={label} aria-label={label} value={s.q} onChange={(e) => s.setQ(e.target.value)}
        autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="search" />
      <p className={settled && count! > 0 && close ? "v-note v-pad" : "sr-only"} role="status">
        {!settled ? "" : none ? empty : close ? `Nothing matches "${s.term}" as typed. These are close.` : `${count} ${count === 1 ? "result" : "results"}, best match first`}
      </p>
      {s.active && s.error && <div style={{ marginTop: 12 }}><LoadError of={[{ error: s.error, reload: s.reload }]} /></div>}
      {none && (
        <div className="v-empty">
          <p>{empty}</p>
          <div className="v-fail__acts" style={{ justifyContent: "center" }}>
            <Link className="v-btn" href={`/trades?q=${encodeURIComponent(s.term)}`}>Search all trades</Link>
            <Link className="v-btn" href={OTHER[elsewhere].href}>{OTHER[elsewhere].label}</Link>
          </div>
        </div>
      )}
    </>
  );
}
