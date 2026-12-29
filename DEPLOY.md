# Deploy TheFloor on a fresh VPS

## Summary for people

TheFloor runs as five Docker containers on one server: the database, the data sync, an estimates service,
the web app and a small HTTPS proxy (Caddy). To put it on a new VPS you need:

1. A fresh Ubuntu 22.04 or 24.04 server with root access, at least 2 GB of RAM (4 GB is better) and 20 GB of disk.
2. A domain or subdomain, such as `floor.example.com`, whose DNS you can edit.
3. Nothing from GitHub: the repo `Audios420/TheFloor` is public, so the server clones it over HTTPS.
4. Optional extras: a free api.data.gov key, and a name and email for the SEC's request header. Without them the
   site still works, but it shows fewer context flags.

The steps below install Docker, get the code, write the settings file, start the site with HTTPS, load the data
(the first load runs for several hours by itself), turn on automatic updates and connect TheFloor to Claude.

## Instructions for an agent

These instructions are written so an AI server agent can follow them step by step.

- Run every command as `root` (or with `sudo`) unless a step says otherwise, in the order given.
- After each step, run its **Check**. Go on only when the check passes. If it fails, follow **If it fails**. If
  that doesn't fix it, stop and report the step, the command and its output to the person.
- Never print, log or send the values of `APP_PASSWORD`, `SESSION_SECRET`, `POSTGRES_PASSWORD`, `MCP_TOKEN`,
  `DATA_GOV_API_KEY` or `SMTP_PASSWORD`. Never commit `.env`.
- The steps marked **Ask the person** need a value or an action from a human. Wait for it, and don't guess.
- Don't edit tracked files on the server. Auto-deploy stops while tracked files have local edits.

### Values to collect first (Ask the person)

| Name | Example | Where it comes from |
|---|---|---|
| `DOMAIN` | `floor.example.com` | The domain or subdomain the site will use |
| `APP_USERNAME` | `chris` | The login name for the site (one account owns the whole app) |
| `APP_PASSWORD` | 16+ characters | The site owner chooses it. Don't put it in chat logs. |
| `SEC_CONTACT` | `TheFloor someone@example.com` | A real name or app name plus a contact email. The SEC asks automated clients for this. Optional. |
| `DATA_GOV_API_KEY` | 40 characters | Free at https://api.data.gov/signup/ . Optional. |
| `SMTP_*` | | Only if they want email alerts. Optional. |

---

### Step 1. Check the server

```bash
. /etc/os-release && echo "$PRETTY_NAME"
free -g | awk '/Mem:/ {print $2 " GB RAM"}'
df -h / | awk 'NR==2 {print $4 " free"}'
curl -4 -s https://ifconfig.me; echo
```

**Check:** Ubuntu 22.04 or 24.04, 2 GB of RAM or more, 15 GB free or more. Note the public IP from the last line.
**If it fails:** with under 2 GB of RAM the web build can run out of memory. Add swap (`fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab`) or use a bigger plan.

### Step 2. Install Docker and the basics

```bash
apt-get update && apt-get install -y git curl ca-certificates openssl dnsutils ufw
curl -fsSL https://get.docker.com | sh
systemctl enable --now docker
```

**Check:** `docker --version && docker compose version` prints two versions, and `docker run --rm hello-world` prints "Hello from Docker!".
**If it fails:** if `docker compose` is missing, run `apt-get install -y docker-compose-plugin`.

Open the firewall for SSH and the web:

```bash
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw --force enable
```

**Check:** `ufw status` lists 22, 80 and 443 as ALLOW. If the provider also has a firewall in its control panel, ports 80 and 443 must be open there too.

### Step 3. Get the code

The repo is public, so no key or GitHub account is needed:

```bash
git clone https://github.com/Audios420/TheFloor.git /root/floor-report
cd /root/floor-report && git log -1 --oneline
```

**Check:** the clone finishes and `git log` prints one commit.
**If it fails:** run `curl -sI https://github.com | head -1`. If that fails too, the server has no outside internet or DNS yet, so fix that first.

### Step 4. Point the domain at the server

**Ask the person:** at their DNS provider, create an **A record** for `DOMAIN` pointing at the server's public IPv4 from step 1.
If the server has IPv6, add an AAAA record too, or make sure there is no old AAAA record pointing somewhere else.

```bash
dig +short A "$DOMAIN"; dig +short AAAA "$DOMAIN"
```

**Check:** the A answer is this server's IP. Any AAAA answer is this server's IPv6.
**If it fails:** wait a few minutes and check again, since DNS can take up to an hour. HTTPS in step 7 fails until this passes.

### Step 5. Write the settings file

```bash
cd /root/floor-report
cp .env.example .env
chmod 600 .env
set_env() { grep -q "^$1=" .env && sed -i "s|^$1=.*|$1=$2|" .env || echo "$1=$2" >> .env; }

set_env APP_USERNAME   "<APP_USERNAME>"
set_env APP_PASSWORD   "<APP_PASSWORD>"
set_env SESSION_SECRET "$(openssl rand -hex 32)"
set_env POSTGRES_PASSWORD "$(openssl rand -hex 24)"
set_env MCP_TOKEN      "$(openssl rand -hex 32)"
set_env SITE_ADDRESS   "<DOMAIN>"
set_env PUBLIC_URL     "https://<DOMAIN>"
set_env COMPOSE_PROFILES standalone
# Optional, leave out if the person gave no value:
set_env DATA_GOV_API_KEY "<DATA_GOV_API_KEY>"
set_env SEC_USER_AGENT   "<SEC_CONTACT>"
set_env ALPACA_KEY_ID     "<ALPACA_KEY_ID>"
set_env ALPACA_SECRET_KEY "<ALPACA_SECRET_KEY>"
```

Replace each `<...>` with the value from the table. Values with spaces (such as `SEC_USER_AGENT`) are fine
without quotes in `.env`. `APP_PASSWORD` must not contain `|` because of the `sed` above. Every setting:

| Setting | Value | What it does |
|---|---|---|
| `APP_USERNAME`, `APP_PASSWORD` | From the person | The one login for the site. It also approves Claude connectors. |
| `SESSION_SECRET` | Random, made above | Signs the login cookie. Changing it signs everyone out. |
| `POSTGRES_PASSWORD` | Random hex, made above | Database password. Set it before the first start, and never change it afterwards (changing it later also means changing it inside Postgres). Hex only, so it's safe in a URL. |
| `SITE_ADDRESS` | `DOMAIN` | Caddy gets a Let's Encrypt certificate for it. `:80` means plain HTTP on the IP (for testing only). |
| `HTTP_PORT`, `HTTPS_PORT` | `80`, `443` | Leave as they are. |
| `PUBLIC_URL` | `https://DOMAIN` | Used to build the Claude connector (OAuth) addresses. No trailing slash. |
| `COMPOSE_PROFILES` | `standalone` | Makes every `docker compose` command include the Caddy HTTPS proxy, auto-deploy included. |
| `MCP_TOKEN` | Random, made above | Bearer token for MCP clients that send headers (Claude Code). Empty turns it off. |
| `BACKFILL_FROM` | `2024-01-01` | How far back the first data load goes. |
| `OCR_PER_SYNC` | `40` | Scanned paper filings read each run of the background scan job (every 30 minutes, apart from the sync). `docker-compose.yml` sets this for the worker, so the value here is not used. |
| `OCR_MINUTES` | `25` | Minutes each background scan run spends reading scans; what's left waits for the next run, 30 minutes later. Syncs and updates don't wait for it. |
| `DATA_GOV_API_KEY` | From api.data.gov | Hearings (Congress.gov) and company PAC gifts (FEC). Empty skips both. |
| `SEC_USER_AGENT` | `Name email` | Insider buys (Form 4), earnings dates, company finances (XBRL), and earnings call and annual meeting dates (8-K press releases and proxy statements). Empty skips them all. |
| `ALPACA_KEY_ID`, `ALPACA_SECRET_KEY` | From the person's free Alpaca account (paper trading is enough) | The current price and the 1D and 1W charts on stock pages, about 15 minutes behind. Read by the web app only, never sent to the browser or logged. Only the owner sees Alpaca's prices, because its data is licensed to the account holder; other users, and everyone while these are empty, get Yahoo's. After setting them on a running server, `docker compose up -d web` reloads them. |
| `HEARINGS_PER_SYNC`, `INSIDERS_PER_SYNC`, `FEC_PER_SYNC`, `FINANCIALS_PER_SYNC`, `CALLS_PER_SYNC`, `LDA_PER_SYNC`, `CONTRACTS_PER_SYNC` | Leave the defaults | Request budgets per background run (`floor/outside.py`: after each sync, and every 10 minutes while a site has a backlog). |
| `CONTRACTS_MINUTES` | `10` | Minutes a background run spends reading federal contracts (USAspending answers slowly); the next run carries on. `0` removes the limit. |
| `OUTSIDE_MINUTES` | `20` | The same limit for hearings, PAC gifts and lobbying. |
| `LDA_API_KEY` | Optional | A free lda.gov key raises the lobbying rate limit. |
| `LDA_ENABLED`, `USASPENDING_ENABLED` | `1` | Lobbying and federal contracts. They need no key. `0` turns either off. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `ALERT_EMAIL_TO` | Optional | Email alerts. Leave `SMTP_HOST` empty for in-app alerts only. Port 465 uses SSL; any other port uses STARTTLS. |

**Check:** `grep -cE '^(SESSION_SECRET|POSTGRES_PASSWORD|MCP_TOKEN)=.{40,}' .env` prints `3`,
and `grep -E '^(SITE_ADDRESS|PUBLIC_URL|COMPOSE_PROFILES)=' .env` shows the domain and `standalone`.
Don't print the whole file.

### Step 6. Create the shared network

`docker-compose.yml` expects an external network named `edge`, which lets several apps share one proxy. A new server doesn't have it yet:

```bash
docker network create edge 2>/dev/null || true
```

**Check:** `docker network ls --format '{{.Name}}' | grep -x edge` prints `edge`.

### Step 7. First start

```bash
cd /root/floor-report
docker compose up -d --build
```

The build takes 3 to 10 minutes.

**Check:** `docker compose ps` shows `db` as healthy, and `worker`, `analytics`, `web`, `backup` and `caddy` as running.
Then check the web address:

```bash
sleep 30; curl -s -o /dev/null -w "%{http_code}\n" "https://$DOMAIN/login"
```

It should print `200`.
**If it fails:**
- A container keeps restarting: run `docker compose logs --tail 80 <name>`.
- `POSTGRES_PASSWORD` errors: the setting is empty. Fix `.env`, then run `docker compose down -v` (only safe now, before any data is loaded) and start again.
- curl fails or the certificate is invalid: check DNS (step 4) and ports 80 and 443 (step 2), then run `docker compose logs caddy | tail -40`. Caddy retries certificates by itself.
- The build is killed or runs out of memory: add swap (step 1).

### Step 8. First data load (runs by itself)

On its first start the worker loads every House and Senate filing since `BACKFILL_FROM`, then fetches prices and members.
That takes a few hours. After that it syncs every 6 hours.

```bash
docker compose logs --tail 30 worker
docker compose exec -T db psql -U floor -d floor -tAc "SELECT (SELECT count(*) FROM members), (SELECT count(*) FROM filings), (SELECT count(*) FROM trades)"
```

**Check:** the log shows "starting the backfill" and then progress lines, and the three counts rise over time. After
the backfill finishes, members are about 535, and filings and trades are in the thousands.
**If it fails:** errors that name `efdsearch.senate.gov` or `disclosures-clerk.house.gov` are usually short outages, and
the next sync retries them. To load again by hand: `docker compose exec worker python -m floor.cli backfill`. It's safe to re-run.

The context-flag sources (hearings, insider buys, PAC gifts, lobbying, contracts, earnings) fill in in the background over the following day or so (Settings > Data says what is left).
To start one now: `docker compose exec worker python -m floor.cli outside`.

### Step 9. Sign in and check

**Ask the person:** open `https://DOMAIN`, sign in with `APP_USERNAME` and `APP_PASSWORD`, and confirm that the Today screen loads.
A "Data health" note during the first load is expected.

### Step 10. Turn on automatic updates

```bash
cd /root/floor-report && bash deploy/install-autodeploy.sh
```

From now on the server checks GitHub every 20 minutes. When `main` has new commits, it pulls them and rebuilds.
Caddy keeps running across updates because `COMPOSE_PROFILES=standalone` is in `.env`.

**Check:** `systemctl list-timers thefloor-autodeploy` shows a next run, and
`systemctl start thefloor-autodeploy && journalctl -u thefloor-autodeploy -n 20 --no-pager` ends without an error.
**If it fails:** "Files were edited directly on the server" means you should run `git status` and `git checkout -- <file>` to discard those edits.

To update by hand at any time:

```bash
cd /root/floor-report && git pull && docker compose up -d --build
```

### Step 11. Connect TheFloor to Claude

TheFloor has a read-only MCP server at `https://DOMAIN/api/mcp`. It lets Claude (or any MCP-capable AI app) answer questions from the site's data.

- **Claude (claude.ai and the Claude apps)**, done by the site owner: Settings → Connectors → Add custom connector →
  enter `https://DOMAIN/api/mcp`. Claude opens TheFloor's login. Sign in and press **Allow**. This uses the
  owner's Claude plan, and no API key is needed.
- **Claude Code or another client that sends headers:** on the person's own computer, run

  ```bash
  claude mcp add --transport http floor-report https://DOMAIN/api/mcp --header "Authorization: Bearer <MCP_TOKEN>"
  ```

  To read the token on the server, run `grep ^MCP_TOKEN= /root/floor-report/.env | cut -d= -f2`. Share it only with the owner.

**Check (agent):** run

```bash
curl -s -o /dev/null -w "%{http_code}\n" "https://$DOMAIN/.well-known/oauth-authorization-server"
```

It should print `200`, and `https://$DOMAIN/api/mcp` with no token should print `401`.

### Step 12. Backups

The `backup` container makes a database dump at start and every night around 03:30 New York time, keeping 14 days,
in the `db-backups` volume on the same disk. To keep a copy off the server, run this now and then:

```bash
cd /root/floor-report && docker compose exec backup ls /backups
docker compose cp backup:/backups/floor-YYYY-MM-DD.dump /root/
```

Then download the file from `/root/`.

---

## Everyday commands

```bash
cd /root/floor-report
docker compose ps                      # status
docker compose logs -f worker          # watch the sync
docker compose exec worker python -m floor.cli sync   # sync now (or press Sync now on the You screen)
docker compose restart web             # restart the site
docker compose down                    # stop (data stays in the db-data volume)
docker compose up -d                   # start again
```

## If something goes wrong

| What you see | What to do |
|---|---|
| Site shows 502 | Run `docker compose ps`. If `web` is down, run `docker compose logs --tail 80 web`, then `docker compose up -d web`. |
| Certificate error | Check that DNS points here (step 4) and ports 80 and 443 are open. Then `docker compose restart caddy`. |
| "The last data sync failed" | Read `docker compose logs --tail 100 worker`. Most failures are an outside site being down, and the next sync retries. |
| Login keeps failing | Check `APP_USERNAME` and `APP_PASSWORD` in `.env`, then run `docker compose up -d web`. |
| Disk filling up | Run `docker system prune -f` to remove old images. Backups keep 14 days. |
| Auto-deploy stopped | Run `journalctl -u thefloor-autodeploy -n 50 --no-pager`. A failed build leaves the old version running and is retried. |

Data comes from public STOCK Act disclosures. Not investment advice.
