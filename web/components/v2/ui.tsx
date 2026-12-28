import Link from "next/link";
import type React from "react";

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

export function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: { v: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="v-seg" role="tablist" aria-label={label}>
      {options.map((o) => (
        <button key={o.v} type="button" role="tab" aria-selected={value === o.v} className={value === o.v ? "is-on" : undefined} onClick={() => onChange(o.v)}>{o.label}</button>
      ))}
    </div>
  );
}

export function Skeleton({ n = 3, h = 110 }: { n?: number; h?: number }) {
  return <>{Array.from({ length: n }, (_, i) => <div key={i} className="v-skel" style={{ height: h }} aria-hidden="true" />)}</>;
}

export function Footer({ note }: { note?: string }) {
  return (
    <footer className="v-footer">
      {note && <p>{note}</p>}
      <p>Estimates from disclosed ranges. Data from public STOCK Act disclosures. Not investment advice.</p>
      <p><Link href="/classic">Open the classic version</Link></p>
    </footer>
  );
}

export function ErrorLine({ text }: { text: string }) {
  return text ? <p className="v-err" role="alert">{text}</p> : null;
}

export function partyName(p: string | null) {
  return p === "D" ? "Democrat" : p === "R" ? "Republican" : p === "I" ? "Independent" : "Party unknown";
}
