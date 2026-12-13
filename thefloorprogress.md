# The Floor — progress

_Last updated: 2026-12-13_

Floor Report is a private, self-hosted tracker for stock trades disclosed by U.S. Senators and House members (STOCK Act).
It's for personal use and costs $0: no paid APIs. The spec is `PROMPT.md`, and the approved design is `design/index.html`.

**Live:** https://thefloor.rekit.tech (HTTPS, single login; username `Rekit`, password in `.env`)
**Code:** `/root/floor-report` on the VPS, branch `main`, pushed to private GitHub repo `Audios420/TheFloor` (remote `origin` = `github-floor:Audios420/TheFloor.git`, deploy key with write access)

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
| MCP server | ✅ | `/api/mcp`, read-only, 7 tools. Static bearer token (Claude Code) or OAuth 2.1 (claude.ai custom connector) |
| Next.js 15 | ✅ | Next 15.5.29 + React 19.2.9 (from 14.2.35) |
| OCR of scanned filings | ✅ code, ⏸ backlog | `worker/floor/ocr.py`. Deployed, tested, but **not yet run on the backlog** (see Pending) |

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

11. Upgraded to Next.js 15.5 / React 19 (commit `1542d0a`).
12. Added OAuth 2.1 to `/api/mcp` so claude.ai can add it as a custom connector; tested end to end (`276be17`).
13. Built the OCR reader for scanned filings, labelled OCR trades "Scanned" in the app, and limited alerts to disclosures from the last 14 days (`75c388a`). The backlog run is postponed (see Pending).
14. Pushed to GitHub `Audios420/TheFloor`, merging the repo's existing auto-deploy commit; `.gitignore` keeps `worker/floor/schema.sql` tracked.

## Secrets

Secrets live only in `/root/floor-report/.env`, which isn't copied here: login, session secret, DB password, MCP token and SMTP settings. `.env` also holds `PUBLIC_URL` (OAuth metadata) and `OCR_PER_SYNC`.

## Changes from the spec

- Prices come from Yahoo rather than Stooq, which blocks scripts.
- The stock page's monthly bar chart covers 12 months; the buy/sell tiles cover 90 days.
- A paused mirror freezes its value rather than continuing to track positions.

## Pending: scanned-filing backlog (PAUSED 2026-12-13 16:58 UTC, about half done)

Started 14:33 UTC, paused at the user's request. Safe to resume: the run skips filings already read by this reader version
(`filings.ocr_version = 1`), and the filing that was interrupted rolled back and will be read again.

| At pause | Count |
|---|---|
| Filings read | 121 of 235 (House 72 with trades + 30 unreadable; Senate 18 with trades + 1 unreadable) |
| Filings left | 114 |
| Trades from OCR | 6,026 (House 5,322, Senate 704), 2,535 with a ticker (42%) |

Leaderboard stats were refreshed after the pause, so these trades already show in the app with the "Scanned" tag.
Pace was about 30–40 filings an hour; the biggest (40-page Khanna filings, ~500 trades each) take ~7 minutes.

**Resume (on the server, in /root/floor-report):**

```bash
docker compose exec -d worker python -m floor.cli ocr    # reads the remaining ~114, then refreshes stats
docker compose exec -T db psql -U floor -d floor -Atc "SELECT count(*) FROM filings WHERE status IN ('paper','ocr') AND member_id IS NOT NULL AND ocr_version IS DISTINCT FROM 1"   # filings left
```

**After it finishes:**
1. Set `OCR_PER_SYNC=40` in `.env`, then `docker compose up -d worker`, so each sync reads new scans (it is `0` now).
2. Check the 40-page cap: `pdf_pages(max_pages=40)` in `worker/floor/ocr.py` drops later pages of longer filings (one Khanna filing had at least 40 pages).
   Count affected filings and raise the cap if needed (then bump `VERSION` so they're re-read).
3. Better ticker matching for OCR'd names: spelling slips ("HOLOINGS", "CMIN") defeat `name_key()` in `worker/floor/sync.py`, so only ~42% of
   OCR trades have a ticker. A fuzzier match can re-run over stored `trades WHERE source='ocr' AND ticker IS NULL` with no re-scan.
4. Report final numbers in History and remove this section.

Expect typed forms and broker spreadsheets (McCaul, Khanna, Wied, Harshbarger, Fleischmann, Blumenthal) to read well.
Handwritten forms and very faint scans mostly stay `paper`. Each filing's result is in `filings.ocr_note`.
Old trades found by OCR don't send alerts (alerts only fire for disclosures from the last 14 days).

## Working from the Claude phone app (decided 2026-12-13)

The user does **web app work in a regular Claude chat (Opus 5.5) in the Claude iOS app**, not in Claude Code. A regular chat can't
push to GitHub or see the server, so:

- Paste the relevant files from GitHub (`Audios420/TheFloor`) into the chat, or attach the repo; the chat has no live data or database.
- The chat should hand back **whole files** (not diffs), each with its full path, so they can be pasted into GitHub's editor
  (github.com → file → ✏️ Edit → paste → Commit changes, directly to `main`). Several files = several commits, or upload them together.
- Mention in the commit message what changed, and update `thefloorprogress.md` (History) in the same push.
- Commits on `main` go live within the hour via auto-deploy (or run `systemctl start thefloor-autodeploy` on the server).
- The chat can't typecheck or build. If a build fails, the old version keeps running; check `journalctl -u thefloor-autodeploy -n 50`
  in a session on the server, or ask that session to fix and push.
- Server-only jobs still need a Claude Code session on the server: the OCR backlog, `.env` changes, database queries, checking builds.

## Workflow: GitHub and auto-deploy

- Repo: private `Audios420/TheFloor`, branch `main`. This server pushes with its deploy key through the `github-floor` SSH alias.
- Auto-deploy: the systemd timer `thefloor-autodeploy` (installed 2026-12-13) checks GitHub **every hour**. When `main` has new commits it
  pulls them and runs `docker compose up -d --build`. Deploy now: `systemctl start thefloor-autodeploy`. Logs: `journalctl -u thefloor-autodeploy -n 50`.
- **Commit and push every change made on the server**, including this file. Uncommitted edits to tracked files make auto-deploy skip
  until they're committed or discarded. `.env` isn't tracked, so editing it is fine (then run `docker compose up -d`).
- A change made on the server and deployed by hand still has to be pushed, or GitHub falls behind the live site.

## Known issues

- Portfolio screen: the "You, from disclosure dates" bar on a mirror is full and green even when the return is negative (seen on the
  Pelosi mirror at −35.8%). Not fixed yet.
- OCR misses some rows on faint Senate scans (e.g. one of the Blumenthal pages has very light grey rules) and on handwriting. Rows it
  can't read confidently are dropped, never guessed.
- `web/next-env.d.ts` is tracked but the `.gitignore` from GitHub ignores it; harmless.

## Possible next steps

- Email alerts: put SMTP settings in `.env` (code is ready; skipped for now on 2026-12-13)
- Choose a stronger login password (the current one is short and guessable; the login allows 10 failed tries per 15 min per address)
- Improve OCR on faint Senate scans and handwriting (bump `VERSION` in `ocr.py` so syncs re-read)

## Everyday commands

Run these in `/root/floor-report`:

```bash
docker compose up -d --build                              # start / update
docker compose down                                       # stop
docker compose logs -f worker                             # watch syncs
docker compose exec worker python -m floor.cli sync       # sync now
docker compose exec worker python -m floor.cli backfill   # re-run backfill (skips parsed filings)
docker compose exec worker python -m floor.cli ocr        # read scanned filings not yet read
docker compose run --rm --no-deps worker python -m pytest -q
```
