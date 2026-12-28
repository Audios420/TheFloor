# Auto-deploy

The server checks GitHub every 20 minutes. When `main` has new commits, it pulls them
and runs `docker compose up -d --build`. The timer runs every minute, so Update now in the app (Settings > Data and
updates, owner only) is picked up within a minute: the button only adds a row to `deploy_requests`, and this script
does the update, writing its progress back to that row. It deploys only `main`, whatever the request says, and the
web app has no access to the server.

While a data sync is running, the update waits for it (the check repeats every 20 minutes, or every minute while an
Update now request waits), because recreating the worker would cut the sync off. Update anyway, offered in the app while
it waits, goes ahead during the sync, which the worker then starts again. A sync running longer than 3 hours (`SYNC_WAIT_HOURS`) no longer holds updates back. If a
restart cuts a sync off anyway, the worker starts it again as soon as it comes back.

- See recent runs: `journalctl -u thefloor-autodeploy -n 50`
- Deploy right now: `sudo systemctl start thefloor-autodeploy`
- Pause auto-deploy: `sudo systemctl stop thefloor-autodeploy.timer`
- Turn it back on: `sudo systemctl start thefloor-autodeploy.timer`

Changing `deploy/thefloor-autodeploy.timer` on GitHub updates the schedule on its own.

Secrets stay in `.env` on the server and are never committed.
If a build fails, the old containers keep running; push a fix and it redeploys.
Don't edit tracked files directly on the server: the deploy stops until those edits
are committed or discarded.
