#!/bin/sh
# Nightly Postgres backup, run by the `backup` service in docker-compose.yml (no setup on the server).
# Writes /backups/floor-YYYY-MM-DD.dump (pg_dump custom format) around 03:30 New York time and keeps KEEP_DAYS days.
# Restore (on the server, in the repo folder):
#   docker compose exec backup ls /backups
#   docker compose exec -T backup pg_restore -h db -U floor -d floor --clean --if-exists /backups/floor-YYYY-MM-DD.dump
set -eu
KEEP_DAYS="${KEEP_DAYS:-14}"
AT="${BACKUP_AT:-03:30}"
export PGPASSWORD="$POSTGRES_PASSWORD" PGHOST="${PGHOST:-db}" PGPORT="${PGPORT:-5432}"

backup() {
  f="/backups/floor-$(date +%F).dump"
  if pg_dump -U floor -d floor -Fc -f "$f.tmp"; then
    mv "$f.tmp" "$f"
    echo "$(date -Iseconds) backup ok: $f ($(du -h "$f" | cut -f1))"
    psql -U floor -d floor -q -c "INSERT INTO kv (key, value) VALUES ('backup',
      json_build_object('at', now(), 'file', '$(basename "$f")', 'bytes', $(stat -c %s "$f"))::jsonb)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value" || true
  else
    rm -f "$f.tmp"
    echo "$(date -Iseconds) backup FAILED"
  fi
  find /backups -name 'floor-*.dump' -mtime +"$KEEP_DAYS" -delete
}

# First start: take one now if there's none from today.
[ -f "/backups/floor-$(date +%F).dump" ] || backup
# Seconds until the next $AT local time (plain arithmetic, works in busybox sh).
until_next() {
  h=${AT%%:*}; m=${AT#*:}
  now=$(( $(date +%H | sed 's/^0//') * 3600 + $(date +%M | sed 's/^0//') * 60 + $(date +%S | sed 's/^0//') ))
  at=$(( $(echo "$h" | sed 's/^0//') * 3600 + $(echo "$m" | sed 's/^0//') * 60 ))
  s=$(( at - now ))
  [ "$s" -le 0 ] && s=$(( s + 86400 ))
  echo "$s"
}

while true; do
  sleep "$(until_next)"
  backup
done
