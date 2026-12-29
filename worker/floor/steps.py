"""How each outside data step went on the last sync, for Settings > Data (kv 'steps').

{"contracts": {"state": "error", "at": ..., "since": ..., "error": ...}, "hearings": {"state": "skipped", "why": "data_key"}}
`since` is when the failures began. The web app turns these into sentences and never shows the error text."""
from __future__ import annotations

from datetime import datetime, timezone

from .db import kv_get, kv_set
from .redact import redact

KEY = "steps"
# What a step got done; one that had only errors counts as failed.
WORK = ("companies", "none", "listed", "fetched", "companies_checked", "gift_rows", "forms", "earnings", "filings")


def outcome(out: dict | None) -> dict:
    out = out or {}
    if out.get("error"):
        return {"state": "error", "error": redact(out["error"])[:200]}
    if out.get("skipped"):
        s = str(out["skipped"])
        why = "data_key" if "DATA_GOV_API_KEY" in s else "sec_contact" if "SEC_USER_AGENT" in s else "off"
        return {"state": "skipped", "why": why}
    # insiders counts every company it tried in `tickers`, so a run is only failed when none of them got through.
    if out.get("errors") and not any(out.get(k) for k in WORK) and out["errors"] >= out.get("tickers", 0):
        return {"state": "error", "error": f"all {out['errors']} requests failed"}
    return {"state": "ok"}


def record(c, results: dict) -> dict:
    c.execute("SELECT pg_advisory_xact_lock(424243)")  # one writer at a time: this rewrites the whole value
    st = kv_get(c, KEY)
    st = dict(st) if isinstance(st, dict) else {}
    now = datetime.now(timezone.utc).isoformat()
    for name, out in results.items():
        new, prev = outcome(out), st.get(name) or {}
        if new["state"] == "error":
            new["since"] = prev.get("since") if prev.get("state") == "error" and prev.get("since") else now
        st[name] = {**new, "at": now}
    kv_set(c, KEY, st)
    return st
