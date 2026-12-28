"use client";
import Link from "next/link";
import type React from "react";
import { useLayoutEffect, useRef, useState } from "react";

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
    <div ref={box} className={`v-seg${pill ? " has-pill" : ""}`} role="tablist" aria-label={label}>
      {pill && <span className="v-seg__pill" style={{ width: pill.w, transform: `translateX(${pill.x}px)` }} aria-hidden="true" />}
      {options.map((o) => (
        <button key={o.v} type="button" role="tab" aria-selected={value === o.v} className={value === o.v ? "is-on" : undefined} onClick={() => onChange(o.v)}>{o.label}</button>
      ))}
    </div>
  );
}

/** Placeholder blocks while data loads. They fade in after a beat, so a quick load never flashes them. */
export function Skeleton({ n = 3, h = 110 }: { n?: number; h?: number }) {
  return <>{Array.from({ length: n }, (_, i) => <div key={i} className="v-skel" style={{ height: h }} aria-hidden="true" />)}</>;
}

export function Footer({ note }: { note?: string }) {
  return (
    <footer className="v-footer">
      {note && <p>{note}</p>}
      <p>Estimates from disclosed ranges. Data from public STOCK Act disclosures. Not investment advice.</p>
    </footer>
  );
}

export function ErrorLine({ text }: { text: string }) {
  return text ? <p className="v-err" role="alert">{text}</p> : null;
}

export function partyName(p: string | null) {
  return p === "D" ? "Democrat" : p === "R" ? "Republican" : p === "I" ? "Independent" : "Party unknown";
}
