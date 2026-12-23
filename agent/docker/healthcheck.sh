#!/usr/bin/env bash
# Container health: the scheduler wrote its heartbeat to the database recently
# (every AGENT_HEARTBEAT_INTERVAL_MS, default 30 s; stale after
# AGENT_HEARTBEAT_MAX_AGE_S, default 180 s). This proves the scheduler's event
# loop is ticking AND the database is reachable and writable, not only that a
# process exists. Also used in publish mode "off" (idle), which keeps beating.
set -euo pipefail
cd /app
exec node_modules/.bin/tsx src/cli.ts health
