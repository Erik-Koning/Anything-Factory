// a6g merge <branch> [--closes 12,13] [--rebased-from <approved sha>] [--light] [--no-after] [--queue] [--next "<why>"]
//
// The only way into a team's integration branch. The planner runs it.
// --queue returns at once: the merge runs in the background, one at a time, and the planner is woken with the
// result (its next wake's context shows it too). Without --queue it runs in the foreground. --next queues it at the front
// of the line, or moves one that's queued there.
//
// 1. Lane: the branch's diff stays in the lane of the role its name belongs to (team.json roles.<role>.branch),
//    changes no protected path (team.json protect), and adds no symlink.
// 2. Approval: a branch whose role is in review.required needs a reviewer's approval of its exact tip (a6g verdict
//    review), or --rebased-from <the approved commit> when the tip is that same change rebased (git range-diff
//    finds every commit unchanged). A branch that removes lines matching review.removedPattern (an assertion) needs
//    one too.
// 3. Merges in a scratch worktree (.a6g/run/merge) and runs the full gate there, under the gate semaphore.
// 4. Fast-forwards the integration branch and closes the tickets (--closes and the number in the branch name).
//    On a team that merges through its repository's host (team.json merge.through), a pull request there does that
//    instead, once the checks it names pass on that exact commit (lib/connect/land.ts).
// 5. Outside the merge lock, under the app lock: the team's afterMerge command (rebuild, restart, recheck), with
//    BEFORE and AFTER (the commits the branch moved between) and A6G_LIGHT=1 / JOURNEYS=0 with --light.
// Any git command that fails refuses the merge. Nothing merges while the operator has paused the team.
// Exit codes: 0 merged, 2 refused (lane, approval or state), 3 conflict, 4 gate failed, 75 timed out waiting for the
// merge lock (one holder kept it for two hours) or a gate slot (nothing ran; queue it again).
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { cantUndo } from "../release.ts";
import { signedOnly } from "../app.ts";
import { genuine, UNSIGNED } from "../attest.ts";
import { alone, bringDown, migrationProblem } from "../branch-env.ts";
import { namesOf, notRebased, removedLines, reviewRequired } from "../branches.ts";
import { mapOf, missingChecks } from "../checks.ts";
import { channels } from "../channels.ts";
import { chatChannels } from "../connect/chat.ts";
import { ciFilesIn } from "../connect/ci.ts";
import { rulesIn } from "../connect/incoming.ts";
import { catchUp, land, mergedEarly, mergedInto, mergedThere, rulesRefusal, takeIn } from "../connect/land.ts";
import { type Host, HostProblem } from "../connect/hosts.ts";
import { codeFollows } from "../dispatch.ts";
import { DISPATCHER, kick } from "../dispatcher.ts";
import type { Handoffs } from "../handoffs.ts";
import { noteAppBuild } from "../app-build.ts";
import { factoryPath, factoryWrite, roleForBranch, type Team, throughHost } from "../config.ts";
import { outsideLane } from "../lanes.ts";
import { FLAGS_FILE, readFlags } from "../flags.ts";
import { HARNESS_FILE, readHarness } from "../harness.ts";
import { acquire, inLine, TIMED_OUT, withLock } from "../lock.ts";
import { type Gated, gated, goesAlone, noteAlone, noteTogether, type Passed, type Ready, readTogether, stacked, type Step } from "../merge-gate.ts";
import { entryOf, FACTORY_ROOT, readRegistry, stateDir, workDir } from "../paths.ts";
import { platform } from "../platform/index.ts";
import { UNBOXED } from "../sandbox/boxed.ts";
import { type GateBox, openGate } from "../sandbox/gate.ts";
import { leakRefusal, leaksInRange } from "../secrets.ts";
import { inTeam, teamSession } from "../session.ts";
import { holdLead, type LeadHold } from "../lead.ts";
import { isThisMachine, machineName } from "../machine.ts";
import { keptCopy } from "../organisation.ts";
import { isTest, securityFiles } from "../blast.ts";
import { branchRef, integrationDiverged, isLead, leadName, pushIntegration, remoteHolds, remoteOf } from "../tasks/machines.ts";
import { setAside } from "../takeover.ts";
import { heldWords, isHeld, MERGE, nowIso, type Risk, ticketOf, type Task, WITHHELD } from "../tasks/model.ts";
import { uriTrouble } from "../tasks/mongoUri.ts";
import { looksLikeVersion, thrownAway } from "../tasks/prototype.ts";
import { sharesWork } from "./prototype.ts";
import { changesRequested, closeMerged, openTeamStore, sendBackToRebase } from "../tasks/ops.ts";
import { runner } from "../runner.ts";
import { noteTrail } from "../trail.ts";
import { hash, list, localTime, onDisk, parseArgs, quietly, readJson, text as optionText, writeJson } from "../util.ts";
import { clearQueued, dropCutOff, fileFromGate, keepCutOff, markLanded, markQueued, pendingDir, queuedAs, queuedAt, verifyAfterMerge } from "../verify.ts";
import { journeyProofFor } from "./e2e.ts";
import {
  allowanceOf,
  allowed,
  CODE,
  fewerTests,
  holdsJourneyTest,
  importsRunner,
  listSuite,
  type Listing,
  manifestNarrowing,
  narrowingAdded,
  SUITE_MENTIONS,
  testLaneProblems,
} from "./harness.ts";
import { alertChannels, pruneWorktrees } from "./watchdog.ts";

// What a merge left in .a6g/run/state/merges/<branch>.json, and a reviewer's verdict in state/reviews/ (the security
// reviewer's, in state/security/).
export interface MergeRecord {
  branch: string;
  result: string;
  message: string;
  sha: string;
  at: string;
}
export interface Verdict {
  kind: string;
  name: string;
  verdict: string;
  sha: string;
  // How much the reviewer judged the change could break (review approvals since 0.4.0).
  risk?: string;
  // The reviewer sent the branch on to the security reviewer (a6g verdict review … approve --security).
  security?: boolean;
  note: string;
  by: string;
  at: string;
}
type Recorder = (result: string, message: string, sha?: string) => void;

export const usage = 'a6g merge <branch> [--closes 12,13] [--rebased-from <approved sha>] [--light] [--no-after] [--queue] [--next "<why it goes first>"]';

const MERGE_OPTIONS = { booleans: ["queue", "light", "no-journeys", "no-after", "skip-after", "push"], repeat: ["closes"] };

// How long a merge waits for a lock: the merge lock and the app lock two hours, a gate slot one. For the merge lock that's
// two hours of one holder keeping it: while others merge ahead of it, it keeps its place. A6G_MERGE_WAIT_MIN sets all three
// (the tests use it).
const waitMin = (minutes: number): number => Number(process.env.A6G_MERGE_WAIT_MIN) || minutes;

const PASSED_ALREADY = "it passed the gate with the one before it";

// How often a waiting merge tries its branch against the integration branch, which moves with every merge ahead of it.
const TRY_EVERY_MS = 15_000;

// Diffs and listings can be large; past this, git's output is cut off, and the merge is refused rather than checked
// on part of it.
const MAX_BUFFER = 256 * 1024 * 1024;

// The task a scaffolder's branch is named for, or why the branch can't merge (teams with a task graph). What the branch
// may change comes from its task's kind, so it has to name a task of its own that's approved and still open: named
// for none, or for one that's finished, it would take the widest lane there is.
const OPEN: readonly string[] = ["approved", "building", "review", "blocked", "question"];
async function ownTask(team: Team, run: string, home: string, branch: string): Promise<Task | string> {
  const id = ticketOf(branch, team.branchPrefix);
  if (!id)
    return `${branch} isn't named for a task (a6g task claim names a scaffolder's branch, ${team.branchPrefix}/s<task>-…), and what a scaffolder's branch may change comes from its task's kind`;
  let task: Task | null;
  try {
    const store = await openTeamStore(team, run, home);
    try {
      task = await store.tasks.get(id);
    } finally {
      await store.close();
    }
  } catch (error) {
    return `the team's tasks couldn't be read (${(error as Error).message.split("\n")[0] ?? ""}), so what ${branch} may change isn't known; nothing was merged, queue it again`;
  }
  if (!task) return `${branch} is named for task ${id}, and there's no such task: what a scaffolder's branch may change comes from its task's kind`;
  if (!OPEN.includes(task.status))
    return `${branch} is named for task ${id}, which is ${task.status}: a scaffolder's branch merges for its own approved, open task`;
  if (task.branch && task.branch !== branch)
    return `${branch} is named for task ${id}, which was submitted as ${task.branch}: a scaffolder's branch merges for its own task`;
  return task;
}

// Why the work on `branch` may not merge though a reviewer passed it: its task's approval doesn't stand (model.ts
// WITHHELD), whichever machine built it. Null when it may, and for a team that asks nothing more of an approval. Throws
// Unread where that can't be told.
async function notApproved(team: Team, run: string, home: string, branch: string): Promise<string | null> {
  if (team.tasks.store !== "mongo" || (!keptCopy(run) && !signedOnly())) return null;
  const id = ticketOf(branch, team.branchPrefix);
  try {
    const store = await openTeamStore(team, run, home);
    try {
      return (await store.tasks.all()).find((t) => (t.id === id || t.branch === branch) && t[WITHHELD])?.[WITHHELD] ?? null;
    } finally {
      await store.close();
    }
  } catch (error) {
    throw new Unread(`${unreadWords(error)}, so whether ${branch} was approved isn't known; queue it again`);
  }
}

// What only a person can settle there, on this Mac and through each channel the operator connected.
async function tellOperator(team: Team, run: string, text: string): Promise<void> {
  console.info(`merge: told the operator: ${text}`);
  platform.notify(team.title, text);
  for (const said of await alertChannels(
    [...channels(), ...chatChannels(team.name)],
    run,
    `landing-${hash(text)}`,
    `[${team.title}] a merge waits for a person`,
    text,
    team.name
  ))
    console.info(`merge: ${said}`);
}

// The task a branch is named for, for the words of its pull request; null when there's none, or none that reads now.
async function taskOf(team: Team, run: string, home: string, branch: string): Promise<{ id: string; title: string } | null> {
  const id = ticketOf(branch, team.branchPrefix);
  if (team.board.type !== "tasks" || !id) return null;
  try {
    const store = await openTeamStore(team, run, home);
    try {
      const task = await store.tasks.get(id);
      return task ? { id, title: task.title } : null;
    } finally {
      await store.close();
    }
  } catch {
    return null;
  }
}

// Whether code, not the planner, acts on a merge's result: where the team's map gives it what follows (a branch to rebase,
// a merge to try again, a line for the log), waking the planner to read of it is a turn spent on nothing. Only for a
// result with nothing else to say: a push that failed, a task left open or an after-merge command that failed is the
// planner's to hear at once.
const FOLLOWS: Record<string, string> = { merged: "merge.landed", conflict: "merge.conflict", "timed-out": "merge.timedout" };
function codeHears(home: string, team: Team, result: string, task: string | undefined): boolean {
  const event = FOLLOWS[result];
  if (!event || !task) return false;
  try {
    const map = mapOf(home, team);
    return map !== null && codeFollows(map, event, task);
  } catch {
    return false;
  }
}

export { removedLines };

// A name a branch adds that a Mac's disk takes for one that's there under another spelling, a file or a folder on the
// way to it, or null: a checkout there would write the one over the other. `now`: what the integration branch has, but
// for what this one takes away.
export function sameOnDisk(added: string[], now: string[]): { path: string; other: string } | null {
  const names = (path: string): string[] => path.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/"));
  const there = new Map<string, string>();
  for (const path of now) for (const name of names(path)) there.set(onDisk(name), name);
  for (const path of added)
    for (const name of names(path)) {
      const key = onDisk(name);
      const other = there.get(key);
      if (other !== undefined && other !== name) return { path: name, other };
      there.set(key, name);
    }
  return null;
}

// Why a symlink a branch adds or changes can't merge, or null. Members' branches merge none: a link can point a
// path the lane allows at the factory's files, or anywhere outside the checkout.
export function symlinkProblem(team: Team, role: string, path: string, target: string): string | null {
  const resolved = posix.normalize(posix.join(posix.dirname(path), target));
  if (role !== "planner") return `${path} is a symlink (to ${target}); branches from the ${role} don't merge symlinks`;
  if (factoryPath(path) || factoryPath(resolved) || factoryWrite(team, role, resolved))
    return `${path} is a symlink into the factory's own files (${target})`;
  if (posix.isAbsolute(target) || resolved === ".." || resolved.startsWith("../")) return `${path} is a symlink outside the checkout (${target})`;
  return null;
}

class GitFailed extends Error {}
// The team's tasks couldn't be read just then, where what they say decides whether a branch may merge.
class Unread extends Error {}
// The login session a queued merge runs in is over, so it can't read the team's tasks and no browser starts in it: nothing it
// finds from then on says anything of its branch.
class SessionOver extends Error {}
const sessionOver = (team: Team): string | null =>
  process.env.A6G_MERGE_QUEUED && team.board.type === "tasks" && team.tasks.store === "mongo" ? uriTrouble() : null;
const unreadWords = (error: unknown): string => `the team's tasks couldn't be read (${(error as Error).message.split("\n")[0] ?? ""})`;
// Who queues merges: the planner, and the factory's own code where the team's map gives it that (lib/dispatcher.ts).
const MERGERS = ["planner", DISPATCHER];

// Where other machines stand by to lead (team.json tasks.standby): this one's hold on the lead for one piece of work
// (lib/lead.ts), null for a team without that, or why it can't merge. A process that began under a lease acts under no
// other, so one that slept through a change of lead merges nothing when it wakes.
const leadOf = (team: Team, run: string, home: string): Promise<LeadHold | string | null> => holdLead(team, () => openTeamStore(team, run, home));
// Asked again right before each step that settles the merge: why it may not, or null. A store that doesn't answer is a
// reason too.
const stillLeads = async (lead: LeadHold | null): Promise<string | null> => (await lead?.lost())?.why ?? null;

// Why this machine merges nothing: another leads, or it holds the lead itself and hasn't finished taking over.
const notHere = (team: Parameters<typeof leadName>[0]): string =>
  isThisMachine(leadName(team), team.name)
    ? `${machineName()} hasn't finished taking the team over, so it merges nothing yet: a6g status says why`
    : `merges happen on the team's lead machine, ${leadName(team)}`;

// a6g merge --push: the lead, once the remote takes pushes again after a merge whose push failed. It pushes the
// integration branch and closes the tasks those merges were holding open.
async function pushWaiting(): Promise<number> {
  if (inTeam() && !MERGERS.includes(process.env.A6G_ROLE ?? "")) {
    console.error("merge: only the planner merges");
    return 2;
  }
  const { home, team, run } = teamSession();
  if (!isLead(team)) {
    console.error(`merge: ${notHere(team)}`);
    return 2;
  }
  const lead = await leadOf(team, run, home);
  if (typeof lead === "string") {
    console.error(`merge: ${lead}`);
    return 2;
  }
  const unpushed = join(run, "unpushed.json");
  const waiting = readJson<{ ids: string[]; branch: string; sha: string; tip: string; rebasedFrom?: string }[]>(unpushed, []);
  const pushed = throughHost(team) ? { ok: true, said: null } : pushIntegration(home, team);
  if (!pushed.ok) {
    console.error(`merge: ${(await stillLeads(lead)) ?? pushed.said}`);
    return 1;
  }
  const closed: string[] = [];
  if (waiting.length && team.board.type === "tasks") {
    const store = await openTeamStore(team, run, home);
    try {
      for (const merge of waiting) {
        const result = await closeMerged(store, merge.ids, { ...merge, journeyProof: journeyProofFor(home, team), names: namesOf(home, merge) });
        closed.push(...result.closed);
        for (const why of result.skipped) console.error(`merge: ${why}`);
      }
    } finally {
      await store.close();
    }
  }
  rmSync(unpushed, { force: true });
  console.info(`merge: ${pushed.said ?? `${team.branch} needs no push`}.${closed.length ? ` Closed: ${closed.join(" ")}.` : ""}`);
  return 0;
}

// A queued run clears its own queue mark however it ends (refused, timed out, thrown), so the check after merges never
// waits for a merge that's over (lib/verify.ts).
export async function run(argv: string[]): Promise<number> {
  // No member in a container merges, so nothing here runs in one but what openGate starts.
  for (const name of Object.keys(UNBOXED)) delete process.env[name];
  const mark = process.env.A6G_MERGE_QUEUED ? process.env.A6G_MERGE_MARK : undefined;
  try {
    return await merge(argv);
  } finally {
    if (mark) {
      clearQueued(mark);
      // Asked for once: one that ended before its turn (refused, or the team paused) doesn't go first the next time.
      rmSync(mark.replace(/\.json$/, ".next"), { force: true });
    }
  }
}

async function merge(argv: string[]): Promise<number> {
  const { positional, options } = parseArgs(argv, MERGE_OPTIONS);
  const branch = positional[0];
  if (!branch && options["push"] === true) return pushWaiting();
  if (!branch) {
    console.error(`usage: ${usage}`);
    return 2;
  }
  // --closes 12,13, --closes 12 --closes 13, or --closes 12 13 (the numbers after it).
  const closes = [...list(options["closes"]), ...positional.slice(1)].flatMap((value) => String(value).split(/[,\s#]+/)).filter((n) => /^\d+$/.test(n));
  if (inTeam() && !MERGERS.includes(process.env.A6G_ROLE ?? "")) {
    console.error("merge: only the planner merges");
    return 2;
  }
  const began = nowIso();
  const { home, team, run: runDir } = teamSession();
  // Git merges as the operator, over a branch's files, which may bring the repository's own hooks (core.hooksPath
  // .husky). Without the sandbox they run as they always did: the gate runs the same branch's code here the moment
  // after. With it that code runs in a container, so no hook of the branch's runs outside one.
  if (team.sandbox) Object.assign(process.env, quietly());
  const state = stateDir(home);
  const safe = branch.replaceAll("/", "_");
  const recordFile = join(state, "merges", `${safe}.json`);
  mkdirSync(join(state, "merges"), { recursive: true });

  // The record is kept here and always written whole: the planner's context hook moves a record it has shown to
  // <branch>.seen.json at any moment, so it's never read back.
  const kept: { last: MergeRecord | null } = { last: null };
  const record: Recorder = (result, message, sha = "") => {
    kept.last = { branch, result, message, sha, at: new Date().toISOString() };
    writeJson(recordFile, kept.last);
    appendFileSync(join(state, "merges.log"), `${localTime()} ${branch} ${result} ${message}\n`);
    if (runDir && result !== "queued")
      noteTrail(team, runDir, { does: `merge.${result}`, who: `code:${MERGE}`, target: `branch ${branch}`, commit: sha || null });
  };
  // The team's planner at this moment: read each time something is said to it, since the check after merges can run
  // for an hour and a planner restarted meanwhile is retired, and would run the team beside the new one if woken.
  const plannerNow = (): string =>
    runDir && existsSync(join(runDir, "planner-thread")) ? readFileSync(join(runDir, "planner-thread"), "utf8").trim() : "";
  // A queued merge wakes the planner once, with the whole result.
  const wake = (clean: boolean) => {
    const last = kept.last;
    if (!process.env.A6G_MERGE_QUEUED || !runDir || !last) return;
    if (clean && codeHears(home, team, last.result, ticketOf(branch, team.branchPrefix))) return;
    const planner = plannerNow();
    if (planner) runner.message(planner, `merge-queue: ${branch} ${last.result}${last.sha ? ` at ${last.sha}` : ""}. ${last.message}`.trim());
  };

  // Belt and braces with the guard: while the operator has paused the team, nothing merges.
  if (inTeam() && runDir && existsSync(join(runDir, "paused"))) {
    record("refused", "the operator paused the team; nothing merges until they resume it (a6g resume)");
    console.error("merge: the operator paused the team; nothing merges until they resume it");
    return 2;
  }

  // A team on several machines merges only on its lead, the always-on machine (lib/tasks/machines.ts).
  if (!isLead(team)) {
    record("refused", `${notHere(team)}; this is ${machineName()}`);
    console.error(`merge: ${notHere(team)}`);
    return 2;
  }

  // The queued run itself (A6G_MERGE_QUEUED) merges in the foreground, whatever form of --queue it was given.
  const queue = options["queue"];
  // To the front of the line (--next): it's queued like any other, or it waits in the line already and moves up.
  const next = options["next"];
  const why = optionText(next)?.trim();
  if (next !== undefined && !why) {
    console.error(`merge: say why it goes before what has waited longer: a6g merge ${branch} --next "<why>"`);
    return 2;
  }
  const queueing = Boolean(why) || (queue !== undefined && !["false", "0", "no"].includes(String(queue)) && !process.env.A6G_MERGE_QUEUED);
  const nextFile = join(pendingDir(state), `${safe}.next`);
  // Who asked for it goes in the trail, and the rule of the team's map when code did (lib/dispatcher.ts): what comes of it
  // is the merge queue's own doing.
  const asked = (does: string): void => {
    if (!runDir) return;
    const rule = process.env.A6G_ROLE === DISPATCHER ? process.env.A6G_RULE : undefined;
    const tip = spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: home, encoding: "utf8" }).stdout.trim();
    noteTrail(team, runDir, { does, target: `branch ${branch}`, detail: rule ? `by the rule ${rule}` : null, commit: tip || null });
  };
  if (!process.env.A6G_MERGE_QUEUED) asked(queueing ? "merge.queued" : "merge.asked");
  if (why) {
    mkdirSync(pendingDir(state), { recursive: true });
    writeFileSync(nextFile, `${why}\n`);
    appendFileSync(join(state, "merges.log"), `${localTime()} ${branch} next ${why}\n`);
    if (queuedAt(state, safe) !== null) {
      console.info(`merge: ${branch} waits in the line already, and goes to the front of it: after the merge under way, before the rest.`);
      return 0;
    }
  }
  if (queueing) {
    const at = argv.findIndex((arg) => /^--next(=.*)?$/.test(arg));
    const rest = argv.filter((arg, i) => !/^--queue(=.*)?$/.test(arg) && (at < 0 || (i !== at && !(i === at + 1 && argv[at] === "--next"))));
    const log = openSync(join(state, "merges", `${safe}.log`), "w");
    const mark = join(pendingDir(state), `${safe}.json`);
    const child = spawn(process.execPath, [entryOf(FACTORY_ROOT), "merge", ...rest], {
      cwd: home,
      detached: true,
      stdio: ["ignore", log, log],
      env: { ...process.env, A6G_MERGE_QUEUED: "1", A6G_MERGE_MARK: mark },
    });
    // Marked as queued until it finishes, so the check after merges waits for the last of a burst (lib/verify.ts).
    if (child.pid) markQueued(mark, child.pid, rest);
    dropCutOff(state, safe);
    child.unref();
    closeSync(log);
    console.info(`merge: ${branch} queued. The result comes as a message and in your next wake's context; the log is .a6g/run/state/merges/${safe}.log.`);
    return 0;
  }

  // The check after merges (lib/verify.ts): a queued merge, however it ends, runs one that's due, since a merge before
  // it may have left its check to this one; and a merge that landed marks one due.
  const check = async (merged: boolean): Promise<void> => {
    if (!process.env.A6G_MERGE_QUEUED || !runDir) return;
    try {
      await verifyAfterMerge(home, team, runDir, branch, {
        merged,
        wake: (text) => {
          const planner = plannerNow();
          return planner && runner.message(planner, text);
        },
      });
    } catch (error) {
      console.error(`merge: the check after merges failed: ${(error as Error).message}`);
    }
  };

  // While it waits, its branch is tried again each time the integration branch moves. One that conflicts by now can't merge
  // whatever its turn, so it goes to the front to be told: that takes seconds, and its builder has the rest of the wait
  // to rebase it in. It used to hear at its turn, up to two hours later.
  let [tried, triedAt] = ["", 0];
  const conflicts = (): boolean => {
    if (Date.now() - triedAt < TRY_EVERY_MS) return false;
    triedAt = Date.now();
    const at = spawnSync("git", ["rev-parse", `refs/heads/${team.branch}`, `refs/heads/${branch}`], {
      cwd: home,
      encoding: "utf8",
    });
    if (at.status !== 0 || at.stdout === tried) return false;
    tried = at.stdout;
    const [into = "", tip = ""] = at.stdout.trim().split("\n");
    // 1 says they conflict; anything else past 0, that this git couldn't try.
    return spawnSync("git", ["merge-tree", "--write-tree", into, tip], { cwd: home, stdio: "ignore" }).status === 1;
  };
  // One that passed the gate along with a merge before it (lib/merge-gate.ts) lands before anything else moves the branch.
  const passedAlready = (): boolean => {
    const its = readTogether(state)?.passed.find((one) => one.branch === branch);
    if (!its) return false;
    const at = spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: home, encoding: "utf8" });
    return at.stdout.trim() === its.tip;
  };
  const came = Date.now();
  let ahead: string | null = null;
  const line = (first: boolean): Promise<(() => void) | null> =>
    acquire(home, "merge", {
      slots: 1,
      waitMin: waitMin(120),
      moving: true,
      holder: `merge ${branch}`,
      onWait: (text) => console.error(`merge: ${text}`),
      first,
      // Before those asked for next since it came.
      ...(first && ahead === PASSED_ALREADY ? { since: came } : {}),
      ...(first
        ? {}
        : {
            stopWhen: () => {
              ahead ??= passedAlready()
                ? PASSED_ALREADY
                : existsSync(nextFile)
                  ? "asked for next"
                  : conflicts()
                    ? `conflicts with ${team.branch} by now`
                    : null;
              return ahead !== null;
            },
          }),
    });
  let release = await line(existsSync(nextFile));
  if (!release && ahead) {
    console.error(`merge: ${branch} goes to the front of the line: ${ahead}`);
    release = await line(true);
  }
  // Several passed the gate together, and each moves up when it sees that: this one may have before one that lands first.
  for (let tries = 0; release && tries < 20 && earlierToLand(home, team, state, branch); tries++) {
    release();
    await new Promise((done) => setTimeout(done, 1000));
    ahead = PASSED_ALREADY;
    release = await line(true);
  }
  rmSync(nextFile, { force: true });
  if (!release) {
    record("timed-out", `another merge held the merge lock for ${waitMin(120)} min; nothing was merged, queue it again`);
    console.error(`merge: another merge held the merge lock for ${waitMin(120)} min; nothing was merged`);
    wake(true);
    kick(inTeam() ? team.name : undefined);
    await check(false);
    return TIMED_OUT;
  }
  const light = Boolean(options["light"] || options["no-journeys"]);
  let code: number;
  let before: string | null = null;
  // Whether the merge did all it had to, whatever its result: pushed and its tasks closed, or its task sent back.
  let clean = false;
  try {
    const over = sessionOver(team);
    if (over) throw new SessionOver(over);
    ({
      code,
      before = null,
      clean = false,
    } = await mergeLocked({
      home,
      team,
      run: runDir,
      branch,
      closes,
      rebasedFrom: optionText(options["rebased-from"]),
      record,
      safe,
      state,
      began,
      onLanded: (commit) => {
        const mark = process.env.A6G_MERGE_QUEUED && !light ? process.env.A6G_MERGE_MARK : undefined;
        if (mark) markLanded(mark, { branch, commit });
      },
    }));
  } catch (error) {
    // Cut off, not refused: every branch behind it would be refused too, one after the other, for whoever queued them to
    // queue again. The watchdog of the next login session does that.
    const over = error instanceof SessionOver ? error.message : error instanceof Unread ? sessionOver(team) : null;
    if (over) {
      keepCutOff(state, safe, { branch, args: argv, at: queuedAt(state, safe) || began });
      appendFileSync(
        join(state, "merges.log"),
        `${localTime()} ${branch} again its login session ended; it goes back in the line once somebody is signed in\n`
      );
      console.error(`merge: ${over}. Nothing was merged; ${branch} goes back in the line by itself`);
      return TIMED_OUT;
    }
    if (!(error instanceof GitFailed || error instanceof Unread)) {
      // Nobody waits on a queued merge, so one that breaks says so before it ends, unless it had its result already.
      if (process.env.A6G_MERGE_QUEUED && !kept.last) record("refused", `the merge broke off: ${(error as Error).message.split("\n")[0] ?? ""}`);
      wake(false);
      kick(inTeam() ? team.name : undefined);
      throw error;
    }
    record("refused", `${error.message}; nothing was merged`);
    console.error(`merge: ${error.message}; nothing was merged`);
    code = 2;
  } finally {
    release();
  }

  // Its own environment is done with.
  if (code === 0)
    try {
      const down = await alone(home, `merge ${branch}`, 2, () => bringDown({ home, team, run: runDir }, branch));
      if (down) console.info(`merge: ${branch}'s environment is down: the branch merged`);
      else if (down === null) console.info(`merge: another branch's environment is going up or down; the watchdog takes ${branch}'s down after it`);
    } catch (error) {
      console.error(`merge: ${(error as Error).message}`);
    }

  if (code === 0 && team.afterMerge && !options["no-after"] && !options["skip-after"]) {
    const after = spawnSync("git", ["rev-parse", "HEAD"], { cwd: home, encoding: "utf8" }).stdout.trim();
    const output: string[] = [];
    let busy = false;
    const status = await withLock(home, "app", ["sh", "-c", team.afterMerge], {
      slots: 1,
      waitMin: waitMin(120),
      cwd: home,
      // A6G_APP_LOCK: the command holds the app lock, so the checks it runs (a6g pages, a6g e2e) don't wait on it.
      env: { BEFORE: before ?? "", AFTER: after, A6G_LIGHT: light ? "1" : "0", JOURNEYS: light ? "0" : "1", A6G_APP_LOCK: "held" },
      stdio: ["ignore", "pipe", "pipe"],
      onOutput: (chunk) => {
        process.stdout.write(chunk);
        output.push(String(chunk));
      },
      onTimeout: () => (busy = true),
    });
    const summary = output
      .join("")
      .split("\n")
      .filter((line) => /^(journeys|after|pages):/.test(line))
      .slice(-3)
      .join(" ");
    if (busy || status !== 0) clean = false;
    if (!busy) noteAppBuild(home, status === 0, after);
    const outcome = busy ? `didn't run, the app lock stayed busy for ${waitMin(120)} min` : status === 0 ? "ok" : `FAILED, exit ${status}`;
    const last = kept.last;
    if (last) {
      kept.last = { ...last, message: `${last.message} after merge: ${outcome} ${summary}`.trim() };
      writeJson(recordFile, kept.last);
    }
  }
  wake(clean);
  // The queue runs where the planner does, which can read a checkout the launchd watchdog can't (~/Documents).
  if (process.env.A6G_MERGE_QUEUED) {
    const entry = readRegistry(team.name);
    try {
      if (entry && entry.home === home) pruneWorktrees(entry);
    } catch (error) {
      console.error(`merge: pruning finished worktrees failed: ${(error as Error).message}`);
    }
    // The pages and the suite on the merged result. A light merge, or one that didn't land, marks no check due, and
    // still runs one an earlier merge left. Whether the app came back up after an after-merge command that failed is
    // the check's to find: it asks the app first.
    kick(inTeam() ? team.name : undefined);
    await check(code === 0 && !light);
  }
  return code;
}

// Whether the integration branch holds what `tree` does, but for the planner's own files, which merge without a gate.
function holdsTree(home: string, team: Team, tree: string, ref: string): boolean {
  const moved = spawnSync("git", ["diff", "--name-only", "--no-renames", "-z", tree, ref], { cwd: home, encoding: "utf8", maxBuffer: MAX_BUFFER });
  return moved.status === 0 && !outsideLane(team, "planner", moved.stdout.split("\0").filter(Boolean)).length;
}
// Of those that passed the gate together with `branch`, whether one that lands before it is still queued and hasn't had its
// turn: taken out of turn, `branch` would find another tree than the gate saw.
function earlierToLand(home: string, team: Team, state: string, branch: string): boolean {
  const { at, passed } = readTogether(state) ?? { at: "", passed: [] };
  const mine = passed.findIndex((one) => one.branch === branch);
  const next = passed.findIndex((one) => holdsTree(home, team, one.from, `refs/heads/${team.branch}`));
  const its = next < mine && next >= 0 ? passed[next]?.branch.replaceAll("/", "_") : undefined;
  if (!its || queuedAt(state, its) === null) return false;
  const had = [".json", ".seen.json"].some((end) => (readJson<MergeRecord | null>(join(state, "merges", `${its}${end}`), null)?.at ?? "") > at);
  return !had;
}

async function mergeLocked({
  home,
  team,
  run,
  branch,
  closes,
  rebasedFrom,
  record,
  safe,
  state,
  began,
  onLanded,
  trying = false,
}: {
  home: string;
  team: Team;
  run: string;
  branch: string;
  closes: string[];
  rebasedFrom: string | undefined;
  record: Recorder;
  safe: string;
  state: string;
  // When whoever asked for this merge did: a hold on its task set since stops it.
  began: string;
  onLanded: (commit: string) => void;
  // Only whether it would come as far as the gate, for a merge ahead of it: nothing is recorded, sent back or merged.
  trying?: boolean;
}): Promise<{ code: number; before?: string; clean?: boolean; ready?: Ready }> {
  const g = (...args: string[]) => spawnSync("git", args, { cwd: home, encoding: "utf8", maxBuffer: MAX_BUFFER });
  // The output of a git command that has to work; anything else (an error, an exit code, output past the buffer)
  // refuses the merge, rather than checking nothing.
  const raw = (...args: string[]): string => {
    const result = g(...args);
    if (result.error || result.status !== 0)
      throw new GitFailed(`git ${args.join(" ")} failed: ${(result.error?.message ?? result.stderr ?? "").trim().split("\n")[0] ?? ""}`.trim());
    return result.stdout;
  };
  const out = (...args: string[]): string => raw(...args).trim();
  const commit = (ref: string): string | null => {
    const result = g("rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`);
    return result.status === 0 ? result.stdout.trim() : null;
  };
  // Until it lands, a refusal, a conflict or a failed gate says nothing once the login session is over: the tasks can't be
  // read, nor any sent back, and no browser starts. All of it is asked again in the next session.
  let settled = false;
  const fail = (code: number, result: string, message: string) => {
    const over = settled ? null : sessionOver(team);
    if (over) throw new SessionOver(over);
    if (trying) return { code };
    record(result, message);
    console.error(`merge: ${message}`);
    return { code };
  };
  const integration = team.branch;
  // The branch's task goes back to be claimed and rebuilt (a conflict, a secret), on whichever machine claims it: the
  // branch is on the remote. What's said of it, to end the refusal.
  let wentBack = false;
  const sentBack = async (rebuild?: string): Promise<string> => {
    const id = ticketOf(branch, team.branchPrefix);
    if (trying || team.board.type !== "tasks" || !id) return "";
    try {
      const store = await openTeamStore(team, run, home);
      try {
        const why = await sendBackToRebase(store, id, { branch, integration, ...(rebuild ? { rebuild } : {}) });
        wentBack = !why;
        return why ? ` (task ${id} wasn't sent back: ${why})` : `; task ${id} went back to be claimed and ${rebuild ? "rebuilt" : "rebased"}`;
      } finally {
        await store.close();
      }
    } catch (error) {
      return ` (task ${id} couldn't be sent back: ${(error as Error).message})`;
    }
  };
  // The host's checks failed, or someone asked for changes there: the task goes back with what was said, one round more.
  const changesAsked = async (note: string, sent: () => void = () => {}): Promise<string> => {
    const id = ticketOf(branch, team.branchPrefix);
    if (trying || team.board.type !== "tasks" || !id) return "";
    try {
      const store = await openTeamStore(team, run, home);
      try {
        const { task, skipped } = await changesRequested(store, id, { branch, note, maxRounds: team.review.maxRounds, by: MERGE });
        if (task && !skipped) sent();
        return skipped ? ` (task ${id} wasn't sent back: ${skipped})` : task ? `; task ${id} went back with what it says` : "";
      } finally {
        await store.close();
      }
    } catch (error) {
      return ` (task ${id} couldn't be sent back: ${(error as Error).message})`;
    }
  };
  // Refused for something only the branch can put right: its task goes back to whoever builds it with what's wrong, or it
  // would wait in review with nobody to change it. A round of changes like a review's, so one that can't be put right is
  // the planner's after as many as the team allows.
  const putRight = async (message: string): Promise<{ code: number }> => fail(2, "refused", `${message}${await changesAsked(message)}`);
  const scratch = join(workDir(home), "merge");
  const cleanup = () => {
    if (g("worktree", "remove", "--force", scratch).status !== 0) rmSync(scratch, { recursive: true, force: true });
    g("worktree", "prune");
  };

  const lead = trying ? null : await leadOf(team, run, home);
  if (typeof lead === "string") return fail(2, "refused", `${lead}; nothing was merged`);
  if (out("rev-parse", "--abbrev-ref", "HEAD") !== integration) return fail(2, "refused", `the team's checkout must be on ${integration}`);
  if (out("status", "--porcelain", "--untracked-files=no") !== "")
    return fail(2, "refused", `${integration} has uncommitted changes; commit or discard them first`);
  // A team that merges through its repository's host starts from what the host has.
  let host: Host | null = null;
  let ciConfig: string | null = null;
  const allowedThere = (): string | null => allowanceOf(team, state, integration)?.sha ?? null;
  if (throughHost(team)) {
    const caught = await catchUp(home, team, { allowed: allowedThere(), task: ticketOf(branch, team.branchPrefix) ?? null });
    if ("problem" in caught) return fail(2, "refused", caught.problem);
    ({ host, ciConfig } = caught);
  }
  // A branch a worker pushed: what the remote has (the approval below still has to name that exact commit).
  // On a team on several machines, the remote's copy of the branch, where every submit pushes it.
  const from = branchRef(home, team, branch);
  if (!from.ok) return fail(2, "refused", from.said);
  const diverged = host ? null : integrationDiverged(home, team);
  if (diverged) return fail(2, "refused", diverged);
  const tip = commit(from.ref);
  if (!tip) return fail(2, "refused", `no branch ${branch}`);
  // The branch's own task, read now; null for a branch named for none.
  const taskNow = async (): Promise<Task | null> => {
    const id = ticketOf(branch, team.branchPrefix);
    if (team.board.type !== "tasks" || !id) return null;
    try {
      const store = await openTeamStore(team, run, home);
      try {
        return await store.tasks.get(id);
      } finally {
        await store.close();
      }
    } catch (error) {
      throw new Unread(`${unreadWords(error)}, so what ${branch} still needs isn't known; queue it again`);
    }
  };
  // What the gate found of tests that aren't this branch's doing, for the merge's record.
  let aside = "";
  // What follows a merge: closing what the branch did, --closes plus the number in the branch's name (a6g/b89-… closes
  // 89), and the merge's record. Merges whose push failed close theirs with the next one that pushes, since only then can
  // a worker build on them. `cut`: an earlier run made the merge and was cut off before it got here.
  const closeOff = async ({
    sha,
    before,
    pushed,
    cut = false,
  }: {
    sha: string;
    before: string;
    pushed: { ok: boolean; said: string | null };
    cut?: boolean;
  }): Promise<{ code: number; before: string; clean: boolean }> => {
    const fromName = ticketOf(branch, team.branchPrefix);
    const unpushed = join(run, "unpushed.json");
    const waiting = readJson<{ ids: string[]; branch: string; sha: string; tip: string; rebasedFrom?: string }[]>(unpushed, []);
    const ids = [...new Set([...closes, ...(fromName ? [fromName] : [])])];
    const all = [...waiting, { ids, branch, sha, tip, ...(rebasedFrom ? { rebasedFrom: commit(rebasedFrom) ?? rebasedFrom } : {}) }];
    const closed: string[] = [];
    const skipped: string[] = [];
    if (!pushed.ok) {
      writeJson(unpushed, all);
      console.error(
        `merge: merged here, but ${pushed.said}. Its tasks (${ids.join(" ") || "none"}) stay open until a merge pushes, or a6g merge --push once the remote takes pushes again; the operator sorts out the remote.`
      );
    } else if (team.board.type === "tasks") {
      // The merge happened; a task graph that can't be reached doesn't undo it, and the planner hears why.
      try {
        const store = await openTeamStore(team, run, home);
        try {
          for (const earlier of all) {
            const result = await closeMerged(store, earlier.ids, {
              branch: earlier.branch,
              sha: earlier.sha,
              tip: earlier.tip,
              rebasedFrom: earlier.rebasedFrom,
              journeyProof: journeyProofFor(home, team),
              names: namesOf(home, earlier),
            });
            closed.push(...result.closed);
            skipped.push(...result.skipped);
          }
          rmSync(unpushed, { force: true });
        } finally {
          await store.close();
        }
      } catch (error) {
        writeJson(unpushed, all);
        console.error(
          `merge: merged, but couldn't close the tasks (${ids.join(" ")}): ${(error as Error).message}. The next merge does, or a6g merge --push`
        );
      }
    } else {
      const label = team.board.label;
      for (const n of ids) {
        spawnSync("gh", ["issue", "edit", n, "--remove-label", `${label}:building`, "--remove-label", `${label}:review`], { cwd: home, stdio: "ignore" });
        const close = spawnSync("gh", ["issue", "close", n, "--comment", `Merged into ${integration} at ${sha} (a6g merge, ${branch}).`], {
          cwd: home,
          stdio: "ignore",
        });
        if (close.status === 0) closed.push(n);
      }
    }
    const note = `${cut ? `${integration} had it already, from an earlier merge that didn't get to close its task. ` : ""}${integration} was ${before.slice(0, 7)}.${closed.length ? ` Closed: ${[...new Set(closed)].join(" ")}.` : ""}${skipped.length ? ` Not closed: ${skipped.join("; ")}.` : ""}${pushed.said ? ` ${pushed.said}.` : ""}${aside}`;
    record("merged", note, sha);
    console.info(`merge: ${integration} is now ${sha} (was ${before.slice(0, 7)}).${closed.length ? ` Closed: ${[...new Set(closed)].join(" ")}.` : ""}`);
    return { code: 0, before, clean: pushed.ok && !skipped.length && (!fromName || closed.includes(fromName)) };
  };
  if (Number(out("rev-list", "--count", `${integration}..${tip}`)) === 0) {
    if (trying) return { code: 2 };
    const found = host ? mergedThere(home, integration, tip) : mergedInto(home, `refs/heads/${integration}`, tip);
    const nothing = `${branch} has nothing that ${integration} doesn't`;
    if (!found) return fail(2, "refused", nothing);
    const { sha: there, as } = found;
    if (!host) {
      // This queue's own merge of it, cut off (killed, this Mac restarted) between landing it here and closing its task,
      // which would wait in review for good: what's left of it is done now.
      const task = await taskNow();
      const handedIn = task?.branch === branch && (task.sha === tip || (rebasedFrom !== undefined && task.sha === commit(rebasedFrom)));
      if (as !== branch || !task || !handedIn || task.status === "done" || task.status === "rejected") return fail(2, "refused", nothing);
      const lost = await stillLeads(lead);
      if (lost) return fail(2, "refused", `${lost}; nothing was closed`);
      settled = true;
      onLanded(there);
      console.info(`merge: ${integration} has ${branch} already, at ${there.slice(0, 7)}: finishing what its merge left`);
      return closeOff({ sha: there.slice(0, 7), before: out("rev-parse", `${there}^1`), pushed: pushIntegration(home, team), cut: true });
    }
    // Another branch's merge brought it: a branch made at that commit has built nothing.
    if (as && as !== branch && roleForBranch(team, as)) return fail(2, "refused", `${nothing}: ${tip.slice(0, 9)} came with ${as}`);
    const id = ticketOf(branch, team.branchPrefix);
    let said = closes.length ? ` --closes ${closes.join(" ")} did nothing: only the task that was submitted on it closes this way.` : "";
    if (team.board.type === "tasks") {
      const store = await openTeamStore(team, run, home);
      try {
        // Only what was handed in as this very commit, and those its group names.
        const task = id ? await store.tasks.get(id) : null;
        if (!id || task?.branch !== branch || task.sha !== tip)
          return fail(2, "refused", `${nothing}, and no open task was submitted on it at ${tip.slice(0, 9)}, so none is closed`);
        const { closed, skipped } = await closeMerged(store, [id], {
          branch,
          sha: there.slice(0, 7),
          tip,
          journeyProof: journeyProofFor(home, team),
          names: namesOf(home, { sha: there, tip }),
        });
        said += `${closed.length ? ` Closed: ${closed.join(" ")}.` : ""}${skipped.length ? ` Not closed: ${skipped.join("; ")}.` : ""}`;
      } finally {
        await store.close();
      }
    }
    const early = await mergedEarly(host, team, [tip, there]);
    if (early) said = ` It was merged ${early}.${said}`;
    record("merged", `${branch} was merged on ${throughHost(team)} already, not by this run.${said}`, there.slice(0, 7));
    console.info(`merge: ${branch} was merged on ${throughHost(team)} already, at ${there.slice(0, 7)}.${said}`);
    return { code: 0 };
  }

  // A prototype is thrown away (lib/tasks/prototype.ts): neither its branch nor one that holds its commits merges.
  if (team.board.type === "tasks") {
    let thrown: string | null = null;
    try {
      const store = await openTeamStore(team, run, home);
      try {
        thrown = thrownAway(await store.tasks.all(), branch, (ref) => sharesWork(home, tip, ref, integration));
      } finally {
        await store.close();
      }
    } catch (error) {
      // Tasks that can't be read stop only a branch named as a prototype is; for the rest, the merge goes on as ever.
      if (looksLikeVersion(branch))
        thrown = `the team's tasks couldn't be read (${(error as Error).message.split("\n")[0] ?? ""}), and ${branch} is named as a prototype is; queue it again`;
    }
    if (thrown) return fail(2, "refused", `${thrown}${looksLikeVersion(branch) ? "" : await sentBack(thrown)}`);
  }

  const role = roleForBranch(team, branch);
  if (!role)
    return fail(
      2,
      "refused",
      `${branch} isn't a team branch (${Object.entries(team.roles)
        .filter(([, l]) => l.branch)
        .map(([r, l]) => `${r}: ${l.branch}`)
        .join(", ")})`
    );
  // Secrets don't merge (lib/secrets.ts): read in every commit the branch would bring, before anything else is.
  const leaks = leaksInRange(raw, `${integration}..${tip}`);
  if (leaks.length) {
    const why = leakRefusal(branch, leaks);
    return fail(2, "refused", `${why}${await sentBack(why)}`);
  }
  // --no-renames lists both sides of a rename, so a move can't hide a deletion outside the lane. -z gives each path
  // as it is: git quotes unusual ones otherwise, and a quoted path matches no lane rule.
  const paths = (...args: string[]): string[] =>
    raw("diff", "--name-only", "--no-renames", "-z", ...args)
      .split("\0")
      .filter(Boolean);
  const changed = paths(`${integration}...${tip}`);
  const outside = outsideLane(team, role, changed);
  if (outside.length)
    return putRight(
      `${branch} (${role}) changes files outside its lane: ${outside.join(" ")}. Take those changes out of the branch; if the work can't be done without them, let the task go and say so: a6g task release ${ticketOf(branch, team.branchPrefix) ?? "<id>"} --blocked "…"`
    );
  const tracked = (ref: string): string[] => raw("ls-tree", "-r", "--name-only", "-z", ref).split("\0").filter(Boolean);
  const [brings, there] = [new Set(tracked(tip)), new Set(tracked(integration))];
  const clash = sameOnDisk(
    changed.filter((path) => brings.has(path) && !there.has(path)),
    [...there].filter((path) => brings.has(path) || !changed.includes(path))
  );
  if (clash) return putRight(`${branch} (${role}) adds ${clash.path} beside ${clash.other}: on a Mac's disk they're one name`);
  // Each file's new mode: 120000 is a symlink, which the paths alone don't show.
  const entries = raw("diff", "--raw", "--no-renames", "-z", "--no-abbrev", `${integration}...${tip}`).split("\0");
  for (let i = 0; i + 1 < entries.length; i += 2) {
    const [, mode, , blob] = (entries[i] ?? "").split(" ");
    const path = entries[i + 1] ?? "";
    if (mode !== "120000" || !blob) continue;
    const problem = symlinkProblem(team, role, path, out("cat-file", "blob", blob));
    if (problem) return putRight(`${branch} (${role}): ${problem}`);
  }

  // The harness (lib/harness.ts, ./harness.ts). A branch's manifest must load.
  const touchesHarness = changed.includes(HARNESS_FILE);
  if (touchesHarness) {
    const problems = readHarness(home, tip).problems;
    if (problems.length) return putRight(`${branch}'s ${HARNESS_FILE} doesn't load: ${problems.slice(0, 3).join("; ")}`);
  }
  const diff = raw("diff", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", `${integration}...${tip}`);
  // Where the branch started: what it changed is judged against that, not against what merged since.
  const base = out("merge-base", integration, tip);
  const show = (ref: string, path: string): string | null => {
    const blob = g("cat-file", "blob", `${ref}:${path}`);
    return blob.error || blob.status !== 0 ? null : blob.stdout;
  };

  // A change to stored data that running it back wouldn't restore merges only once somebody has said how it's undone:
  // the note on its task (a6g task structure). Everything else about a branch is undone with a revert.
  if (team.board.type === "tasks" && team.journeys.whole) {
    const lost = cantUndo(diff);
    const task = lost.length ? await ownTask(team, run, home, branch) : null;
    if (lost.length && (task === null || typeof task === "string" || !task.structure?.data))
      return fail(
        2,
        "refused",
        `${branch} changes stored data in a way a revert wouldn't restore: ${lost.slice(0, 3).join("; ")}. ${team.roles["architect"] ? "The architect says" : "Say"} how it's undone, or that nothing is lost, on its task (a6g task structure ${typeof task === "object" && task ? task.id : "<id>"} --reuse … --data "…" --note "…"), then queue it again`
      );
  }
  // The list of flags must read, and promise no day too far off (lib/flags.ts).
  if (changed.includes(FLAGS_FILE)) {
    const text = show(tip, FLAGS_FILE);
    const { problems } = readFlags(text ?? '{"flags":{}}', { before: readFlags(show(base, FLAGS_FILE) ?? '{"flags":{}}').flags });
    if (text === null) problems.push("the list is the operator's to take away: leave it empty");
    if (problems.length) return putRight(`${branch}'s ${FLAGS_FILE}: ${problems.slice(0, 3).join("; ")}`);
  }

  // A scaffolder's test and test-infra work stays in test and harness files. Which kind of work a branch is comes from
  // its own task, so on a team with a task graph it has to name one.
  if (role === "scaffolder" && team.board.type === "tasks") {
    const task = await ownTask(team, run, home, branch);
    if (typeof task === "string") return fail(2, "refused", task);
    const outside =
      task.kind === "scaffold"
        ? []
        : testLaneProblems(
            changed,
            team.harness.lane.map((rule) => new RegExp(rule)),
            (path) => ({ before: show(base, path), after: show(tip, path) })
          );
    if (outside.length)
      return putRight(
        `${branch} is ${task.kind} work, which changes test and harness files only, and it changes ${outside.slice(0, 5).join(" ")}: a product change is a builder's task`
      );
  }

  // The changed files that could be the suite's, by what they mention where the branch started, on the integration
  // branch or on the branch: git finds them, and only those are read.
  const mentions = (ref: string): string[] => {
    const found = g("grep", "-l", "-z", "-I", "-F", ...SUITE_MENTIONS.flatMap((text) => ["-e", text]), ref, "--");
    // Exit 1: no file mentions them.
    if (found.error || (found.status !== 0 && found.status !== 1))
      throw new GitFailed(`git grep in ${ref} failed: ${(found.error?.message ?? found.stderr ?? "").trim().split("\n")[0] ?? ""}`.trim());
    return found.stdout
      .split("\0")
      .filter(Boolean)
      .map((entry) => entry.slice(ref.length + 1));
  };
  const mentioned = new Set([base, integration, tip].flatMap(mentions));
  const suiteFiles = changed
    .filter((path) => CODE.test(path) && mentioned.has(path))
    .map((path) => ({ path, base: show(base, path), mid: show(integration, path), tip: show(tip, path) }));

  // A builder's branch changes no file that holds a journey's test: nobody makes their own proof. On a team with
  // someone else to write them, that is.
  const proofIsOthers = !["tester", "scaffolder"].includes(role) && Boolean(team.roles["tester"] || team.roles["scaffolder"]);
  const ownProof = (held: string[]): string =>
    `${branch} (a ${role}'s) changes ${held.slice(0, 5).join(" ")}, where a journey's tests are: a journey's proof comes from a tester or the scaffolder, not from who built it. Take those changes out of the branch, and ask the planner for a test task for them`;
  if (proofIsOthers) {
    const held = suiteFiles.filter((file) => [file.base, file.mid, file.tip].some((text) => holdsJourneyTest(file.path, text)));
    if (held.length) return putRight(ownProof(held.map((file) => file.path)));
  }

  // Checking less is the operator's call (Article 5): only once the team has a suite to narrow. Here, what the text of
  // the suite's files says (those that import Playwright's test runner, and its configuration); below, in the scratch
  // worktree, what the suite's own listing says.
  const suiteBefore = readHarness(home, integration).harness?.e2e;
  const allowance = allowed(team, state, branch, tip);
  // How the team puts it to the operator: a block on the branch's task that carries this commit, which they allow from
  // Waiting on you on the web app, or at the terminal.
  const short = tip.slice(0, 9);
  const raise = `raise it to them on its task with this commit (a6g task status ${ticketOf(branch, team.branchPrefix) ?? "<its task>"} blocked --allow-commit ${branch}@${short} --headline "…" --recommend "…" --reason "…"), and they allow it from Waiting on you, or with a6g harness allow ${branch} --sha ${short} --why "…"`;
  const checksLess = (found: string[]): string =>
    `${branch} checks less than ${integration}: ${found.slice(0, 5).join("; ")}. That's the operator's call: ${raise}`;
  const configs = [suiteBefore?.config, readHarness(home, tip).harness?.e2e?.config];
  const suiteTexts = !suiteBefore
    ? []
    : [
        ...suiteFiles
          .filter((file) => importsRunner(file.base) || importsRunner(file.tip))
          .map((file) => ({ path: file.path, before: file.base, after: file.tip })),
        ...changed
          .filter(
            (path) => configs.includes(path) && !suiteFiles.some((file) => file.path === path && (importsRunner(file.base) || importsRunner(file.tip)))
          )
          .map((path) => ({ path, before: show(base, path), after: show(tip, path) })),
      ];
  const narrows = [...(touchesHarness ? manifestNarrowing(home, base, tip) : []), ...narrowingAdded(suiteTexts)];
  if (narrows.length && !allowance) return fail(2, "refused", checksLess(narrows));
  // Refused, or null: what the suite's listings say of a branch, the tests that run before it (`was`) and with it merged
  // (`now`).
  const measured = (was: Listing, now: Listing | string): { code: number } | Promise<{ code: number }> | null => {
    const refused = (message: string): { code: number } => fail(2, "refused", message);
    if (typeof now === "string")
      return allowance
        ? null
        : refused(
            `${branch} breaks the suite's listing (${now.slice(0, 300)}), so its tests can't be counted: fix that. If the suite is meant to go, that's the operator's call: ${raise}`
          );
    // A tag can come from a helper or a variable; the listing names the files whichever way.
    const held = proofIsOthers ? changed.filter((path) => was.journeyFiles.includes(path) || now.journeyFiles.includes(path)) : [];
    if (held.length) return putRight(ownProof(held));
    if (allowance) return null;
    const fewer = fewerTests(was, now);
    if (fewer.length) return refused(checksLess(fewer));
    // The suite's files that the text above didn't find (a spec that takes `test` from the suite's own fixtures).
    const more = changed.filter((path) => (was.files.includes(path) || now.files.includes(path)) && !suiteTexts.some((file) => file.path === path));
    const added = more.length ? narrowingAdded([...suiteTexts, ...more.map((path) => ({ path, before: show(base, path), after: show(tip, path) }))]) : [];
    return added.length ? refused(checksLess(added)) : null;
  };

  // Every scaffolder branch, and any that changes the manifest, is reviewed, whatever review.required says; so is one
  // that removes an assertion (lib/branches.ts).
  const required = reviewRequired(team.review, { role, touchesHarness, diff: () => diff });
  // A verdict on an earlier commit holds for the tip when the tip is only a rebase of it (--rebased-from <that commit>).
  // What refuses that, in the verdict's own words, or null.
  const notRebaseOf = (judged: string, say: { gone: string; moved: string; merges: string; changed: string }): string | null => {
    if (rebasedFrom && g("cat-file", "-e", `${judged}^{commit}`).status !== 0) return say.gone;
    if (!rebasedFrom || commit(rebasedFrom) !== judged) return say.moved;
    const why = notRebased(out, judged, tip, integration);
    return why && say[why];
  };
  const bringsTests = (): boolean => paths("--diff-filter=AM", `${integration}...${tip}`).some(isTest);
  const untested = `the reviewer judged ${branch} high-risk, and it changes no tests: its tests come with it (unit tests for logic, end-to-end for a flow); send it back with changes`;
  if (required) {
    const review = readJson<Verdict>(join(state, "reviews", `${safe}.json`));
    if (!review) return fail(2, "refused", `${branch} has no review; start a reviewer (it records one with a6g verdict review)`);
    if (!genuine(team, "review", branch, review)) return fail(2, "refused", `the review of ${branch} ${UNSIGNED}; have it reviewed again`);
    if (review.verdict !== "approve") return fail(2, "refused", `the review of ${branch} asks for changes: ${review.note}`);
    if (review.sha !== tip) {
      const approved = review.sha.slice(0, 9);
      const problem = notRebaseOf(review.sha, {
        gone: `the approved commit ${approved} is gone from the repository, so the rebase can't be compared; have ${branch} reviewed again`,
        moved: `the approval is for ${approved} but ${branch} is at ${tip.slice(0, 9)}: have it reviewed again, or pass --rebased-from ${approved} if it's only a rebase`,
        merges: `${branch} has merge commits, so it isn't a plain rebase of ${approved}; rebase it without merges, or have it reviewed again`,
        changed: `${branch} isn't only a rebase of the approved ${approved} (git range-diff shows changes); have it reviewed again`,
      });
      if (problem) return fail(2, "refused", problem);
    }
    // A change the reviewer judged high-risk merges with its tests: they come in the same branch, not after it.
    // Tests added or changed, that is: deleting one isn't testing the change.
    if (review.risk === "high" && !bringsTests()) return fail(2, "refused", untested);
  }

  // On a team with a security reviewer, three kinds of branch merge only once they've passed its tip: one that changes
  // a security path (team.json security), one a reviewer sent on (a6g verdict review … approve --security), and one
  // they've judged before, so a branch sent back with issues can't merge on a later round that nobody sends on.
  if (team.roles["security-reviewer"]) {
    const security = readJson<Verdict>(join(state, "security", `${safe}.json`));
    const onPaths = securityFiles(team.security, changed);
    const sentOn = readJson<Verdict>(join(state, "reviews", `${safe}.json`))?.security === true;
    if (!security && (onPaths.length || sentOn)) {
      const why = onPaths.length
        ? `it changes ${onPaths.slice(0, 3).join(", ")}${onPaths.length > 3 ? ` and ${onPaths.length - 3} more` : ""}`
        : "its reviewer sent it on";
      return fail(2, "refused", `${branch} has no security review, and ${why}; start a security reviewer (it records one with a6g verdict security)`);
    }
    if (security && !genuine(team, "security", branch, security))
      return fail(2, "refused", `the security review of ${branch} ${UNSIGNED}; have the security reviewer judge it again`);
    if (security && security.verdict !== "pass")
      return fail(2, "refused", `the security review of ${branch} found issues: ${security.note}; it merges once the security reviewer passes it`);
    if (security && security.sha !== tip) {
      const passed = security.sha.slice(0, 9);
      const again = "have the security reviewer pass it again";
      const problem = notRebaseOf(security.sha, {
        gone: `the commit the security reviewer passed, ${passed}, is gone from the repository, so the rebase can't be compared; ${again}`,
        moved: `the security review passed ${passed} but ${branch} is at ${tip.slice(0, 9)}: ${again}, or pass --rebased-from ${passed} if it's only a rebase`,
        merges: `${branch} has merge commits, so it isn't a plain rebase of ${passed}; rebase it without merges, or ${again}`,
        changed: `${branch} isn't only a rebase of ${passed}, which the security reviewer passed (git range-diff shows changes); ${again}`,
      });
      if (problem) return fail(2, "refused", problem);
    }
  }

  // What the merge is held to beside the verdicts, as it stands when it's asked: whether the work's approval stands, the
  // team's own checks (.a6g/handoffs.json), a hold on its task, and its migrations' run on a copy of the database
  // (team.json environment.perBranch). Each may change while the gate runs, or the host's checks, so it's asked again
  // right before the branch lands. A check holds for this commit, or for the one it's only a rebase of.
  const holds = (sha: string): boolean =>
    sha === tip || (rebasedFrom !== undefined && commit(rebasedFrom) === sha && notRebased(out, sha, tip, integration) === null);
  const stillNeeds = async (): Promise<string | null> => {
    const unapproved = await notApproved(team, run, home, branch);
    if (unapproved) return unapproved;
    let map: Handoffs | null;
    try {
      map = mapOf(home, team);
    } catch (error) {
      return `the team's map doesn't load, so its checks can't be read (${(error as Error).message.split("\n")[0] ?? ""}); a6g handoffs check says what's wrong`;
    }
    const checked = map !== null && Object.keys(map.checks).length > 0;
    if (map && (checked || map.mode === "on" || map.mode === "half")) {
      const task = await taskNow();
      // Code merges nothing that's held. Whoever asked for this one by hand knew of a hold that was there; not of a later one.
      if (task?.handsOff && isHeld(task) && (process.env.A6G_ROLE === DISPATCHER || task.handsOff.at > began)) return `#${task.id} is ${heldWords(task)}`;
      const risk = required ? (readJson<Verdict>(join(state, "reviews", `${safe}.json`))?.risk as Risk | undefined) : "low";
      const missing = missingChecks(
        home,
        team,
        map,
        "merging",
        branch,
        { ...(task ? { kind: task.kind, severity: task.severity, area: task.area, ui: Boolean(task.ui) } : {}), files: changed, risk: risk ?? "high" },
        holds
      );
      if (missing.length) return `${branch} hasn't passed the team's own checks: ${missing.join("; ")}`;
    }
    return migrationProblem(home, team, branch, changed, holds);
  };
  const needs = await stillNeeds();
  if (needs) return fail(2, "refused", needs);
  // The host's checks are the gate, or part of it: a branch that changes what they run says how it's checked itself.
  const ciFiles = team.merge.ci.length ? ciFilesIn(home, [base, integration, tip], changed, { own: team.merge.ciFiles, config: ciConfig }) : [];
  if (ciFiles.length && !allowance)
    return fail(
      2,
      "refused",
      `${branch} changes the checks its own merge waits for (${ciFiles.slice(0, 5).join(" ")}). That's the operator's call: ${raise}`
    );

  // Those that wait behind this one and would come as far as the gate, as many as the team checks at once.
  const waitingToo = async (): Promise<Ready[]> => {
    const found: Ready[] = [];
    if (team.gate.together < 2 || goesAlone(state, own)) return found;
    // Each it tries takes seconds, and the whole line waits for them.
    let tried = 0;
    for (const holder of inLine(home, "merge")) {
      if (found.length + 1 >= team.gate.together || tried >= 3 * team.gate.together) break;
      const other = /^merge (\S+)$/.exec(holder)?.[1];
      const queued = other && other !== branch ? queuedAs(state, other.replaceAll("/", "_")) : null;
      if (!other || !queued?.args) continue;
      const { options } = parseArgs(queued.args, MERGE_OPTIONS);
      tried++;
      try {
        const { ready } = await mergeLocked({
          home,
          team,
          run,
          branch: other,
          closes: [],
          rebasedFrom: optionText(options["rebased-from"]),
          record: () => {},
          safe: other.replaceAll("/", "_"),
          state,
          began: queued.at || began,
          onLanded: () => {},
          trying: true,
        });
        if (ready && !goesAlone(state, ready)) found.push(ready);
      } catch (error) {
        // It says so itself, at its own turn.
        if (error instanceof SessionOver) throw error;
        console.error(`merge: ${other} isn't checked along with ${branch}: ${(error as Error).message}`);
      }
    }
    return found;
  };
  const some = (tests: string[]): string => `${tests.slice(0, 3).join("; ")}${tests.length > 3 ? `; and ${tests.length - 3} more` : ""}`;
  // Files what the gate found of tests that aren't this branch's doing, and says so for the merge's record.
  const fileFound = async ({ chance, before: broken }: Gated): Promise<string> => {
    let filed = "";
    if (team.board.type === "tasks")
      try {
        const store = await openTeamStore(team, run, home);
        try {
          const ids = await fileFromGate(store, team, { chance, before: broken, branch, at: out("rev-parse", integration) });
          if (ids.length) filed = ` Filed: ${ids.map((id) => `#${id}`).join(", ")}.`;
        } finally {
          await store.close();
        }
      } catch (error) {
        filed = ` They couldn't be filed: ${(error as Error).message.split("\n")[0] ?? ""}.`;
      }
    return `${chance.length ? ` Failed once and passed when run again: ${some(chance)}.` : ""}${broken.length ? ` Failing on ${integration} without it too: ${some(broken)}.` : ""}${filed}`;
  };
  // Why the gate lets the branch go no further, as fail() takes it.
  const gateRefusal = ({ refused, out: said, fault }: Gated, filed: string): [number, string, string] => {
    const fullLog = `(full output: .a6g/run/state/merges/${safe}.gate.log)`;
    if (refused === "busy")
      return [
        TIMED_OUT,
        "timed-out",
        `no gate slot came free in ${waitMin(60)} min (other gates held all ${team.gate.concurrency}), so the gate never ran; nothing was merged, queue ${branch} again`,
      ];
    if (refused === "overran") {
      const last = said.trim().split("\n").at(-1)?.trim().slice(0, 300);
      return [
        4,
        "gate-failed",
        `the gate wasn't done after ${team.gate.timeLimitMin} minutes, the most one may take (team.json gate.timeLimit), so it was ended; nothing was merged. That says nothing of ${branch}'s checks: find what hangs and queue it again, or give the gate longer there. ${last ? `It last said: ${last} ` : "It said nothing. "}${fullLog}`,
      ];
    }
    const lines = said
      .split("\n")
      .filter((line) => /fail|error/i.test(line))
      .slice(0, 3)
      .join(" ")
      .slice(0, 300);
    const which = !fault
      ? ""
      : fault.own
        ? `In a file that ${branch} changes, so it's its own to put right: ${some(fault.tests)}. `
        : `Failing again with ${branch}, and passing without it: ${some(fault.tests)}. `;
    return [
      4,
      "gate-failed",
      `the gate fails on ${branch} merged into ${integration}; nothing was merged. ${which || (lines ? `It says: ${lines} ` : "")}${fullLog}${filed}`,
    ];
  };

  const own: Ready = { branch, tip, changed };
  // One that changes what the suite is run by is checked by itself.
  if (trying) return touchesHarness ? { code: 2 } : { code: 0, ready: own };

  const before = out("rev-parse", integration);
  // Whether this branch passed the gate with one that merged before it, on just what the integration branch holds now.
  const same = (tree: string, ref: string): boolean => holdsTree(home, team, tree, ref);
  const together = host ? null : readTogether(state);
  let passed = together?.gate === team.gate.full ? (together.passed.find((one) => one.branch === branch && one.tip === tip) ?? null) : null;
  if (passed && !same(passed.from, before)) passed = null;
  // Those that passed with this one, for when it has landed.
  let others: Passed[] = [];
  // How the checkout goes back to where it was, once it has moved forward here.
  let back = before;
  // The merge as it is in this checkout.
  let made = before;
  // What the host merged, on a team that merges through one.
  let landed: { sha: string; note: string | null } | null = null;
  cleanup();
  if (g("worktree", "add", "--detach", "--quiet", scratch, integration).status !== 0) return fail(2, "refused", "couldn't make the scratch worktree");
  // With the sandbox on, the branch's code (its suite's configuration, the gate) runs in a container.
  let box = null as GateBox | null;
  const noBox = async (): Promise<{ code: number } | null> => {
    try {
      box = await openGate(team, run, scratch);
      return null;
    } catch (error) {
      return fail(
        2,
        "refused",
        `the sandbox for the gate didn't start (${(error as Error).message}), so nothing of ${branch} ran; nothing was merged, queue it again`
      );
    }
  };
  try {
    const shut = passed ? null : await noBox();
    if (shut) return shut;
    const listed = async (config: string): Promise<Listing | string> => (box ? box.list(config) : listSuite(scratch, config, listWork));
    // The suite's own count of its tests, in the same worktree before the merge and with it.
    const listWork = join(workDir(home), "merge-list");
    const listMerged = (config: string): Promise<Listing | string> => listed(readHarness(scratch, "HEAD").harness?.e2e?.config ?? config);
    let was = suiteBefore && !passed ? await listed(suiteBefore.config) : null;
    // The commit that was checked and approved, not whatever the branch points at by now.
    const merged = spawnSync("git", ["merge", "--no-ff", "--no-edit", "-m", `Merge ${branch} into ${integration}`, tip], {
      cwd: scratch,
      encoding: "utf8",
    });
    if (merged.status !== 0) {
      spawnSync("git", ["merge", "--abort"], { cwd: scratch });
      const back = await sentBack();
      return { ...fail(3, "conflict", `${branch} conflicts with ${integration}; rebase it onto ${integration}${back}`), clean: wentBack };
    }
    // Two changes to the manifest can merge into one that doesn't load, and with no manifest nothing here checks.
    const mergedProblems = touchesHarness ? readHarness(scratch, "HEAD").problems : [];
    if (mergedProblems.length)
      return fail(
        3,
        "conflict",
        `${HARNESS_FILE} doesn't load once ${branch} is merged into ${integration} (${mergedProblems.slice(0, 3).join("; ")}); rebase it onto ${integration}`
      );
    // Where the suite lists as git has it, the branch is measured before the gate's time is spent.
    let now = suiteBefore && was && typeof was !== "string" ? await listMerged(suiteBefore.config) : null;
    const counted = Boolean(was && now && typeof was !== "string" && typeof now !== "string");
    if (was && now && typeof was !== "string" && typeof now !== "string") {
      const refusal = await measured(was, now);
      if (refusal) return refusal;
    }
    const result = out("-C", scratch, "rev-parse", "HEAD");
    // It isn't what passed: the gate runs after all.
    if (passed && !same(passed.tree, result)) {
      passed = null;
      const shut = await noBox();
      if (shut) return shut;
    }
    if (passed) {
      ({ was, now } = passed);
      aside = ` It passed the gate together with ${together?.passed
        .filter((one) => one.branch !== branch)
        .map((one) => one.branch)
        .join(", ")}.`;
    }
    const scratchOf = (commit: string): boolean =>
      out("-C", scratch, "rev-parse", "HEAD") === commit ||
      spawnSync("git", ["checkout", "--force", "--detach", "--quiet", commit], { cwd: scratch }).status === 0;
    const mine: Step = { ...own, commit: result };
    // The suite's listing at each commit of a group and at the one before it, in the worktree as the gate left it: the gate
    // may have set up what the suite needs (packages installed per folder, generated files). The integration branch's files
    // last.
    const lists = new Map<string, Listing | string>();
    if (counted && was && now) lists.set(before, was).set(result, now);
    const listGroup = async (group: Step[]): Promise<void> => {
      if (!suiteBefore) return;
      for (const { commit } of [...group].reverse())
        if (!lists.has(commit)) lists.set(commit, scratchOf(commit) ? await listMerged(suiteBefore.config) : "the scratch worktree couldn't go to it");
      if (!lists.has(before)) lists.set(before, scratchOf(before) ? await listed(suiteBefore.config) : "the scratch worktree couldn't go back to it");
    };
    if (team.gate.full && !passed) {
      const group = stacked({ scratch }, [mine], touchesHarness || host ? [] : await waitingToo());
      if (group.length > 1) console.info(`merge: ${group.map((one) => one.branch).join(", ")} go to the gate together`);
      const gate = await gated(
        {
          home,
          team,
          scratch,
          box,
          log: join(state, "merges", `${safe}.gate.log`),
          waitMin: waitMin(60),
          cutOff: () => {
            const over = sessionOver(team);
            if (over) throw new SessionOver(over);
          },
        },
        group,
        { before, leaving: listGroup }
      );
      noteAlone(state, [...gate.alone, ...(gate.refused === "failed" ? [own] : [])]);
      const filed = gate.chance.length + gate.before.length ? await fileFound(gate) : "";
      if (!gate.passed) return { ...fail(...gateRefusal(gate, filed)), ...(gate.refused === "busy" ? { clean: true } : {}) };
      if (gate.passed.length > 1) await listGroup(gate.passed);
      const trees = [before, ...gate.passed.map((one) => one.commit)].map((commit) => out("rev-parse", `${commit}^{tree}`));
      others = gate.passed.map((one, i) => ({
        branch: one.branch,
        tip: one.tip,
        from: trees[i] ?? "",
        tree: trees[i + 1] ?? "",
        was: lists.get(gate.passed?.[i - 1]?.commit ?? before) ?? null,
        now: lists.get(one.commit) ?? null,
      }));
      aside = `${
        others.length > 1
          ? ` The gate passed on it together with ${others
              .slice(1)
              .map((one) => one.branch)
              .join(", ")}.`
          : ""
      }${filed}`;
      if (suiteBefore && !counted) {
        await listGroup([mine]);
        [was, now] = [lists.get(before) ?? null, lists.get(result) ?? null];
      }
    }
    if (suiteBefore && !counted) {
      if (!was || typeof was === "string")
        console.error(
          `merge: the suite couldn't be listed at ${integration} (${(was ?? "").slice(0, 200)}), so ${branch}'s tests weren't counted against it`
        );
      else {
        const refusal = await measured(was, now ?? "it wasn't listed");
        if (refusal) return refusal;
      }
    }

    // The gate took a while: the team's checkout must still be on the integration branch and clean.
    if (out("rev-parse", "--abbrev-ref", "HEAD") !== integration || out("status", "--porcelain", "--untracked-files=no") !== "")
      return fail(2, "refused", `the team's checkout moved off ${integration} or has uncommitted changes; nothing was merged, queue ${branch} again`);
    // Files in the checkout that git doesn't track but the merge would write: git won't overwrite them.
    const incoming = new Set(paths("HEAD", result));
    const untracked = raw("ls-files", "--others", "--exclude-standard", "-z")
      .split("\0")
      .filter((path) => incoming.has(path));
    if (untracked.length)
      return fail(
        2,
        "refused",
        `the team's checkout has untracked files that ${branch} adds: ${untracked.slice(0, 10).join(" ")}; nothing was merged. They aren't in git: move them out of the way, then queue ${branch} again`
      );
    if (host) {
      const verdict = (kind: string): Verdict | null => readJson<Verdict>(join(state, kind, `${safe}.json`));
      const review = verdict("reviews");
      const security = verdict("security");
      const outcome = await land({
        home,
        team,
        host,
        branch,
        tip,
        before,
        result,
        task: await taskOf(team, run, home, branch),
        // Only what was held to above: a verdict on another commit says nothing of this one.
        review: required && review ? { by: "reviewer", note: review.note, risk: review.risk } : null,
        security: security && team.roles["security-reviewer"] ? { by: "security reviewer", note: security.note } : null,
        halted: async () => {
          const lost = await stillLeads(lead);
          if (lost) return { why: lost };
          if (inTeam() && existsSync(join(run, "paused"))) return { why: "the operator paused the team" };
          const [ofReview, ofSecurity] = ["a6g/review", "a6g/security"];
          const still = (sha: string | undefined): boolean => sha === tip || (rebasedFrom !== undefined && commit(rebasedFrom) === sha);
          const [reviewed, passed] = [verdict("reviews"), verdict("security")];
          if (reviewed && !genuine(team, "review", branch, reviewed)) return { why: `its review ${UNSIGNED}`, mark: ofReview };
          if (passed && !genuine(team, "security", branch, passed)) return { why: `its security review ${UNSIGNED}`, mark: ofSecurity };
          if (required && (reviewed?.verdict !== "approve" || !still(reviewed.sha))) return { why: "its approval was taken back", mark: ofReview };
          if (team.roles["security-reviewer"] && passed && (passed.verdict !== "pass" || !still(passed.sha)))
            return { why: "its security review changed", mark: ofSecurity };
          if (team.roles["security-reviewer"] && !passed && reviewed?.security)
            return { why: "its reviewer sent it on to the security reviewer", mark: ofReview };
          if (required && reviewed?.risk === "high" && !bringsTests())
            return { why: "its reviewer judged it high-risk since, and it changes no tests", mark: ofReview };
          if (allowance && !allowed(team, state, branch, tip)) return { why: "the operator's allowance for it to check less was given to another commit" };
          try {
            const why = await stillNeeds();
            return why ? { why } : null;
          } catch (error) {
            // Tasks that can't be read just now are looked at again, as the host is when it doesn't answer.
            throw error instanceof Unread ? new HostProblem(error.message) : error;
          }
        },
        memory: join(state, "landing", `${safe}.json`),
        say: (text) => console.info(`merge: ${text}`),
        tell: (text) => tellOperator(team, run, text),
      });
      if ("code" in outcome)
        return fail(outcome.code, outcome.result, `${outcome.message}${outcome.back ? await changesAsked(outcome.back, outcome.sent) : ""}`);
      landed = outcome;
      // It's merged, whatever this checkout makes of it: what it can't take in now comes with the next merge. What came
      // there in the same moment was judged by nobody, so the team's rules in it wait as they do before a merge.
      const rules = rulesIn(home, outcome.sha, outcome.head, allowedThere());
      const stuck = rules.length
        ? rulesRefusal(host, team, outcome.sha, rules, ticketOf(branch, team.branchPrefix) ?? null)
        : takeIn(home, outcome.sha, `Merge ${branch} into ${integration}`);
      if (stuck)
        landed.note = [landed.note, rules.length ? stuck : `the team's checkout couldn't take it in (${stuck}), and does with the next merge`]
          .filter(Boolean)
          .join("; ");
    }
    // The gate took a while: something it's held to may be missing by now, and another machine may lead the team.
    const lost = landed ? null : ((await stillNeeds()) ?? (await stillLeads(lead)));
    if (lost) return fail(2, "refused", `${lost}; nothing was merged`);
    // The planner may have committed its own files meanwhile; those merge without another gate.
    const forward = landed ? null : g("merge", "--ff-only", "--quiet", result);
    if (forward && forward.status !== 0) {
      if (out("rev-parse", integration) === before)
        return fail(
          2,
          "refused",
          `${integration} couldn't be fast-forwarded to the merged result (${forward.stderr.trim().split("\n")[0] ?? ""}); nothing was merged`
        );
      const moved = paths(before, integration);
      const notPlanner = outsideLane(team, "planner", moved);
      if (notPlanner.length)
        return fail(3, "conflict", `${integration} moved while ${branch} was being merged (${notPlanner.join(" ")}); nothing was merged, queue it again`);
      if (g("merge", "--no-ff", "--no-edit", "--quiet", "-m", `Merge ${branch} into ${integration}`, result).status !== 0) {
        // Never leave the team's checkout mid-merge: every later merge would be refused for its changes.
        g("merge", "--abort");
        return fail(
          3,
          "conflict",
          `${integration} moved while ${branch} was being merged, and the planner's commits conflict with it; nothing was merged, queue it again`
        );
      }
      made = out("rev-parse", "HEAD");
      back = out("rev-parse", `${made}^1`);
    } else if (forward) made = result;
  } finally {
    box?.close();
    cleanup();
  }
  const sha = g("rev-parse", "--short", landed?.sha ?? "HEAD").stdout.trim();
  settled = true;
  onLanded(landed?.sha ?? made);
  // Those that passed with it land at their own turns. A branch that wasn't among them has moved the integration branch from
  // under any that still had theirs to come.
  if (!passed) noteTogether(state, team.gate.full ?? "", others.length > 1 ? others : []);
  noteAlone(state, [], branch);

  // A team on several machines: the integration branch goes to the remote before its tasks are done, so a worker that
  // claims what they unblock builds on it.
  let pushed: { ok: boolean; said: string | null } = landed
    ? { ok: true, said: `it landed on ${throughHost(team)}${landed.note ? `: ${landed.note}` : ""}` }
    : pushIntegration(home, team);
  // A push that failed, where another machine may lead the team by now.
  if (!pushed.ok && lead?.number) {
    const lost = await lead.lost();
    // The remote may have taken it, and the connection gone before it could say so. Then it's merged, whoever leads: a
    // new lead closes what it finds there (lib/takeover.ts).
    if (remoteHolds(home, team, made)) pushed = { ok: true, said: `${remoteOf(team)} has it, though its answer to the push was lost` };
    else if (lost?.elsewhere) {
      // Another took the lead between the last look and the push, and made it fail. The checkout goes back to where it was,
      // so nothing here says it merged. What the planner committed on top meanwhile is kept aside.
      const undone = g("reset", "--keep", "--quiet", back);
      const was = undone.status === 0 ? out("rev-parse", "ORIG_HEAD") : made;
      const aside = was === made ? null : setAside(home, team, was, lead.number);
      return fail(
        2,
        "refused",
        `${lost.why}, and this machine's push didn't go through; ${branch} wasn't merged${undone.status === 0 ? "" : `, though this checkout still holds it (${undone.stderr.trim().split("\n")[0] ?? ""}): the watchdog puts that right`}${
          !aside ? "" : "kept" in aside ? `. What was committed here meanwhile is kept as the branch ${aside.kept}` : `. ${aside.why}: it's commit ${was}`
        }`
      );
    }
    // It can't be told who leads: the merge stays here, unpushed, as when the remote is away. Were another to lead, the
    // watchdog finds out and stands this machine down, which keeps it aside.
    else if (lost) pushed = { ok: false, said: `${pushed.said}; and ${lost.why}` };
  }
  return closeOff({ sha, before, pushed });
}
