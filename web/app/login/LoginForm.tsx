"use client";
import { useState } from "react";

/** `next` is a checked page on this site (lib/nextPath.ts), or "/". */
export default function LoginForm({ next }: { next: string }) {
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    const f = new FormData(e.currentTarget);
    try {
      const r = await fetch("/api/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: f.get("username"), password: f.get("password") }),
      });
      // Keep a #section of the address: the browser carries it here, but never sends it to the server.
      if (r.ok) { window.location.href = next.includes("#") ? next : next + window.location.hash; return; }
      setErr((await r.json().catch(() => ({}))).error || "Sign-in failed.");
    } catch {
      setErr("Couldn't reach the site. Check your connection and try again.");
    }
    setBusy(false);
  }
  return (
    // method="post": if the script hasn't loaded yet, the browser must not put the password in the address.
    <form className="v-card v-form v-login__form" method="post" onSubmit={submit}>
      {next !== "/" && <p className="v-login__back">Sign in to open the page you followed.</p>}
      <label className="v-field">Username
        <input name="username" className="v-input" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required /></label>
      <label className="v-field">Password
        <input name="password" type="password" className="v-input" autoComplete="current-password" required /></label>
      {err && <p className="v-err" role="alert">{err}</p>}
      <button className="v-btn v-btn--gold" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      <p className="v-note">The site is private. Its owner adds the accounts.</p>
    </form>
  );
}
