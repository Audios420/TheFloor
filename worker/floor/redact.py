"""Keeps API keys out of anything stored, logged or shown.

Congress.gov and the FEC take their key in the web address, and the text of a failed request holds the whole address, so
an error saved on a sync run or written to the log could carry the key. Every request goes through net.PoliteSession,
which cleans the address it reports; error text is cleaned again where it's stored, and the log has a filter."""
from __future__ import annotations

import logging
import os
import re

HIDDEN = "hidden"
SECRET_ENV = ("DATA_GOV_API_KEY", "CONGRESS_API_KEY", "FEC_API_KEY", "LDA_API_KEY", "ALPACA_KEY_ID", "ALPACA_SECRET_KEY",
              "POSTGRES_PASSWORD", "SMTP_PASSWORD", "MCP_TOKEN", "SESSION_SECRET", "APP_PASSWORD")
_PARAM = re.compile(r"(?i)\b(api[_-]?key|token|secret|password)(=|%3D)[^&\s\"'<>)\\]+")


def redact(text) -> str:
    """The text with key=value secrets, and the value of any key set on this server, replaced by "hidden"."""
    out = _PARAM.sub(lambda m: m.group(1) + m.group(2) + HIDDEN, str(text))
    for name in SECRET_ENV:
        v = os.environ.get(name) or ""
        if len(v) >= 8:  # a shorter value could be an ordinary word
            out = out.replace(v, HIDDEN)
    return out


class Filter(logging.Filter):
    """On the log handlers: cleans the finished message and any traceback."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            record.msg, record.args = redact(record.getMessage()), ()
            if record.exc_info and not record.exc_text:
                record.exc_text = logging.Formatter().formatException(record.exc_info)
            if record.exc_text:
                record.exc_text = redact(record.exc_text)
        except Exception:  # a broken log call still gets logged by the handler
            pass
        return True


def protect_logs() -> None:
    for h in logging.getLogger().handlers:
        if not any(isinstance(f, Filter) for f in h.filters):
            h.addFilter(Filter())


# Runs saved before this existed: the address is cleaned in place.
STORED_SQL = r"""UPDATE sync_runs SET stats = regexp_replace(stats::text, '(api_key=)[^&"\\ ]+', '\1hidden', 'gi')::jsonb,
                       error = regexp_replace(error, '(api_key=)[^&"\\ ]+', '\1hidden', 'gi')
                 WHERE stats::text ~* 'api_key=(?!hidden)' OR error ~* 'api_key=(?!hidden)'"""


def clean_stored(c) -> int:
    return c.execute(STORED_SQL).rowcount
