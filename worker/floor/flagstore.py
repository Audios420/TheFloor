"""Writing context flags (table trade_flags).

replace_flags keeps a flag's computed_at from the first time it was found, so alerts can tell a new flag from one that
was rebuilt by the next sync.
"""
from __future__ import annotations

import json


def replace_flags(c, kind: str, found: dict[int, dict]) -> int:
    """Make the flags of `kind` exactly `found` ({trade_id: detail}). Returns how many there are."""
    ids = list(found)
    c.execute("DELETE FROM trade_flags WHERE kind = %s AND NOT (trade_id = ANY(%s))", (kind, ids))
    for tid, detail in found.items():
        c.execute("""INSERT INTO trade_flags (trade_id, kind, detail) VALUES (%s, %s, %s)
                     ON CONFLICT (trade_id, kind) DO UPDATE SET detail = EXCLUDED.detail
                     WHERE trade_flags.detail IS DISTINCT FROM EXCLUDED.detail""", (tid, kind, json.dumps(detail)))
    return len(found)
