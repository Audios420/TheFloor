# Floor Report (TheFloor)

Private tracker for U.S. Congress members' stock trades (STOCK Act), live at https://thefloor.rekit.tech.

**Read `thefloorprogress.md` first.** It has status, history, what's paused, known issues and next steps. `PROMPT.md` is the original spec
and `design/index.html` the approved mockup. Keep `thefloorprogress.md` updated in the same commit as your change.

## Shipping

- Commits on `main` deploy automatically: the server checks GitHub every 20 minutes, pulls, and runs `docker compose up -d --build`.
  It waits while a data sync is running (up to 3 hours), and the worker restarts a sync that a restart cut off (`kind = 'resume'`).
  Push finished, checked work only. Branches and pull requests deploy once merged into `main`.
- Never commit secrets. They live only in `.env` on the server; `.env.example` lists the names.

## Checks before pushing

CI (`.github/workflows/ci.yml`) runs these on every pull request; merge only when it is green.

```bash
cd web && npm ci && npx tsc --noEmit && npm run build          # web app (Next.js 15, React 19)
cd worker && pip install -r requirements.txt && pytest -q -m "not slow"   # parsers; OCR tests (-m slow) need tesseract-ocr + poppler-utils
```

## Layout

- `web/` Next.js App Router: UI in `components/`, API routes in `app/api/`, MCP server `app/api/mcp` + OAuth in `app/oauth`, `app/.well-known`.
- `worker/floor/` Python: House/Senate scrapers, prices, sync, OCR of scanned filings (`ocr.py`), analytics service, schema (`schema.sql`).
- `deploy/` auto-deploy every 20 minutes (systemd timer). `caddy/` standalone proxy (not used on the server; the shared edge proxy is in /root/edge).

## Conventions

- Every return or portfolio figure is labeled "estimates from disclosed ranges". Footer on every page:
  "Data from public STOCK Act disclosures. Not investment advice."
- Trades read by OCR have `source = 'ocr'` and show a "Scanned" tag; keep that visible wherever trades are listed.
- Design (v2, `app/(v2)`): "The Chamber after dark": navy #070A12, marble text #EDEAE2, gold #D4A64A for the Floor Score and signals,
  Instrument Serif for titles and figures, Inter for text, JetBrains Mono for tickers. CSS motion only, respect prefers-reduced-motion, 44px tap targets.
  The classic screens were removed (Dec 2026); `/classic` redirects to Today. Settings live on the You screen.
- Say when data is missing, and why (`web/lib/v2/gapsCore.ts`): "not loaded yet" versus "this company has none". Don't
  hide an empty panel. Source failures go in kv `sources` (`worker/floor/sources.py`). Never work around a site that
  refuses the server (no proxies, other user agents or scraped copies).
- Scanned filings (OCR) run in `floor/scans.py` and outside sites (hearings, FEC, lobbying, contracts, SEC) in `floor/outside.py`, both from cron, never inside a sync.
  Outside sites run in threads (`sync.Outside`), one site per thread, each within its limits.
- Top-score lists rank every buy in the window and fold big filings (`web/lib/v2/topScores.ts`); don't put a row limit back.
- Paper trading (`/paper`, `web/lib/paper*.ts`, `worker/floor/paper.py`) is pretend money only: never add a call to a brokerage or an
  order through MCP. The server fetches every fill price; never accept one from the page. Keep money in NUMERIC and do the arithmetic in SQL.
