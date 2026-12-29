# The Floor — progress

_Last updated: 2026-12-28_

Floor Report is a private, self-hosted tracker for stock trades disclosed by U.S. Senators and House members (STOCK Act).
It's for personal use and costs $0: no paid APIs. The spec is `PROMPT.md`, and the approved design is `design/index.html`.

**Live:** https://thefloor.rekit.tech (HTTPS. Owner login: username `Rekit`. The password is changed in the app, under Alerts → Change password,
and stored hashed in `users.password_hash`. Until one is set there, `APP_PASSWORD` in `.env` is used. The owner adds other logins under
Alerts → Users; see History 25)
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
| OCR of scanned filings | ✅ code, ⏳ backlog | `worker/floor/ocr.py`. The 6-hourly sync now works through the backlog on its own (see Pending) |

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
15. Finished the open items through GitHub only, with no commands on the server:
    - Portfolio: the "You, from disclosure dates" bar is red when the mirror's return is negative.
    - `OCR_PER_SYNC: "40"` is set for the worker in `docker-compose.yml`, which overrides the server's `.env` (`0`), so each
      6-hourly sync reads up to 40 scanned filings until the backlog is done (~114 left, so about a day).
    - OCR page cap raised from 40 to 150 (`ocr.MAX_PAGES`). Reader `VERSION` is now 2; only version-1 filings whose note shows
      a 40-page read are re-read (`FULL_REREAD_BELOW = 1`), after the unread ones.
    - Fuzzier ticker matching for OCR names (`TickerIndex` in `sync.py`): drops misspelled stop words ("HOLOINGS", "CMIN"),
      then allows a close spelling match only when one ticker clearly wins. The first sync after deploy re-matches stored
      OCR trades with no ticker once (`RETICK_VERSION`, tracked in `kv.retick_version`); bump it after improving the matcher.

## Secrets

Secrets live only in `/root/floor-report/.env`, which isn't copied here: login, session secret, DB password, MCP token and SMTP settings. `.env` also holds `PUBLIC_URL` (OAuth metadata) and `OCR_PER_SYNC`.

## Changes from the spec

- Prices come from Yahoo rather than Stooq, which blocks scripts.
- The stock page's monthly bar chart covers 12 months; the buy/sell tiles cover 90 days.
- A paused mirror freezes its value rather than continuing to track positions.
16. Added **Change password** to the app (bottom of Alerts). It needs the current password, at least 12 characters, and is throttled
    like the login. The scrypt hash is stored in `users.password_hash` and replaces `APP_PASSWORD` once set. Sessions already
    signed in stay signed in (the cookie isn't tied to the password); use Sign out on other devices.
17. Email alerts: the user decided not to use them (2026-12-13). The code stays, off while `SMTP_HOST` is empty.
18. **AI analysis through the MCP** (no API key in the app, nothing billed per run). The analysis runs in the user's own Claude
    (claude.ai with the Floor Report connector), so it uses their Claude plan.
    - New MCP tools in `web/lib/mcp.ts` (data in `web/lib/analysis.ts`): `analyze_member` returns, in one call, committees, the estimates
      (returns vs S&P 500, holdings, sectors, committee overlap, filing lag, late filings), cluster buys with other members (same ticker within
      30 days, last 12 months), a per-ticker summary of every trade, the 200 most recent trades, and instructions for writing the analysis
      (summary, style, track record, signals, 0-5 opportunities to research with risks and conviction, caveats).
      `cluster_buys` lists tickers 3+ members bought within 30 days with a buy disclosed in the last 60 days, with party split and % since disclosure.
    - MCP prompts (`prompts/list`, shown in claude.ai's + menu for the connector): "Analyze a member of Congress", "What is Congress buying together?".
    - Member pages have **Analyze with Claude** (opens `https://claude.ai/new?q=<prompt naming the member's slug>`) and **Copy prompt**.
      The Floor Report connector must be enabled in that chat for the tools to run.
19. Feed sorting: a "Sort by" menu under the filters (`/api/feed?sort=`): newest disclosed (default), newest trade date,
    largest trade, best or worst % since trade, member's number of trades, member's 1-year return (est., from `member_stats`),
    slowest to disclose. Member sorts group a member's trades together and add a line to each card with that stat.
    The choice is remembered per device (localStorage `feed-sort`). Future-dated OCR trade dates don't jump to the top.

20. **CI on pull requests** (`.github/workflows/ci.yml`): every PR and push to `main` runs the web typecheck and
    `next build`, applies `schema.sql` twice to a fresh Postgres 16 (every start re-runs it, so it must stay idempotent),
    and runs all worker tests, the OCR ones included (Tesseract installed in CI). Merge only when the check is green.

21. **Returns from the disclosure date** (what a follower could have earned), next to returns from the trade date:
    - Stored on each trade by the worker (`floor/returns.py`): `chg_trade` (% since trade date), `chg_disc` (% since the first
      close on/after the disclosure date) and `spy_disc` (SPY over the same days). Refreshed after every price update and at
      worker start, so pages read a column instead of two price lookups per trade.
    - Trade cards show both lines ("since trade" and "since disclosed · S&P"). Member history shows both.
    - Feed sorts: Best/Worst % since disclosed (new default meaning of `gain`/`loss`), plus Best/Worst % since trade (`gain_trade`/`loss_trade`).
    - Leaderboard: "Returns from Trade date | Disclosure date" toggle (`/api/leaderboard?entry=disc`), from the member simulation
      entering on disclosure dates (`member_stats.est_return_disc`, `spy_return_disc`). The worker recomputes stats once at start
      when `STATS_VERSION` in `cli.py` changes.
    - MCP `latest_trades` returns `pct_since_disclosure` and `spy_since_disclosure`; `analyze_member` trades carry `chg_disc`.
    - Worker tests that need Postgres use `TEST_DATABASE_URL` (`tests/conftest.py`); CI sets it, locally they're skipped without it.

22. **Options handled as options**: `trades.option_kind` is a generated column (`call`, `put`, or `option` when the kind
    can't be read), from the asset type (House `[OP]`, Senate "Stock Option") or "call/put option(s)" in the text.
    Options are left out of the member and mirror simulations and get no stored returns (the underlying's move isn't the
    option's). A bought put never counts as buying: cluster buys, the Stock page's buys and "Members buying", and the
    Stocks featured ticker use `bullishBuy()` (`web/lib/sql.ts`). Cards show a "Call option"/"Put option" tag, member
    history and alert titles name it, and `analyze_member` passes `option` and per-ticker call/put counts to Claude.

23. **Member track records** (`floor/track.py`, table `member_track_record`): each stock buy (no options) measured from its
    disclosure date against SPY at 30/90/180 days (entry = first close on/after disclosure, exit = last close on/before
    disclosure + N; horizons not yet elapsed are skipped). Per member: n, hits, mean excess (pct points) and a shrunk score
    `mean * n / (n + 10)`; ranked only with 10+ measured buys. Rebuilt after each sync and at worker start (`STATS_VERSION` 3).
    - Member page: "If you copied their buys" card (per horizon: buys, how often they beat the S&P, average excess).
    - `/api/signals/track-records?h=30|90|180` (for the Signals screen) and MCP tool `top_traders`.
    - Leaderboard "Best returns" now needs 5+ trades in the window, so one lucky trade doesn't top it.

24. **Signals screen** (new tab, second in the bar; spec: `high-return-signals-PROMPT.md` in the project files). Header:
    "Screening signals from estimates of disclosed ranges. Past results don't predict future returns. Not investment advice."
    - **Clusters** (`/api/signals/clusters`): tickers 3+ members bought within 30 days with a buy disclosed in the last 60
      (bought puts don't count): party split, Bipartisan tag, combined range, trade dates, latest disclosure, % since it.
    - **Top traders** (`/api/signals/track-records?h=`): ranked by the track record from change 23, 30D/90D/180D toggle;
      members with under 10 measured buys are greyed as "not enough trades".
    - **Unusual** (`/api/signals/unusual?reason=`): buys disclosed in the last 60 days with reason chips and a filter per
      reason. Reasons are stored in `trades.unusual` by the worker (`floor/signals.py`) for buys disclosed in the last 180 days:
      `size` (3x the member's 24-month median, 5+ prior trades), `first_position`, `direct` (own account, single stock),
      `fast_filer` (10 days or less), `top_trader` (top 20% by shrunk 90-day score).
    - Signal strength dots (1-3): +1 in a cluster, +1 by a top trader, +1 unusual (a reason other than top_trader).
    - Alerts: two new in-app rules, on by default: "New cluster buy forms" (a new buy makes 3+ members within 30 days; one
      alert per ticker per 30 days) and "Top trader buys". `alert_rules` check constraint widened.
    - Fixed a crash with Reduce Motion on: GSAP's ScrollTrigger wasn't registered when motion was reduced, so the Feed's
      infinite scroll threw and the whole app showed "Application error" (`lib/motion.ts`).

25. **More than one login** (2026-12-13, for the owner's father, username `Tester`). The owner (`APP_USERNAME`) adds, removes and
    resets other users under **Alerts → Users** (`/api/users`, owner only). Each user signs in with their own password (scrypt hash in
    `users.password_hash`, at least 12 characters) and has their own follows, watches, alert rules, notifications and paper portfolios;
    market data is shared. Other users can't see the owner's lists, manage users, or approve MCP/OAuth connectors (`/oauth/authorize`,
    `/oauth/approve` are owner only); the MCP server always acts as the owner (`ownerId()` in `lib/db.ts`).
    - The middleware now runs on the Node runtime (stable in Next 15.5) so it can check in Postgres that a non-owner user still exists:
      removing a user signs them out at once. It sets `x-floor-user` from the verified cookie (and strips any sent by the browser);
      `userId()` reads it. `/api/me` returns who is signed in.
    - Usernames are matched ignoring case; the session stores the name as saved. New users get the same default alert rules as the owner.
    - Email alerts are per user but go to the SMTP recipient in `.env`; email is off anyway (change 17).
    - No password is in the repo: users are created from the app.
26. **Data health and backups:**
    - `/api/status` returns `issues`, shown as a "Data health" banner on the Feed: no good sync for 13+ hours, last sync
      failed, prices over 5 days old, no backup in 50+ hours, or the latest GitHub update failed to build. The Feed footer
      shows the last sync, last backup and the running version (`GIT_SHA`, set by auto-deploy).
    - Auto-deploy (`deploy/autodeploy.sh`) records each deploy in `kv.deploy` (`ok`/`failed`), and now retries a failed build
      on the next check even with no new commits (`.deploy-failed`, gitignored); before, a failed build was never retried.
    - New `backup` service: nightly `pg_dump` into the `db-backups` volume, 14 days kept (`deploy/backup.sh`, README "Backups").

27. **Committee sector, watchlist, CSV export:**
    - Trades whose stock's sector is overseen by one of the member's committees get a "Committee sector" tag (`committee_hit`,
      `COMMITTEE_HIT_SQL` in `web/lib/sql.ts`), a Feed filter chip, a `committee` unusual-trade reason on Signals, and a CSV column.
    - Stocks screen: "Your watchlist" (`/api/watchlist`): each watched ticker's latest disclosed trade, 90-day buys/sells,
      price and 30-day move, and a "Cluster buy" tag. Tickers are watched with the bell on a Stock page, as before.
    - Feed "Export CSV" (`/api/feed/export`): the current filter, search and sort, up to 5,000 rows, estimates labelled,
      cells starting with = + - @ escaped so spreadsheets don't run them. The Feed query now lives in `web/lib/feed.ts`.

28. **Security and House duplicates:**
    - Changing a password now signs out that user's other devices, and the owner resetting a user's password (Alerts → Users)
      signs that user out everywhere: session cookies carry the user's generation (`users.session_gen`), which both bump;
      the device that changed its own password gets a fresh cookie. The middleware (Node runtime since change 25) checks it
      against the user's row on every request, for the owner too.
    - Login and Change password throttles (`web/lib/throttle.ts`) key on the LAST `X-Forwarded-For` entry (the one the
      edge proxy adds, which a client can't fake), and also cap all failures at 50 per 15 minutes.
    - Security headers on every response (`next.config.mjs`): frame-ancestors 'none' / X-Frame-Options DENY, nosniff,
      Referrer-Policy same-origin, HSTS, Permissions-Policy.
    - House duplicates (`floor/dedupe.py`): the House index doesn't mark amended PTRs, so their unchanged rows were stored
      twice. Each sync removes House rows repeating another filing's row by the same member (type, owner, trade date,
      amount low, ticker or asset), keeping e-filed over OCR, then the earliest filing; rows without a trade date are left
      alone. New House filings are also checked on insert. The count is in each sync's stats (`house_duplicates_removed`).

29. **TheFloor v2, "The Chamber after dark"** (2026-12-28, branch `claude/thefloor-v2`). New screens on the same engine,
    database and API, now the main app at `/`; the old screens moved to `/classic` (alert rules, users and password are still
    managed there).
    - Routes with real addresses: `/` Today, `/trades`, `/members`, `/m/<slug>`, `/stocks`, `/s/<ticker>`, `/you`
      (`app/(v2)/`, components in `components/v2/`, styles in `app/(v2)/v2.css`, scoped under `.v2`).
    - Today: the Chamber (every member in office as a seat, Senate inside, House around; seats light up for trades
      disclosed in the last 7 days, gold for a Floor Score of 70+; tap a seat), weekly counts, a ticker tape,
      "Worth a look" (top 3 scored buys from the last 21 days) and cluster buys. One request: `/api/v2/today`.
    - Floor Score (beta), `web/lib/v2/score.ts`: 0-99 per bullish buy from cluster, top trader, unusual reasons,
      committee sector and filing speed, minus 12 if the stock is already up 15%+ since disclosure. Weights are a first
      guess until a backtest sets them. Computed in the web app for now; moving it into the worker is a later step.
    - `/api/v2/trades` is the Feed with scores, plus a `score` sort (buys disclosed in the last 60 days).
    - `/api/v2/chamber`: members in office with this week's trade count and best score.
    - Fonts (Instrument Serif, Inter, JetBrains Mono) come from `next/font` and are served by the app.
    - mockup.css locks page scrolling on html/body for the classic screens; v2.css lifts that on v2 pages (`html:has(.v2)`).
    - Checked: typecheck and production build, and every screen run locally against a preview database with fictional
      sample data (no real data was available after the server was taken down).

30. **Family view and election-timing flag** (2026-12-28, branch `claude/family-election`). First of the "what to track
    next" ideas.
    - New table `trade_flags` (worker `floor/context.py`) for context flags: coincidences worth a look on a trade. They are
      shown on trade cards and member pages but never feed the Floor Score until each one is backtested.
    - `held_past_election`: traded before a general election the member was on the ballot for (House every even year;
      Senate by class, new column `members.senate_class`), disclosed after it, when at their usual pace (median lag over the
      prior 24 months, 5+ trades) or the 45-day deadline it would have been public before the vote, and 14+ days slower
      than usual. General elections only; it doesn't know whether a House member was retiring.
    - Family view: "Whose account" panel on the member page (trades, rough amount and points vs the S&P 500 since
      disclosure, per owner: own, spouse, joint, child), owner tag on trade cards, and Trades filters "Spouse or family"
      and "Flagged timing".
    - `STATS_VERSION` 6, so the worker computes the flags once at start.

31. **Hearings, insider purchases and PAC donors** (2026-12-28, branch `claude/hearings-insiders-donors`, built on item 30).
    Three more context flags from free outside data, each skipped until its setting is in `.env` (see `.env.example`):
    - `before_hearing` (`floor/hearings.py`, Congress.gov committee meetings, key `DATA_GOV_API_KEY` or `CONGRESS_API_KEY`):
      traded within 30 days before a hearing or markup of a committee the member sits on (subcommittees rolled up) whose
      title or witness list names the company. Uses today's committee seats.
    - `insider_buy` (`floor/insiders.py`, SEC EDGAR Form 4, needs `SEC_USER_AGENT` with a contact email): an officer,
      director or 10% owner bought shares on the open market (code P) within 30 days of a member's stock buy. Only Form 4s
      filed near member buys are read, each once (`insider_filings`).
    - `donor` (`floor/donors.py`, FEC, key `DATA_GOV_API_KEY` or `FEC_API_KEY`): the company's corporate PAC gave to the
      member's principal campaign committee in the trade's two-year cycle or the one before. PACs are matched by name
      (`floor/names.py`); `ALIASES` and `company_pacs` rows with method `manual` fix mismatches. FEC ids come from
      congress-legislators (`members.fec_ids`).
    - Each source has a request budget per sync (`HEARINGS_PER_SYNC`, `INSIDERS_PER_SYNC`, `FEC_PER_SYNC`), so the first
      fill spreads over a few syncs. `python -m floor.cli outside` runs the fetch and rebuilds the flags by hand.
    - Written against the documented API shapes and tested with fixtures; the cloud session that wrote it couldn't reach
      the live APIs, so check the worker log after the first sync with keys.

32. **Option details, more alerts and sector money flow** (2026-12-28, branch `claude/flow-options-alerts`). Data TheFloor
    already has.
    - Option details (`floor/options.py`): strike and expiry read from filing text into `trades.option_strike` and
      `option_expiry`. Trade cards read "Call option · $120 strike · expires Feb 21" and mark options expiring within 60
      days of the trade as "Short-dated". Stock pages get "Options by Congress, 12 months".
    - Alert rules: `high_score` (Floor Score at or above a level, default 70; `floor/score.py` mirrors
      `web/lib/v2/score.ts`, keep them in step), `watch_exit` (2+ members sell a watched stock within 30 days), and
      `flag_election`, `flag_hearing`, `flag_insider` for new context flags on trades disclosed in the last 14 days.
      Context flags now keep `computed_at` from when they were first found (`floor/flagstore.py`), so a flag alerts once.
      Every user gets each rule's default on migrate. Rules can be switched on the v2 You screen.
    - Money flow on Today (`/api/v2/flow`): net estimated stock buying minus selling by sector over 30 or 90 days, beside
      the sector's average stock move. Context, not a signal.
    - `STATS_VERSION` 7.

33. **Lobbying, federal contracts and earnings timing** (2026-12-28, branch `claude/lobbying-contracts-earnings`, built
    on item 32). Three more context flags from free public data:
    - `lobby_rise` (`floor/lobbying.py`, lda.gov, no key; optional `LDA_API_KEY`): the company's lobbying spend in the
      trade's quarter is 1.5x its prior four-quarter average and at least $100K. Clients matched by name. Stock pages
      show spend by quarter and the issues named.
    - `contract_rise` (`floor/contracts.py`, USAspending, no key): after a buy, the company's contract awards in the next
      two quarters are 1.5x the two quarters up to the trade and at least $50M more. Recipients matched by name. Stock
      pages show awards by quarter.
    - `before_earnings` (`floor/earnings.py`): a trade of $15K or more within 7 days before an 8-K item 2.02 (results) filing. Dates come
      from the SEC submissions files the Form 4 step already reads, so it needs `SEC_USER_AGENT` and no extra requests.
    - Not built: yearly holdings (annual reports are complex and often scanned; needs real filings to build against),
      notices of intent to sell (not law), push alerts and a daily digest (needs push keys on the server).
34. **Classic screens removed** (2026-12-28, branch `claude/remove-classic`). Everything the classic screens did that
    v2 lacked moved to the You screen: change password, users (owner only), alert delivery (in-app or email) and a test
    alert, alerts on or off per followed member and per watched stock, unfollow and stop watching, and starting, pausing
    and deleting paper portfolios. The Trades screen gained a CSV download of the current list. `/classic` redirects to
    Today. Left out: the Unusual buys list (`/api/signals/unusual` still answers), the leaderboard's "returns from trade
    date" option and the splash animation. GSAP and Chart.js were only used there and are gone; no table or data changed.
35. **Late filings and unmatched members** (2026-12-28, branch `claude/data-fixes`). A buy filed more than 90 days
    after the trade (twice the STOCK Act's 45) gets no Floor Score and sets off no top-trader, cluster or Floor Score
    alert; it still shows everywhere as a late filing and still triggers the late-filing alert. "Cluster" now needs the
    trade within 30 days of the cluster's own buys, not just the same ticker. Each sync also folds filers kept unmatched
    (no bioguide) into their member record when the name fits without titles ("Lucia Kay Ms McBath" is Lucy McBath),
    moving trades, filings, follows and the rest; `/api/status` reports how many filers are still unmatched.
36. **Paper trading built in** (2026-12-28, branch `claude/paper-trading`). Pretend money only: nothing connects to a
    brokerage, and the Alpaca keys stay for market data. Each user opens up to 10 accounts with their own starting cash,
    and buys or sells whole shares from any stock page through a confirm sheet (price, its time and source, total). The
    server fetches the price itself (`web/lib/paper.ts`) and fills in one locked transaction (`web/lib/paperOrders.ts`):
    no spending past the cash, no selling past the holding, and a double tap (same confirm key) fills once. Market open:
    the latest price if it's at most 30 minutes old, otherwise refused; market closed: the last regular close, unless
    it's more than five days old. Money is NUMERIC and summed in SQL. Accounts show return against SPY's price change
    since they started, and can be renamed, started over or deleted. Each sync applies splits (fractions paid in cash
    at the day's close) and dividends (credited on the ex-date) from Yahoo, once each, to the shares held before the
    ex-date (`worker/floor/paper.py`). Trade cards have "Copy trade", which opens a prefilled order. `/paper` holds both
    these accounts and the member-copying portfolios (moved from You, data unchanged). MCP `paper_accounts` reads them;
    there is no trading tool. New tables only: `paper_accounts`, `paper_positions`, `paper_orders`, `paper_events`.
37. **Market calendar and old trades** (2026-12-28, branch `claude/market-calendar`). `web/lib/quotes.ts` now knows NYSE
    holidays and 1 PM early closes (2026 to 2029, from nyse.com), so on a weekday holiday the stock page says the market
    is closed and paper orders fill at the last close; on an early close the price is the 1 PM close. Trades from before
    the stored price history (it starts Dec 2023) no longer take the first stored close as their entry, which gave every
    old trade in a stock the same "% since trade" (NVDA +204.67%, ZTS -50.73%): an entry must be within a week of the
    date (`analytics.MAX_ENTRY_GAP_DAYS`), in stored returns, portfolio simulations, leaderboard figures and track records.
38. **Updates no longer cut off syncs** (2026-12-28, branch `claude/sync-survives-deploy`). Syncs 3 to 6 on Dec 28 were all
    cut off when an update recreated the worker, so the SEC steps at the end (earnings dates, finances, calls) never ran.
    `deploy/autodeploy.sh` now waits while a sync holds the sync lock (up to `SYNC_WAIT_HOURS`, 3), and the worker starts
    a cut-off sync again when it restarts (`kind = 'resume'`, never twice in a row, only within 24 hours). The quick SEC
    steps run first among the outside data. Member matching also runs at worker start, logs why each filer is still
    unmatched, and `python -m floor.cli reconcile` shows it. Scanned filings (OCR) now run after prices and the outside
    data, for at most `OCR_MINUTES` (30) a sync, report "done of total" to the You page, and the trades they add get
    prices, returns, stats and unusual flags in the same sync (sync 7 spent over 50 minutes on scans before anything else).

39. **Scores, trade pages and missing data** (2026-12-28, branch `claude/scores-trade-pages`). From the UX study
    (Dec 28). Highest Floor Score, Today's "worth a look" and the connector's `top_floor_scores` now rank every buy in
    the window (`web/lib/v2/topScores.ts`, `rankCore.ts`), not the newest 800 to 1,500, and a filing with more than
    `FOLD_AT` (3) scored buys shows once, for its best buy, with "See the whole filing" (`filing_group`). Before, one
    Dec 22 filing filled every top spot. Each trade has a page, `/t/[id]` (card taps open it): how its score adds up
    (`breakdown()` in `scoreCore.ts`), the move from trade to disclosure and since, against the S&P 500 (`tradeCore.ts`),
    flags, the official filing (House Clerk or Senate site only) and a paper trade. `/f/[id]` lists a filing's trades.
    Missing data is said plainly (`web/lib/v2/gapsCore.ts`): empty Senate or House views say why, and the stock page
    shows the finances and calls panels when empty, as "not loaded yet", "doesn't file with the SEC" or "has none".
    The worker records how each chamber's source fared in kv `sources` (`worker/floor/sources.py`); the You page and
    the status banner show a failing one. The Senate's site (efdsearch.senate.gov) answers 403 "Access Denied" (Akamai)
    to the server, so `senate.Refused` is raised on the first refusal, logged as a warning, and asked again once per
    sync. Nothing tries to get past the block; a licensed source would be its own change. Calls: a date or time that
    ends a period ("replay available through 11:59 p.m. on October 29") is no longer read as a call, a mention that is
    only about the replay is skipped, an investor-relations or webcast address beats a bare home page, and a home page
    is offered as "Company site", never "Listen". `calls.RULES_VERSION` (2) drops the stored earnings calls once and
    marks their filings unread, so the next sync reads them again (annual meetings stay).

40. **McBath matched, SEC data for the most-traded stocks first** (2026-12-28, branch `claude/mcbath-finances-order`).
    The directory has her as "Lucy McBath" (first name Lucy, no nickname) and her filings say "Lucia Kay Ms McBath", so
    PR 29's prefix rule never matched. `legislators.FORMAL_NAMES` ties lucy to lucia, still only with the same last name,
    chamber and state and only when one person fits; the worker's start-up reconcile then merges her 3,000 trades.
    Finances (`financials.TODO_SQL`) went alphabetically, 150 a sync, so MSFT and JPM were still empty; they now go
    never-read first, then most-traded. The insiders step, which also notes earnings dates and call filings, started
    each sync again from the same tickers and spent its budget there, so FDX had no earnings dates; `sec_reads` now
    records when each company's filing list was read, skips it for 20 hours, and goes never-read, then most-traded first.
    Calls read the most-traded companies' filings first.

41. **Faster syncs** (2026-12-28, branch `claude/faster-sync`). Scanned paper filings left the sync: `floor/scans.py` runs
    from cron every 30 minutes (`cli scans`) under its own lock (778), for at most `OCR_MINUTES` (25) and
    `OCR_PER_SYNC` (40) filings, at low priority, committing each filing, so deploys (which wait only for lock 777) and
    syncs never wait for OCR, and a restart loses at most the filing being read. Trades it adds get prices, returns,
    stats and flags from it when no sync runs (it takes 777 briefly; a sync or Sync now that finds 777 held with no
    sync running waits for it); otherwise it notes `refresh_due` and does it next run. The outside sites run in
    threads alongside prices and stats (`sync.Outside`, `OUTSIDE_GROUPS`), each with its own connection and limits; the
    three SEC steps share one session in one thread (EDGAR's limit, and calls reads what insiders notes). Lobbying
    waits 0.55 s with `LDA_API_KEY` (120 a minute) instead of 4.5 s. Every sync stores seconds per step in
    `stats.timings`; the You page shows the last sync's time and longest steps, and what the scan reader is doing.

42. **Settings page and Update now** (2026-12-28, branch `claude/settings-page`). The You screen was cluttered, so alert
    rules (two groups: Trades, Timing flags), delivery, Data and updates (Sync now, step times, scan reader, site
    version; owner only) and the account (password, users, sign out) moved to `/settings`, opened from a gear on You.
    You keeps alerts (8, then Show more), paper trading, following and watching. Site version compares the running
    version (`GIT_SHA`, else kv `deploy`) with the newest commit on main from GitHub's public API (one request at most
    every 5 minutes, no key; GitHub unreachable reads as "can't tell", never as up to date). Update now only inserts a
    row in `deploy_requests` (`/api/deploy`, owner only, same-site posts only); `deploy/autodeploy.sh`, now on a
    1-minute timer, picks it up, checks GitHub at once, waits for a running sync unless Update anyway was pressed,
    builds, and writes status and a plain note back (checking, waiting_sync, building, done, up_to_date, failed). The
    page keeps polling through the restart. Without a request the script still looks at GitHub every 20 minutes.

43. **Senate trades file** (2026-12-28, branch `claude/senate-file`). The Senate's site refuses the server, so the owner
    uploads a CSV of Senate PTR rows he collected himself (Settings > Data and updates, owner only). The web checks it
    (`web/lib/v2/senateCsvCore.ts`: rows, readable, reports, new reports, newest filing; up to 3 MB) and stores it in
    `senate_uploads`; after Add these trades, the worker (`floor/senate_file.py`, cron every minute under lock 777,
    waiting for a running sync) files one filing per report (source_id = the report id, as the scraper uses), skips
    reports already on file, matches filers like the scraper, inserts with dedupe (amendments), then refreshes prices,
    returns, stats and flags. Repeats inside one report stay separate trades, as with the HTML parser
    (`senate.normalize_row` is shared). kv `senate_file` records the last load; the Senate view, Settings and the
    status banner say where Senate trades come from. The scraper and its refusal handling are unchanged; nothing is
    fetched from any other repo. A failed import keeps its file and can be tried again.

44. **No more empty results on member pages** (2026-12-28, branch `claude/member-reasons`). Lucy McBath's page showed "0% of 0"
    because all 3,013 trades were disclosed on Dec 22, so nothing had been public for 30 days.
    - `floor/track.py` sorts every stock buy into measured, waiting, too old (before the price history) or without prices, and
      stores the counts, the date of the first result (`next_due`) and of the 10th (`grade_due`) in `member_track_record`.
    - `web/lib/v2/trackCore.ts` turns those into a sentence or a date. Never show a dash or "0% of 0" for a missing result.
      Dates are "from" dates: a result shows after the first sync with a close on or after that day.
    - New table `member_own_record`: the same buys measured from the trade date, with the S&P 500 over the same days ("From the
      day they bought"). It's what the member got, so it must never feed the grade, top traders or the Floor Score.
    - Members list: members with nothing measured yet get their own list with the first date. Under 10 buys shows "4/10".
    - `STATS_VERSION` 8, so the worker fills the new figures once at start.
45. **Outside data that never arrived** (2026-12-28, branch `claude/data-gaps`). Revenue was blank for MSFT, AAPL, JPM and FDX,
    government contracts were empty for everyone, and nothing on the site said why.
    - **Never cast a `kv` value to a date in a query over `kv`.** Postgres may test it on rows with other keys, which hold numbers
      and objects, and the whole step stops. `contracts.py` and `donors.py` now compare the ISO date as text.
    - `financials.py` reads the most-traded companies first, whether never read or due again after a parser fix.
    - `names.py`: "& Company" endings are dropped whole, `SPELLINGS` fixes JPMorgan, and `exact_name` lets lobbying match a common
      word like Apple only to a client with that very name. Contracts, donors and hearings still skip those names, because
      their sources would mix in other companies, so Apple's contracts stay blank.
    - `donors.py` reads a company's gifts right after its PACs. `hearings.py` reads the newest Congress first, counts Senate
      meetings (typed "Meeting") and keeps the list's update time, so unchanged meetings aren't fetched again.
    - `floor/steps.py` stores how each outside step went (kv `steps`), and Settings > Data and updates says which failed or are
      skipped and why (`web/lib/v2/stepsCore.ts`). The raw error text never goes to a page.
    - `floor/redact.py` keeps API keys out of errors, logs and stored sync runs, and cleans the runs already stored. Requests
      must go through `net.PoliteSession`, and error text is wrapped in `redact()` where it's stored.
    - `FIN_PARSER_VERSION` in `web/lib/v2/gapsCore.ts` mirrors `PARSER_VERSION` in `financials.py`; change them together.
    - Layout: cards and notes keep their side margin, long bond names wrap so the amount shows, and the sync line has its own
      space above the page title.
46. **Sign-in page, Copy trade and colours** (2026-12-28, branch `claude/first-impressions`; items 4 to 6 of the experience study).
    - **One name, ChamberAlpha**, wherever a person reads it: `web/lib/site.ts`, and `SITE_NAME` in `worker/floor/alerts.py` for
      emails. Folder, service, database, connector id and CSV file names keep their old names on purpose.
    - The sign-in page (`web/app/login`) has the app's look, says what the site is and shows a made-up, labelled example. It's
      open to anyone, so it must never read the database.
    - A page opened signed out comes back after signing in: `web/middleware.ts` and `lib/api.ts` build `/login?next=…`, and
      `lib/nextPath.ts` accepts only a page on this site (never another site, an API address or `/login`).
    - **Copy trade** (`lib/v2/copyCore.ts`) shows only on stock buys traded in the last 90 days. Today has a Paper trading section.
    - **Red and green mean a price move** (or an error). Republican is magenta (`--rep` in `v2.css`), buy and sell are light and
      grey, chart dots are solid for a buy and a ring for a sale, and late filings are bold.
    - Sales say "Up 11.0% after they sold", measured from the trade date, in plain text (`saleMove` in `lib/v2/tradeCore.ts`).

47. **Search, errors, accessibility and a computer layout** (2026-12-29, branch `claude/project-thread-hdjwxj`; the last four items of the
    experience study, built from their one-line descriptions because the study itself isn't in this repo).
    - **Search** ranks by how well the name matches, then by trades (`web/lib/searchCore.ts`, tested; `web/lib/search.ts` holds the lists in
      memory for a minute). Ford comes before Hartford, and last name Scott before first name Scott. Titles, accents and punctuation don't matter, "google" finds Alphabet,
      and a close spelling is tried, and said, only when nothing matches as typed. Trades, its CSV and the connector use the same matching:
      a search that is a ticker ("F") means that stock. The connector never guesses a member from a misspelling.
    - **When something fails:** `web/lib/errorsCore.ts` has the words, `LoadError` in `components/v2/ui.tsx` shows them with Try again and
      other places to go, and pages load again by themselves when the connection returns. A page's data has 45 seconds to arrive. `app/(v2)/error.tsx`,
      `app/global-error.tsx` and `app/not-found.tsx` cover crashes and wrong addresses. Buttons that fail (`useAction`) say so. Use `useSearch`,
      `useAction` and `LoadError` in new screens; a failed request must never look like an empty list.
    - **Accessibility:** each screen has its own title, a skip link, panels that are real dialogs (`Sheet`), the members who traded listed by name
      under the chamber, a button that stops Today's moving parts, dark text on gold buttons (it was light by accident), visible box edges.
      `htmlLimitedBots` in `next.config.mjs` keeps the title in the page head so `usePageTitle` can set it.
    - **Computers (1024px and up):** tabs down the left, pages in two columns, Trades filters always open. All in the last block of `v2.css`
      (`v-two`, `v-cols`, `v-list--wide`, `v-side`); the order on the page is the same as on a phone.

48. **Alerts no longer wait for contracts, billions, false contract flags** (2026-12-29, branch `claude/project-thread-boqq8i`).
    - **Alerts:** the sync of Dec 28, 7:03 PM took 71 minutes, all of it waiting for USAspending. New-trade alerts (and their email)
      now go out before the sync waits for the outside sites; flag alerts, which need that data, still come after.
    - **Contracts** stop after `CONTRACTS_MINUTES` (10) and the next sync carries on, companies never read first, then the ones read longest ago.
    - **Amounts** of $1B and up read "$14B" or "$6.8B" instead of "$13963M" (`shortMoney` and `short_money`; keep the two in step).
    - **Contract flags** need all four quarters read. Contracts start in Oct 2023, and earlier quarters used to count as $0 ("up from $0").
      The next sync's context flags step removes the wrong ones.

49. **Paper trading tested and improved** (2026-12-29, branch `claude/project-thread-llsfw0`). Tested on a private copy with made-up prices and a
    set clock: before, at and after the open, after the close, a holiday, a weekend and the price source down.
    - **Fixed, orders:** for up to 5 minutes after the open an order could fill at the day before's close (the cached price outlived the change of
      session, `lib/quotes.ts`); prices could be stamped a few minutes in the future; a lost answer now asks again with the same key, so it never
      fills twice and says what filled; Copy trade works for a stock with no stored prices yet; bad ids and empty requests are refused, not a crash.
    - **Fixed, splits and dividends** (`worker/floor/paper.py`): an order counts on the day its *price* is from, so one placed before the open
      on an ex-date gets the split or dividend; a 1-for-3 split no longer loses a share (`ratio` has 18 decimals); a fraction waits for that day's
      price; old shares sold right after a reverse split, before the sync knew of it, are taken back at that day's price.
    - **New:** just after the open, when the full-market feed still ends at yesterday, the owner's orders use live IEX prices; quick sizes (10%, 25%,
      50%, Max or All); Buy more and Sell on each holding (`/s/X?paper=sell&acct=4`); the gain of each sale (`paper_orders.gain`), with totals for shares
      held, sales and dividends; prices refresh every minute. The order sheet no longer prices every holding first (`/api/paper?brief=1`).
    - **Not confirmed live:** a fill during market hours with the real Alpaca feed, and Yahoo's timing for a split on the morning of its ex-date.

## Server status (2026-12-27)

The VPS behind thefloor.rekit.tech was taken down by the owner, so the live site, its database and its nightly backups
are gone unless a copy was kept. A new server starts empty: `worker cron` runs the full backfill from `BACKFILL_FROM`
on first start (about 30 minutes, then OCR of scanned filings over the next syncs). The auto-deploy timer and the shared
edge proxy described below need setting up again on the new host.

## Pending: scanned-filing backlog (running through the regular syncs)

Paused 2026-12-13 16:58 UTC at 121 of 235 filings (6,026 OCR trades, 42% with a ticker). Since change 15 (History) each
6-hourly sync reads up to 40 more, unread filings first, then re-reads the few that hit the old 40-page cap. Nothing to run by hand.

Check progress (needs a session on the server; the Status line in the app also shows the last sync):

```bash
docker compose exec -T db psql -U floor -d floor -Atc "SELECT count(*) FROM filings WHERE status IN ('paper','ocr') AND member_id IS NOT NULL AND ocr_version IS NULL"   # unread left
docker compose exec -T db psql -U floor -d floor -Atc "SELECT count(*) FILTER (WHERE ticker IS NOT NULL), count(*) FROM trades WHERE source='ocr'"   # tickers matched
```

When it's done: report final numbers in History and remove this section.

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
- Commits on `main` go live within 20 minutes via auto-deploy (or run `systemctl start thefloor-autodeploy` on the server).
- The chat can't typecheck or build. If a build fails, the old version keeps running; check `journalctl -u thefloor-autodeploy -n 50`
  in a session on the server, or ask that session to fix and push.
- Server-only jobs still need a Claude Code session on the server: the OCR backlog, `.env` changes, database queries, checking builds.

## Workflow: GitHub and auto-deploy

- Repo: private `Audios420/TheFloor`, branch `main`. This server pushes with its deploy key through the `github-floor` SSH alias.
- Auto-deploy: the systemd timer `thefloor-autodeploy` (installed 2026-12-13) checks GitHub **every 20 minutes** (was hourly until 2026-12-13). When `main` has new commits it
  pulls them and runs `docker compose up -d --build`. Deploy now: `systemctl start thefloor-autodeploy`. Logs: `journalctl -u thefloor-autodeploy -n 50`.
  Each run also copies `deploy/thefloor-autodeploy.timer` into systemd if it changed, so the schedule is edited on GitHub.
- **Commit and push every change made on the server**, including this file. Uncommitted edits to tracked files make auto-deploy skip
  until they're committed or discarded. `.env` isn't tracked, so editing it is fine (then run `docker compose up -d`).
- A change made on the server and deployed by hand still has to be pushed, or GitHub falls behind the live site.

## Known issues

- Signed-in sessions made before change 28 stay valid until that user's first password change after it (they carry no generation, read as 0).

- OCR misses some rows on faint Senate scans (e.g. one of the Blumenthal pages has very light grey rules) and on handwriting. Rows it
  can't read confidently are dropped, never guessed.
- `web/next-env.d.ts` is tracked but the `.gitignore` from GitHub ignores it; harmless.

## Possible next steps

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
