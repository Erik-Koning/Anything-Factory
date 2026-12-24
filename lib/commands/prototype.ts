// a6g task prototype: a few throwaway versions of a big bet before it's built, and the operator's pick
// (lib/tasks/prototype.ts).
//
//   prototype <id> want --why "…" [--versions 3]            the planner: hold the task, and say why it's worth it
//   prototype <id> start --idea "…"                         a builder, in its own worktree: the next version, its branch
//   prototype <id> done <n> --see "…" --walk <file>         the same, once it's committed: how to look at it, and what
//                                                           they met going through it (a line each: did -> saw)
//   prototype <id> pick <n>|none --why "…"                  the operator; the planner only writes down their answer
//   prototype <id> off --reason "…"                         the planner, before they're all in: no versions after all
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { leakRefusal, leaksInWorktree } from "../secrets.ts";
import { optionTaken } from "../tasks/answer.ts";
import { holdOf } from "../tasks/controls.ts";
import { multiMachine, pushTaskBranch } from "../tasks/machines.ts";
import { claimRefusal, CLAIMS, nowIso, OPERATOR, Refused, type Status, type Task, withEvent } from "../tasks/model.ts";
import {
  awaitsPrototype,
  BEGUN_MOST,
  handedIn,
  pickAnswer,
  type Prototype,
  readyToPick,
  versionBranch,
  versionNamed,
  VERSIONS,
} from "../tasks/prototype.ts";
import { update } from "../tasks/store.ts";
import { git, gitOk, type Options, text } from "../util.ts";
import { parseSteps } from "../walks.ts";
import type { Handler } from "./task.ts";

const BEFORE_BUILD: Status[] = ["triage", "proposed", "researching", "approved", "question", "blocked"];
const said = (options: Options, key: string, ask: string): string => {
  const value = text(options[key])?.trim();
  if (!value) throw new Refused(ask);
  return value;
};
const planners = (who: string, what: string): void => {
  if (who !== OPERATOR && who !== "planner") throw new Refused(`${what} is the planner's (or the operator's); you're the ${who}`);
};
const ownWorktree = (home: string): string => {
  const dir = git(process.cwd(), "rev-parse", "--show-toplevel");
  if (realpathSync(dir) === realpathSync(home)) throw new Refused("make it in your own worktree, not the team's checkout");
  return dir;
};
function stepsIn(file: string): { did: string; saw: string }[] {
  let words = "";
  try {
    words = readFileSync(resolve(file), "utf8");
  } catch {
    throw new Refused(`can't read ${file}`);
  }
  try {
    return parseSteps(words);
  } catch (error) {
    throw new Refused((error as Error).message);
  }
}

// Whether `tip` has work of `ref`'s that `base` doesn't: commits they share past where the work started, or the same
// changes made again under other ids (a rebase, a cherry-pick, or all of it squashed into one).
export function sharesWork(dir: string, tip: string, ref: string, base: string): boolean {
  const run = (args: string[], input?: string): string => {
    const out = spawnSync("git", args, { cwd: dir, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...(input === undefined ? {} : { input }) });
    return out.status === 0 ? out.stdout.trim() : "";
  };
  const shared = run(["merge-base", tip, ref]);
  if (shared === "") return false;
  if (!gitOk(dir, "merge-base", "--is-ancestor", shared, base)) return true;
  // Each change by what it does (git patch-id), whatever it's on.
  const changes = (words: string): string[] =>
    words
      ? run(["patch-id", "--stable"], `${words}\n`)
          .split("\n")
          .flatMap((line) => line.split(" ")[0] || [])
      : [];
  const each = (to: string): string[] => changes(run(["log", "-p", "--no-merges", "--no-color", "--no-ext-diff", "--format=commit %H", `${base}..${to}`]));
  const start = run(["merge-base", base, ref]);
  const theirs = new Set([...each(ref), ...(start ? changes(run(["diff", "--no-color", "--no-ext-diff", start, ref])) : [])]);
  return theirs.size > 0 && each(tip).some((id) => theirs.has(id));
}

export const prototype: Handler = async ({ home, team, store, who }, [id, step, which], options) => {
  if (!id) throw new Refused("which task? Give its number.");
  const task = await store.tasks.get(id.replace(/^#/, ""));
  if (!task) throw new Refused(`no task ${id}`);
  // Each change is made to the prototypes as they are when it's written, and refused once they're settled.
  const change = (what: string, fn: (p: Prototype, t: Task) => Prototype): Promise<Task> =>
    update(store.tasks, task.id, (t) => {
      if (!t.prototype) throw new Refused(`task ${t.id} has no prototypes; the planner asks for them: a6g task prototype ${t.id} want --why "…"`);
      if (t.prototype.picked) throw new Refused(`task ${t.id}'s prototypes are settled already (a6g task show ${t.id})`);
      return withEvent({ ...t, prototype: fn(t.prototype, t) }, who, what);
    });

  if (step === "want") {
    planners(who, "asking for prototypes");
    const why = said(options, "why", "say why it's worth it: --why \"<what's at stake, and how people could want it instead>\"");
    const want = options["versions"] === undefined ? VERSIONS.usual : Number(text(options["versions"]));
    if (!Number.isInteger(want) || want < VERSIONS.least || want > VERSIONS.most)
      throw new Refused(`--versions: from ${VERSIONS.least} to ${VERSIONS.most}`);
    if (!CLAIMS["builder"]?.includes(task.kind)) throw new Refused(`task ${task.id} is ${task.kind} work: prototypes are of what a builder builds`);
    if (task.group) throw new Refused(`task ${task.id} is in a group: a bet is built on its own (a6g task group ${task.id} off)`);
    await update(store.tasks, task.id, (t) => {
      if (t.prototype) throw new Refused(`task ${t.id} has prototypes already (a6g task show ${t.id})`);
      if (t.branch || !BEFORE_BUILD.includes(t.status))
        throw new Refused(`task ${t.id} is ${t.branch ? "already begun" : t.status}: prototypes come before the work is built`);
      return withEvent({ ...t, prototype: { want, why, by: who, at: nowIso(), versions: [] } }, who, `asked for ${want} prototypes: ${why}`);
    });
    console.info(
      `task ${task.id}: held for ${want} throwaway versions. Once it's approved, start a builder for each: "Make a prototype of task ${task.id}: a6g task prototype ${task.id} start", and the one idea it tries. The operator picks`
    );
    return 0;
  }
  const now = task.prototype;
  if (!now) throw new Refused(`task ${task.id} has no prototypes; the planner asks for them: a6g task prototype ${task.id} want --why "…"`);

  if (step === "start") {
    if (who !== "builder") throw new Refused(`a builder makes a version; you're the ${who}`);
    const worktree = ownWorktree(home);
    const idea = said(options, "idea", 'say what sets this version apart: --idea "…"');
    if (Number(git(worktree, "rev-list", "--count", `${team.branch}..HEAD`)) > 0)
      throw new Refused(`this worktree has commits ${team.branch} doesn't: a version starts from ${team.branch}`);
    // What stops a claim stops a version too (not approved, waiting for other work, the operator's pause): all but its
    // own hold, and others at work on the same files, since it never merges with theirs.
    const refusal = claimRefusal({ ...task, prototype: null, files: [], area: null }, who, await store.tasks.all(), holdOf(await store.controls.all()));
    if (refusal) throw new Refused(refusal);
    const after = await change(`began a prototype: ${idea}`, (p) => {
      if (handedIn(p).length >= p.want) throw new Refused(`task ${task.id} has the ${p.want} versions it asked for`);
      if (p.versions.length >= BEGUN_MOST) throw new Refused(`task ${task.id} has had ${p.versions.length} versions begun: it's the planner's to settle`);
      const n = (p.versions.at(-1)?.n ?? 0) + 1;
      return { ...p, versions: [...p.versions, { n, idea, branch: versionBranch(task.id, n, team.branchPrefix), at: nowIso() }] };
    });
    const mine = after.prototype?.versions.at(-1);
    console.info(
      `version ${mine?.n} of task ${task.id}. Your branch: git branch -m ${mine?.branch}\nMake it quickly, to be looked at and used: one idea, taken far enough to judge, with no tests and no polish. It never merges.\nThen go through it as the person it's for. Committed: a6g task prototype ${task.id} done ${mine?.n} --see "<how to run it, or where its pictures are>" --walk <a file, a line each: what you did -> what you saw>`
    );
    return 0;
  }

  if (step === "done") {
    if (who !== "builder") throw new Refused(`the builder that made it hands it in; you're the ${who}`);
    const worktree = ownWorktree(home);
    const version = now.versions.find((v) => String(v.n) === which);
    if (!version)
      throw new Refused(`task ${task.id} has no version ${which ?? "named"} (it has ${now.versions.map((v) => v.n).join(", ") || "none begun"})`);
    const see = said(options, "see", 'say how to look at it: --see "<the command that runs it, or where its pictures are>"');
    const walk = stepsIn(said(options, "walk", "go through it as the person it's for, and hand in what you met: --walk <file>, a line each: did -> saw"));
    const branch = git(worktree, "rev-parse", "--abbrev-ref", "HEAD");
    if (branch !== version.branch)
      throw new Refused(`you're on ${branch}, and version ${version.n} is ${version.branch}: git branch -m ${version.branch}`);
    if (git(worktree, "status", "--porcelain", "--untracked-files=normal") !== "") throw new Refused("commit your changes first, new files included");
    if (Number(git(worktree, "rev-list", "--count", `${team.branch}..HEAD`)) === 0) throw new Refused(`${branch} has nothing beyond ${team.branch}`);
    const found = leaksInWorktree(worktree, `${team.branch}..HEAD`);
    if (found.length) throw new Refused(leakRefusal(branch, found));
    const sha = git(worktree, "rev-parse", "HEAD");
    if (multiMachine(team)) {
      const problem = pushTaskBranch(worktree, team, branch);
      if (problem) throw new Refused(`${problem}; try again`);
    }
    const after = await change(`handed in version ${version.n} at ${sha.slice(0, 9)}`, (p) => ({
      ...p,
      versions: p.versions.map((v) => (v.n === version.n ? { ...v, in: nowIso(), sha, see, walk } : v)),
    }));
    const p = after.prototype ?? now;
    console.info(
      `task ${task.id}: version ${version.n} is in, ${handedIn(p).length} of ${p.want}${readyToPick(p) ? "; the planner puts them to the operator" : ""}`
    );
    return 0;
  }

  if (step === "pick") {
    planners(who, "recording the operator's pick");
    const answer = who === OPERATOR ? null : pickAnswer(task);
    if (who !== OPERATOR && !answer)
      throw new Refused(
        readyToPick(now)
          ? `which version is built is the operator's to say, and they haven't answered since the versions came in: a6g task status ${task.id} question --topic product --stakes high --confidence low --headline "Which version?" --options "Version 1: … | Version 2: … | None of them" --builds none --recommend "…" --reason "…"`
          : `which version is built is the operator's to say, once they're in (${handedIn(now).length} of ${now.want})`
      );
    const n = which === "none" ? null : handedIn(now).find((v) => String(v.n) === which)?.n;
    if (n === undefined)
      throw new Refused(
        `pick a version that's in (${
          handedIn(now)
            .map((v) => v.n)
            .join(", ") || "none yet"
        }), or none`
      );
    // What they answered, in their words: an option they took by its letter is read as the option.
    const key = answer && task.ask ? optionTaken(task.ask, answer) : null;
    const words = answer ? (key && task.ask?.options?.[key.charCodeAt(0) - 97]) || answer.text : "";
    const named = versionNamed(words);
    if (answer && named !== null && named !== n) throw new Refused(`the operator's answer names version ${named}: "${words.slice(0, 120)}"`);
    const why = answer ? `the operator answered: ${words.slice(0, 240)}` : said(options, "why", 'say what decided it: --why "…"');
    await change(n === null ? `picked none of the prototypes: ${why}` : `picked version ${n}: ${why}`, (p) => ({
      ...p,
      picked: { n, why, by: who, at: nowIso() },
    }));
    console.info(
      `task ${task.id}: ${n === null ? "none of them; it's built as it's written" : `version ${n}; it's built properly now, on the task's own branch`}${task.status === "approved" ? "" : ` (it's ${task.status}: it's claimed once it's approved)`}`
    );
    return 0;
  }

  if (step === "off") {
    planners(who, "calling prototypes off");
    if (!awaitsPrototype(task)) throw new Refused(`task ${task.id}'s prototypes are settled already (a6g task show ${task.id})`);
    const reason = said(options, "reason", 'say why: --reason "…"');
    // The versions stay named on the task, so their branches still never merge.
    await change(`called the prototypes off: ${reason}`, (p) => {
      if (who !== OPERATOR && (p.by === OPERATOR || readyToPick(p)))
        throw new Refused(
          p.by === OPERATOR ? "the operator asked for them: calling them off is theirs" : "they're in: what's built is the operator's to say now"
        );
      return { ...p, picked: { n: null, why: reason, by: who, at: nowIso(), off: true } };
    });
    console.info(`task ${task.id}: no prototypes; it's built as it's written`);
    return 0;
  }
  throw new Refused(
    `a6g task prototype ${task.id} want --why "…" | start --idea "…" | done <n> --see "…" --walk <file> | pick <n>|none --why "…" | off --reason "…"`
  );
};
