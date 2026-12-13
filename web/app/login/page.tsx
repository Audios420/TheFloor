"use client";
import { useState } from "react";

export default function Login() {
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    const f = new FormData(e.currentTarget);
    const r = await fetch("/api/login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: f.get("username"), password: f.get("password") }),
    });
    if (r.ok) {
      // Only same-site paths, so the login can't be used to bounce to another site.
      const next = new URLSearchParams(window.location.search).get("next") || "/";
      window.location.href = next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
    }
    else {
      setErr((await r.json().catch(() => ({}))).error || "Sign-in failed.");
      setBusy(false);
    }
  }
  return (
    <main className="x-login">
      <form onSubmit={submit}>
        <h1>Floor Report.</h1>
        <p className="x-muted">Private. Sign in to continue.</p>
        <div className="x-field"><label htmlFor="u">Username</label>
          <input id="u" name="username" className="x-input" autoComplete="username" required /></div>
        <div className="x-field"><label htmlFor="p">Password</label>
          <input id="p" name="password" type="password" className="x-input" autoComplete="current-password" required /></div>
        {err && <p className="x-err" role="alert">{err}</p>}
        <button className="x-btn x-btn--solid x-btn--wide" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        <p className="x-legal">Data from public STOCK Act disclosures. Not investment advice.</p>
      </form>
    </main>
  );
}
