"use client";
// Site version (Settings, owner only): the version running against the newest on GitHub's main branch, and Update now.
// The button only asks; the server's own update script does the update and reports back (app/api/deploy). The site
// restarts near the end, so a failed fetch while an update runs reads as "restarting", and the page keeps asking.
import { useCallback, useEffect, useRef, useState } from "react";
import { compare, OPEN, requestLine, versionLine, type DeployRequest, type Latest, type VersionState } from "@/lib/v2/versionCore";

interface Status {
  running: string | null; latest: Latest | null; github_error: boolean; state: VersionState;
  last_deploy: { sha?: string; status?: string; at?: string } | null; request: DeployRequest | null;
  sync_running: boolean; sync_stage: string | null;
}

const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");

export default function SiteVersion() {
  const [s, setS] = useState<Status | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [busy, setBusy] = useState(false);
  const started = useRef<string | null>(null);

  const load = useCallback(async (refresh = false) => {
    try {
      const r = await fetch("/api/deploy" + (refresh ? "?refresh=1" : ""), { cache: "no-store" });
      if (!r.ok) throw new Error(r.status === 403 ? "Only the owner can update the site." : "Couldn't read the site version.");
      const j: Status = await r.json();
      setS(j); setErr(null); setRestarting(false);
      // Back from a restart on a new version: say so plainly.
      if (started.current && j.running && j.running !== started.current) started.current = null;
    } catch (e) {
      // While an update builds, the site goes away for a minute: that's expected, so keep asking.
      if (s?.request && OPEN.has(s.request.status)) setRestarting(true);
      else setErr((e as Error).message);
    }
  }, [s?.request]);

  const open = !!s?.request && OPEN.has(s.request.status);
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open && !restarting) return;
    const t = setInterval(() => load(), 4000);
    return () => clearInterval(t);
  }, [open, restarting, load]);

  const ask = async (force = false) => {
    setBusy(true);
    try {
      started.current = s?.running || null;
      const r = await fetch("/api/deploy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ force }) });
      if (!r.ok) throw new Error(r.status === 403 ? "Only the owner can update the site." : "Couldn't ask the server to update.");
      setS(await r.json()); setErr(null);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const state = s ? compare(s.running, s.latest) : "unknown";
  const line = s ? versionLine(state, s.running, s.latest, s.github_error) : "Checking…";
  // A finished request older than a day is history, not news.
  const recent = s?.request && (open || (s.request.finished_at && Date.now() - Date.parse(s.request.finished_at) < 864e5));
  const progress = requestLine(recent ? s!.request : null, restarting, s?.running ?? null);
  return (
    <div className="v-card v-panel">
      <div className="v-panel__head">
        <h3>Site version</h3>
        <button type="button" className="v-btn" onClick={() => load(true)} disabled={!s || open}>Check again</button>
      </div>
      <p className={`v-note${state === "behind" ? " gold" : ""}`} role="status" aria-live="polite" style={{ marginTop: 0 }}>{line}</p>
      {s && (
        <div className="v-ver">
          <div className="v-ver__row"><span>Running</span><code>{s.running ? s.running.slice(0, 7) : "unknown"}</code></div>
          <div className="v-ver__row"><span>Newest on GitHub</span><code>{s.latest ? s.latest.sha.slice(0, 7) : s.github_error ? "couldn't check" : "…"}</code></div>
          {s.latest?.message && <p className="v-note" style={{ margin: 0 }}>Newest change: {s.latest.message}{s.latest.date ? ` (${when(s.latest.date)})` : ""}</p>}
        </div>
      )}
      {progress && <p className="v-note" role="status" aria-live="polite">{progress}</p>}
      {s?.request?.status === "waiting_sync" && (
        <button type="button" className="v-btn" onClick={() => ask(true)} disabled={busy}>Update anyway (cuts off the sync, which starts again after)</button>
      )}
      {s && !open && !restarting && state !== "current" && (
        <button type="button" className="v-btn v-btn--gold" style={{ marginTop: 10 }} onClick={() => ask(false)} disabled={busy || (state === "unknown" && !s.github_error && !!s.running)}>
          {state === "behind" ? "Update now" : "Update from GitHub"}
        </button>
      )}
      {err && <p className="v-note down">{err}</p>}
      <p className="v-note">The server checks GitHub every 20 minutes and updates itself; Update now asks it to check at once. It only ever installs the main branch from GitHub. If a data sync is running, the update waits for it to finish.{s?.sync_running ? ` A sync is running now${s.sync_stage ? ` (${s.sync_stage})` : ""}.` : ""}{s?.last_deploy?.at ? ` Last update: ${when(s.last_deploy.at)}${s.last_deploy.status === "failed" ? ", which failed to build" : ""}.` : ""}</p>
    </div>
  );
}
