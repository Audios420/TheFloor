"""Turn newly synced trades into in-app notifications (and an optional email digest via SMTP)."""
from __future__ import annotations

import logging
import os
import smtplib
import ssl
from email.message import EmailMessage

from . import signals
from .db import kv_get, kv_set

log = logging.getLogger(__name__)


def short_money(n) -> str:
    if n is None:
        return "?"
    n = int(n)
    if n >= 1_000_000:
        v = n / 1_000_000
        return f"${v:.0f}M" if v >= 10 or v == int(v) else f"${v:.1f}M"
    if n >= 1000:
        return f"${round(n / 1000):.0f}K"
    return f"${n}"


def amount_text(low, high) -> str:
    if low and not high:
        return f"over {short_money(low - 1)}"
    return f"{short_money(low)}–{short_money(high)}"


def title_for(t: dict) -> str:
    who = ("Sen. " if t["chamber"] == "Senate" else "Rep. ") + t["full_name"]
    verb = {"buy": "bought", "sell": "sold", "exchange": "exchanged"}[t["type"]]
    what = t["ticker"] or (t["asset"][:40] + ("…" if len(t["asset"]) > 40 else ""))
    if t.get("option_kind") in ("call", "put"):
        what += f" {t['option_kind']} options"
    elif t.get("option_kind"):
        what += " options"
    return f"{who} {verb} {amount_text(t['amount_low'], t['amount_high'])} of {what}."


def generate(c, quiet: bool = False) -> int:
    """Create notifications for trades added since the last run. quiet=True just moves the bookmark (backfill).
    Only trades disclosed in the last 14 days alert, so re-reading old filings (OCR, re-syncs) stays quiet."""
    last = kv_get(c, "alerts_last_trade_id", 0) or 0
    max_id = c.execute("SELECT coalesce(max(id), 0) AS m FROM trades").fetchone()["m"]
    if quiet or last == 0:
        kv_set(c, "alerts_last_trade_id", max_id)
        return 0
    trades = c.execute("""
        SELECT t.*, m.full_name, m.chamber, m.party, m.state, s.sector,
               EXISTS (SELECT 1 FROM member_committees mc JOIN committees cm ON cm.id = mc.committee_id
                       WHERE mc.member_id = t.member_id AND s.sector = ANY(cm.sectors)) AS committee_hit
        FROM trades t JOIN members m ON m.id = t.member_id
        LEFT JOIN securities s ON s.ticker = t.ticker
        WHERE t.id > %s AND t.disclosure_date >= current_date - 14 ORDER BY t.id""", (last,)).fetchall()
    made = 0
    top = signals.top_trader_ids(c)
    for u in c.execute("SELECT id FROM users").fetchall():
        uid = u["id"]
        follows = {r["member_id"]: r["bell"] for r in c.execute("SELECT member_id, bell FROM follows WHERE user_id=%s", (uid,))}
        watches = {r["ticker"] for r in c.execute("SELECT ticker FROM ticker_watches WHERE user_id=%s AND enabled", (uid,))}
        rules = {r["rule"]: r for r in c.execute("SELECT * FROM alert_rules WHERE user_id=%s AND enabled", (uid,))}
        clustered: set[str] = set()  # one cluster alert per ticker per run
        for t in trades:
            kinds = []
            if follows.get(t["member_id"]):
                kinds.append(("follow", "Followed member"))
            if t["ticker"] and t["ticker"] in watches:
                kinds.append(("ticker", f"Watched ticker {t['ticker']}"))
            if "big_trade" in rules and (t["amount_low"] or 0) > (rules["big_trade"]["threshold"] or 100000):
                kinds.append(("big_trade", f"Trade over {short_money(rules['big_trade']['threshold'] or 100000)}"))
            if "committee_sector" in rules and t["committee_hit"]:
                kinds.append(("committee_sector", f"{t['sector']} trade by a member whose committee oversees it"))
            if "late_filing" in rules and (t["filing_lag_days"] or 0) > (rules["late_filing"]["threshold"] or 45):
                kinds.append(("late_filing", f"Filed {t['filing_lag_days'] - 45} days late"))
            bullish = t["type"] == "buy" and t.get("option_kind") != "put" and t["ticker"]
            if "top_trader" in rules and bullish and t["member_id"] in top:
                kinds.append(("top_trader", "Buy by a top trader (top 20% by 90-day record when copied, est.)"))
            if "cluster" in rules and bullish and t["trade_date"] and t["ticker"] not in clustered:
                others = signals.cluster_members(c, t["ticker"], t["trade_date"], t["member_id"])
                recent = c.execute("""SELECT 1 FROM notifications n JOIN trades x ON x.id = n.trade_id
                                       WHERE n.user_id = %s AND n.kind = 'cluster' AND x.ticker = %s
                                         AND n.created_at > now() - interval '30 days' LIMIT 1""", (uid, t["ticker"])).fetchone()
                if others >= 2 and not recent:
                    clustered.add(t["ticker"])
                    kinds.append(("cluster", f"Cluster buy: {others + 1} members bought {t['ticker']} within 30 days"))
            for kind, why in kinds:
                body = f"{why}. Traded {t['trade_date']}, disclosed {t['disclosure_date']}."
                r = c.execute("""INSERT INTO notifications (user_id, trade_id, kind, title, body) VALUES (%s,%s,%s,%s,%s)
                                 ON CONFLICT DO NOTHING RETURNING id""", (uid, t["id"], kind, title_for(t), body)).fetchone()
                made += 1 if r else 0
    kv_set(c, "alerts_last_trade_id", max_id)
    log.info("Alerts: %d new notifications from %d new trades", made, len(trades))
    return made


def smtp_configured() -> bool:
    return bool(os.environ.get("SMTP_HOST") and os.environ.get("ALERT_EMAIL_TO"))


def send_email(subject: str, text: str) -> None:
    host = os.environ["SMTP_HOST"]
    port = int(os.environ.get("SMTP_PORT", "587"))
    user = os.environ.get("SMTP_USER") or None
    pw = os.environ.get("SMTP_PASSWORD") or None
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = os.environ.get("SMTP_FROM") or user or "floor-report@localhost"
    msg["To"] = os.environ["ALERT_EMAIL_TO"]
    msg.set_content(text)
    if port == 465:
        with smtplib.SMTP_SSL(host, port, context=ssl.create_default_context(), timeout=30) as s:
            if user:
                s.login(user, pw or "")
            s.send_message(msg)
    else:
        with smtplib.SMTP(host, port, timeout=30) as s:
            s.starttls(context=ssl.create_default_context())
            if user:
                s.login(user, pw or "")
            s.send_message(msg)


def email_digest(c) -> int:
    if not smtp_configured():
        return 0
    sent = 0
    for u in c.execute("SELECT user_id FROM alert_settings WHERE email").fetchall():
        rows = c.execute("""SELECT id, title, body FROM notifications WHERE user_id=%s AND emailed_at IS NULL
                            AND kind <> 'test' ORDER BY id LIMIT 200""", (u["user_id"],)).fetchall()
        if not rows:
            continue
        seen, lines = set(), []
        for r in rows:
            if r["title"] in seen:
                continue
            seen.add(r["title"])
            lines.append(f"• {r['title']}\n  {r['body']}")
        text = "\n\n".join(lines) + "\n\nData from public STOCK Act disclosures. Not investment advice.\n"
        try:
            send_email(f"Floor Report: {len(seen)} new alert{'s' if len(seen) != 1 else ''}", text)
        except Exception as e:
            log.warning("Alert email failed: %s", e)
            continue
        c.execute("UPDATE notifications SET emailed_at = now() WHERE id = ANY(%s)", ([r["id"] for r in rows],))
        sent += 1
    return sent
