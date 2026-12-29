"""How each disclosure source fared on the last sync, for Settings > Data and the missing-data notes (kv 'sources').

One entry per source: {"ok": true, "at": ...} after a good read, or {"ok": false, "at", "since", "refused", "error"}
after a failure. `since` is when the failures began, so the page can say how long a source has been down."""
from __future__ import annotations

from datetime import datetime, timezone

from .db import kv_get, kv_set
from .redact import redact

KEY = "sources"


def record(c, name: str, error: Exception | str | None = None, refused: bool = False) -> dict:
    st = dict(kv_get(c, KEY) or {})
    prev = st.get(name) or {}
    now = datetime.now(timezone.utc).isoformat()
    if error is None:
        st[name] = {"ok": True, "at": now}
    else:
        st[name] = {"ok": False, "at": now, "refused": refused, "error": redact(error)[:200],
                    "since": prev.get("since") if prev and not prev.get("ok", True) and prev.get("since") else now}
    kv_set(c, KEY, st)
    return st[name]
