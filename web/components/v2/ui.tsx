"use client";
import Link from "next/link";
import type React from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { helpFor, type ApiError } from "@/lib/errorsCore";

export function Section({ title, action, href, children }: { title: string; action?: string; href?: string; children?: React.ReactNode }) {
  return (
    <section className="v-section">
      <header className="v-section__head">
        <h2>{title}</h2>
        {action && href && <Link href={href}>{action}</Link>}
      </header>
      {children}
    </section>
  );
}

/**
 * Segmented control. A gold pill slides under the chosen option; until it has been measured (and with scripts off) the
 * chosen button keeps its own gold background, so the choice always shows.
 */
export function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: { v: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);
  const idx = options.findIndex((o) => o.v === value);
  const n = options.length;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const b = el.querySelectorAll<HTMLElement>(":scope > button")[idx];
      setPill(b ? { x: b.offsetLeft, w: b.offsetWidth } : null);
    };
    measure();
    // Web fonts arriving or the window resizing change the buttons' widths.
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [idx, n]);
  return (
    <div ref={box} className={`v-seg${pill ? " has-pill" : ""}`} role="group" aria-label={label}>
      {pill && <span className="v-seg__pill" style={{ width: pill.w, transform: `translateX(${pill.x}px)` }} aria-hidden="true" />}
      {options.map((o) => (
        <button key={o.v} type="button" aria-pressed={value === o.v} className={value === o.v ? "is-on" : undefined} onClick={() => onChange(o.v)}>{o.label}</button>
      ))}
    </div>
  );
}

/** Placeholder blocks while data loads. They fade in after a beat, so a quick load never flashes them. */
export function Skeleton({ n = 3, h = 110 }: { n?: number; h?: number }) {
  return <><p className="sr-only">Loading…</p>{Array.from({ length: n }, (_, i) => <div key={i} className="v-skel" style={{ height: h }} aria-hidden="true" />)}</>;
}

export function Footer({ note }: { note?: string }) {
  return (
    <footer className="v-footer">
      {note && <p>{note}</p>}
      <p>Estimates from disclosed ranges. Data from public STOCK Act disclosures. Not investment advice.</p>
    </footer>
  );
}

/** A change that failed (a follow, a setting): what happened and what to do, in one line. */
export function ErrorLine({ error }: { error: ApiError | string | null | undefined }) {
  if (!error) return null;
  if (typeof error === "string") return <p className="v-err" role="alert">{error}</p>;
  const h = helpFor(error);
  return <p className="v-err" role="alert">{h.title}{error.kind === "input" ? "" : ` ${h.text}`}</p>;
}

interface Loaded { data?: unknown; error: ApiError | null; reload: () => unknown }
/**
 * Data that didn't load: what happened, what to do, Try again, and somewhere else to go. When an earlier copy is on
 * screen it only says the refresh failed. `page`: the whole page is this one thing, so the message is its title. Pass every useData the page shows; one message covers them all.
 */
export function LoadError({ of, links, page, old = "Couldn't refresh, so this may be out of date." }: { of: Loaded[]; page?: boolean; old?: string; links?: { href: string; label: string }[] }) {
  const [busy, setBusy] = useState(false);
  const failed = of.filter((x) => x.error);
  if (!failed.length) return null;
  const again = async () => { setBusy(true); try { await Promise.all(failed.map((x) => x.reload())); } finally { setBusy(false); } };
  const gone = failed.find((x) => !x.data);
  const h = helpFor((gone || failed[0]).error!);
  const button = <button type="button" className="v-btn" onClick={again} disabled={busy}>{busy ? "Trying…" : "Try again"}</button>;
  if (!gone) return <div className="v-fail v-fail--old" role="status"><p>{old}</p>{button}</div>;
  return (
    <div className="v-card v-fail" role="alert">
      {page ? <h1>{h.title}</h1> : <b>{h.title}</b>}
      <p>{h.text}</p>
      <div className="v-fail__acts">
        {h.retry && button}
        {(links || []).map((l) => <Link key={l.href} href={l.href} className="v-btn">{l.label}</Link>)}
      </div>
    </div>
  );
}

/**
 * A panel over the page: from the bottom on a phone, in the middle on a computer. The browser's own dialog keeps the
 * keyboard inside, closes on Escape and puts the focus back where it was.
 */
export function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: React.ReactNode }) {
  const box = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = box.current;
    if (!d) return;
    const from = document.activeElement as HTMLElement | null;
    if (!d.open) d.showModal();
    const root = document.documentElement, was = root.style.overflow;
    root.style.overflow = "hidden";
    return () => { root.style.overflow = was; d.close(); if (from?.isConnected) from.focus(); };
  }, []);
  return (
    <dialog ref={box} className="v-sheet" aria-label={label} onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="v-sheet__panel">{children}</div>
    </dialog>
  );
}

export function partyName(p: string | null) {
  return p === "D" ? "Democrat" : p === "R" ? "Republican" : p === "I" ? "Independent" : "Party unknown";
}
