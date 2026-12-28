"use client";
// Senate trades file (Settings > Data and updates, owner only). The Senate's disclosure site refuses the server, so the
// owner picks a CSV of Senate trades on their phone: the page reads it as text, the server checks it (app/api/senate-file),
// and "Add these trades" hands it to the worker, which imports it within a minute and reports back here.
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { checkLine, type Check } from "@/lib/v2/senateCsvCore";
import { senateFileLine, type SenateFile as FileInfo } from "@/lib/v2/gapsCore";

interface Upload {
  id: number; filename: string | null; uploaded_at: string; status: string; preview: Check | null;
  note: string | null; result: Record<string, unknown> | null; confirmed_at: string | null; finished_at: string | null;
}
interface Status { upload: Upload | null; senate_file: FileInfo | null; source: { ok: boolean; refused?: boolean } | null }

const MAX = 5 * 1024 * 1024;
const RUNNING = new Set(["confirmed", "importing"]);

function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ""));
    r.onerror = () => reject(new Error("Couldn't read that file."));
    r.readAsText(file, "utf-8");
  });
}

export default function SenateFile() {
  const [s, setS] = useState<Status | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [bad, setBad] = useState<Check | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/senate-file", { cache: "no-store" });
      if (!r.ok) throw new Error(r.status === 403 ? "Only the owner can upload Senate trades." : "Couldn't read the Senate file status.");
      setS(await r.json()); setErr(null);
    } catch (e) { setErr((e as Error).message); }
  }, []);

  const up = s?.upload || null;
  const running = !!up && RUNNING.has(up.status);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [running, load]);

  const post = async (body: Record<string, unknown>) => {
    const r = await fetch("/api/senate-file", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (j && "upload" in j) setS(j as Status);
    if (!r.ok) {
      if (j?.preview) setBad(j.preview as Check);
      throw new Error(r.status === 403 ? "Only the owner can upload Senate trades." : j?.error || "The server couldn't take this file. Try again; if it keeps failing, the file may be too large.");
    }
    setErr(null);
  };

  const pick = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // picking the same file again still fires
    if (!file) return;
    setBad(null); setErr(null);
    if (file.size > MAX) { setErr("That file is over 5 MB."); return; }
    if (!file.size) { setErr("That file is empty."); return; }
    try {
      setBusy("Reading the file…");
      const text = await readText(file);
      setBusy("Checking it…");
      await post({ action: "check", filename: file.name, text });
    } catch (x) { setErr((x as Error).message); } finally { setBusy(null); }
  };

  const act = async (action: "confirm" | "cancel") => {
    if (!up) return;
    setBusy(action === "confirm" ? "Handing it to the server…" : "Cancelling…");
    try { await post({ action, id: up.id }); } catch (x) { setErr((x as Error).message); } finally { setBusy(null); }
  };

  // A finished import older than a day is history, not news.
  const recent = !!up?.finished_at && Date.now() - Date.parse(up.finished_at) < 864e5;
  let progress: string | null = null;
  if (up?.status === "confirmed") progress = up.note || "Waiting for the server to start adding these trades. It checks every minute.";
  else if (up?.status === "importing") progress = up.note || "Adding the trades…";
  else if (up?.status === "done" && recent) progress = up.note || "Done.";

  return (
    <div className="v-card v-panel">
      <div className="v-panel__head">
        <h3>Senate trades file</h3>
        <button type="button" className="v-btn" onClick={() => input.current?.click()} disabled={!s || !!busy || running}>Choose file</button>
      </div>
      <input ref={input} type="file" accept=".csv,text/csv" onChange={pick} aria-label="Senate trades CSV file"
        style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }} tabIndex={-1} />
      <p className="v-note" role="status" aria-live="polite" style={{ marginTop: 0 }}>{s ? senateFileLine(s.senate_file) : "Checking…"}</p>

      {busy && <p className="v-note" role="status" aria-live="polite">{busy}</p>}

      {up?.status === "preview" && up.preview && !busy && (
        <>
          <p className="v-note gold" role="status" aria-live="polite">{up.filename ? `${up.filename}: ` : ""}{checkLine(up.preview)}</p>
          <div className="v-row" style={{ padding: 0 }}>
            {up.preview.new_trades > 0 && <button type="button" className="v-btn v-btn--gold" onClick={() => act("confirm")}>Add these trades</button>}
            <button type="button" className="v-btn" onClick={() => act("cancel")}>Cancel</button>
          </div>
        </>
      )}

      {progress && <p className="v-note" role="status" aria-live="polite">{progress}</p>}
      {running && <div className="v-sync__bar is-indet"><i /></div>}
      {up?.status === "failed" && recent && (
        <>
          <p className="v-note down">{up.note || "Adding the trades failed."}</p>
          <button type="button" className="v-btn" onClick={() => act("confirm")}>Try again</button>
        </>
      )}
      {bad?.missing_columns.length ? <p className="v-note down">{checkLine(bad)}</p> : err && <p className="v-note down">{err}{bad ? ` ${checkLine(bad)}` : ""}</p>}

      <p className="v-note">The Senate&apos;s disclosure site refuses this server, so you can add Senate trades from a CSV file with the same columns as senate_trades.csv. Reports already on file are skipped. The server reads only the file you pick; it doesn&apos;t fetch anything from the Senate&apos;s site or any other site for this.</p>
    </div>
  );
}
