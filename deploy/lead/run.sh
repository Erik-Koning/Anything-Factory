#!/bin/sh
# What the lead's container runs (Dockerfile beside this): it installs the image's release into the volume, where the
# releases before it stay for a6g upgrade --back, then keeps T3 Code's server up and runs the watchdog every minute.
# When either can't go on it ends, and the cluster starts it again.
#
#   run.sh          what the container runs
#   run.sh alive    its health probe: whether the watchdog's loop has gone round in the last half hour
set -eu
round="$HOME/.a6g/.lead-round"
if [ "${1:-}" = alive ]; then
  # Not whether that run went well: a database or a T3 Code that's away for a while isn't put right by a new container.
  [ -n "$(find "$round" -mmin -30 2>/dev/null)" ] || { echo "run: the watchdog's loop hasn't gone round in half an hour" >&2; exit 1; }
  exit 0
fi
rm -f "$round"
# One whose install went to its end stays as it is, and so does which one is current: a6g versions use has the last word.
# One that was cut off is done again.
version=$(cd /release && ls anything-factory-[0-9]*.tar.gz | sed 's/^anything-factory-\(.*\)\.tar\.gz$/\1/')
installed="$HOME/.a6g/.lead-installed-$version"
if ! { [ -e "$installed" ] && [ -d "$HOME/.a6g/versions/$version" ] && [ -e "$HOME/.a6g/current/bin/a6g.ts" ] && [ -x "$HOME/.local/bin/a6g" ]; }; then
  sh /release/install.sh --key /release/release.pub --from /release
  touch "$installed"
fi
t3 serve &
server=$!
trap 'kill "$server" 2>/dev/null; wait "$server" || true; exit 0' INT TERM
while kill -0 "$server" 2>/dev/null; do
  touch "$round"
  # As the scheduled job: controls each minute, the rest every fifth.
  A6G_LAUNCHD=1 a6g watchdog run || echo "run: the watchdog's run failed; the next is in a minute" >&2
  sleep 60 &
  wait $! || true
done
echo "run: T3 Code's server stopped" >&2
exit 1
