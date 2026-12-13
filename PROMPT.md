Build me a private, self-hosted web app called "Floor Report" on this VPS. It tracks stock trades disclosed by U.S. Senators and House Representatives. It is for my personal use only, and it must cost $0: no paid APIs.

STACK
• Docker Compose with: Next.js (App Router, TypeScript, Tailwind) frontend + API routes, PostgreSQL, and a Python sync worker
• GSAP 3 + ScrollTrigger for all animation
• Caddy as reverse proxy with automatic HTTPS (ask me for my domain; if I have none, serve on the server IP port 80)
• Protect the whole app with a single login (username/password I set in .env), since it's private

FREE DATA SOURCES
• House: Clerk's financial disclosure site. Download the yearly index zip (https://disclosures-clerk.house.gov/public_disc/financial-pdfs/<YEAR>FD.zip), filter Periodic Transaction Reports (FilingType P), then fetch each PTR PDF (https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/<YEAR>/<DocID>.pdf) and parse the transaction table with pdfplumber. Skip scanned paper filings for now but log them.
• Senate: efdsearch.senate.gov. Accept the terms programmatically (CSRF + session), query Periodic Transaction Reports via the report data endpoint, and parse electronic PTR HTML tables. Skip paper/scanned ones but log them. Be polite: rate limit and back off.
• Stock prices: free daily prices from Stooq CSV or yfinance, cached in Postgres.
• Member info (party, state, chamber, committees): the free unitedstates/congress-legislators YAML/JSON on GitHub.
• Backfill from 2024 to today, then run the sync every 6 hours via cron in the worker container.

DATA MODEL
• members, committees, trades (member, owner, ticker, asset, type buy/sell/exchange, amount range low/high, trade date, disclosure date, filing lag days, source URL), prices, users' follows and alert rules, paper portfolios
• Normalize tickers; keep unmatched assets with ticker null

ESTIMATES
• Estimated return per trade = price change from trade date to today, weighted by amount range midpoint
• Member est. 1-yr return vs S&P 500 (SPY)
• Paper mirror: simulate copying a member from the DISCLOSURE date (not trade date) with a virtual amount I choose
• Label all of these "estimates from disclosed ranges"

SCREENS (one full-screen app, NOT shown inside fake phone frames)
• Mobile: frosted-glass bottom tab bar: Feed, Leaderboard, Stocks, Alerts, Portfolio. Desktop (900px+): centered layout up to 1100px with a left sidebar.
• Short "Floor Report." intro animation on first load (~1.5s), then the Feed.
• Feed: latest disclosures, search (member or ticker), filter chips (All, Buys, Sells, Senate, House, Over $50K), cards showing member, party-state, buy/sell, ticker, amount range, traded and disclosed dates, filing lag (red "late" only past 45 days), and % since trade.
• Member profile (pushed view with back button): committees, follow + bell, stat tiles (est. portfolio, trades 12 mo, avg filing lag, est. 1-yr return vs S&P), line chart vs S&P with 1M/3M/1Y/All, top holdings, animated sector donut, committee-overlap flag, trade history, "Mirror this portfolio (paper trading)" button.
• Stock page: price + sparkline, Congress buys vs sells last 90 days, members buying, monthly bar chart, Senate/House toggle.
• Leaderboard: sticky column headers; tabs Best returns, Most active, Latest filers, Biggest trades; 3M/1Y; every row taps through to that member's profile.
• Alerts: follow members and tickers; rules (trade over $100K, trades in sectors their committee oversees, late filings); in-app notifications, plus optional email via SMTP from .env.
• Portfolio: my simulated mirrored portfolios with returns from disclosure date.

DESIGN
• Apple flagship dark app: true black #000, surfaces #1C1C1E and #2C2C2E, SF system font stack, large bold titles, frosted glass bars, grouped rounded lists, iOS toggles and segmented controls with a sliding pill.
• Colors: buys/gains #30D158, sells/losses #FF453A, Democrats #0A84FF, Republicans #FF453A, Independents #8E8E93. Sector palette: Technology electric blue #0A84FF to #64D2FF, Defense #BF5AF2, Energy #FF9F0A, Healthcare #30D158 to #66E8A0, Financials #FF375F, Industrials #5E5CE6, Consumer #FFD60A, Other #8E8E93, with subtle glow.
• GSAP: iOS push/pop slides between views, tab crossfades, staggered list rows, number count-ups, chart lines drawing in, sector donut drawing in clockwise with tap-to-pop slices. Respect prefers-reduced-motion.
• Text contrast AA, tap targets 44px.

DELIVERY
• Work step by step: scaffold, database, House scraper, Senate scraper, prices, API, UI, deploy. Show me progress after each step.
• Write tests for the parsers using a few real filings.
• Put secrets in .env, add a README with how to start, stop, update, and re-run the backfill.
• Ask me before opening any firewall ports or changing system settings.
• Footer on every page: "Data from public STOCK Act disclosures. Not investment advice."

DESIGN REFERENCE
• design/index.html is the approved clickable mockup (open it in a browser). Match its look, layout, screens, and GSAP motion. Its data is fictional; replace with real data.
