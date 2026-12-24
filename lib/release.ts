// What stands between the team's work and its users: what's merged and not promoted, whether it's ready, and what
// production would be missing. The team promotes nothing itself (Article 3); this says when there's something worth the
// operator's yes, and what would go wrong if they gave it now.
//
// Production is compared by name, never by value: the operator gives the names it has set (a6g release settings), and
// the code says which it reads. A gift stopped for a week because one name wasn't set there; no test could have said so.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import type { Team } from "./config.ts";
import { stateDir } from "./paths.ts";
import { knownLive } from "./release/record.ts";
import { isWhole, type JourneyRecord } from "./tasks/journey.ts";
import { journeysUnderWay } from "./tasks/controls.ts";
import { isIdea, type Task } from "./tasks/model.ts";
import { readJson, writeJson } from "./util.ts";

const gitOut = (home: string, ...args: string[]): string | null => {
  const result = spawnSync("git", args, { cwd: home, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return result.status === 0 ? result.stdout : null;
};

// --- What waits to be promoted ---------------------------------------------------------------------------------------

// The branch the operator promotes into, as this checkout knows it: the remote's copy where there's one.
export function promotedRef(home: string, team: Pick<Team, "base" | "push">): string | null {
  const into = team.push?.pullRequest ?? team.base;
  for (const ref of [`refs/remotes/${team.push?.remote ?? "origin"}/${into}`, `refs/heads/${into}`])
    if (gitOut(home, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`)) return ref;
  return null;
}
// The team's branch as this checkout knows it: its own, or the remote's where that's ahead, as on a worker machine.
export function integrationRef(home: string, team: Pick<Team, "push" | "branch">): string {
  const [own, theirs] = [`refs/heads/${team.branch}`, `refs/remotes/${team.push?.remote ?? "origin"}/${team.branch}`];
  return gitOut(home, "merge-base", "--is-ancestor", own, theirs) === null ? own : theirs;
}
// Reads the remote's copy of that branch again, at most every ten minutes, for what was promoted there since. False when
// there's no remote, it was read a moment ago, or it can't be reached: what this checkout knows then stands.
export function freshen(home: string, team: Pick<Team, "base" | "push">, now = Date.now()): boolean {
  const remote = team.push?.remote ?? "origin";
  const into = team.push?.pullRequest ?? team.base;
  if (gitOut(home, "remote", "get-url", remote) === null) return false;
  const file = join(stateDir(home), "promoted-read.json");
  if (now - (readJson<{ at: number } | null>(file, null)?.at ?? 0) < 10 * 60_000) return false;
  writeJson(file, { at: now });
  const fetched = spawnSync("git", ["fetch", "--quiet", "--no-tags", remote, `+refs/heads/${into}:refs/remotes/${remote}/${into}`], {
    cwd: home,
    timeout: 10_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return fetched.status === 0;
}

export interface Unreleased {
  ref: string;
  // The last commit people have of the team's branch, and when it was made.
  from: string | null;
  since: string | null;
  tasks: Task[];
}
// The tasks merged into the integration branch that aren't in the branch the operator promotes into, nor live by a
// release the operator put there (a6g release promote, which moves no branch). Null when there's no such branch here to
// compare with.
export function unreleased(home: string, team: Pick<Team, "base" | "push" | "branch" | "name" | "sandbox">, all: Task[]): Unreleased | null {
  const ref = promotedRef(home, team);
  if (!ref) return null;
  const branch = integrationRef(home, team);
  const base = gitOut(home, "merge-base", ref, branch)?.trim();
  // A promotion squashed into one commit shares no commit with the team's branch, but holds the same files as the
  // commit it was made from: what's in that one is promoted.
  const trees = new Set((base ? (gitOut(home, "log", "--format=%T", `${base}..${ref}`) ?? "") : "").split("\n").filter(Boolean));
  const squashed = trees.size
    ? (gitOut(home, "log", "--first-parent", "--format=%H %T", `${ref}..${branch}`) ?? "")
        .split("\n")
        .find((line) => trees.has(line.split(" ")[1] ?? ""))
        ?.split(" ")[0]
    : undefined;
  const live = knownLive(home, team)?.commit;
  const list = gitOut(home, "rev-list", branch, `^${ref}`, ...(squashed ? [`^${squashed}`] : []), ...(live ? [`^${live}`] : []));
  if (list === null) return null;
  const waiting = new Set(list.split("\n").filter(Boolean));
  // The later of the two, where both say what people have.
  const promoted = squashed ?? base;
  const last = live && (!promoted || gitOut(home, "merge-base", "--is-ancestor", promoted, live) !== null) ? live : promoted;
  return {
    ref,
    from: last ?? null,
    since: last ? (gitOut(home, "log", "-1", "--format=%cI", last)?.trim() ?? null) : null,
    tasks: all.filter((t) => t.status === "done" && t.sha !== null && waiting.has(fullSha(home, t.sha, waiting))),
  };
}
// A task keeps the merge's commit, sometimes shortened.
const fullSha = (home: string, sha: string, known: Set<string>): string =>
  known.has(sha) || sha.length >= 40 ? sha : (gitOut(home, "rev-parse", sha)?.trim() ?? sha);

// Whether so much waits that no new idea is claimed until the operator promotes some of it (team.json release.maxTasks).
export function tooMuchWaits(
  home: string,
  team: Pick<Team, "base" | "push" | "branch" | "release" | "name" | "sandbox">,
  all: Task[]
): { waiting: number; most: number } | null {
  const most = team.release.maxTasks;
  if (most === null) return null;
  const count = (): number => unreleased(home, team, all)?.tasks.length ?? 0;
  let waiting = count();
  // What was promoted on the remote since this checkout last looked waits no more: it looks before it holds anything.
  if (waiting >= most && freshen(home, team)) waiting = count();
  return waiting >= most ? { waiting, most } : null;
}
// The same, with what it holds: new ideas not begun, but for those in a journey under way, which has to be finished to
// be promoted.
export function ideasHeld(
  home: string,
  team: Pick<Team, "base" | "push" | "branch" | "release" | "name" | "sandbox">,
  all: Task[]
): { waiting: number; most: number; holds: (t: Task) => boolean } | null {
  if (team.release.maxTasks === null || !all.some((t) => isIdea(t) && t.status === "approved")) return null;
  const waits = tooMuchWaits(home, team, all);
  if (!waits) return null;
  const underWay = new Set(journeysUnderWay(all).map((j) => j.id));
  return { ...waits, holds: (t) => isIdea(t) && t.branch === null && !(t.parent && underWay.has(t.parent)) };
}

// --- Settings, by name -----------------------------------------------------------------------------------------------

export interface ProductionNames {
  at: string;
  names: string[];
}
const namesFile = (home: string): string => join(stateDir(home), "production-names.json");
export const productionNames = (home: string): ProductionNames | null => readJson<ProductionNames | null>(namesFile(home), null);
// The names in a list the operator gives: one a line, whatever a secret manager prints beside them left out. A line
// with a value in it (NAME=value) is refused whole, so no value is ever kept.
export function namesFrom(text: string): { names: string[]; refused: number } {
  const names = new Set<string>();
  let refused = 0;
  for (const line of text.split("\n")) {
    const said = line.trim();
    if (!said || said.startsWith("#")) continue;
    if (/^(export\s+)?[A-Za-z_]\w*\s*=\s*\S/.test(said)) refused++;
    else {
      const name = /^[-*\s]*([A-Za-z_]\w*)\s*=?\s*$/.exec(said)?.[1];
      if (name) names.add(name);
      else refused++;
    }
  }
  return { names: [...names].sort(), refused };
}
export const keepNames = (home: string, names: string[], at = new Date()): void =>
  writeJson(namesFile(home), { at: at.toISOString(), names } satisfies ProductionNames);

// Where code reads a setting by name: Node's, Vite's, Deno's and Bun's, Python's, Ruby's, Go's.
const READS = [
  String.raw`process\.env\.([A-Za-z_]\w*)`,
  String.raw`process\.env\[["']([A-Za-z_]\w*)["']\]`,
  String.raw`import\.meta\.env\.([A-Za-z_]\w*)`,
  String.raw`(?:Deno|Bun)\.env(?:\.get\(["']|\.)([A-Za-z_]\w*)`,
  String.raw`os\.environ(?:\.get\(|\[)["']([A-Za-z_]\w*)["']`,
  String.raw`os\.getenv\(["']([A-Za-z_]\w*)["']`,
  String.raw`ENV(?:\.fetch\(|\[)["']([A-Za-z_]\w*)["']`,
  String.raw`os\.Getenv\("([A-Za-z_]\w*)"\)`,
];
// What the platform or the build sets by itself.
const GIVEN =
  /^(NODE_ENV|CI|PORT|HOST|HOSTNAME|HOME|PATH|PWD|TZ|USER|TMPDIR|DEV|PROD|MODE|SSR|BASE_URL|npm_\w+|NEXT_RUNTIME|NEXT_PHASE|VERCEL(_\w+)?|AWS_(REGION|EXECUTION_ENV|LAMBDA_\w+)|A6G_\w+|PLAYWRIGHT_\w+)$/;
const NOT_SHIPPED =
  /(^|\/)(tests?|__tests__|e2e|specs?|fixtures|mocks?|scripts?|docs?|examples?|\.github|\.a6g|node_modules)\/|\.(test|spec|stories)\.[a-z]+$|\.(md|mdx|txt|lock)$|(^|\/)(playwright|vitest|jest|eslint|drizzle)\.config\.[a-z]+$/i;
// `const { A, B: b, C = "d" } = process.env`, over several lines too.
const TAKEN_APART = /\{([^{}]*)\}\s*(?::[^=\n]+)?=\s*(?:process\.env|import\.meta\.env|Bun\.env)\b(?!\s*[.[])/g;
// The whole environment handed on (a schema's parse, a helper): the names read from it are out of sight here.
const HANDED_ON = /(?:[(,:=]\s*|\.\.\.)(?:process\.env|import\.meta\.env|Bun\.env|os\.environ)\s*(?:[),;}]|$)/;
export interface SettingRead {
  name: string;
  // file:line, the first few.
  at: string[];
  // Every place it's read gives what to use without it (a default beside it): `process.env.X ?? "…"`.
  hasDefault: boolean;
}
// The settings the shipped code reads, at `ref`.
export function settingsRead(home: string, ref = "HEAD"): SettingRead[] {
  const found =
    gitOut(
      home,
      "grep",
      "-n",
      "-I",
      "-E",
      String.raw`process\.env|import\.meta\.env|(Deno|Bun)\.env|os\.environ|os\.getenv|os\.Getenv|ENV(\.fetch|\[)`,
      ref,
      "--"
    ) ?? "";
  const by = new Map<string, SettingRead>();
  const keep = (name: string, at: string, fallback: boolean): void => {
    if (GIVEN.test(name)) return;
    const known = by.get(name) ?? { name, at: [], hasDefault: true };
    by.set(name, { name, at: known.at.length < 4 ? [...known.at, at] : known.at, hasDefault: known.hasDefault && fallback });
  };
  for (const file of filesReading(home, ref)) {
    const code = gitOut(home, "show", `${ref}:${file}`) ?? "";
    for (const match of code.matchAll(TAKEN_APART))
      for (const part of (match[1] ?? "").split(",")) {
        const [, name, fallback] = /^\s*([A-Za-z_]\w*)\s*(?::\s*\w+\s*)?(=[\s\S]*)?$/.exec(part.replace(/\/\/.*$/gm, "")) ?? [];
        if (name) keep(name, `${file}:${code.slice(0, match.index).split("\n").length}`, Boolean(fallback));
      }
  }
  for (const line of found.split("\n")) {
    const match = /^[^:]+:(.+?):(\d+):(.*)$/.exec(line);
    if (!match || NOT_SHIPPED.test(match[1] as string)) continue;
    const [, file, n, code] = match as unknown as [string, string, string, string];
    if (/^\s*(\/\/|#|\*)/.test(code)) continue;
    for (const pattern of READS)
      for (const read of code.matchAll(new RegExp(pattern, "g"))) {
        const after = code.slice((read.index ?? 0) + read[0].length);
        const fallback = /^["'\])]*\s*(\?\?|\|\|)\s*(?!(undefined|null|throw)\b)\S/.test(after) || /^\s*,\s*\S/.test(after);
        keep(read[1] as string, `${file}:${n}`, fallback);
      }
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// The shipped files that take the environment apart, or hand all of it on.
const filesReading = (home: string, ref: string): string[] =>
  (gitOut(home, "grep", "-l", "-I", "-E", String.raw`process\.env|import\.meta\.env|Bun\.env`, ref, "--") ?? "")
    .split("\n")
    .flatMap((line) => /^[^:]+:(.+)$/.exec(line)?.[1] ?? [])
    .filter((file) => !NOT_SHIPPED.test(file));
// Where the shipped code hands the whole environment on, so which names it reads can't be told from here: file:line.
export function envHandedOn(home: string, ref = "HEAD"): string[] {
  const found = gitOut(home, "grep", "-n", "-I", "-E", String.raw`process\.env|import\.meta\.env|Bun\.env|os\.environ`, ref, "--") ?? "";
  return found.split("\n").flatMap((line) => {
    const [, file, n, code] = /^[^:]+:(.+?):(\d+):(.*)$/.exec(line) ?? [];
    if (!file || !code || NOT_SHIPPED.test(file) || /^\s*(\/\/|#|\*)/.test(code)) return [];
    return HANDED_ON.test(code) && !/\}\s*(:[^=]+)?=\s*(process|import\.meta|Bun)\.env/.test(code) ? [`${file}:${n}`] : [];
  });
}

export interface SettingGap extends SettingRead {
  // Whether a journey's record says what happens without it, and what it says.
  without: string | null;
  journeys: string[];
}
// What the code reads, or a journey says it needs, that production hasn't set.
export function settingGaps(read: SettingRead[], names: string[], journeys: { id: string; record: JourneyRecord }[]): SettingGap[] {
  const has = new Set(names);
  const needs = new Map<string, { without: string; journeys: string[] }>();
  for (const { id, record } of journeys)
    for (const s of record.needs.settings) needs.set(s.name, { without: s.without, journeys: [...(needs.get(s.name)?.journeys ?? []), id] });
  const all = [...read, ...[...needs.keys()].filter((name) => !read.some((r) => r.name === name)).map((name) => ({ name, at: [], hasDefault: false }))];
  return all
    .filter((r) => !has.has(r.name))
    .map((r) => ({ ...r, without: needs.get(r.name)?.without ?? null, journeys: needs.get(r.name)?.journeys ?? [] }))
    .sort((a, b) => b.journeys.length - a.journeys.length || Number(a.hasDefault) - Number(b.hasDefault) || a.name.localeCompare(b.name));
}
export const recordsOf = (all: Task[]): { id: string; record: JourneyRecord }[] =>
  all.flatMap((t) => (isWhole(t) && t.journey.record && t.status !== "rejected" ? [{ id: t.id, record: t.journey.record }] : []));

// --- Changes to stored data that can't be undone -----------------------------------------------------------------------

const MIGRATION = /(^|\/)(migrations?|migrate|drizzle|alembic|versions|db|database|schema|supabase|prisma)\/|\.sql$/i;
const DESTRUCTIVE: [RegExp, string][] = [
  [/\bdrop\s+(table|schema|database|materialized\s+view)\b/i, "drops a table"],
  [/\bdrop\s+column\b/i, "drops a column"],
  [/\bdrop\s+type\b/i, "drops a type"],
  [/\btruncate\b(?!\s*[(:=])/i, "empties a table"],
  [/\brename\s+(column\s+\S+\s+)?to\b/i, "renames a table or a column, which the running version still reads by its old name"],
  [/\balter\s+column\s+\S+\s+(set\s+data\s+)?type\b/i, "changes a column's type"],
  [/\bdelete\s+from\s+\S+\s*;/i, "deletes every row of a table"],
  [
    /\b(op|knex\.schema|queryInterface|table|t)\.(drop_?table|drop_?column|remove_?column|removeColumn|dropColumn|dropTable)\b/i,
    "drops a table or a column",
  ],
];
// What the lines a diff adds do to stored data that running it back wouldn't restore, with where: read only in files
// that change a database. A drop of something the same diff's migration had just made is still named: the note says so.
export function cantUndo(diff: string): string[] {
  const found: string[] = [];
  let file = "";
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) file = line.slice(4).replace(/^b\//, "").trim();
    else if (line.startsWith("+") && MIGRATION.test(file)) {
      const added = line.slice(1);
      if (/^\s*(--|\/\/|#|\*)/.test(added)) continue;
      // Down migrations undo; what they drop is what the up made.
      if (/(^|\/)(down|rollback|revert)[^/]*$|\.down\.sql$/i.test(file)) continue;
      const what = DESTRUCTIVE.find(([pattern]) => pattern.test(added));
      if (what) found.push(`${file} ${what[1]}: ${added.trim().slice(0, 100)}`);
    }
  }
  return [...new Set(found)];
}
