// The operator's actions from the web app (lib/tasks/controls.ts TEAM_ACTIONS), on the team's lead. The watchdog's
// minute starts each new one as a job of its own (a6g act, lib/commands/act.ts), so it never waits on a restart or an
// upgrade, and marks it applied so it starts once; the job writes what came of it to the store (acted), which the web
// app shows. A planner restart waits until the planner is idle with no member running, saying why once per reason;
// while it waits, no new member starts (restartAsked, the guard), so the team drains to it. Once it's free, its thread
// is retired here, in the pass that found it free and holds the team's lock, not by a job: a job started for it found
// the planner woken again by a tick in the seconds between. A fresh planner starts at once (a6g start). One this Mac first sees
// more than ACTION_EXPIRES_MIN after it was asked (this Mac asleep, or the team run nowhere meanwhile) isn't acted on,
// and says so: a restart then would surprise whoever is at work now. Deleting the team, interrupting its work and
// allowing a commit are the exceptions: they still hold. One that has waited here that long, saying why, goes on
// waiting.
//
// Interrupting the team's work isn't a job either: it runs in the pass that applied the pause before it, under the
// team's lock, so nothing starts between the two (interruptTeam).
import { platform } from "./platform/index.ts";
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applied, type InterruptedMember, keepInterrupted, markApplied, whoAsked } from "./holds.ts";
import { entryOf, FACTORY_ROOT, type RegistryEntry } from "./paths.ts";
import { plannerBusy, retirePlanner } from "./steer.ts";
import { type Runner, runner, type ThreadAtWork } from "./runner.ts";
import * as t3 from "./t3.ts";
import { type Acted, actedControl, ACTION_WORDS, type ActedOutcome, type Control, type TeamAction } from "./tasks/controls.ts";
import { nowIso, type Task } from "./tasks/model.ts";
import type { Store } from "./tasks/store.ts";

export const ACTION_EXPIRES_MIN = 60;
// What still holds however late this Mac sees it: nothing it does surprises whoever is at work then.
const LASTING: readonly TeamAction[] = ["unregister", "interrupt"];

// What the lead says when it starts a job for each.
const STARTED: Record<TeamAction, string> = {
  rotate: "Restarting the planner: its thread is retired and a fresh one starts.",
  env: "Restarting the environment, once nothing else holds the team's app.",
  upgrade: "Upgrading the team to the newest factory version on its Mac.",
  wake: "Running the watchdog for the team now.",
  unregister: "Taking the team off its Mac.",
  interrupt: "Interrupting the team's work.",
  allow: "Allowing the commit.",
  check: "Recording your check.",
  map: "Reading the team's map of hand-offs.",
};

// What a stop that interrupts does on this Mac: every thread of the team at work (on the team's own T3 instances, in
// its project) is stopped as T3 Code's own Stop does (lib/t3.ts stopThreads). A member is stopped through the thread
// that started it, when that's one of the team's (the planner's, or a retired planner's): T3 then stops every member
// under it and drops their reports to it, so nothing wakes it. Whatever is still at work a moment later is stopped on
// its own. A thread on any other instance is never touched: the operator's own sessions and other teams' members
// aren't the team's. `tasks` maps each member to the tasks it held, by its worktree (their claims say which).
export interface Interruption {
  outcome: "done" | "failed";
  said: string;
  members: InterruptedMember[];
  planner: boolean;
}
export async function interruptTeam(
  entry: RegistryEntry,
  tasks: () => Promise<Task[]>,
  {
    stop = runner.stop,
    atWork = runner.atWork,
    instances = () => t3.teamInstances(entry.name),
    settleMs = 2000,
  }: {
    stop?: Runner["stop"];
    atWork?: Runner["atWork"];
    instances?: () => Record<string, { id: string }> | null;
    settleMs?: number;
  } = {}
): Promise<Interruption> {
  const nothing = { members: [], planner: false };
  const roles = instances();
  if (!roles) return { outcome: "failed", said: "T3 Code's settings couldn't be read, so its threads weren't interrupted.", ...nothing };
  const roleOf = new Map(Object.entries(roles).map(([role, { id }]) => [id, role]));
  const ids = [...roleOf.keys()];
  const before = atWork(entry.project, ids);
  if (!before) return { outcome: "failed", said: "T3 Code's database couldn't be read, so its threads weren't interrupted.", ...nothing };
  if (!before.length) return { outcome: "done", said: "Nothing was at work: no member was running, and the planner was between turns.", ...nothing };
  const ours = (instance: string | null): boolean => instance !== null && roleOf.has(instance);
  const targets = [...new Set(before.map((w) => (w.parent && ours(w.parentInstance) ? w.parent : w.thread)))];
  const reason = "The operator stopped the team.";
  const errors = new Map<string, string>();
  for (const r of await stop(targets, { reason })) if (!r.ok) errors.set(r.thread, r.error ?? "");
  const settle = () => new Promise((done) => setTimeout(done, settleMs));
  await settle();
  // Anything still at work (a member whose thread outlived its starter's stop) is stopped on its own, once.
  let left = atWork(entry.project, ids) ?? [];
  if (left.length) {
    const again = await stop(
      left.map((w) => w.thread),
      { reason }
    );
    for (const r of again) if (!r.ok) errors.set(r.thread, r.error ?? "");
    await settle();
    left = atWork(entry.project, ids) ?? left;
  }
  const real = (path: string): string => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  const all = await tasks().catch(() => [] as Task[]);
  const heldBy = (path: string | null): string[] =>
    path === null
      ? []
      : all.filter((t) => t.status === "building" && t.claim && (t.claim.worktree === path || real(t.claim.worktree) === real(path))).map((t) => t.id);
  const stillAt = new Set(left.map((w) => w.thread));
  const members: InterruptedMember[] = before
    .filter((w) => roleOf.get(w.instance) !== "planner" && !stillAt.has(w.thread))
    .map((w) => ({ thread: w.thread, role: roleOf.get(w.instance) ?? "member", tasks: heldBy(w.worktreePath) }));
  const planner = before.some((w) => roleOf.get(w.instance) === "planner" && !stillAt.has(w.thread));
  const named = members.map((m) => `the ${m.role}${m.tasks.length ? ` on ${m.tasks.map((id) => `#${id}`).join(", ")}` : ""}`);
  const what = [
    planner ? "the planner's turn" : "",
    members.length ? `${members.length} member${members.length === 1 ? "" : "s"} (${named.join("; ")})` : "",
  ]
    .filter(Boolean)
    .join(" and ");
  if (!left.length)
    return {
      outcome: "done",
      said: `Interrupted ${what}. The team stays stopped; when you resume it, the planner starts that work again from its last commit.`,
      members,
      planner,
    };
  const why = [...new Set(left.map((w) => errors.get(w.thread) ?? errors.get(w.parent ?? "") ?? "").filter(Boolean))][0];
  return {
    outcome: "failed",
    said: `${what ? `Interrupted ${what}, but` : "Nothing was interrupted:"} ${left.length} thread${left.length === 1 ? " is" : "s are"} still at work (${left
      .map((w) => roleOf.get(w.instance) ?? w.title)
      .join(", ")})${why ? `: ${why}` : ""}. The team stays stopped, and what's still at work finishes its turn.`,
    members,
    planner,
  };
}

// The members at work on some tasks, and only those, interrupted (lib/loops.ts: a task stopped for spending that went
// nowhere): each one whose worktree is a task's claimed checkout, or whose title names the task the way the planner
// titles a member ("b142 · …", "r142 · …"). Never the planner, another member, or a thread on another instance. Resolves
// to a line for the team's log, or null when none was at work.
export async function interruptTasks(
  entry: RegistryEntry,
  tasks: { id: string; worktree: string | null }[],
  reason: string,
  {
    stop = runner.stop,
    atWork = runner.atWork,
    instances = () => t3.teamInstances(entry.name),
  }: { stop?: Runner["stop"]; atWork?: Runner["atWork"]; instances?: () => Record<string, { id: string }> | null } = {}
): Promise<string | null> {
  if (!tasks.length) return null;
  const roles = instances();
  if (!roles) return "couldn't read T3 Code's settings, so a stopped task's member wasn't interrupted: it ends its turn";
  const roleOf = new Map(Object.entries(roles).map(([role, { id }]) => [id, role]));
  const working = atWork(entry.project, [...roleOf.keys()]);
  if (!working) return "couldn't read T3 Code's database, so a stopped task's member wasn't interrupted: it ends its turn";
  const real = (path: string): string => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  const taskOf = (w: ThreadAtWork): string | null => {
    if (!roleOf.has(w.instance) || roleOf.get(w.instance) === "planner") return null;
    const path = w.worktreePath === null ? null : real(w.worktreePath);
    const titled = /^[a-z]+-?(\d+) · /.exec(w.title)?.[1] ?? null;
    return tasks.find((t) => (path !== null && t.worktree !== null && real(t.worktree) === path) || t.id === titled)?.id ?? null;
  };
  const targets = working.flatMap((w) => {
    const task = taskOf(w);
    return task ? [{ thread: w.thread, role: roleOf.get(w.instance) ?? "member", task }] : [];
  });
  if (!targets.length) return null;
  const failed = new Map(
    (
      await stop(
        targets.map((t) => t.thread),
        { reason }
      )
    )
      .filter((r) => !r.ok)
      .map((r) => [r.thread, r.error ?? ""])
  );
  return targets
    .map(
      (t) =>
        `${failed.has(t.thread) ? "couldn't interrupt" : "interrupted"} the ${t.role} on #${t.task}${failed.get(t.thread) ? ` (${failed.get(t.thread)})` : ""}`
    )
    .join("; ");
}

// On a worker machine: its builders (started by its own watchdog, on the team's instances there) are interrupted too,
// since the lead reaches only its own T3 Code. Each interrupt asked since the team was last resumed is applied here
// once, while the team is still stopped. Resolves to a line for the team's log, or null when there was none to apply.
export async function interruptOnWorker(entry: RegistryEntry, controls: Control[], interrupt = interruptTeam): Promise<string | null> {
  const done = applied(entry.run);
  const asked = controls
    .slice(controls.findLastIndex((c) => c.kind === "resume") + 1)
    .filter((c) => c.kind === "action" && c.action === "interrupt" && !done(c.id));
  if (!asked.length) return null;
  const ids = asked.map((c) => c.id);
  markApplied(entry.run, ids);
  const result = await interrupt(entry, async () => []);
  return `${whoAsked(asked.at(-1)?.by ?? "")} asked to interrupt the team's work (${ids.join(", ")}): on this machine, ${result.said.charAt(0).toLowerCase()}${result.said.slice(1)}`;
}

// Interrupts the team's work and keeps what it cut short for the planner's resume (lib/holds.ts).
export async function interruptAndKeep(entry: RegistryEntry, tasks: () => Promise<Task[]>, interrupt = interruptTeam): Promise<Interruption> {
  const result = await interrupt(entry, tasks);
  if (result.members.length || result.planner) keepInterrupted(entry.run, { at: nowIso(), members: result.members, planner: result.planner });
  return result;
}

// The job's log, beside the watchdog's: what each job printed.
export const actionsLog = (run: string): string => join(run, "actions.log");

// A planner restart that waits for those at work (the run folder's restart-asked, its control's id): the guard starts no
// member meanwhile (lib/steer.ts waitRefusal), so the team drains to it. Null when none waits.
const restartFile = (run: string): string => join(run, "restart-asked");
export function restartAsked(run: string): string | null {
  try {
    return existsSync(restartFile(run)) ? readFileSync(restartFile(run), "utf8").trim() || null : null;
  } catch {
    return null;
  }
}

// Starts `a6g act <team> <control>` as a job of its own, on this version of the factory, its output in actions.log.
export function startJob(entry: RegistryEntry, control: Control): void {
  run(entry, ["act", entry.name, control.id]);
}

// Starts the watchdog for the team now (a6g start), as a job of its own: what starts a fresh planner at once.
export function wakeTeam(entry: RegistryEntry): void {
  run(entry, ["start", entry.name]);
}

function run(entry: RegistryEntry, args: string[]): void {
  mkdirSync(entry.run, { recursive: true });
  const out = openSync(actionsLog(entry.run), "a");
  try {
    spawn(process.execPath, [entryOf(FACTORY_ROOT), ...args], {
      cwd: entry.home,
      detached: true,
      stdio: ["ignore", out, out],
      // It runs on this version, whatever the team pins: the version the watchdog runs has the command.
      env: { ...process.env, A6G_HANDED_OVER: "1" },
    }).unref();
  } finally {
    closeSync(out);
  }
}

const sentence = (text: string): string => {
  const said = text.charAt(0).toUpperCase() + text.slice(1);
  return /[.!?]$/.test(said) ? said : `${said}.`;
};

// Starts the actions not applied yet, oldest first. Resolves to lines for the team's log. `start`, `now`, `busy` (why
// the planner can't be restarted now), `retire` and `wake` are for tests.
export async function applyActions(
  entry: RegistryEntry,
  store: Store,
  controls: Control[],
  machine: string,
  {
    start = startJob,
    now = Date.now(),
    busy = (run: string) => plannerBusy(run, "it restarts"),
    retire = retirePlanner,
    wake = wakeTeam,
    interrupt = interruptTeam,
  }: {
    start?: (entry: RegistryEntry, control: Control) => void;
    now?: number;
    busy?: (run: string) => string | null;
    retire?: (run: string) => string;
    wake?: (entry: RegistryEntry) => void;
    interrupt?: typeof interruptTeam;
  } = {}
): Promise<string[]> {
  const done = applied(entry.run);
  const words = new Map<string, Acted>();
  for (const c of controls) if (c.kind === "acted" && c.acted) words.set(c.acted.of, c.acted);
  const say = (control: Control, outcome: ActedOutcome, said: string) =>
    store.controls.create(actedControl(entry.name, machine, { of: control.id, outcome, said }));
  const log: string[] = [];
  let waiting: string | null = null;
  for (const [index, control] of controls.entries()) {
    if (control.kind !== "action" || !control.action || done(control.id)) continue;
    const action = control.action;
    const what = ACTION_WORDS[action].asked.replace(/^Asked/, "asked");
    const minutes = Math.round((now - Date.parse(control.at)) / 60_000);
    // Too old only when this Mac first sees it: one it has said it waits on goes on waiting.
    if (!LASTING.includes(action) && minutes > ACTION_EXPIRES_MIN && !words.has(control.id)) {
      markApplied(entry.run, [control.id]);
      await say(
        control,
        "failed",
        `It was asked ${minutes} minutes before ${platform.here} picked it up, too long ago to act on now. Ask again if it's still wanted.`
      );
      log.push(`${whoAsked(control.by)} ${what} (${control.id}), ${minutes} minutes ago: too old to act on now, passed over`);
      continue;
    }
    if (action === "rotate") {
      const why = busy(entry.run);
      if (why) {
        const said = sentence(why);
        // Said once per reason: "3 members running" and "5 members running" are the same one.
        const steady = (text: string | undefined) => (text ?? "").replace(/\d+/g, "#");
        if (steady(words.get(control.id)?.said) !== steady(said)) {
          await say(control, "waiting", said);
          log.push(`${whoAsked(control.by)} ${what} (${control.id}): waiting, as ${why}; no new member starts until it's done`);
        }
        waiting ??= control.id;
        continue;
      }
      // Free: retired now, in this pass, so nothing wakes it between the look and the restart.
      const old = retire(entry.run);
      markApplied(entry.run, [control.id]);
      await say(control, "done", `The planner's thread${old ? ` (${old})` : ""} was retired; a fresh one starts now and carries on from the log.`);
      log.push(`${whoAsked(control.by)} ${what} (${control.id}): done, ${old || "no thread"} retired`);
      try {
        wake(entry);
      } catch (error) {
        log.push(`couldn't start the watchdog for a fresh planner now (${(error as Error).message.split("\n")[0]}); its next run does`);
      }
      continue;
    }
    if (action === "interrupt") {
      markApplied(entry.run, [control.id]);
      // Resumed since, the team is at work again on the operator's word; and work interrupted on a team that isn't
      // stopped would only be started again.
      const resumed = controls.slice(index + 1).some((c) => c.kind === "resume");
      const stopped = existsSync(join(entry.run, "paused"));
      if (resumed || !stopped) {
        const said = resumed
          ? "The team was resumed before its Mac got to this, so nothing was interrupted."
          : "The team isn't stopped, so nothing was interrupted: stop it first.";
        await say(control, "failed", said);
        log.push(`${whoAsked(control.by)} ${what} (${control.id}): passed over, as ${resumed ? "the team was resumed since" : "the team isn't stopped"}`);
        continue;
      }
      const result = await interruptAndKeep(entry, () => store.tasks.all(), interrupt);
      await say(control, result.outcome, result.said);
      log.push(`${whoAsked(control.by)} ${what} (${control.id}): ${result.outcome}: ${result.said}`);
      continue;
    }
    // Said before the job starts, so its own word (done, failed) is always the newer.
    await say(control, "started", STARTED[action]);
    markApplied(entry.run, [control.id]);
    try {
      start(entry, control);
      log.push(`${whoAsked(control.by)} ${what} (${control.id}): started`);
    } catch (error) {
      const why = (error as Error).message.split("\n")[0] ?? "";
      await say(control, "failed", `The job didn't start: ${why}`);
      log.push(`${whoAsked(control.by)} ${what} (${control.id}): the job didn't start: ${why}`);
    }
  }
  if (waiting) writeFileSync(restartFile(entry.run), waiting);
  else rmSync(restartFile(entry.run), { force: true });
  return log;
}
