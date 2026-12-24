# syntax=docker/dockerfile:1.7
# A team's lead in a container: T3 Code, Claude Code, git and the factory's watchdog, for a machine of its own in a
# cluster (deploy/chart). Its context is a folder with a release's files (deploy/release.ts), the public key they were
# signed with (release.pub) and run.sh from beside this file. Both versions are yours to name: the ones this factory
# supports are in its package.json (a6g).
#
#   docker build --build-arg T3_VERSION=… --build-arg CLAUDE_VERSION=… -f Dockerfile <that folder>
#
# What it can't do: run Docker, so no team on it has `sandbox`, `environment.perBranch` or a database of its own in a
# container; and page checks, since the browser and what it needs of the system aren't in it.
FROM node:24-bookworm-slim
ARG T3_VERSION
ARG CLAUDE_VERSION
RUN test -n "$T3_VERSION" && test -n "$CLAUDE_VERSION"
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git openssh-client ripgrep sqlite3 tini \
 && rm -rf /var/lib/apt/lists/*
RUN npm install -g --no-fund --no-audit "t3@$T3_VERSION" "@anthropic-ai/claude-code@$CLAUDE_VERSION"
COPY . /release
# The factory and everything it keeps are on a volume at /home/node, so they outlive the container.
ENV A6G_SKIP_BROWSER=1 A6G_WATCHDOG=loop PATH="/home/node/.local/bin:$PATH"
USER node
WORKDIR /home/node
VOLUME /home/node
# Docker's own; a cluster has the chart's (deploy/chart/templates/lead.yaml), which asks the same.
HEALTHCHECK --interval=1m --timeout=10s --start-period=10m CMD ["sh", "/release/run.sh", "alive"]
ENTRYPOINT ["tini", "--", "sh", "/release/run.sh"]
