// The record of a release (a6g release): the exact commit, what people get in it, what it changes in the database, how
// it's undone, and what shows it's ready. The team prepares one and words it; what's in it and what holds is read here,
// from git and the factory's own records, and is never anyone's word. Only the operator promotes it (promote.ts).
import { existsSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { attested, genuine, type Signed } from "../attest.ts";
import type { LoadedTeam, Team } from "../config.ts";
import { readHarness } from "../harness.ts";
import { alone } from "../lock.ts";
import { stateDir } from "../paths.ts";
import { checks, passed, type SuiteRecord } from "../suite.ts";
import type { Task } from "../tasks/model.ts";
import { git, gitOk, readJson, writeJson } from "../util.ts";
import type { ProductionRules } from "./config.ts";

// draft: being worded. ready: waits for the operator. promoting: being put live. watching: live, and its health is being
// asked. live: it held. rolling-back, rolled-back. failed: neither it nor the way back is known to be well. cut-off: what
// was putting it live died, so what's there isn't known.
export type ReleaseState = "draft" | "ready" | "dropped" | "promoting" | "watching" | "live" | "rolling-back" | "rolled-back" | "failed" | "cut-off";
export const UNDER_WAY: readonly ReleaseState[] = ["promoting", "watching", "rolling-back"];

export interface Held {
  what: string;
  ok: boolean;
  // Whether a release waits for it.
  holds?: true;
}
export interface Release {
  id: string;
  state: ReleaseState;
  commit: string;
  // What was live when it was prepared, or as the operator said when they promoted it; null when nothing is known to be.
  from: string | null;
  at: string;
  by: string;
  tasks: { id: string; title: string; kind: string }[];
  // The files in it that change the database.
  migrations: string[];
  evidence: Held[];
  notes?: string;
  // What the team says happens to people's data when it's taken back, where it changes the database.
  undo?: string;
  history: { at: string; what: string }[];
  // Who carries it now (lib/release/promote.ts), so one that dies is noticed.
  owner?: { pid: number; started: string | null };
  restarts?: number;
  // The machine that put it live and what it calls it, where this one only takes it back (a6g release rollback --to): the
  // record of what's in it is there.
  putBy?: { machine: string; id: string | null };
  promotedAt?: string;
  liveAt?: string;
  until?: string;
  endedAt?: string;
  why?: string;
}
// What's live, as far as the factory knows: written once a release held, or was taken back.
export interface Live {
  release: string | null;
  commit: string;
  at: string;
}

const dir = (home: string): string => join(stateDir(home), "releases");
const file = (home: string, id: string): string => join(dir(home), `${id}.json`);
export const readRelease = (home: string, id: string): Release | null => (/^r\d{1,6}$/.test(id) ? readJson<Release | null>(file(home, id), null) : null);
export const releases = (home: string): Release[] =>
  existsSync(dir(home))
    ? readdirSync(dir(home))
        .filter((name) => /^r\d+\.json$/.test(name))
        .flatMap((name) => readRelease(home, name.replace(".json", "")) ?? [])
        .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
    : [];
type Whose = Pick<Team, "name" | "sandbox">;
// Whether the factory wrote it (lib/attest.ts): what reads a record to act on it asks; what shows one needn't.
export const knownRelease = (team: Whose, r: Release): boolean => genuine(team, "release", r.id, r);
export function saveRelease(home: string, team: Whose, release: Release, what?: string): Release {
  const { sig: _, ...rest } = release as Signed<Release>;
  const next = what ? { ...rest, history: [...rest.history, { at: new Date().toISOString(), what }].slice(-100) } : rest;
  writeJson(file(home, release.id), attested(team, "release", release.id, next));
  return next;
}
export type Changes = { [K in keyof Release]?: Release[K] | undefined };
// Every change of one that's there goes through here, one at a time: the job that carries it, the operator's rollback, the
// watchdog and the team may all want to, and each last read it a while ago. `when` reads it as it is now, beside the
// others, and says why not; `to` is what changes, undefined for what goes.
export function changeRelease(
  home: string,
  team: Whose,
  id: string,
  { when, to, what }: { when: (now: Release, all: Release[]) => string | null; to: Changes; what?: string }
): Release | { not: string } {
  return alone(join(dir(home), ".changing"), () => {
    const all = releases(home);
    const now = all.find((r) => r.id === id);
    if (!now) return { not: `no release ${id}` };
    const not = when(now, all);
    return not === null ? saveRelease(home, team, { ...now, ...to } as Release, what) : { not };
  });
}
// The first record here of one that another machine put live, by the number that one gave it where it's free.
export function addRelease(home: string, team: Whose, make: (all: Release[]) => Release | { not: string }, what: string): Release | { not: string } {
  return alone(join(dir(home), ".changing"), () => {
    const made = make(releases(home));
    return "not" in made ? made : saveRelease(home, team, made, what);
  });
}
// One the factory didn't write, out of the way of what goes by them and kept to be looked at.
export const setAside = (home: string, id: string): void => renameSync(file(home, id), `${file(home, id)}.unsigned`);
export const readLive = (home: string): Live | null => readJson<Live | null>(join(dir(home), "live.json"), null);
export const writeLive = (home: string, team: Whose, live: Live): void => writeJson(join(dir(home), "live.json"), attested(team, "release", "live", live));
// The same, for what acts on it: a commit of the team's checkout, in a record the factory wrote.
export function knownLive(home: string, team: Whose): Live | null {
  const live = readLive(home);
  return live && genuine(team, "release", "live", live) && gitOk(home, "cat-file", "-e", `${live.commit}^{commit}`) ? live : null;
}
// What people have now, as far as the factory knows: the newest that was put there and hasn't been replaced or taken back.
export const thereNow = (all: Release[]): Release | null =>
  all
    .filter((r) => r.promotedAt !== undefined && !r.endedAt && r.state !== "rolled-back")
    .sort((a, b) => Date.parse(a.promotedAt as string) - Date.parse(b.promotedAt as string))
    .at(-1) ?? null;

// The release people had at a time, the newest whose turn it was in: what came back then came from it or one before.
export const releaseAt = (all: Release[], at: string): Release | null =>
  all.findLast((r) => r.promotedAt !== undefined && r.promotedAt <= at && (!r.endedAt || r.endedAt > at)) ?? null;

// --- What's in one ---------------------------------------------------------------------------------------------------

const MIGRATION = /(?:^|\/)(?:migrations?|migrate|alembic\/versions|changelog)\/|\.sql$/i;
export const changesDatabase = (path: string, rules: ProductionRules["migrations"]): boolean =>
  rules ? rules.some((rule) => new RegExp(rule).test(path)) : MIGRATION.test(path);

export function contents(
  home: string,
  { from, commit, tasks, migrations }: { from: string | null; commit: string; tasks: Task[]; migrations: ProductionRules["migrations"] }
): Pick<Release, "tasks" | "migrations"> {
  const holds = (at: string, sha: string): boolean => gitOk(home, "merge-base", "--is-ancestor", sha, at);
  const inIt = tasks.filter((t) => t.status === "done" && t.sha !== null && t.kind !== "journey" && holds(commit, t.sha) && !(from && holds(from, t.sha)));
  const files = from ? git(home, "diff", "--name-only", "-z", from, commit).split("\0").filter(Boolean) : [];
  return {
    tasks: inIt.map(({ id, title, kind }) => ({ id, title, kind })),
    migrations: files.filter((path) => changesDatabase(path, migrations)),
  };
}

// What's between two commits that came with none of `tasks`: a commit someone made on the branch themselves, or a merge of
// one. Along the branch's own line, since what a task brought is behind its merge.
export function withoutTask(home: string, { from, commit }: { from: string | null; commit: string }, tasks: Task[]): string[] {
  if (!from) return [];
  // The merge queue notes a merge by the start of its name.
  const theirs = tasks.flatMap((t) => (t.sha ? [t.sha] : []));
  return git(home, "log", "--first-parent", "--format=%H %s", `${from}..${commit}`)
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      const [sha = "", subject = ""] = [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1)];
      const brought = gitOk(home, "rev-parse", "-q", "--verify", `${sha}^1`) ? git(home, "rev-list", `${sha}^1..${sha}`).split("\n") : [sha];
      return brought.some((one) => theirs.some((its) => one.startsWith(its))) ? [] : [`${sha.slice(0, 9)} ${subject.slice(0, 80)}`];
    });
}

// Tasks as people read them: what's new, what's fixed, and the rest, which is the team's own.
export function whatPeopleGet(tasks: Release["tasks"]): { title: string; tasks: Release["tasks"] }[] {
  const of = (kinds: string[]): Release["tasks"] => tasks.filter((t) => kinds.includes(t.kind));
  const [fresh, fixed] = [of(["feature"]), of(["bug", "ux"])];
  return [
    { title: "New", tasks: fresh },
    { title: "Fixed", tasks: fixed },
    { title: "Behind the scenes", tasks: tasks.filter((t) => !fresh.includes(t) && !fixed.includes(t)) },
  ].filter((group) => group.tasks.length);
}

// The team's own notes change nothing people get.
const NOTES = /^\.a6g\/[^/]+\.md$/;
const sameCode = (home: string, a: string, b: string): boolean => {
  if (a === b) return true;
  try {
    return git(home, "diff", "--name-only", "-z", a, b)
      .split("\0")
      .filter(Boolean)
      .every((path) => NOTES.test(path));
  } catch {
    return false;
  }
};

// What shows a release is ready, read from the records and not from anyone. One that `holds` and isn't ok keeps it from
// being made ready.
export function evidenceFor(
  home: string,
  team: Pick<LoadedTeam, "review">,
  { commit, included, tasks, suite }: { commit: string; included: Release["tasks"]; tasks: Task[]; suite: SuiteRecord[] }
): Held[] {
  const held: Held[] = [];
  const open = tasks.filter((t) => t.severity === "blocker" && !["done", "rejected"].includes(t.status));
  held.push({
    what: open.length ? `a blocker is open: ${open.map((t) => `#${t.id} ${t.title.slice(0, 60)}`).join("; ")}` : "no blocker is open",
    ok: !open.length,
    holds: true,
  });
  if (readHarness(home).harness?.e2e) {
    const run = suite.find((r) => sameCode(home, r.commit, commit));
    const failing = run?.specs.filter((spec) => checks(spec) && !passed(spec)) ?? [];
    held.push({
      what: !run
        ? "the end-to-end tests haven't run on this commit (a6g e2e run)"
        : !run.ran
          ? "the end-to-end tests didn't run on this commit: something outside them failed (a6g e2e status)"
          : failing.length
            ? `${failing.length} of the end-to-end tests fail on it: ${failing
                .slice(0, 3)
                .map((spec) => spec.title)
                .join("; ")}`
            : `the end-to-end tests pass on it (${run.specs.length})`,
      ok: Boolean(run?.ran) && !failing.length,
      holds: true,
    });
  }
  const merged = included.flatMap((x) => tasks.find((t) => t.id === x.id) ?? []).filter((t) => t.branch);
  const without = merged.filter((t) => {
    const name = `${(t.branch as string).replaceAll("/", "_")}.json`;
    return readJson<{ verdict?: string } | null>(join(stateDir(home), "reviews", name), null)?.verdict !== "approve";
  });
  if (merged.length)
    held.push({
      what: without.length
        ? `no approving review is on record for ${without.map((t) => `#${t.id}`).join(", ")} (a branch of tests alone needs none)`
        : `a reviewer approved each of its ${merged.length} branches`,
      ok: !without.length,
    });
  const unproven = tasks.filter((t) => t.kind === "journey" && !["done", "rejected"].includes(t.status));
  if (tasks.some((t) => t.kind === "journey"))
    held.push({
      what: unproven.length ? `journeys not finished: ${unproven.map((t) => `#${t.id}`).join(", ")}` : "every journey is finished",
      ok: !unproven.length,
    });
  return held;
}
export const unready = (held: Held[]): string[] => held.filter((one) => one.holds && !one.ok).map((one) => one.what);

// --- In words --------------------------------------------------------------------------------------------------------

const STATE_WORDS: Record<ReleaseState, string> = {
  draft: "being prepared",
  ready: "ready, and waits for you",
  dropped: "dropped",
  promoting: "being put live",
  watching: "live, and being watched",
  live: "live",
  "rolling-back": "being taken back",
  "rolled-back": "taken back",
  failed: "went wrong, and needs you",
  "cut-off": "cut off while it was being put live, so what's there isn't known: it needs you",
};
export const stateWords = (r: Pick<Release, "state" | "endedAt">): string =>
  r.endedAt && r.state === "live"
    ? "was live, until the next one"
    : r.endedAt && (r.state === "failed" || r.state === "cut-off")
      ? "went wrong, and another came after it"
      : STATE_WORDS[r.state];

export function releaseWords(r: Release): string {
  return [
    `Release ${r.id}: ${stateWords(r)}${r.why ? ` (${r.why})` : ""}`,
    r.putBy
      ? `At ${r.commit.slice(0, 9)}. ${r.putBy.machine} put it live${r.putBy.id && r.putBy.id !== r.id ? ` as ${r.putBy.id}` : ""} and has the record of what's in it; this one is of taking it back to ${r.from?.slice(0, 9)}`
      : `At ${r.commit.slice(0, 9)}, ${r.from ? `after ${r.from.slice(0, 9)}` : "and nothing is known to be live before it"}; prepared ${r.at.slice(0, 16)} by the ${r.by}`,
    ...(r.notes ? ["", r.notes] : []),
    ...whatPeopleGet(r.tasks).flatMap((group) => ["", `${group.title}:`, ...group.tasks.map((t) => `  #${t.id} ${t.title}`)]),
    ...(r.tasks.length ? [] : ["", "No finished task is in it."]),
    "",
    r.migrations.length
      ? `It changes the database: ${r.migrations.join(", ")}${r.undo ? `\nTaken back: ${r.undo}` : ""}`
      : r.from
        ? "It changes nothing in the database."
        : "Everything in it is new, the database too.",
    "",
    ...(r.putBy ? [] : ["What shows it's ready:"]),
    ...r.evidence.map((one) => `  ${one.ok ? "ok  " : one.holds ? "WAIT" : "note"} ${one.what}`),
    ...(r.history.length ? ["", ...r.history.slice(-8).map((e) => `${e.at.slice(0, 16)} ${e.what}`)] : []),
  ].join("\n");
}
