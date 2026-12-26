// a6g clean <team>: the worktrees its finished members left on this machine. Each is a whole checkout, with its own
// node_modules and build output. The watchdog removes those that plainly hold nothing (pruneWorktrees); what's left is here,
// each with what it holds, or why nothing would be lost by removing it.
//
//   a6g clean <team>            says so, and changes nothing
//   a6g clean <team> --remove   removes those that hold nothing, looking at each again just before
//
// Never one that holds something nobody else has, that a member or a task is still at, or that somebody marked to be kept;
// never the team's checkout, and never a branch.
import { statfsSync } from "node:fs";
import { loadTeam } from "../config.ts";
import { machineNames } from "../machine.ts";
import { readRegistry } from "../paths.ts";
import { platform } from "../platform/index.ts";
import { operatorOnly } from "../session.ts";
import { heldHere, type Task } from "../tasks/model.ts";
import { openStore } from "../tasks/store.ts";
import { parseArgs, quietGit } from "../util.ts";
import { branchOf, type FinishedWorktree, finishedHere, MERGED, noteKept, removeWorktree, workIn } from "./watchdog.ts";

const USAGE = "usage: a6g clean <team> [--remove] [--json]";

interface Judged {
  name: string;
  path: string;
  // Whether nothing is lost by removing it, and why, or what it holds.
  safe: boolean;
  why: string;
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;
// What's in a worktree and nowhere else, by name, so whoever reads it knows whether it matters. (A member's files: git
// starts nothing that's among them.)
const NAMED = 3;
function changesIn(path: string): string {
  const files = quietGit(path, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none")
    .split("\n")
    .filter(Boolean)
    .map((line) => line.replace(/^\s*\S{1,2}\s+/, ""));
  const more = files.length - NAMED;
  return `${plural(files.length, "file")} nobody committed: ${files.slice(0, NAMED).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}
function commitsIn(path: string): string {
  const only = quietGit(path, "log", "--format=%s", "HEAD", "--not", "--branches", "--remotes").split("\n");
  return `${plural(only.length, "commit")} no branch has, the last: ${only[0]}`;
}

export function judge(branch: string | undefined, { name, path, marked }: FinishedWorktree, tasks: Task[]): Judged {
  const kept = (why: string): Judged => ({ name, path, safe: false, why });
  if (marked) return kept("marked to be kept");
  const at = tasks.find((task) => task.status === "building" && heldHere(task.claim, path, machineNames()));
  if (at) return kept(`#${at.id} is still being built there`);
  const work = workIn(path, branch);
  if (work !== null && work !== MERGED)
    try {
      return kept(work.startsWith("uncommitted") ? changesIn(path) : work.startsWith("commits") ? commitsIn(path) : work);
    } catch {
      return kept(work);
    }
  const running = platform.workingIn(path);
  if (running.length)
    return kept(
      `${plural(running.length, "program")} still ${running.length === 1 ? "runs" : "run"} in it (process ${running.slice(0, NAMED).join(", ")})`
    );
  return { name, path, safe: true, why: work === MERGED ? `all it holds is merged into ${branch}, under other commits` : "its commits are on a branch" };
}

const freeGb = (path: string): number => {
  const { bavail, bsize } = statfsSync(path);
  return Math.round((bavail * bsize) / 1e9);
};

export async function clean(argv: string[]): Promise<number> {
  operatorOnly("clean");
  const { positional, options } = parseArgs(argv, { booleans: ["remove", "json"] });
  const [name] = positional;
  if (!name || positional.length > 1) {
    console.error(USAGE);
    return 2;
  }
  const entry = readRegistry(name);
  if (!entry) {
    console.error(`a6g clean: no team ${name} on this machine (a6g teams lists them)`);
    return 2;
  }
  // Read as the watchdog reads them, which writes nothing.
  const tasksNow = async (): Promise<Task[]> => {
    const store = await openStore({ name: entry.name, tasks: entry.tasks ?? loadTeam(entry.home, { strict: false }).tasks }, entry.run);
    try {
      return await store.tasks.all();
    } finally {
      await store.close();
    }
  };
  // A team whose tasks can't be read isn't cleaned: a task may be at work in one of these.
  let tasks: Task[];
  try {
    tasks = await tasksNow();
  } catch (error) {
    console.error(
      `a6g clean: ${name}'s tasks can't be read (${(error as Error).message.split("\n")[0]}), so which worktrees are still in use isn't known. Nothing was changed.`
    );
    return 1;
  }
  const branch = branchOf(entry);
  const found = finishedHere(entry).map((worktree) => judge(branch, worktree, tasks));
  const safe = found.filter((one) => one.safe);
  const holding = found.filter((one) => !one.safe);
  if (!options["remove"]) {
    if (options["json"]) {
      console.info(JSON.stringify({ team: name, worktrees: found }, null, 2));
      return 0;
    }
    if (!found.length) console.info(`${name} has no finished worktrees on this machine.`);
    if (safe.length) {
      console.info(`Nothing is lost by removing ${safe.length === 1 ? "this one" : `these ${safe.length}`}: a6g clean ${name} --remove`);
      for (const { path, why } of safe) console.info(`  ${path}\n    ${why}`);
    }
    if (holding.length) {
      console.info(`${safe.length ? "\n" : ""}Kept, since ${holding.length === 1 ? "it may hold" : "each may hold"} something:`);
      for (const { path, why } of holding) console.info(`  ${path}\n    ${why}`);
    }
    return 0;
  }

  const before = freeGb(entry.home);
  const removed: Judged[] = [];
  // What a member began in the meantime counts: the tasks and the worktree are read again before each goes.
  for (const one of safe) {
    const still = finishedHere(entry).find((worktree) => worktree.path === one.path);
    if (!still) continue;
    const now = judge(branch, still, await tasksNow());
    if (!now.safe) holding.push(now);
    else if (removeWorktree(entry, one.path)) removed.push(now);
    else holding.push({ ...now, safe: false, why: "git worktree remove refused it" });
  }
  const marked = new Set(finishedHere(entry).flatMap((worktree) => (worktree.marked ? [worktree.name] : [])));
  noteKept(entry.run, { kept: holding.filter((one) => !marked.has(one.name)).map((one) => `${one.name}: ${one.why}`), merged: [] });
  if (options["json"]) {
    console.info(JSON.stringify({ team: name, removed, kept: holding }, null, 2));
    return 0;
  }
  const free = freeGb(entry.home);
  console.info(
    removed.length
      ? `Removed ${plural(removed.length, "finished worktree")}. The disk has ${free} GB free${free > before ? `, and had ${before}` : ""}.`
      : `Nothing to remove: ${name} has no finished worktree that holds nothing.`
  );
  if (holding.length) {
    console.info(`Kept, since ${holding.length === 1 ? "it may hold" : "each may hold"} something:`);
    for (const { path, why } of holding) console.info(`  ${path}\n    ${why}`);
  }
  return 0;
}
