#!/bin/bash
# Runs sync_campusce.py on 0003 (cron, every 5 minutes):
#   */5 * * * * $HOME/campusce_pipeline/repo/sync_campusce.sh
# Skips quietly if the previous sync is still running. Logs to ~/campusce_pipeline/logs, kept 14 days.
set -u
B="$HOME/campusce_pipeline"
mkdir -p "$B/logs"
exec 9>"$B/sync_campusce.lock"
flock -n 9 || exit 0
docker run --rm --network host -e PYTHONDONTWRITEBYTECODE=1 \
  --env-file "$B/secrets/pg.env" --env-file "$B/secrets/campusce_db.env" \
  -v "$B/repo:/app:ro" campusce-etl:latest python /app/sync_campusce.py \
  >> "$B/logs/sync_campusce_$(date +%Y%m%d).log" 2>&1
find "$B/logs" -name 'sync_campusce_*.log' -mtime +14 -delete
