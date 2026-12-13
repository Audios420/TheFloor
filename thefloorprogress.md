# The Floor — progress

_Last updated: 2026-12-13_

Floor Report is a private, self-hosted tracker for stock trades disclosed by U.S. Senators and House members (STOCK Act).
It's for personal use and costs $0: no paid APIs. The spec is `PROMPT.md`, and the approved design is `design/index.html`.

**Live:** https://thefloor.rekit.tech (HTTPS, single login; username `Rekit`, password in `.env`)
**Code:** `/root/floor-report` on the VPS, a git repo on branch `main` (GitHub push pending)

## Status: deployed and syncing

| Step | Status | Notes |
|---|---|---|
| Scaffold | ✅ | Docker Compose: `db` (Postgres 16), `worker` (Python sync + cron), `analytics` (Python estimates service), `web` (Next.js 14) |
| Database | ✅ | `worker/floor/schema.sql`: members, committees, filings, trades, securities, prices, follows, ticker watches, alert rules, notifications, paper portfolios, member stats, sync runs |
| House scraper | ✅ | Yearly index zip → PTRs (FilingType P) → pdfplumber text parser. Scanned paper filings are skipped and logged |
| Senate scraper | ✅ | eFD: accepts the terms (CSRF and session), uses the report data endpoint, parses the PTR HTML. Paper filings are skipped and logged. Rate-limited with backoff. Amended reports are de-duplicated |
| Prices | ✅ | Yahoo daily chart endpoint (adjusted closes), cached in Postgres. Stooq now blocks scripts with a JS challenge |
| Members/committees | ✅ | unitedstates/congress-legislators JSON. Every filer with trades is matched to a member |
| API | ✅ | `web/app/api/*`: feed, members, leaderboard, stocks, alerts, follows, watches, rules, settings, notifications, portfolios, status, login/logout |
| UI | ✅ | Matches the mockup: splash intro, Feed, Leaderboard, Stocks, Stock page, Member profile, Alerts, Portfolio; GSAP + ScrollTrigger motion; mobile tab bar / desktop sidebar |
| Tests | ✅ | 24 passing: parsers tested on real filings in `worker/tests/fixtures`, plus member matching |
| Deploy | ✅ | Shared edge proxy in `/root/edge` serves both rekit.tech and thefloor.rekit.tech; each app updates independently. DNS A/AAAA records for `thefloor` were added in Hostinger |
| MCP server | ✅ | `/api/mcp`, read-only, 7 tools, bearer token auth |

## Data (as of 2026-12-13)

- **Trades:** 17,983 total. House 14,539, Senate 3,444. 14,618 have a ticker.
- **Coverage:** 202 members have trades, and every filer is matched to a real member.
- **Newest disclosure:** 2026-12-10
- **Filings:** House 1,287 electronic PTRs parsed, 191 scanned paper filings skipped. Senate 405 electronic PTRs (amended reports de-duplicated), 44 paper filings skipped.
- **Prices:** 1,483 tickers. 75 symbols are missing, mostly delisted or non-stock.
- **Last sync:** 2026-12-13 07:21 UTC, OK with 0 errors. Syncs run automatically every 6 hours (supercronic in the `worker` container, at :15 past every 6th hour, New York time).

## How the estimates work

All estimates are labeled "estimates from disclosed ranges".

- **% since trade:** first close on/after the trade date → latest close.
- **Member return vs S&P 500:** a simulated portfolio. Buys add (range midpoint ÷ price) shares on the trade date. Sells remove the same dollar amount, capped at what the simulation holds. A time-weighted index is compared with SPY over the same days.
- **Paper mirror:** the same simulation, but each trade enters on the **disclosure date**, from the start date and virtual amount you pick. Pausing freezes the value at the pause date.

## Deploy details

- `/root/edge` is its own Docker project with one Caddy container on ports 80/443. Its `Caddyfile` routes `rekit.tech` to `rekit-app:8080` and `thefloor.rekit.tech` to `floor-web:3000`.
- Both apps join the external Docker network `edge`, which neither app owns, so `docker compose down` in either app never breaks the other.
- Rekit joins it through its gitignored `/root/Rekit/server/docker-compose.override.yml`, which also switches off Rekit's own Caddy.
- Tested: with Floor's web container stopped, rekit.tech kept serving and thefloor showed a 502; after restart it came back.
- Full details and how to undo it: README "Deploy".

## History

All on 2026-12-13:

1. Built the whole app from `PROMPT.md` and the mockup, and wrote parser tests on real filings.
2. Ran the backfill from 2024-01-01: about 31 minutes, 0 errors.
3. Re-synced the Senate to remove 333 trades double-counted from amended reports, and re-matched 2 filers (Kathy Manning, Rich McCormick).
4. Deleted the 1,075 alerts that re-sync wrongly created for old trades. Alerts now fire only for trades from new syncs.
5. Fixed the 6-hourly scheduler, which was crash-looping after the backfill (now uses its full path).
6. Added the MCP server at `/api/mcp`.
7. Changed the login to username `Rekit`. The existing user record was renamed, so follows, alerts and portfolios carried over.
8. Went live at thefloor.rekit.tech after the `thefloor` DNS records were added in Hostinger.
9. Moved HTTPS to the shared edge proxy in `/root/edge` so Rekit and Floor Report update independently.
10. Put the code under git (first commit `551d119`). `.env` and `handoff.tgz` are ignored. Made a repo-only SSH deploy key at `~/.ssh/floor_report_deploy`, with the `github-floor` host alias in `~/.ssh/config`.

## Secrets

Secrets live only in `/root/floor-report/.env`, which isn't copied here: login, session secret, DB password, MCP token and SMTP settings.

## Changes from the spec

- Prices come from Yahoo rather than Stooq, which blocks scripts.
- The stock page's monthly bar chart covers 12 months; the buy/sell tiles cover 90 days.
- A paused mirror freezes its value rather than continuing to track positions.
- Claude.ai custom connectors need OAuth, which the MCP server doesn't implement. Use it from Claude Code with a header.

## Possible next steps

- Set up SMTP in `.env` for email alerts (currently in-app only)
- Choose a stronger login password (the current one is short and guessable; the login allows 10 failed tries per 15 min per address)
- OCR for scanned paper filings (currently skipped)
- Put `/root/floor-report` under git and push to a private repo
- OAuth on `/api/mcp` so it works as a claude.ai connector
- Next.js 14 → 15 upgrade (currently on the patched 14.2.35)

## Everyday commands

Run these in `/root/floor-report`:

```bash
docker compose up -d --build                              # start / update
docker compose down                                       # stop
docker compose logs -f worker                             # watch syncs
docker compose exec worker python -m floor.cli sync       # sync now
docker compose exec worker python -m floor.cli backfill   # re-run backfill (skips parsed filings)
docker compose run --rm --no-deps worker python -m pytest -q
```
