"use client";
// Sync now (Settings > Data, owner only). Asks the worker for a sync and follows its progress. The worker checks for
// requests every minute, and a sync that's already running is shown instead of starting another.
import { useCallback, useEffect, useState } from "react";
import { outsideLine, scansLine, timingLine, type OutsideSites, type Scans } from "@/lib/v2/syncCore";
import { isFailedLine } from "@/lib/v2/stepsCore";

interface Run { id: number; kind: string; status: string; stage: string | null; progress: { done: number; total: number } | null; started_at: string; finished_at: string | null }
interface Req { id: number; status: string; requested_at: string; picked_at: string | null; finished_at: string | null; run_id: number | null }
interface SyncStatus { running: boolean; run: Run | null; request: Req | null; last_ok: string | null; note?: string; sources?: string[]; steps?: string[];
  last_seconds?: number | null; timings?: Record<string, number> | null; scans?: Scans | null; outside?: OutsideSites | null }

function ago(iso: string | null): string {
  if (!iso) return "never";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} hr ago` : `${Math.round(h / 24)} days ago`;
}

export default function SyncNow() {
  const [s, setS] = useState<SyncStatus | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [alreadyRunning, setAlreadyRunning] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/sync", { cache: "no-store" });
      if (!r.ok) throw new Error(r.status === 403 ? "Only the owner can sync." : "Couldn't read the sync status.");
      setS(await r.json()); setErr(null);
    } catch (e) { setErr((e as Error).message); }
  }, []);

  const waiting = !!s && !s.running && s.request?.status === "pending";
  const active = !!s && (s.running || waiting);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [active, load]);
  useEffect(() => { if (!s?.running) setAlreadyRunning(false); }, [s?.running]);

  const start = async () => {
    setBusy(true);
    try {
      const r = await fetch("/api/sync", { method: "POST" });
      if (!r.ok) throw new Error(r.status === 403 ? "Only the owner can sync." : "Couldn't ask for a sync.");
      const j: SyncStatus = await r.json();
      setAlreadyRunning(j.note === "already_running");
      setS(j); setErr(null);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const run = s?.run;
  const pct = run?.progress?.total ? Math.round((run.progress.done / run.progress.total) * 100) : null;
  let line: string;
  if (!s) line = "Checking…";
  else if (s.running) line = `${alreadyRunning ? "A sync is already running. " : ""}${run?.stage || "Working"}${run?.progress?.total ? ` · ${run.progress.done} of ${run.progress.total}` : ""}`;
  else if (waiting) line = "Asked the server. It starts within a minute.";
  else if (s.request?.status === "already_running" && s.request.finished_at && Date.now() - Date.parse(s.request.finished_at) < 120000) line = "A sync was already running, so it finished that one instead.";
  else if (run?.status === "error") line = `The last sync stopped with an error ${ago(run.finished_at)}. The next one retries.`;
  else if (run?.status === "interrupted") line = "The last sync was cut off by a restart. Press Sync now to run it again.";
  else line = `Last finished ${ago(s.last_ok)}.`;

  return (
    <div className="v-card v-panel">
      <div className="v-panel__head">
        <h3>Data sync</h3>
        <button type="button" className="v-btn v-btn--gold" onClick={start} disabled={busy || active || !s}>{active ? "Syncing…" : "Sync now"}</button>
      </div>
      <p className="v-note" role="status" aria-live="polite" style={{ marginTop: 0 }}>{line}</p>
      {active && <div className={`v-sync__bar${pct === null ? " is-indet" : ""}`}><i style={pct === null ? undefined : { width: `${pct}%` }} /></div>}
      {err && <p className="v-note down">{err}</p>}
      {/* A source that failed or refused this server on the last sync, said plainly (worker/floor/sources.py). */}
      {(s?.sources || []).map((line) => <p key={line} className="v-note down">{line}</p>)}
      {/* An outside data step that failed, or that's skipped because a setting is missing (lib/v2/stepsCore.ts). */}
      {(s?.steps || []).map((line) => <p key={line} className={`v-note${isFailedLine(line) ? " down" : ""}`}>{line}</p>)}
      {s && !active && timingLine(s.last_seconds, s.timings) && <p className="v-note">{timingLine(s.last_seconds, s.timings)}</p>}
      {s && scansLine(s.scans) && <p className="v-note">{scansLine(s.scans)}</p>}
      {s && outsideLine(s.outside) && <p className="v-note">{outsideLine(s.outside)}</p>}
      <p className="v-note">Fetches new filings and prices now instead of waiting for the next 6-hourly sync. You can leave this screen while it runs. Hearings, donors, lobbying, contracts, SEC filings and scanned paper filings are read in the background afterward, so a sync doesn't wait for them.</p>
    </div>
  );
}
