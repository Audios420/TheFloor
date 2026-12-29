"""A polite HTTP session: one request at a time per host, minimum spacing, retries with backoff."""
from __future__ import annotations

import logging
import os
import random
import time
from urllib.parse import urlparse

import requests

from .redact import redact

log = logging.getLogger(__name__)

UA = "FloorReport/1.0 (personal, non-commercial STOCK Act disclosure tracker)"


def stop_time() -> float:
    """When an outside data step that starts now stops asking (time.monotonic). OUTSIDE_MINUTES, 0 = no limit."""
    minutes = float(os.environ.get("OUTSIDE_MINUTES", "20") or 0)
    return time.monotonic() + minutes * 60 if minutes else float("inf")


class PoliteSession:
    def __init__(self, min_interval: float = 1.0, retries: int = 5, timeout: float = 60, user_agent: str = UA):
        self.session = requests.Session()
        self.session.headers["User-Agent"] = user_agent
        self.min_interval = min_interval
        self.retries = retries
        self.timeout = timeout
        self._last: dict[str, float] = {}

    def _wait(self, url: str) -> None:
        host = urlparse(url).netloc
        gap = time.monotonic() - self._last.get(host, 0)
        if gap < self.min_interval:
            time.sleep(self.min_interval - gap)
        self._last[host] = time.monotonic()

    def request(self, method: str, url: str, **kw) -> requests.Response:
        kw.setdefault("timeout", self.timeout)
        delay = 2.0
        for attempt in range(self.retries + 1):
            self._wait(url)
            try:
                r = self.session.request(method, url, **kw)
                r.url = redact(r.url)  # raise_for_status puts the address in its error text, key included
            except requests.RequestException as e:
                if attempt == self.retries:
                    raise type(e)(redact(e)) from None
                log.warning("%s %s failed (%s); retrying in %.0fs", method, redact(url), redact(e), delay)
            else:
                if r.status_code not in (429, 500, 502, 503, 504):
                    return r
                if attempt == self.retries:
                    return r
                ra = r.headers.get("Retry-After")
                wait = float(ra) if ra and ra.isdigit() else delay
                log.warning("%s %s -> %s; backing off %.0fs", method, redact(url), r.status_code, wait)
                delay = wait
            time.sleep(delay + random.uniform(0, delay / 4))
            delay = min(delay * 2, 300)
        raise RuntimeError("unreachable")

    def get(self, url: str, **kw) -> requests.Response:
        return self.request("GET", url, **kw)

    def post(self, url: str, **kw) -> requests.Response:
        return self.request("POST", url, **kw)
