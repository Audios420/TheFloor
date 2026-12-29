"""Internal analytics service. Only reachable on the Docker network; the Next.js app proxies to it."""
from __future__ import annotations

import json
import logging
import threading
from collections import OrderedDict
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from . import alerts, analytics
from .db import connect
from .redact import redact

log = logging.getLogger(__name__)

_cache: OrderedDict = OrderedDict()
_lock = threading.Lock()


def _version(c) -> str:
    r = c.execute("SELECT coalesce(max(id),0) AS t, (SELECT coalesce(max(d)::text,'') FROM prices WHERE ticker='SPY') AS p FROM trades").fetchone()
    return f"{r['t']}:{r['p']}"


def cached(key, version, fn):
    with _lock:
        hit = _cache.get(key)
        if hit and hit[0] == version:
            _cache.move_to_end(key)
            return hit[1]
    val = fn()
    with _lock:
        _cache[key] = (version, val)
        while len(_cache) > 300:
            _cache.popitem(last=False)
    return val


class Handler(BaseHTTPRequestHandler):
    def _send(self, code: int, body) -> None:
        data = json.dumps(body, default=str).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, fmt, *args):
        log.debug(fmt, *args)

    def do_GET(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        try:
            c = connect()
            try:
                if u.path == "/health":
                    return self._send(200, {"ok": True})
                if u.path.startswith("/member/"):
                    mid = int(u.path.rsplit("/", 1)[1])
                    v = _version(c)
                    return self._send(200, cached(("m", mid), v, lambda: analytics.member_profile(c, mid)))
                if u.path == "/mirror":
                    mid = int(q["member_id"])
                    amount = float(q["amount"])
                    start = date.fromisoformat(q["start"])
                    paused = date.fromisoformat(q["paused_at"]) if q.get("paused_at") else None
                    v = _version(c)
                    return self._send(200, cached(("p", mid, amount, start, paused), v,
                                                  lambda: analytics.mirror(c, mid, amount, start, paused)))
                return self._send(404, {"error": "not found"})
            finally:
                c.close()
        except (KeyError, ValueError) as e:
            self._send(400, {"error": f"bad request: {e}"})
        except Exception as e:
            log.exception("analytics error")
            self._send(500, {"error": redact(e)})

    def do_POST(self):
        u = urlparse(self.path)
        if u.path == "/test-email":
            if not alerts.smtp_configured():
                return self._send(200, {"sent": False, "reason": "SMTP is not configured in .env"})
            try:
                alerts.send_email(f"{alerts.SITE_NAME} test alert",
                                  f"This is a test alert from {alerts.SITE_NAME}.\n\n"
                                  "Data from public STOCK Act disclosures. Not investment advice.\n")
                return self._send(200, {"sent": True})
            except Exception as e:
                return self._send(200, {"sent": False, "reason": redact(e)[:300]})
        self._send(404, {"error": "not found"})


def serve(host: str = "0.0.0.0", port: int = 8000) -> None:
    log.info("Analytics service on %s:%d", host, port)
    ThreadingHTTPServer((host, port), Handler).serve_forever()
