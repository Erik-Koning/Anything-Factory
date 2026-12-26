#!/usr/bin/env bash
# The team's own environment: the product running on the team's own port with its own data, apart from the
# operator's dev server and databases. The planner runs up, reset, restart and down (a6g env …); anyone runs
# status. State lives in .a6g/run/env/ in the team's checkout.
#
# Docker: once the team is registered, the factory runs this with DOCKER_HOST set to the team's engine (the one
# a6g register chose), so docker, docker compose and the Supabase CLI reach it as they are. Don't look for an engine
# or set one here.
#
#   .a6g/adapters/env.sh up|down|restart|reset|status
set -uo pipefail
# The app isn't an AI agent, even when one runs this: under one (CLAUDECODE, AI_AGENT), Next.js stops `next dev` and
# `next build` once, with exit 1, to show the agent an upgrade notice.
unset CLAUDECODE CLAUDE_CODE AI_AGENT
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
cd "$ROOT" || exit 2
RUN="$ROOT/.a6g/run/env"
PORT="${A6G_APP_PORT:-{{PORT}}}"
URL="http://localhost:$PORT/"
mkdir -p "$RUN"

answers() { curl -fsS -o /dev/null --max-time 3 "$URL"; }
# Whether the app this script started last is still running.
running() { [ -f "$RUN/app.pid" ] && kill -0 "$(cat "$RUN/app.pid")" 2>/dev/null; }
up() {
  if answers; then
    if running; then echo "env: app already up at $URL"; return 0; fi
    # A server left behind would pass for the new one.
    echo "env: another program answers at $URL, so the app wasn't started; lsof -nP -iTCP:$PORT -sTCP:LISTEN names it" >&2
    return 1
  fi
  {{INSTALL}}
  # The command that serves the app on $PORT. The setup agent fits it to the project.
  (PORT="$PORT" nohup {{SERVE}} >"$RUN/app.log" 2>&1 & echo $! >"$RUN/app.pid")
  for _ in $(seq 1 120); do curl -fsS -o /dev/null --max-time 2 "$URL" && { echo "env: app up at $URL"; return 0; }; sleep 2; done
  echo "env: the app didn't answer at $URL in 4 minutes; see $RUN/app.log" >&2
  return 1
}
# A program and all it started: npm, pnpm and Next.js each start another one, and the last of them is what listens.
stop() {
  local child
  for child in $(pgrep -P "$1"); do stop "$child"; done
  kill "$1" 2>/dev/null
}
down() {
  running && stop "$(cat "$RUN/app.pid")"
  rm -f "$RUN/app.pid"
  for _ in $(seq 1 20); do answers || { echo "env: app stopped"; return 0; }; sleep 0.5; done
  echo "env: something still answers at $URL; lsof -nP -iTCP:$PORT -sTCP:LISTEN names it" >&2
  return 1
}
status() {
  if answers; then echo "env: app up at $URL"; else echo "env: app down ($URL)"; return 1; fi
}

case "${1:-status}" in
up) up ;;
down) down ;;
restart | reset) down && up ;;
status) status ;;
*) echo "usage: $0 up|down|restart|reset|status" >&2 && exit 2 ;;
esac
