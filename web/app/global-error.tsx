"use client";
// The last resort, when even the page frame broke. It brings its own styles because nothing else may have loaded.
import { crashHelp } from "@/lib/errorsCore";
import { SITE_NAME } from "@/lib/site";

const button: React.CSSProperties = { display: "inline-flex", alignItems: "center", minHeight: 44, padding: "0 18px", borderRadius: 100, font: "600 14px system-ui, sans-serif", textDecoration: "none", cursor: "pointer" };

export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  const h = crashHelp(error);
  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: "100dvh", background: "#070A12", color: "#EDEAE2", font: "400 16px/1.5 system-ui, sans-serif" }}>
        <title>{`Something broke · ${SITE_NAME}`}</title>
        <main role="alert" style={{ maxWidth: 520, margin: "0 auto", padding: "18vh 24px 40px" }}>
          <h1 style={{ font: "400 36px/1.1 'Times New Roman', serif", margin: "0 0 12px" }}>{h.title}</h1>
          <p>{h.text}</p>
          <p style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 24 }}>
            <button type="button" onClick={() => window.location.reload()} style={{ ...button, background: "#D4A64A", color: "#1A1406", border: 0 }}>Reload</button>
            {/* A plain link on purpose: it loads the site afresh. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/" style={{ ...button, color: "#EDEAE2", border: "1px solid rgba(255,255,255,0.3)" }}>Go to Today</a>
          </p>
          {error.digest && <p style={{ color: "#8D93A3", fontSize: 13 }}>If you report this, give the code {error.digest}.</p>}
        </main>
      </body>
    </html>
  );
}
