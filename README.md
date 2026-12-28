# Floor Report

A private, self-hosted tracker for stock trades disclosed by U.S. Senators and Representatives under the
STOCK Act. It's for one person, sits behind one login, and costs $0 to run: no paid APIs.

**Live at:** https://thefloor.rekit.tech

**Setting up a new server?** Follow [DEPLOY.md](DEPLOY.md), written so a person or a server agent can run it step by step.

## What's running

| Container   | What it does |
|-------------|--------------|
| `db`        | PostgreSQL 16. Members, committees, filings, trades, prices, follows, alerts, paper portfolios and paper trading accounts. |
| `worker`    | Python sync. On first start it backfills from `BACKFILL_FROM` (2024-01-01), then runs `floor.cli sync` every 6 hours via supercronic (cron for containers). |
| `analytics` | Same Python image. A small internal HTTP service for estimates: member portfolio simulation and paper mirrors. Only the web app can reach it. |
| `web`       | Next.js 15 (App Router, TypeScript, Tailwind). The UI (`app/(v2)`) and `/api/*`. |
| `caddy`     | Optional standalone HTTPS proxy (`--profile standalone`). **Not used on this server**, see Deploy. |

### Data sources (all free)

- **House:** the Clerk's yearly index zip (`<YEAR>FD.zip`), filtered to Periodic Transaction Reports (FilingType `P`). Each PTR PDF is parsed with pdfplumber. Scanned paper filings (DocIDs starting 8/9, or PDFs with no text layer) go to OCR (below).
- **Senate:** efdsearch.senate.gov. The worker accepts the terms (CSRF and session), lists PTRs through the report data endpoint and parses the electronic PTR tables. Paper filings (page images) go to OCR. Requests are spaced 1.5s apart, and 429/5xx responses get exponential backoff. Since late 2026 the site refuses some servers with a 403 (Akamai "Access Denied"); the worker then stops for that sync, and the You page and the Senate view say Senate trades aren't available. It doesn't try to get around the block.
- **Scanned paper filings (OCR):** `worker/floor/ocr.py` reads them with Tesseract and OpenCV. It straightens each page, finds the
  table's ruled grid, reads the asset and dates with OCR, and finds the ticked purchase/sale and amount boxes by measuring ink in each
  cell. A row is kept only if it has a valid date (not after the filing), exactly one transaction type and exactly one amount; anything
  else is dropped. Typed forms and broker spreadsheets read well; handwritten ones mostly don't and stay `paper`. Trades read this way have
  `source = 'ocr'` and a "Scanned" tag in the app; `filings.ocr_note` says what was found. Each sync reads up to 40 new scans. Bump
  `VERSION` in `ocr.py` after improving the reader and the next syncs re-read every scan.
- **Recent prices:** the stock page's current price and its 1D (5-minute) and 1W (30-minute) charts are read when the page opens and cached for a minute or more, never stored (`web/lib/quotes.ts`). With `ALPACA_KEY_ID` and `ALPACA_SECRET_KEY` set, the owner sees Alpaca's free full-market data, about 15 minutes behind; an account allowed only the IEX feed gets IEX prices (live, one exchange, no volume shown). Everyone else, and any failure, gets Yahoo's chart endpoint.
- **Prices:** Yahoo Finance's daily chart endpoint (the source yfinance uses). Prices are adjusted closes, cached in `prices` and fetched incrementally. A whole series is re-fetched if a split or dividend changes past values. Stooq's CSV now sits behind a JavaScript browser check, so a script can't use it.
- **Sectors:** the Nasdaq screener's free download, mapped to Technology / Defense / Energy / Healthcare / Financials / Industrials / Consumer / Other.
- **Members and committees:** [unitedstates/congress-legislators](https://github.com/unitedstates/congress-legislators) JSON. Committee-to-sector oversight is a hand-written map in `worker/floor/legislators.py`.

### Estimates (all labeled "estimates from disclosed ranges")

- **% since trade:** price change from the first close on/after the trade date to the latest close. That close has to be within a week of the date, so a trade from before the stored price history (Dec 2023) shows no figure and is left out of portfolios, leaderboard returns and track records.
- **Member est. return vs S&P 500:** a simulated portfolio. Each disclosed buy adds (range midpoint ÷ price) shares on the trade date. Each sell removes the same dollar amount, capped at what the simulation holds. Its time-weighted return over 1M/3M/1Y/All is compared with SPY over the same days.
- **Paper mirror:** the same simulation, but each trade is copied on its **disclosure date** (the earliest you could have copied it), from a start date and virtual amount you choose. It's shown next to the member's own return from trade dates.
- **Paper trading accounts:** pretend money you trade yourself from a stock page (or with "Copy trade" on a member's trade). Orders fill on the server at a price it fetches: the latest price while the market is open (refused if more than 30 minutes old), the last close when it's closed. Whole shares, no short selling, options or limit orders. Return is compared with SPY's price change since the account started; splits and dividends are applied each sync. Nothing is sent to a brokerage.

## Everyday commands

Run these in `/root/floor-report`:

```bash
docker compose up -d --build          # start (or rebuild after changes)
docker compose down                   # stop (data stays in the db-data volume)
docker compose ps                     # status
docker compose logs -f worker         # watch the sync / backfill
docker compose exec worker python -m floor.cli sync       # run a sync now (the owner can also press Sync now on the You screen)
docker compose exec worker python -m floor.cli backfill   # re-run the backfill (safe: already-parsed filings are skipped)
docker compose exec worker python -m floor.cli ocr        # OCR all scanned filings not yet read (backlog; can take an hour)
docker compose run --rm --no-deps worker python -m pytest -q   # parser + OCR tests (real filings in worker/tests/fixtures)
```

**Update** after changing code or pulling a new version: `docker compose up -d --build`.

**Full re-parse from scratch** (for example after a parser fix): this deletes all filings and trades, but keeps follows, alerts and mirrors as long as the members remain.

```bash
docker compose exec db psql -U floor -d floor -c "TRUNCATE filings CASCADE; DELETE FROM kv WHERE key='alerts_last_trade_id';"
docker compose exec worker python -m floor.cli backfill
```

To backfill from a different date, change `BACKFILL_FROM` in `.env`, run `docker compose up -d`, then run the backfill command.

## Configuration (`.env`)

`.env` holds the secrets and is not committed. `.env.example` lists every setting:

- `APP_USERNAME` / `APP_PASSWORD`: the one login for the whole app. Change the password and run `docker compose up -d web`.
- `SESSION_SECRET`: signs the login cookie. Changing it signs you out everywhere.
- `POSTGRES_PASSWORD`: set before the first start. Changing it later also requires changing it inside Postgres.
- `SMTP_*` and `ALERT_EMAIL_TO`: optional email alerts. Without them, alerts are in-app only. Port 465 uses SSL; any other port uses STARTTLS. After setting them, turn on "Email" under Alerts → Deliver by.
- `DATA_GOV_API_KEY` and `SEC_USER_AGENT`: optional outside data for the context flags ("Before a hearing", "Company PAC
  donor", "Insiders bought too"). One free api.data.gov key covers Congress.gov and the FEC; the SEC only asks for a name
  and contact email. Each step is skipped while its setting is empty. Run `docker compose up -d worker` after setting them.
  `SEC_USER_AGENT` also turns on earnings dates ("Before earnings"), the company finances panel and the shareholder calls panel (earnings calls and annual meetings, from 8-K press releases and proxy statements) on stock pages. Lobbying (lda.gov) and federal contracts
  (usaspending.gov) need no key and run by default; `LDA_ENABLED=0` or `USASPENDING_ENABLED=0` turns either off.

## Deploy (this server)

This server has more than one app, so ports 80/443 belong to a small shared **edge proxy** in `/root/edge` (its own
Docker project, one Caddy container) that no app owns. Each app joins the shared external Docker network `edge` with an alias:

| Site | Container | Alias on `edge` |
|---|---|---|
| `rekit.tech` | Rekit (`/root/Rekit/server`) | `rekit-app:8080` |
| `thefloor.rekit.tech` | Floor Report `web` | `floor-web:3000` |

- Updating, restarting or `docker compose down` on either app affects only that app. The proxy shows a 502 for an app
  that is down while the other keeps serving. The `edge` network was created once (`docker network create edge`) and no compose project removes it.
- The edge proxy gets and renews HTTPS certificates for both sites automatically. DNS for `thefloor` is A `187.4.219.72` / AAAA `2a02:4780:95:da0a::1` in Hostinger.
- Rekit is attached through `/root/Rekit/server/docker-compose.override.yml`, which is gitignored by Rekit so it survives Rekit updates. It joins Rekit to `edge` and switches off Rekit's own Caddy. Rekit's tracked files are unchanged.
- To change routing, edit `/root/edge/Caddyfile`, then run `cd /root/edge && docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile`.
- To go back to Rekit's own Caddy, run `cd /root/edge && docker compose down`, delete Rekit's override file, then run `cd /root/Rekit/server && docker compose up -d`. Its old certificate volume is still there.

`caddy/Caddyfile` plus the `caddy` service (profile `standalone`) are only for a server with no edge proxy.

## Backups

The `backup` service (`deploy/backup.sh`, image `postgres:16-alpine`) runs `pg_dump` once at start and then every night
around 03:30 New York time into the `db-backups` Docker volume, keeping 14 days. It needs no setup: auto-deploy starts it.
The app's Feed warns when the last backup is over two days old.

```bash
docker compose exec backup ls -la /backups                                    # list backups
docker compose exec -T backup pg_restore -h db -U floor -d floor --clean --if-exists /backups/floor-YYYY-MM-DD.dump
docker compose cp backup:/backups/floor-YYYY-MM-DD.dump .                     # copy one off the server
```

The volume is on the same disk as the database, so it protects against bad changes and deletes, not against losing the
server. Copy a dump elsewhere now and then for that.

## MCP server (ask Claude about your data)

`https://thefloor.rekit.tech/api/mcp` is a read-only MCP server (Streamable HTTP, stateless). It accepts either of two bearer tokens:

- **OAuth (claude.ai, the Claude apps):** in Claude, go to Settings → Connectors → Add custom connector and enter
  `https://thefloor.rekit.tech/api/mcp`. Claude registers itself, sends you to Floor Report's login, then to a consent screen.
  Press **Allow**. Access tokens last an hour and refresh themselves (refresh tokens last 90 days, rotated on each use).
  Endpoints: `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/oauth/register`,
  `/oauth/authorize`, `/oauth/token`. To cut every connector off: `docker compose exec db psql -U floor -d floor -c "DELETE FROM oauth_clients"`.
- **Static token (Claude Code and other header-capable clients):** `MCP_TOKEN` in `.env`. Empty turns this route off.

Tools (all read-only; `web/lib/mcp.ts` and `web/lib/mcp-v2.ts`):

| Tool | What it returns |
|---|---|
| `latest_trades` | Newest disclosures, with search, filters and any context flags |
| `search_members` | Members by name: slug, party, state, chamber, trade count |
| `member_profile` | Committees, estimated portfolio and returns vs the S&P 500, holdings, sectors, recent trades |
| `analyze_member` | Everything needed to analyze one member, plus writing instructions |
| `member_accounts` | Trades by account owner (self, spouse, joint, child) over 12 months |
| `cluster_buys` | Tickers several members bought within 30 days |
| `top_traders` | Members ranked by how copying their buys from the disclosure date did |
| `leaderboard` | Best returns, most active, latest filers, biggest trades |
| `top_floor_scores` | Recent buys ranked by Floor Score (beta), with reasons and flags |
| `flagged_trades` | Trades with context flags, each with a plain sentence and its caveat |
| `stock_activity` | One ticker: latest price, buys vs sells, recent trades |
| `company_context` | One company: lobbying, federal contracts, earnings dates, insider buys, flagged trades |
| `options_trades` | Calls and puts with strike and expiry where filed |
| `money_flow` | Net buying minus selling by sector over 30 or 90 days |
| `upcoming_hearings` | Scheduled committee hearings, with witness organizations |
| `my_alerts` | Your alert notifications, follows and watched tickers |
| `my_portfolios` | Your paper-trading mirrors |
| `paper_accounts` | Your paper trading accounts: value, holdings, orders, vs S&P 500 (read-only; orders are placed only on the site) |

Prompts: `analyze-member`, `congress-opportunities`.

The server speaks plain MCP, so any MCP client can use it, not only Claude: point the client at the URL above and give
it the static token as a bearer header, or let it run the OAuth flow if it supports remote connectors.

Add it to Claude Code (on your own machine):

```bash
claude mcp add --transport http floor-report https://thefloor.rekit.tech/api/mcp \
  --header "Authorization: Bearer $(ssh root@your-server grep ^MCP_TOKEN= /root/floor-report/.env | cut -d= -f2)"
```

To rotate the static token, put a new `openssl rand -hex 32` value in `.env`, then run `docker compose up -d web`.
`PUBLIC_URL` in `.env` must be the site's public address; OAuth metadata is built from it.

## Layout

```
worker/floor/    house.py, senate.py (parsers), legislators.py, prices.py, analytics.py, alerts.py, sync.py, server.py, schema.sql
worker/tests/    parser + matching tests against saved real filings
web/app/api/     feed, members, leaderboard, stocks, alerts, follows, watches, rules, portfolios, status, login
web/components/  FloorApp (shell, splash, tab bar), nav (push/pop + tab motion), screens/*, charts, Donut
design/          the approved mockup
```

Data from public STOCK Act disclosures. Not investment advice.
