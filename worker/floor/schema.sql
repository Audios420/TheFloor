-- Floor Report schema. Idempotent: the worker applies it on every start.

CREATE TABLE IF NOT EXISTS members (
  id          SERIAL PRIMARY KEY,
  bioguide    TEXT UNIQUE,                 -- null when a filer couldn't be matched to congress-legislators
  slug        TEXT UNIQUE NOT NULL,
  first_name  TEXT,
  last_name   TEXT,
  full_name   TEXT NOT NULL,
  chamber     TEXT NOT NULL CHECK (chamber IN ('House', 'Senate')),
  party       CHAR(1),                     -- D / R / I, null if unknown
  state       CHAR(2),
  district    INT,
  in_office   BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS members_name_idx ON members (lower(full_name));

CREATE TABLE IF NOT EXISTS committees (
  id        TEXT PRIMARY KEY,              -- thomas_id, e.g. SSAS
  name      TEXT NOT NULL,
  chamber   TEXT NOT NULL,                 -- house / senate / joint
  sectors   TEXT[] NOT NULL DEFAULT '{}'   -- sectors this committee oversees (our mapping)
);

CREATE TABLE IF NOT EXISTS member_committees (
  member_id    INT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  committee_id TEXT NOT NULL REFERENCES committees(id) ON DELETE CASCADE,
  role         TEXT,
  PRIMARY KEY (member_id, committee_id)
);

CREATE TABLE IF NOT EXISTS filings (
  id           SERIAL PRIMARY KEY,
  chamber      TEXT NOT NULL CHECK (chamber IN ('House', 'Senate')),
  source_id    TEXT NOT NULL,               -- House DocID or Senate report UUID
  member_id    INT REFERENCES members(id) ON DELETE SET NULL,
  filer_name   TEXT NOT NULL,
  filing_date  DATE,
  url          TEXT NOT NULL,
  status       TEXT NOT NULL,               -- parsed / paper / empty / error
  error        TEXT,
  trade_count  INT NOT NULL DEFAULT 0,
  parsed_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (chamber, source_id)
);
CREATE INDEX IF NOT EXISTS filings_status_idx ON filings (status);

CREATE TABLE IF NOT EXISTS trades (
  id               BIGSERIAL PRIMARY KEY,
  filing_id        INT NOT NULL REFERENCES filings(id) ON DELETE CASCADE,
  row_no           INT NOT NULL,
  member_id        INT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  owner            TEXT NOT NULL,           -- Self / Spouse / Joint / Dependent
  ticker           TEXT,                    -- normalized; null when the asset has no market ticker
  asset            TEXT NOT NULL,
  asset_type       TEXT,
  type             TEXT NOT NULL CHECK (type IN ('buy', 'sell', 'exchange')),
  amount_low       BIGINT,
  amount_high      BIGINT,
  trade_date       DATE,
  disclosure_date  DATE,
  filing_lag_days  INT,
  description      TEXT,
  source_url       TEXT NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (filing_id, row_no)
);
CREATE INDEX IF NOT EXISTS trades_disclosure_idx ON trades (disclosure_date DESC, id DESC);
CREATE INDEX IF NOT EXISTS trades_member_idx ON trades (member_id, trade_date DESC);
CREATE INDEX IF NOT EXISTS trades_ticker_idx ON trades (ticker, trade_date DESC);

CREATE TABLE IF NOT EXISTS securities (
  ticker      TEXT PRIMARY KEY,
  name        TEXT,
  sector      TEXT,                        -- our buckets: Technology, Defense, Energy, ...
  industry    TEXT,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS prices (
  ticker  TEXT NOT NULL,
  d       DATE NOT NULL,
  close   DOUBLE PRECISION NOT NULL,       -- split- and dividend-adjusted close
  PRIMARY KEY (ticker, d)
);

CREATE TABLE IF NOT EXISTS price_meta (
  ticker        TEXT PRIMARY KEY,
  last_fetched  TIMESTAMPTZ,
  status        TEXT,                      -- ok / missing / error
  error         TEXT
);

CREATE TABLE IF NOT EXISTS users (
  id        SERIAL PRIMARY KEY,
  username  TEXT UNIQUE NOT NULL
);

CREATE TABLE IF NOT EXISTS follows (
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  member_id  INT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  bell       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, member_id)
);

CREATE TABLE IF NOT EXISTS ticker_watches (
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ticker     TEXT NOT NULL,
  enabled    BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, ticker)
);

CREATE TABLE IF NOT EXISTS alert_rules (
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rule       TEXT NOT NULL CHECK (rule IN ('big_trade', 'committee_sector', 'late_filing')),
  enabled    BOOLEAN NOT NULL DEFAULT FALSE,
  threshold  BIGINT,
  PRIMARY KEY (user_id, rule)
);

CREATE TABLE IF NOT EXISTS alert_settings (
  user_id  INT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  in_app   BOOLEAN NOT NULL DEFAULT TRUE,
  email    BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS notifications (
  id          BIGSERIAL PRIMARY KEY,
  user_id     INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trade_id    BIGINT REFERENCES trades(id) ON DELETE SET NULL,
  kind        TEXT NOT NULL,               -- follow / ticker / big_trade / committee_sector / late_filing / test
  title       TEXT NOT NULL,
  body        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at     TIMESTAMPTZ,
  emailed_at  TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS notifications_once ON notifications (user_id, trade_id, kind) WHERE trade_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS paper_portfolios (
  id          SERIAL PRIMARY KEY,
  user_id     INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  member_id   INT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  amount      NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  start_date  DATE NOT NULL,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  paused_at   DATE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Precomputed after each sync for the leaderboard (estimates from disclosed ranges).
CREATE TABLE IF NOT EXISTS member_stats (
  member_id     INT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  period        TEXT NOT NULL CHECK (period IN ('3M', '1Y')),
  est_return    DOUBLE PRECISION,          -- simulated portfolio return over the period, %
  spy_return    DOUBLE PRECISION,          -- SPY over the same period, %
  trades        INT NOT NULL,
  last_filed    DATE,
  biggest_low   BIGINT,
  biggest_high  BIGINT,
  avg_lag       DOUBLE PRECISION,
  computed_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, period)
);

CREATE TABLE IF NOT EXISTS sync_runs (
  id           SERIAL PRIMARY KEY,
  kind         TEXT NOT NULL,
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at  TIMESTAMPTZ,
  status       TEXT NOT NULL DEFAULT 'running',
  stats        JSONB NOT NULL DEFAULT '{}'::jsonb,
  error        TEXT
);

CREATE TABLE IF NOT EXISTS kv (
  key    TEXT PRIMARY KEY,
  value  JSONB NOT NULL
);

-- OAuth 2.1 for the MCP server (/api/mcp), so claude.ai can add it as a custom connector.
-- Tokens and codes are stored only as SHA-256 hashes.
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id      TEXT PRIMARY KEY,
  client_name    TEXT,
  redirect_uris  TEXT[] NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash       TEXT PRIMARY KEY,
  client_id       TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  redirect_uri    TEXT NOT NULL,
  code_challenge  TEXT NOT NULL,
  resource        TEXT,
  expires_at      TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_tokens (
  token_hash  TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  client_id   TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  resource    TEXT,
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS oauth_tokens_expiry ON oauth_tokens (expires_at);

-- Trades read from scanned paper filings by OCR (floor/ocr.py) are marked so the app can say so.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'efile';
ALTER TABLE filings ADD COLUMN IF NOT EXISTS ocr_version INT;   -- reader version that last processed a paper filing
ALTER TABLE filings ADD COLUMN IF NOT EXISTS ocr_note TEXT;     -- what OCR found, e.g. "OCR: 10 trades from 2/2 pages"
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;  -- set from the app's Change password form; overrides APP_PASSWORD
ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();  -- users added by the owner (Alerts → Users)

-- Stored price moves per trade (floor/returns.py), refreshed after each price update.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS chg_trade NUMERIC(12,2);  -- % since the trade date
ALTER TABLE trades ADD COLUMN IF NOT EXISTS chg_disc  NUMERIC(12,2);  -- % since the disclosure date (what a follower could get)
ALTER TABLE trades ADD COLUMN IF NOT EXISTS spy_disc  NUMERIC(12,2);  -- SPY % over the same span as chg_disc
-- Leaderboard, entering on disclosure dates instead of trade dates.
ALTER TABLE member_stats ADD COLUMN IF NOT EXISTS est_return_disc DOUBLE PRECISION;
ALTER TABLE member_stats ADD COLUMN IF NOT EXISTS spy_return_disc DOUBLE PRECISION;

-- Options: 'call', 'put' or 'option' (kind unreadable); NULL for everything else. Kept out of stock simulations and
-- stored returns, and a bought put never counts as a bullish buy (clusters, signals). Generated, so it's always current.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS option_kind TEXT GENERATED ALWAYS AS (
  CASE WHEN asset_type = 'Option' OR coalesce(description, '') ~* '\m(call|put)s?\s+options?\M' OR asset ~* '\m(call|put)s?\s+options?\M'
       THEN CASE WHEN (coalesce(description, '') || ' ' || asset) ~* '\mputs?\M' THEN 'put'
                 WHEN (coalesce(description, '') || ' ' || asset) ~* '\mcalls?\M' THEN 'call'
                 ELSE 'option' END
  END) STORED;

-- Member track records (floor/track.py): every stock buy measured from its DISCLOSURE date (when a follower could act)
-- against SPY over the same days, at 30/90/180 calendar days. Refreshed by the worker after each sync.
CREATE TABLE IF NOT EXISTS member_track_record (
  member_id    INT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  horizon      INT NOT NULL CHECK (horizon IN (30, 90, 180)),
  n            INT NOT NULL,                -- buys whose horizon has elapsed and have prices
  hits         INT NOT NULL,                -- of those, how many beat SPY
  mean_excess  DOUBLE PRECISION,            -- mean (stock % - SPY %), in percentage points
  shrunk       DOUBLE PRECISION,            -- mean_excess * n / (n + 10): small samples pulled toward 0
  latest_buy   DATE,                        -- latest disclosed stock buy (any horizon)
  computed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, horizon)
);

-- Why a record is short or empty, and when it fills: buys whose horizon hasn't elapsed, the date the first of them is due
-- and the date the member reaches the 10 measured buys a grade needs, buys without a usable price, and buys from before
-- the stored price history.
ALTER TABLE member_track_record ADD COLUMN IF NOT EXISTS waiting   INT NOT NULL DEFAULT 0;
ALTER TABLE member_track_record ADD COLUMN IF NOT EXISTS next_due  DATE;   -- NULL when nothing is waiting
ALTER TABLE member_track_record ADD COLUMN IF NOT EXISTS grade_due DATE;   -- NULL when already reached, or too few waiting
ALTER TABLE member_track_record ADD COLUMN IF NOT EXISTS unpriced  INT NOT NULL DEFAULT 0;
ALTER TABLE member_track_record ADD COLUMN IF NOT EXISTS too_old   INT NOT NULL DEFAULT 0;

-- The member's OWN result (floor/track.py): the same buys measured from the TRADE date. This is what the member got, not
-- what a follower could get, since nobody knew of the trade yet. It must never feed the grade, the top_trader signal or
-- the Floor Score; it is a separate table, with no shrunk score, so that it can't by accident.
CREATE TABLE IF NOT EXISTS member_own_record (
  member_id    INT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  horizon      INT NOT NULL CHECK (horizon IN (30, 90, 180)),
  n            INT NOT NULL,                -- buys whose horizon has elapsed and have prices
  hits         INT NOT NULL,                -- of those, how many beat SPY
  mean_excess  DOUBLE PRECISION,            -- mean_stock - mean_spy, in percentage points
  mean_stock   DOUBLE PRECISION,            -- mean stock % move over the horizon
  mean_spy     DOUBLE PRECISION,            -- mean SPY % move over the same spans
  waiting      INT NOT NULL DEFAULT 0,      -- the next four as in member_track_record
  next_due     DATE,
  unpriced     INT NOT NULL DEFAULT 0,
  too_old      INT NOT NULL DEFAULT 0,
  computed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, horizon)
);

-- Unusual-trade reasons for recent buys (floor/signals.py): size, first_position, direct, fast_filer, top_trader.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS unusual TEXT[];
-- Alert rules for signals (in-app): a new cluster buy, a buy by a top trader, a high Floor Score, 2+ members selling a
-- watched stock (watch_exit), and new context flags (flag_election, flag_hearing, flag_insider).
ALTER TABLE alert_rules DROP CONSTRAINT IF EXISTS alert_rules_rule_check;
ALTER TABLE alert_rules ADD CONSTRAINT alert_rules_rule_check
  CHECK (rule IN ('big_trade', 'committee_sector', 'late_filing', 'cluster', 'top_trader',
                  'high_score', 'watch_exit', 'flag_election', 'flag_hearing', 'flag_insider'));
-- Session generation per user: session cookies carry it; a password change or reset bumps it, signing out older cookies.
ALTER TABLE users ADD COLUMN IF NOT EXISTS session_gen INT NOT NULL DEFAULT 0;

-- Context flags (floor/context.py): coincidences worth a look on a trade, such as a disclosure held until after the
-- member's own election. Kept apart from trades.unusual so they never feed the Floor Score until they are backtested.
CREATE TABLE IF NOT EXISTS trade_flags (
  trade_id     BIGINT NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL,              -- held_past_election / before_hearing / insider_buy / donor /
                                           -- before_earnings / lobby_rise / contract_rise
  detail       JSONB NOT NULL DEFAULT '{}'::jsonb,
  computed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (trade_id, kind)
);
CREATE INDEX IF NOT EXISTS trade_flags_kind_idx ON trade_flags (kind);
-- Senate class (1, 2 or 3) from congress-legislators, to know which November a senator is on the ballot.
ALTER TABLE members ADD COLUMN IF NOT EXISTS senate_class INT;

-- Outside data for more context flags. Each source needs a free key or contact (see .env.example) and is skipped
-- without one. Like held_past_election, these flags never feed the Floor Score.

-- Congress.gov committee meetings (floor/hearings.py): flag before_hearing.
CREATE TABLE IF NOT EXISTS hearings (
  event_id       TEXT PRIMARY KEY,
  congress       INT NOT NULL,
  chamber        TEXT NOT NULL,
  committee_ids  TEXT[] NOT NULL DEFAULT '{}',   -- parent committees (thomas ids, e.g. HSAS), subcommittees rolled up
  committees     TEXT[] NOT NULL DEFAULT '{}',   -- names as Congress.gov gives them
  title          TEXT,
  meeting_type   TEXT,                           -- Hearing / Markup / Meeting
  status         TEXT,                           -- Scheduled / Canceled / Postponed / Rescheduled
  starts_at      TIMESTAMPTZ,
  witness_orgs   TEXT[] NOT NULL DEFAULT '{}',
  api_updated    TEXT,                           -- Congress.gov updateDate, to refetch only what changed
  fetched_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hearings_start_idx ON hearings (starts_at);

-- SEC EDGAR Form 4 (floor/insiders.py): flag insider_buy.
CREATE TABLE IF NOT EXISTS sec_ciks (
  ticker      TEXT PRIMARY KEY,
  cik         INT NOT NULL,
  title       TEXT,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS insider_filings (    -- every Form 4 read, so none is fetched twice
  accession   TEXT PRIMARY KEY,
  ticker      TEXT NOT NULL,
  filed       DATE,
  status      TEXT NOT NULL,                    -- ok / error
  fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS insider_buys (       -- open-market purchases only (transaction code P)
  accession   TEXT NOT NULL REFERENCES insider_filings(accession) ON DELETE CASCADE,
  row_no      INT NOT NULL,
  ticker      TEXT NOT NULL,
  insider     TEXT NOT NULL,
  role        TEXT,                             -- Director / CEO / 10% owner ...
  trade_date  DATE NOT NULL,
  shares      DOUBLE PRECISION,
  price       DOUBLE PRECISION,
  PRIMARY KEY (accession, row_no)
);
CREATE INDEX IF NOT EXISTS insider_buys_ticker_idx ON insider_buys (ticker, trade_date);

-- FEC (floor/donors.py): flag donor.
ALTER TABLE members ADD COLUMN IF NOT EXISTS fec_ids TEXT[];   -- FEC candidate ids from congress-legislators
CREATE TABLE IF NOT EXISTS fec_member_committees (             -- each member's principal campaign committee
  committee_id  TEXT PRIMARY KEY,
  member_id     INT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  candidate_id  TEXT,
  name          TEXT
);
CREATE TABLE IF NOT EXISTS company_pacs (                       -- a company's corporate PAC, matched by name
  ticker        TEXT NOT NULL,
  committee_id  TEXT NOT NULL,
  pac_name      TEXT NOT NULL,
  method        TEXT NOT NULL DEFAULT 'auto',                   -- auto (name match) / manual
  checked_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ticker, committee_id)
);
CREATE TABLE IF NOT EXISTS pac_gifts (                          -- PAC money to a campaign committee, per two-year cycle
  committee_id  TEXT NOT NULL,
  recipient_id  TEXT NOT NULL,
  cycle         INT NOT NULL,
  total         DOUBLE PRECISION NOT NULL,
  n             INT,
  PRIMARY KEY (committee_id, recipient_id, cycle)
);
CREATE INDEX IF NOT EXISTS pac_gifts_recipient_idx ON pac_gifts (recipient_id);

-- Option details from filing text (floor/options.py), where the filer wrote them.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS option_strike NUMERIC(12,2);
ALTER TABLE trades ADD COLUMN IF NOT EXISTS option_expiry DATE;
-- More alert rules (high_score, watch_exit, flag_*) are in alert_rules_rule_check above.

-- LDA.gov lobbying reports (floor/lobbying.py): spend per company per quarter, flag lobby_rise.
CREATE TABLE IF NOT EXISTS lobbying (
  ticker    TEXT NOT NULL,
  year      INT NOT NULL,
  quarter   INT NOT NULL CHECK (quarter BETWEEN 1 AND 4),
  amount    DOUBLE PRECISION NOT NULL,      -- income (outside firms) plus expenses (in-house), as reported
  filings   INT NOT NULL,
  issues    TEXT[] NOT NULL DEFAULT '{}',   -- general issue areas named in the reports
  PRIMARY KEY (ticker, year, quarter)
);
-- USAspending contract awards (floor/contracts.py): obligations per company per fiscal quarter, flag contract_rise.
CREATE TABLE IF NOT EXISTS contract_awards (
  ticker       TEXT NOT NULL,
  q_start      DATE NOT NULL,                -- first day of the quarter (calendar date)
  fiscal_year  INT NOT NULL,
  fiscal_q     INT NOT NULL,
  amount       DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (ticker, q_start)
);
-- SEC 8-K item 2.02 (results of operations) dates (floor/earnings.py, read with the Form 4 step): flag before_earnings.
-- When each company's SEC filing list was last read (floor/insiders.py), so a sync carries on where the last one
-- stopped instead of reading the same companies again.
CREATE TABLE IF NOT EXISTS sec_reads (
  ticker   TEXT PRIMARY KEY,
  read_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS earnings_dates (
  ticker     TEXT NOT NULL,
  d          DATE NOT NULL,
  accession  TEXT,
  PRIMARY KEY (ticker, d)
);

-- Daily candles (floor/prices.py): open, high and low are adjusted with the same factor as the close (adjclose / close),
-- so a split or dividend doesn't show up as a gap. Volume is as traded. Older rows stay NULL until the next refetch.
ALTER TABLE prices ADD COLUMN IF NOT EXISTS open   DOUBLE PRECISION;
ALTER TABLE prices ADD COLUMN IF NOT EXISTS high   DOUBLE PRECISION;
ALTER TABLE prices ADD COLUMN IF NOT EXISTS low    DOUBLE PRECISION;
ALTER TABLE prices ADD COLUMN IF NOT EXISTS volume BIGINT;

-- Quarterly figures from the SEC's XBRL companyfacts API (floor/financials.py). A figure the company doesn't tag in a
-- way we recognise stays NULL; nothing is estimated. A fiscal fourth quarter's flows are the fiscal year's total minus
-- the three quarters inside it.
CREATE TABLE IF NOT EXISTS financials (
  ticker      TEXT NOT NULL,
  period      TEXT NOT NULL,                -- the calendar quarter the company's quarter mostly falls in, e.g. CY2025Q3
  period_end  DATE NOT NULL,                -- the company's own quarter end (FedEx's was 2025-08-31 for CY2025Q3)
  cash        DOUBLE PRECISION,             -- cash and cash equivalents at the quarter's end
  debt        DOUBLE PRECISION,             -- long-term debt (current and non-current) at the quarter's end
  revenue     DOUBLE PRECISION,             -- for the quarter
  net_income  DOUBLE PRECISION,             -- for the quarter
  PRIMARY KEY (ticker, period)
);
CREATE TABLE IF NOT EXISTS financials_meta (
  ticker      TEXT PRIMARY KEY,
  fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  status      TEXT NOT NULL                 -- ok / none (no XBRL facts, e.g. an ETF) / error
);
-- bank: the company reports a bank's balance-sheet lines, so a missing cash or debt figure is explained as such.
-- parser_version: financials.PARSER_VERSION when the company was read; older rows are read again on the next syncs.
ALTER TABLE financials_meta ADD COLUMN IF NOT EXISTS bank BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE financials_meta ADD COLUMN IF NOT EXISTS parser_version INT NOT NULL DEFAULT 1;

-- Sync now (Settings > Data): the web app adds a request, the worker picks it up within a minute (cli requests).
CREATE TABLE IF NOT EXISTS sync_requests (
  id            SERIAL PRIMARY KEY,
  requested_by  TEXT NOT NULL,
  requested_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  status        TEXT NOT NULL DEFAULT 'pending',   -- pending / running / done / already_running / interrupted / error
  run_id        INT,
  picked_at     TIMESTAMPTZ,
  finished_at   TIMESTAMPTZ
);
-- Senate trades file (Settings > Data and updates, owner only). The Senate's site refuses the server, so the owner can
-- upload a CSV of Senate PTR rows (filer_name, filing_date, transaction_date, ticker, asset_name, asset_type,
-- transaction_type, amount_range, owner, source_url, source). The web app stores it and a quick check (preview); after
-- the owner confirms, the worker (cli senate-file, every minute) imports it through the same matching, dedupe, returns
-- and scores as other filings, one filing per report (source_id = the report id in source_url), skipping reports
-- already on file. content is cleared once imported or dropped. kv 'senate_file' records the last load.
CREATE TABLE IF NOT EXISTS senate_uploads (
  id            SERIAL PRIMARY KEY,
  uploaded_by   TEXT NOT NULL,
  uploaded_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  filename      TEXT,
  content       TEXT NOT NULL DEFAULT '',
  preview       JSONB,                                -- web's check: rows, readable, unreadable, reports, new_reports, new_trades, newest_filing, filers
  status        TEXT NOT NULL DEFAULT 'preview',      -- preview / confirmed / importing / done / failed / dropped
  note          TEXT,                                 -- plain words for Settings, written by the worker
  result        JSONB,                                -- worker's: reports_added, trades_added, reports_skipped, unreadable, unmatched_filers
  confirmed_at  TIMESTAMPTZ,
  started_at    TIMESTAMPTZ,
  finished_at   TIMESTAMPTZ
);

-- Update now (Settings > Site version, owner only): the web app adds a request, and the server's own update script
-- (deploy/autodeploy.sh, every minute) picks it up. The script deploys only the main branch from GitHub and reads
-- nothing from the request but its id and whether to go ahead during a sync. It writes status and note as it goes.
CREATE TABLE IF NOT EXISTS deploy_requests (
  id            SERIAL PRIMARY KEY,
  requested_by  TEXT NOT NULL,
  requested_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  force         BOOLEAN NOT NULL DEFAULT false,        -- go ahead even if a sync is running (it starts again afterward)
  status        TEXT NOT NULL DEFAULT 'pending',       -- pending / checking / waiting_sync / building / done / up_to_date / failed
  note          TEXT,
  sha           TEXT,
  picked_at     TIMESTAMPTZ,
  finished_at   TIMESTAMPTZ
);
-- Live progress of the running sync, written from a separate connection so it shows before the sync commits.
ALTER TABLE sync_runs ADD COLUMN IF NOT EXISTS stage TEXT;
ALTER TABLE sync_runs ADD COLUMN IF NOT EXISTS progress JSONB;

-- Earnings calls and annual shareholder meetings from SEC filings (floor/calls.py). event_filings lists candidate 8-Ks
-- and proxy statements noted by the Form 4 step; company_events holds what was found in them. Only dates, times and the
-- address of the company's or webcast host's own page are kept, never audio or transcripts.
CREATE TABLE IF NOT EXISTS event_filings (
  accession    TEXT PRIMARY KEY,
  ticker       TEXT NOT NULL,
  cik          BIGINT NOT NULL,
  form         TEXT NOT NULL,
  filed        DATE NOT NULL,
  primary_doc  TEXT NOT NULL,
  items        TEXT,
  parsed_at    TIMESTAMPTZ,
  found        INTEGER,
  tries        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS event_filings_todo ON event_filings (filed DESC) WHERE parsed_at IS NULL;
CREATE TABLE IF NOT EXISTS company_events (
  ticker      TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('earnings_call', 'annual_meeting')),
  event_date  DATE NOT NULL,
  time_text   TEXT,
  starts_at   TIMESTAMPTZ,
  url         TEXT,
  accession   TEXT,
  source_url  TEXT,
  filed       DATE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ticker, kind, event_date)
);

-- Paper trading built into the site (web/lib/paper.ts): pretend money only, never sent to any brokerage. Each user has
-- their own accounts. Money is NUMERIC and all arithmetic on it happens in SQL, so cents never drift.
CREATE TABLE IF NOT EXISTS paper_accounts (
  id             SERIAL PRIMARY KEY,
  user_id        INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  starting_cash  NUMERIC(16, 2) NOT NULL CHECK (starting_cash > 0),
  cash           NUMERIC(16, 2) NOT NULL CHECK (cash >= 0),
  started_at     TIMESTAMPTZ NOT NULL DEFAULT now(),   -- set again by a reset
  start_spy      NUMERIC(14, 4),                       -- S&P 500 (SPY) price when the account started, for comparison
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS paper_accounts_user ON paper_accounts (user_id);
CREATE TABLE IF NOT EXISTS paper_positions (
  account_id  INT NOT NULL REFERENCES paper_accounts(id) ON DELETE CASCADE,
  ticker      TEXT NOT NULL,
  shares      NUMERIC(20, 6) NOT NULL CHECK (shares > 0),
  cost        NUMERIC(16, 2) NOT NULL,                 -- total paid for the shares held (average cost basis)
  PRIMARY KEY (account_id, ticker)
);
CREATE TABLE IF NOT EXISTS paper_orders (
  id            BIGSERIAL PRIMARY KEY,
  account_id    INT NOT NULL REFERENCES paper_accounts(id) ON DELETE CASCADE,
  ticker        TEXT NOT NULL,
  side          TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  shares        NUMERIC(20, 6) NOT NULL CHECK (shares > 0),
  price         NUMERIC(14, 4) NOT NULL CHECK (price > 0),
  amount        NUMERIC(16, 2) NOT NULL,               -- shares x price, rounded to the cent
  price_at      TIMESTAMPTZ,                            -- when that price was traded
  price_source  TEXT NOT NULL,
  session       TEXT,                                   -- market session at the fill: regular, pre, after or closed
  source_trade_id BIGINT,                               -- the member's trade it copied, if any
  client_key    TEXT,                                   -- one per confirm, so a double tap fills once
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, client_key)
);
CREATE INDEX IF NOT EXISTS paper_orders_account ON paper_orders (account_id, created_at DESC);
-- Splits and dividends applied to holdings (worker/floor/paper.py), once each.
CREATE TABLE IF NOT EXISTS paper_events (
  account_id  INT NOT NULL REFERENCES paper_accounts(id) ON DELETE CASCADE,
  ticker      TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('split', 'dividend')),
  d           DATE NOT NULL,                            -- ex-date
  ratio       NUMERIC(30, 18),                          -- split: new shares per old share
  per_share   NUMERIC(14, 6),                           -- dividend: cash per share
  shares      NUMERIC(20, 6) NOT NULL,                  -- shares it applied to
  cash        NUMERIC(16, 2),                           -- dividend paid, or a split's cash for a fraction (below 0: taken back)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, ticker, kind, d)
);
-- Six decimals turned a 1-for-3 reverse split into slightly less than a third, which lost a share.
ALTER TABLE paper_events ALTER COLUMN ratio TYPE NUMERIC(30, 18);
ALTER TABLE paper_orders ADD COLUMN IF NOT EXISTS gain NUMERIC(16, 2);  -- a sale's money less what those shares cost
-- Amended reports (floor/amendments.py): a row an amended report corrected replaces the original's row, keeps the
-- original's disclosure date, and records here the date the amendment was filed.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS amended_on DATE;
