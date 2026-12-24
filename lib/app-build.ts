// Which commit the team's app was last rebuilt at. A walk looks at the app, not at the code, so what it shows is of the
// commit the app was built from: after a rebuild that failed or was left out, that isn't the branch's head.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import type { Team } from "./config.ts";
import { stateDir } from "./paths.ts";
import { readJson, writeJson } from "./util.ts";

interface AppBuild {
  commit: string;
  ok: boolean;
  at: string;
}
const file = (home: string): string => join(stateDir(home), "app-build.json");
const git = (home: string, ...args: string[]): string => {
  const out = spawnSync("git", args, { cwd: home, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return out.status === 0 ? out.stdout.trim() : "";
};
// The team's own notes, which no build holds.
const NOTES = /^\.a6g\//;
// How long a merge's rebuild may still be to come: it waits up to two hours for the app.
const TO_COME_MS = 2 * 60 * 60_000;

export const noteAppBuild = (home: string, ok: boolean, commit = git(home, "rev-parse", "HEAD")): void =>
  writeJson(file(home), { commit, ok, at: new Date().toISOString() } satisfies AppBuild);

// Why the app isn't the branch's head, or null: it is, or nothing says (a team whose merges rebuild nothing, or none has
// since this was kept). `waiting`: the merge that moved the head may still be rebuilding it.
export function appBehind(home: string, team: Pick<Team, "afterMerge">, now = Date.now()): { why: string; waiting: boolean } | null {
  const last = team.afterMerge ? readJson<AppBuild | null>(file(home), null) : null;
  if (!last) return null;
  const at = last.commit.slice(0, 9);
  if (!last.ok)
    return { why: `the app's last rebuild, at ${at}, failed, so what it shows may be an older version: rebuild it (a6g env restart)`, waiting: false };
  const changed = git(home, "diff", "--name-only", "-z", last.commit, "HEAD")
    .split("\0")
    .filter((path) => path && !NOTES.test(path));
  if (!changed.length) return null;
  const moved = Number(git(home, "log", "-1", "--format=%ct")) * 1000;
  return { why: `the app was last rebuilt at ${at}, and the code has changed since: rebuild it (a6g env restart)`, waiting: now - moved < TO_COME_MS };
}
