# Auto-deploy

The server checks GitHub every 20 minutes. When `main` has new commits, it pulls them
and runs `docker compose up -d --build`.

- See recent runs: `journalctl -u thefloor-autodeploy -n 50`
- Deploy right now: `sudo systemctl start thefloor-autodeploy`
- Pause auto-deploy: `sudo systemctl stop thefloor-autodeploy.timer`
- Turn it back on: `sudo systemctl start thefloor-autodeploy.timer`

Changing `deploy/thefloor-autodeploy.timer` on GitHub updates the schedule on its own.

Secrets stay in `.env` on the server and are never committed.
If a build fails, the old containers keep running; push a fix and it redeploys.
Don't edit tracked files directly on the server: the deploy stops until those edits
are committed or discarded.
