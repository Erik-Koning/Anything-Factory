// The factory's code doing the hand-offs a team's map gives it (lib/handoffs.ts, lib/dispatch.ts): starting the member a
// piece of work is due, queueing a merge, running the team's own checks and schedules. It uses no model. It runs as a
// short job of its own, kicked by whatever changed something (a hand-in, a verdict, a merge's end) and by the
// watchdog every minute, one at a time per team; a kick during a run makes it look once more before it ends.
//
// What it starts goes through the same doors as the planner's starts: the role's limit (members by either counted
// together, lib/members.ts), the pace, the operator's pause and holds, the drain, the subscriptions and the machine's
// load. What it merges goes through the merge queue, which checks everything again. Where code can't get something done
// in the time the map gives it, the planner hears once, and code keeps trying.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type BranchFacts,
  codeTakes,
  type DispatchInput,
  type Due,
  forPlanner,
  type Judged,
  type LedgerEntry,
  type Merged,
  next,
  outOfTries,
  owed,
  spentStarts,
  unfinished,
} from "./dispatch.ts";
import { genuine, type RecordKind } from "./attest.ts";
import { gitIn, notRebased, reviewRequired } from "./branches.ts";
import { briefFor, titleFor } from "./briefs.ts";
import { DEFAULT_MIN_QUEUE, instanceId, instancesOf, type LoadedTeam, loadTeam, roleForBranch, teamVars } from "./config.ts";
import { AT_REST, type Handoffs, JOBS, loadHandoffs, quietTicks, RELEASE_EVENTS, stepOf, WHILE_PAUSED, workedOut } from "./handoffs.ts";
import { HARNESS_FILE } from "./harness.ts";
import { laneRefusal } from "./lanes.ts";
import { queueNote } from "./holds.ts";
import { LIGHT_ROLES, machineBusy } from "./load.ts";
import { acquireSlot } from "./lock.ts";
import { noteMapVersion } from "./maps.ts";
import { faults } from "./release/faults.ts";
import { previewRules, releaseProblem } from "./release/layer.ts";
import { previewSetup } from "./release/preview-jobs.ts";
import { previewsUp } from "./release/previews.ts";
import { waitsForYou } from "./release/run.ts";
import {
  changeMember,
  holdStarts,
  lastFinishedOf,
  type MemberNow,
  membersNow,
  membersOf,
  quietNow,
  recordMember,
  runningByInstance,
  taskIn,
  waitingNow,
} from "./members.ts";
import { noteOutages, noTry, talksSince } from "./outages.ts";
import { entryOf, FACTORY_ROOT, readRegistry, type RegistryEntry, stateDir } from "./paths.ts";
import { runner } from "./runner.ts";
import { UNBOXED } from "./sandbox/boxed.ts";
import { modelNow, readSteering, startWait } from "./steer.ts";
import type { StuckBy } from "./tasks/stuck.ts";
import { holdOf } from "./tasks/controls.ts";
import { overturnedOpen } from "./tasks/decisions.ts";
import { branchRef, isLead, leadName } from "./tasks/machines.ts";
import { leadGone, takeTurn, turnsElsewhere } from "./takeover.ts";
import { betsDue, conflictOf, heldWords, isHeld, localDay, moveRefusal, nowIso, sentBack, type Task, withEvent } from "./tasks/model.ts";
import { ideasHeld, unreleased } from "./release.ts";
import { seatsOf } from "./tasks/journey.ts";
import { measurePace, openTeamStore, wholeContext } from "./tasks/ops.ts";
import { uriTrouble } from "./tasks/mongoUri.ts";
import { type Store, update } from "./tasks/store.ts";
import { askedFor, passWith, waitsOnYou, type YourCheck, yourChecks } from "./tasks/your-checks.ts";
import { noteStart } from "./trail.ts";
import { startStep, stepNow, stepsNow } from "./steps.ts";
import * as t3 from "./t3.ts";
import { hash, inShort, localTime, readJson, teamEnv, writeJson } from "./util.ts";
import { cutOffMerges, dropCutOff, queuedAt } from "./verify.ts";

export const DISPATCHER = "dispatcher";
export const ledgerFile = (run: string): string => join(run, "dispatch.jsonl");
const stateFile = (run: string): string => join(run, "dispatch.json");
const againFile = (run: string): string => join(run, "dispatch.again");
const LEDGER_DAYS = 30;
const LEDGER_MOST = 8 * 1024 * 1024;

export function readLedger(run: string): LedgerEntry[] {
  const file = ledgerFile(run);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line): LedgerEntry[] => {
      try {
        return line ? [JSON.parse(line) as LedgerEntry] : [];
      } catch {
        // The last line of a run that was cut off.
        return [];
      }
    });
}
function keepLedger(run: string): void {
  const file = ledgerFile(run);
  if (!existsSync(file) || statSync(file).size < LEDGER_MOST) return;
  const since = new Date(Date.now() - LEDGER_DAYS * 86_400_000).toISOString();
  writeFileSync(
    file,
    readLedger(run)
      .filter((e) => e.at > since)
      .map((e) => `${JSON.stringify(e)}\n`)
      .join("")
  );
}

// What code couldn't do yet and why, for a6g dispatch and the web app: worked out again at every run.
export interface DispatchState {
  at: string;
  mode: string;
  // Whether the planner is ticked only for what waits for it (lib/handoffs.ts quietTicks).
  quiet: boolean;
  pack: string;
  map: string;
  // `heldTill`: until when it waited on something that isn't code's to get past (lib/dispatch.ts before).
  // `role`: who would be started. `by`: which kind of thing holds the start, where that's worth saying (lib/stuck.ts).
  waiting: {
    key: string;
    title: string;
    task: string | null;
    since: string;
    why: string;
    heldTill?: string | undefined;
    role?: string | null;
    by?: StuckBy | undefined;
  }[];
  // The tasks held out of its hands, why and how each is given back, and what of each is due by hand.
  held?: { task: string; words: string; due: string[] }[];
  // What waits for the planner, and since when it has been the same (lib/commands/watchdog.ts decides a quiet tick by it).
  planner: string[];
  plannerSince: string;
  // What waits for the operator's own word (a check their map gives them), with the command that gives it.
  yours?: string[];
  error?: string;
}
export const readDispatchState = (run: string): DispatchState | null => {
  try {
    return readJson<DispatchState | null>(stateFile(run), null);
  } catch {
    return null;
  }
};

// Why code isn't doing the hand-offs the map gives it, or null. Its last look failed, or it hasn't looked for a while:
// the planner's own rules leave them to code, so somebody has to be told (lib/commands/watchdog.ts, lib/health.ts).
const LOOKS_WITHIN_MIN = 15;
export function dispatchTrouble(run: string, now = Date.now()): string | null {
  const state = readDispatchState(run);
  if (!state) return null;
  if (state.error) return state.error;
  return now - Date.parse(state.at) > LOOKS_WITHIN_MIN * 60_000 ? `it hasn't looked since ${localTime(new Date(state.at))}` : null;
}

// --- What it reads ---------------------------------------------------------------------------------------------------

// One the factory didn't record counts for nothing here either (lib/attest.ts), so whoever gives it is started again.
const verdictOf = (team: LoadedTeam, kind: RecordKind, state: string, dir: string, branch: string, subject = branch): Judged | null => {
  try {
    const found = readJson<Judged | null>(join(state, dir, `${branch.replaceAll("/", "_")}.json`), null);
    return found && genuine(team, kind, subject, found) ? found : null;
  } catch {
    return null;
  }
};

export function branchFacts(home: string, team: LoadedTeam, map: Handoffs, t: Task): BranchFacts {
  const state = stateDir(home);
  const branch = t.branch as string;
  const safe = branch.replaceAll("/", "_");
  const review = verdictOf(team, "review", state, "reviews", branch);
  const security = verdictOf(team, "security", state, "security", branch);
  // A result the planner's context has shown is renamed, not gone.
  const merge = [`${safe}.json`, `${safe}.seen.json`]
    .map((name) => {
      try {
        return readJson<Merged | null>(join(state, "merges", name), null);
      } catch {
        return null;
      }
    })
    .filter((m): m is Merged => m !== null)
    .sort((a, b) => b.at.localeCompare(a.at))[0];
  // A mark counts for the round it was made in, and until the merge has said how it went: the process stays on for the
  // checks after merges, which can take an hour.
  const mark = queuedAt(state, safe);
  const handedIn = t.history.findLast((e) => e.to === "review")?.at ?? "";
  const facts: BranchFacts = {
    review,
    security,
    checks: Object.fromEntries(
      Object.keys(map.checks).flatMap((id) => {
        const found = verdictOf(team, "check", join(state, "checks"), id, branch, `${id} ${branch}`);
        return found ? [[id, found]] : [];
      })
    ),
    merge: merge ?? null,
    queued: mark !== null && mark >= handedIn && !(merge && merge.at > mark),
    needsReview: true,
    rebasedFrom: null,
  };
  try {
    const git = gitIn(home);
    const from = branchRef(home, team, branch);
    if (!from.ok) return { ...facts, unread: from.said };
    const tip = git("rev-parse", "--verify", `${from.ref}^{commit}`);
    if (t.sha && tip !== t.sha)
      return { ...facts, unread: `${branch} is at ${tip.slice(0, 9)}, not the ${t.sha.slice(0, 9)} that was handed in: hand it in again` };
    const range = `${team.branch}...${tip}`;
    const changed = git("diff", "--name-only", "--no-renames", range).split("\n").filter(Boolean);
    facts.files = changed;
    facts.needsReview = reviewRequired(team.review, {
      role: roleForBranch(team, branch) ?? "builder",
      touchesHarness: changed.includes(HARNESS_FILE),
      diff: () => git("diff", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", range),
    });
    // An approval of another commit holds for one that's only it rebased; a pass of the security reviewer's the same.
    const judged = review?.verdict === "approve" ? review.sha : null;
    if (judged && judged !== tip && notRebased(git, judged, tip, team.branch) === null) facts.rebasedFrom = judged;
    return facts;
  } catch (error) {
    return { ...facts, unread: (error as Error).message };
  }
}

export interface World {
  entry: RegistryEntry;
  home: string;
  run: string;
  team: LoadedTeam;
  map: Handoffs;
}
// What a role's members run on now: its own model, or its fallback.
const modelOf = (entry: RegistryEntry, team: LoadedTeam, role: string): string => modelNow(entry.run, role, team.roles[role]?.model ?? entry.model);
// How far back the team's sessions are read for whether Claude answers.
const LATELY_MIN = 15;
// How long after a member ended that may still turn out to have been an outage, which it takes two of to show.
const SHOWS_MIN = 15;
// Everything a run reads, at one moment. Unless it's a dry one, what it finds of Claude's own refusals is noted, since how
// a member went depends on it (`noted`, for the log).
export async function gather(
  { entry, home, run, team, map }: World,
  store: Store,
  { dry = false, now = Date.now() }: { dry?: boolean; now?: number } = {}
): Promise<{ input: DispatchInput; requests: number; overturned: number; noted: string[] }> {
  const all = await store.tasks.all();
  const controls = await store.controls.all();
  const roles = Object.keys(team.roles);
  const own = membersNow(run, now);
  // One that has just ended may have ended for want of Claude (lib/outages.ts), which its transcript says.
  const ended = own?.filter((m) => !m.atWork && !m.settled && !m.outage && !(m.ended && now - Date.parse(m.ended) > SHOWS_MIN * 60_000)) ?? [];
  const talks = talksSince({ home }, Math.min(now - LATELY_MIN * 60_000, ...ended.map((m) => Date.parse(m.at))));
  const noted = dry ? [] : noteOutages(entry, talks);
  const outageOf = (m: MemberNow): Pick<MemberNow, "outage"> => {
    const outage = ended.includes(m) ? noTry(m, talks, run, modelOf(entry, team, m.role)) : null;
    return outage ? { outage } : {};
  };
  const members = own && [...own.map((m) => ({ ...m, ...outageOf(m) })), ...stepsNow(run)];
  const counts = runningByInstance(
    run,
    roles.flatMap((role) => instancesOf(team, role))
  );
  if (!members || !counts) throw new Error("T3 Code's database couldn't be read, so who is at work isn't known");
  const running = Object.fromEntries(roles.map((role) => [role, instancesOf(team, role).reduce((sum, id) => sum + (counts[id] ?? 0), 0)]));
  // A member just started for a task that hasn't claimed it yet: the task is spoken for.
  const spoken = new Set(members.filter((m) => m.atWork && m.key.startsWith("start:")).map((m) => m.task));
  // What code leaves alone, has run out of tries at, or holds until a branch in review on the same files is through,
  // takes no place in line: it would keep the work behind it from starting.
  const open = all.filter((t) => t.status === "review" && t.branch && t.sha);
  const begun = all.map((t) => {
    if (t.status !== "approved") return t;
    if (spoken.has(t.id)) return { ...t, status: "building" as const };
    return isHeld(t) || outOfTries(map, t, members) || (!sentBack(t) && conflictOf(t, open)) ? { ...t, status: "blocked" as const } : t;
  });
  const holds = ideasHeld(home, team, all)?.holds;
  const pace = await measurePace(team, run, store, { all: begun, counts, skip: holds });
  // What was said of a proposal, or of a finding the planner may approve, on this machine: what its approval reads.
  const before = Object.keys(map.checks).filter((id) => map.checks[id]?.before === "approved");
  const findings = before.length
    ? all.filter((t) => t.status === "triage" && moveRefusal(t, "approved", "approve", "planner", { all, approval: team.approval }) === null)
    : [];
  const words = Object.fromEntries(
    [...(before.length ? all.filter((t) => t.status === "proposed") : []), ...findings].map((t) => [
      t.id,
      Object.fromEntries(
        before.flatMap((id) => {
          const found = verdictOf(team, "check", join(stateDir(home), "checks"), id, `task:${t.id}`, `${id} task:${t.id}`);
          return found ? [[id, found]] : [];
        })
      ),
    ])
  );
  const branches = Object.fromEntries(open.map((t) => [t.branch as string, branchFacts(home, team, map, t)]));
  const innovator = team.roles["innovator"];
  const [rules, up] = [previewRules(home, team), previewsUp(home)];
  const previews = rules || up.length ? { rules, up, setup: previewSetup({ home, run, team }) } : null;
  const last = readDispatchState(run)?.waiting ?? [];
  const input: DispatchInput = {
    map,
    roles,
    all,
    now,
    hold: holdOf(controls),
    starts: pace.starts,
    branches,
    members,
    running,
    ledger: [...readLedger(run), ...(await turnsElsewhere(entry, team, store)).map(({ key, at }) => takenThere(key, at, map))],
    findings: findings.map((t) => t.id),
    words,
    waited: Object.fromEntries(last.map((w) => [w.key, w.since])),
    before: Object.fromEntries(last.map(({ key, heldTill }) => [key, { heldTill }])),
    landed: landedSince(home),
    minIdeas: innovator ? (innovator.minQueue ?? DEFAULT_MIN_QUEUE) : null,
    ...(holds ? { ideasWait: all.filter(holds).map((t) => t.id) } : {}),
    offLane: Object.fromEntries(
      all
        .filter((t) => t.status === "approved")
        .flatMap((t) => {
          const off = roles.filter((role) => laneRefusal(team, role, t) !== null);
          return off.length ? [[t.id, off]] : [];
        })
    ),
    lastIdeas: innovator ? lastFinishedOf(team, run, "innovator") : null,
    budgetBound: pace.waiting !== null,
    cycles: await store.cycles.all(),
    quietMin: team.watchdog.stuckAfterMin ?? 45,
    walks: team.roles["walker"] ? await (await import("./commands/walks.ts")).unwalkedIn(home, team, store, all) : [],
    ...(previews ? { previews } : {}),
    ...(team.roles["responder"] ? { faults: faults(home).filter((f) => f.state === "new") } : {}),
    ...(Object.values(map.checks).some((check) => stepOf(check.do[0] ?? ""))
      ? { steps: Object.fromEntries(Object.entries(map.steps).map(([id, step]) => [id, stepNow(home, team.branch, step)])) }
      : {}),
    stuck: stuckNow(run, team, map, now),
    ...(quietTicks(map)
      ? {
          begun: roles.flatMap((role) =>
            (runner.atWork(entry.project, instancesOf(team, role)) ?? []).flatMap(({ title }) => {
              const task = taskIn(title);
              return task ? [{ role, task }] : [];
            })
          ),
        }
      : {}),
  };
  return {
    input,
    requests: (await store.requests.all()).filter((r) => r.status === "new").length,
    overturned: overturnedOpen(await store.decisions.all()).length,
    noted,
  };
}
// What's the planner's of the team's whole journeys: records to finish, members to start on reading one or sitting on its
// panel, notes and bets. Nothing where journeys needn't be whole.
function wholeNow(home: string, team: LoadedTeam, all: Task[]): string[] {
  if (!team.journeys.whole) return [];
  const unpromoted = betsDue(all).length ? new Set(unreleased(home, team, all)?.tasks.map((t) => t.id)) : undefined;
  return wholeContext(all, seatsOf(Object.keys(team.roles)), localDay(), unpromoted);
}
// Members who wait on a person, or show nothing any more, for a hand-off the team added about either. One is said once,
// and a quiet one, which has only its title, once a day.
function stuckNow(run: string, team: LoadedTeam, map: Handoffs, now: number): NonNullable<DispatchInput["stuck"]> {
  const asks = (event: string): boolean => map.own.some((id) => map.handoffs[id]?.on === event);
  const file = join(run, "planner-thread");
  const planner = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  const at = new Date(now).toISOString();
  return [
    ...(asks("member.waiting")
      ? waitingNow(run, planner, 5).map(({ thread, title, min }) => ({
          event: "member.waiting" as const,
          key: thread,
          title,
          since: new Date(now - min * 60_000).toISOString(),
        }))
      : []),
    ...(asks("member.quiet")
      ? quietNow(run, planner, team.watchdog.stuckAfterMin ?? 45, now).map((title) => ({
          event: "member.quiet" as const,
          key: `${hash(title).slice(0, 12)}:${at.slice(0, 10)}`,
          title,
          since: at,
        }))
      : []),
  ];
}
// A schedule's turn that the machine which led before took: done, as far as this one goes.
const takenThere = (key: string, at: string, map: Handoffs): LedgerEntry => ({
  ...{ at, key, handoff: "", result: "done", action: "", task: null, sha: null, waited: 0 },
  ...{ mode: map.mode, map: map.hash },
});
// The merges of the last day, for the log: an older one was logged or is past caring.
function landedSince(home: string): { branch: string; sha: string; at: string }[] {
  const dir = join(stateDir(home), "merges");
  const since = new Date(Date.now() - 86_400_000).toISOString();
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      try {
        const record = readJson<(Merged & { branch: string }) | null>(join(dir, name), null);
        return record?.result === "merged" && record.at > since ? [{ branch: record.branch, sha: record.sha, at: record.at }] : [];
      } catch {
        return [];
      }
    });
}

// --- What it does ----------------------------------------------------------------------------------------------------

// `failed`: it was tried and T3 Code didn't say it worked, which is counted (lib/dispatch.ts FAILS); a refusal isn't.
// `held`: it waits on something that passes by itself, and that the planner can't start a member past either.
// `by`: which kind of thing it waits on, for whoever says why nothing starts (lib/stuck.ts).
type Not = { why: string; failed?: true; held?: true; by?: StuckBy };
type Did = { done: true; said: string } | ({ done: false } & Not);

// Why no member of a role can start now, or null: the same refusals the guard gives the planner (lib/guard.ts).
function startRefusal({ entry, run, team, home }: World, role: string): Not | null {
  const lane = team.roles[role];
  if (!lane) return { why: `this team has no ${role}` };
  const waits = startWait(run, role, lane.model ?? entry.model);
  if (waits) return { why: waits.refusal, held: true, by: waits.by };
  const busy = LIGHT_ROLES.includes(role) ? null : machineBusy();
  if (busy) return { why: `this machine is too busy (${busy})`, held: true, by: "load" };
  const drain = join(stateDir(home), "drain");
  if (existsSync(drain) && readFileSync(drain, "utf8").split(/\s+/).includes(role)) return { why: "the environment is draining for a reset", by: "drain" };
  const counts = runningByInstance(run, instancesOf(team, role));
  if (!counts) return { why: "T3 Code's database couldn't be read" };
  const running = Object.values(counts).reduce((sum, n) => sum + n, 0);
  return running >= (lane.limit ?? 0) ? { why: `${running} of ${lane.limit} ${role} places are taken`, by: "places" } : null;
}

// How far back a thread nobody recorded may have been started and still be the one an earlier run asked for.
const LOST_MIN = 180;
async function startMember(world: World, role: string, due: Due, all: Task[]): Promise<Did> {
  const { entry, run, team, home } = world;
  const release = await holdStarts(run, DISPATCHER);
  if (!release) return { done: false, why: "another start was under way" };
  try {
    const refusal = startRefusal(world, role);
    if (refusal) return { done: false, ...refusal };
    // The planner may have started one on it since, or before this map was turned on.
    const theirs = due.task ? (runner.atWork(entry.project, instancesOf(team, role)) ?? []).find((x) => taskIn(x.title) === due.task?.id) : undefined;
    const title = titleFor(due, role);
    const instance = instanceId(team, role);
    const model = modelOf(entry, team, role);
    const keep = (thread: string): void =>
      recordMember(run, { thread, role, instance, model, title, key: due.key, task: due.task?.id ?? null, sha: due.sha, at: new Date().toISOString() });
    // One that T3 Code started without its answer reaching us (a slow CLI, a crash between the two): it's taken as ours,
    // as the watchdog does with a planner's, and never started a second time.
    const lost = (): string | null => {
      const known = new Set(membersOf(run).map((m) => m.thread));
      return t3.threadsStartedAlone(entry.project, instance, title, LOST_MIN)?.find((x) => !known.has(x)) ?? null;
    };
    const orphan = lost();
    if (theirs && !orphan) return { done: false, why: `a ${role} is on it already (${theirs.title})` };
    if (orphan) {
      keep(orphan);
      return { done: true, said: `took on a ${role} an earlier run started (${orphan})` };
    }
    const lane = team.roles[role];
    const { id, error } = runner.start(entry.project, briefFor({ ...due, role }, { home, team, all }), {
      instance,
      model,
      title,
      ...(lane?.worktree ? { worktree: team.branch } : {}),
    });
    const thread = id ?? lost();
    if (!thread) return { done: false, failed: true, why: `T3 Code didn't start it: ${error || "no id"}`, by: "failed" };
    keep(thread);
    noteStart(team, run, { role, thread });
    return { done: true, said: `started a ${role} (${thread})` };
  } finally {
    release();
  }
}

// The environment what it runs gets: this team's (its vars and its own Docker engine, which its gate may need), as the
// dispatcher, whoever kicked it.
export const dispatcherEnv = (
  { name, home, run, docker }: Pick<RegistryEntry, "name" | "home" | "run" | "docker">,
  team: Pick<LoadedTeam, "vars"> | null
): NodeJS.ProcessEnv =>
  teamEnv({
    ...(team ? teamVars(team, { home, run }) : {}),
    ...(docker ? { DOCKER_HOST: docker.host } : {}),
    A6G_TEAM: name,
    A6G_ROLE: DISPATCHER,
    A6G_BASE: undefined,
    A6G_HOME_DIR: home,
    A6G_RUN: run,
    A6G_MERGE_QUEUED: undefined,
    A6G_MERGE_MARK: undefined,
    // A member in a container asked for what set this off (lib/sandbox/broker.ts): what follows is the team's own, and
    // doesn't run in there.
    ...UNBOXED,
  });

// Merges whose login session ended before their turn, or during it, go back in the line in the order they were first queued.
// Only a process of the session there is now can do that, one that reads the tasks itself; whoever asked for them doesn't
// have to ask again.
export function requeue(entry: RegistryEntry, team: LoadedTeam, log: (text: string) => void): void {
  const state = stateDir(entry.home);
  const cut = cutOffMerges(state);
  if (!cut.length || uriTrouble()) return;
  for (const { branch, args } of cut) {
    const safe = branch.replaceAll("/", "_");
    // Somebody queued it meanwhile.
    if (queuedAt(state, safe) === null) {
      const queued = spawnSync(process.execPath, [entryOf(FACTORY_ROOT), "merge", ...args, "--queue"], {
        cwd: entry.home,
        encoding: "utf8",
        env: dispatcherEnv(entry, team),
        timeout: 60_000,
      });
      log(
        queued.status === 0
          ? `queued ${branch} again: the login session its merge ran in had ended`
          : `${branch} wasn't queued again: ${`${queued.stderr ?? ""}`.trim().split("\n")[0]}`
      );
      if (queued.status !== 0) continue;
    }
    dropCutOff(state, safe);
  }
}

async function act(world: World, due: Due, all: Task[], store: Store): Promise<Did> {
  const { entry, home, run } = world;
  if (due.action === "queue merge") {
    const args = ["merge", due.branch as string, "--queue", ...(due.rebasedFrom ? ["--rebased-from", due.rebasedFrom] : [])];
    const queued = spawnSync(process.execPath, [entryOf(FACTORY_ROOT), ...args], {
      cwd: home,
      encoding: "utf8",
      env: { ...dispatcherEnv(entry, world.team), A6G_RULE: `${due.handoff} (${due.event})` },
      timeout: 60_000,
    });
    return queued.status === 0
      ? { done: true, said: `queued ${due.branch}` }
      : { done: false, why: `the merge queue didn't take it: ${`${queued.stderr ?? ""}`.trim().split("\n")[0]}` };
  }
  if (due.role) return startMember(world, due.role, due, all);
  if (JOBS.includes(due.action)) return startStep(world, due.title, due, due.action);
  if (due.action === "log") {
    const { writeLog } = await import("./commands/tools.ts");
    const merged = due.event === "merge.landed";
    writeLog(
      home,
      world.team.title,
      merged ? `merged ${due.branch}${due.task ? ` (#${due.task.id} ${due.task.title})` : ""} at ${due.sha}` : lineOf(due),
      `${merged ? "merge" : due.handoff} ${due.task?.id ?? ""}`.trim()
    );
    return { done: true, said: "logged it" };
  }
  const step = stepOf(due.action);
  if (step) return startStep(world, step, due);
  if (due.action === "notify" || due.action === "ask operator") {
    const about = due.task ? `#${due.task.id} ${due.task.title}` : due.title;
    const given = due.check ? passWith(asked(due)) : "";
    const there = world.entry.tasks?.store === "mongo" ? " Or give it on the web app, under Waiting on you." : "";
    const text =
      due.action === "notify"
        ? `# ${due.title}\n\n${[due.task || !(due.note || due.brief) ? about : "", due.note, due.brief].filter(Boolean).join("\n\n")}\n`
        : `# ${due.title}: ${about}\n\n${due.brief ? `${due.brief}\n\n` : ""}${
            due.branch
              ? `It has its reviewer's approval, and merges once you agree. To agree: ${given}. To send it back: the same with issues, and --note "what's wrong".${there}`
              : `It's approved only once you agree: ${given}.${there}`
          }\n`;
    // On the task too, so the web app can show it and take the answer (lib/tasks/your-checks.ts).
    if (due.action === "ask operator" && due.task && due.check && due.sha)
      // A change like any other, so whoever watches for those (the web app's emails) sees it.
      await update(store.tasks, due.task.id, (t) =>
        withEvent(askedFor(t, { ...asked(due), brief: due.brief ?? null, at: nowIso() }), DISPATCHER, `asked the operator for the check "${due.title}"`)
      );
    messageOperator(run, due.key, text);
    return { done: true, said: "a message to the operator" };
  }
  if (due.action === "tell planner") {
    tell(run, `${lineOf(due)}${due.brief && due.task ? ` ${due.brief}` : ""}`);
    return { done: true, said: "told the planner" };
  }
  return { done: false, why: `code has no way to ${due.action}` };
}

// A check of the operator's own that's due, as its task keeps it.
const asked = (due: Due): Omit<YourCheck, "brief" | "at"> => ({
  check: due.check ?? "",
  title: due.title,
  before: due.branch ? "merging" : "approved",
  subject: due.branch ?? `task:${due.task?.id}`,
  sha: due.sha ?? "",
});

// A message to the operator, through the outbox the watchdog sends from: one per key, however often it's written.
export function messageOperator(run: string, key: string, text: string): void {
  mkdirSync(join(run, "outbox"), { recursive: true });
  const stamp = localTime()
    .slice(0, 16)
    .replace(/[^\d]+/g, "-");
  writeFileSync(join(run, "outbox", `${stamp}-${hash(key).slice(0, 8)}.md`), text);
}

// The planner hears now, or once it can work (lib/steer.ts).
export function tell(run: string, text: string): void {
  const file = join(run, "planner-thread");
  const planner = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  if (!planner || readSteering(run)?.waiting["planner"] || !runner.message(planner, text)) queueNote(run, text);
}

// Paused by the operator, or at rest until new work arrives, which the watchdog sees and lifts (a schedule's turn that
// falls meanwhile is taken once, when it's back).
export const pausedNow = (run: string): boolean => ["paused", "complete", "idle"].some((flag) => existsSync(join(run, flag)));
// All that code may do for a team that isn't at work, or null for one that is: its app is in use all the same, so what
// comes back is still read and what's up still taken down.
const onlyNow = (run: string): readonly string[] | null => (existsSync(join(run, "paused")) ? WHILE_PAUSED : pausedNow(run) ? AT_REST : null);
const has = (map: Handoffs, jobs: readonly string[]): boolean =>
  [...Object.values(map.schedules).filter((s) => s.by === "code"), ...Object.values(map.handoffs)].some((h) => h.do.some((job) => jobs.includes(job)));
// The same in words, for whoever pauses a team; "" for one that has nothing of the kind.
export function stillGoesOn(entry: RegistryEntry): string {
  let world: World | string;
  try {
    world = worldOf(entry);
  } catch {
    return "";
  }
  if (typeof world === "string") return "";
  const { map } = world;
  const goes = [
    ...(has(map, ["collect"]) ? ["errors and outages of the live app are still read, filed and told to you"] : []),
    ...(has(map, ["remove preview"]) ? ["previews are still taken down on time"] : []),
  ].join(", and ");
  return goes && `${goes.charAt(0).toUpperCase()}${goes.slice(1)}.`;
}

// Members whose turn has ended: what they were for is done, or they're left for the next look to start again or raise.
function settle(run: string, members: MemberNow[], input: DispatchInput): void {
  const outages = new Set(membersOf(run).flatMap((m) => (m.outage ? [m.thread] : [])));
  for (const m of members) {
    if (m.atWork || m.settled || m.role === "step") continue;
    const t = input.all.find((x) => x.id === m.task);
    const done = !t || !unfinished(m, t, input.branches, input.words);
    if (!m.ended || done || (m.outage && !outages.has(m.thread)))
      changeMember(run, m.thread, {
        ended: m.ended ?? new Date().toISOString(),
        ...(done ? { settled: true } : {}),
        ...(m.outage ? { outage: m.outage } : {}),
      });
  }
}

// The turns that can't come to anything before the operator has agreed to a script, or given a secret: put off, and taken
// as soon as they have, where one that was tried and failed would wait for its next turn, a week from here maybe.
function heldForYou({ home, run, team }: World, dues: Due[]): { dues: Due[]; held: { due: Due; why: string }[] } {
  if (!dues.some((due) => due.event === "schedule" && JOBS.includes(due.action))) return { dues, held: [] };
  const waits = waitsForYou({ home, run, team });
  const why = (due: Due): string | null => (due.event === "schedule" ? (waits[due.action as keyof typeof waits] ?? null) : null);
  return { dues: dues.filter((due) => why(due) === null), held: dues.flatMap((due) => (why(due) === null ? [] : [{ due, why: why(due) as string }])) };
}
const putOff = (due: Due, why: string): string => `waits:${due.action.replaceAll(" ", "-")}:${hash(why).slice(0, 8)}`;

// One look at the team: what's due, and what code takes of it, done. Resolves to what it did, in lines for the log.
export async function dispatchOnce(
  world: World,
  { dry = false, only = null }: { dry?: boolean; only?: readonly string[] | null } = {}
): Promise<{ said: string[]; state: DispatchState }> {
  const { run, home, team, map } = world;
  const said: string[] = [];
  const store = await openTeamStore(team, run, home);
  try {
    const { input, requests, overturned, noted } = await gather(world, store, { dry });
    said.push(...noted);
    if (!dry && !only) settle(run, input.members, input);
    const found = owed(input).filter((due) => !only || only.includes(due.action));
    const { dues, held } = heldForYou(world, found);
    const steps = next(input, dues);
    const waits = (due: Due, why: string, by?: StuckBy): DispatchState["waiting"][number] => ({
      ...{ key: due.key, title: due.title, task: due.task?.id ?? null, since: due.since, why },
      ...(due.role ? { role: due.role } : {}),
      ...(by ? { by } : {}),
    });
    const waiting: DispatchState["waiting"] = [
      ...held.map(({ due, why }) => waits(due, why)),
      ...spentStarts(map, dues).map(({ due, why }) => waits(due, why, "tries")),
    ];
    const couldnt: { due: Due; why: string }[] = [];
    const unread = releaseProblem(home);
    if (unread) waiting.push({ key: "release.json", title: "Read .a6g/release.json", task: null, since: new Date().toISOString(), why: unread });
    const entry = (due: Due, result: LedgerEntry["result"], why?: string): void => {
      const line: LedgerEntry = {
        at: new Date().toISOString(),
        key: due.key,
        handoff: due.handoff,
        result,
        action: due.action,
        task: due.task?.id ?? null,
        sha: due.sha,
        waited: Math.max(0, Math.round((Date.now() - Date.parse(due.since)) / 60_000)),
        mode: map.mode,
        map: map.hash,
        ...(why ? { why } : {}),
      };
      if (!dry) appendFileSync(ledgerFile(run), `${JSON.stringify(line)}\n`);
    };
    // Told once for each reason, and not at each turn that's put off.
    const unsaid = held.filter(({ due, why }) => !input.ledger.some((e) => e.key === putOff(due, why)));
    if (unsaid.length && !dry) {
      messageOperator(
        run,
        unsaid.map(({ due, why }) => putOff(due, why)).join(),
        `# It waits for you: ${unsaid.map(({ due }) => due.title.toLowerCase()).join("; ")}\n\n${unsaid.map(({ due, why }) => `- ${due.title}: ${why}`).join("\n")}\n\nIt starts by itself once that's done.\n`
      );
      for (const { due, why } of unsaid) entry({ ...due, key: putOff(due, why) }, "told", why);
    }
    // What came of a due in this look, so the planner isn't handed one that was done after all, or that's only held.
    const settled = new Set<string>();
    for (const { due, what, why } of steps) {
      if (what === "would") entry(due, "would");
      else if (what === "tell") {
        if (!settled.has(due.key)) couldnt.push({ due, why: why ?? "" });
      } else if (what === "wait") waiting.push(waits(due, why ?? "", "failed"));
      else if (dry) said.push(`would ${due.action}: ${due.key}`);
      // The pause may have come since this run began.
      else if (onlyNow(run)?.includes(due.action) === false) continue;
      else {
        // Another machine may lead by now (lib/takeover.ts): what's left here is its.
        const gone = await leadGone(world.entry, team, store);
        if (gone) {
          said.push(`stopped: ${gone}`);
          break;
        }
        if (due.event === "schedule" && !(await takeTurn(world.entry, team, store, due.key))) continue;
        const did = await act(world, due, input.all, store);
        if (did.done || did.held) settled.add(due.key);
        if (did.done) {
          entry(due, "done");
          said.push(`${due.title} ${due.key}: ${did.said}`);
        } else {
          if (did.failed) entry(due, "failed", did.why);
          const before = input.before?.[due.key];
          const heldTill = did.held || (!before && due.tried !== undefined) ? new Date().toISOString() : before?.heldTill;
          waiting.push({ ...waits(due, did.why, did.by), heldTill });
        }
      }
    }
    // What the map leaves to the planner while code does the rest: nobody else brings it to them, since the members code
    // starts report to no one.
    const acts = map.mode === "half" || map.mode === "on";
    const known = new Set(input.ledger.filter((e) => e.result !== "would").map((e) => e.key));
    for (const due of dues)
      // The team's own checks and the members code started for them are code's in every mode, so what's wrong with one is
      // said in every mode. The merge queue tells the planner of a refusal itself (lib/commands/merge.ts).
      // A schedule's turn is news once, and with quiet ticks nothing else would bring it.
      if (
        acts ||
        due.event === "check" ||
        (due.event === "schedule" && quietTicks(map)) ||
        due.event === "member.stopped" ||
        Object.hasOwn(RELEASE_EVENTS, due.event)
      )
        if (due.by === "planner" || (due.by === "code" && !codeTakes(map.mode, due)))
          if (!known.has(due.key) && !due.key.startsWith("refused:")) couldnt.push({ due, why: "" });
    const tells: typeof couldnt = [];
    for (const one of couldnt) if (dry || one.due.event !== "schedule" || (await takeTurn(world.entry, team, store, one.due.key))) tells.push(one);
    // One left up may cost money, and one cut off may have left a copy of real data, whoever else hears of it.
    for (const { due, why } of dry ? [] : tells)
      if (due.event === "preview.over" || (due.event === "schedule" && JOBS.includes(due.action)) || only)
        messageOperator(run, due.key, `# ${due.title}: it needs you\n\n${lineOf(due)} Code couldn't: ${why}. a6g release says what's up.\n`);
    if (tells.length && !dry) {
      if (!only)
        tell(
          run,
          [
            `dispatcher: ${tells.length === 1 ? "this is yours" : "these are yours"} now.`,
            ...tells.map(({ due, why }) => {
              const late = waiting.find((w) => w.key === due.key);
              return `- ${lineOf(due)}${why ? ` Code couldn't: ${why}${late ? ` (${late.why})` : ""}.` : ""}`;
            }),
          ].join("\n")
        );
      for (const { due, why } of tells) entry(due, "told", why || "the map gives it to the planner");
      said.push(`told ${only ? "the operator" : "the planner"} of ${tells.length}: ${tells.map(({ due }) => due.key).join(", ")}`);
    }
    const planner = forPlanner(input, dues, { requests, overturned, whole: wholeNow(home, team, input.all) });
    const before = readDispatchState(run);
    const same = before && JSON.stringify(before.planner) === JSON.stringify(planner);
    const state: DispatchState = {
      at: new Date().toISOString(),
      mode: map.mode,
      quiet: quietTicks(map),
      pack: map.pack.name,
      map: map.hash,
      waiting,
      held: input.all.filter(isHeld).map((t) => ({
        task: t.id,
        words: heldWords(t) ?? "",
        due: dues.filter((d) => d.key.startsWith("held:") && d.task?.id === t.id).map((d) => d.title),
      })),
      planner,
      plannerSince: same ? before.plannerSince : new Date().toISOString(),
      yours: dues.flatMap((due) => (due.action === "ask operator" && due.task ? [waitsOnYou(due.task, asked(due))] : [])),
    };
    if (!dry && !only) writeJson(stateFile(run), state);
    return { said, state };
  } finally {
    await store.close();
  }
}
// What waits for the operator's own word now: from the tasks, since they may have given one since the last look, or while
// the team is paused.
export async function yourWord(entry: RegistryEntry): Promise<string[]> {
  const last = readDispatchState(entry.run)?.yours ?? [];
  if (!last.length) return [];
  try {
    const store = await openTeamStore(loadTeam(entry.home, { strict: false }), entry.run, entry.home);
    try {
      return (await store.tasks.all()).flatMap((t) => yourChecks(t).map((c) => waitsOnYou(t, c)));
    } finally {
      await store.close();
    }
  } catch {
    return last;
  }
}
// A due, as the planner reads it.
export function lineOf(due: Due): string {
  const t = due.task;
  const about = t ? ` #${t.id} ${t.title.slice(0, 80)}` : due.tasks?.length ? ` ${due.tasks.map((id) => `#${id}`).join(", ")}` : "";
  return `${due.title}${about || due.branch || (due.brief && !t) || !due.note ? ":" : ""}${about}${due.branch ? ` (${due.branch}${due.sha ? ` at ${due.sha.slice(0, 9)}` : ""})` : ""}${due.brief && !t ? ` ${due.brief}` : ""}${due.note ? `: ${due.note.replace(/\.$/, "")}` : ""}.`;
}

// The team as a run needs it, or why code does nothing for it now.
export function worldOf(entry: RegistryEntry): World | string {
  if (entry.worker || !entry.tasks) return "code dispatches on the team's lead, from its task graph";
  try {
    readdirSync(join(entry.home, ".a6g"));
  } catch (error) {
    return `its checkout can't be read from here (${(error as NodeJS.ErrnoException).code ?? (error as Error).message})`;
  }
  const team = loadTeam(entry.home, { strict: false });
  if (team.board.type !== "tasks") return "its board isn't a task graph";
  if (!isLead(team)) return `the team's lead is ${leadName(team)}`;
  const map = loadHandoffs(entry.home, team);
  return workedOut(map) ? { entry, home: entry.home, run: entry.run, team, map } : "its map gives code nothing to do";
}

// The map gives code nothing now: what it last said would have the planner leave its own work to code.
const forget = (run: string): void => rmSync(stateFile(run), { force: true });

// A run of the dispatcher for one team: a look, and another for as long as someone asks for one meanwhile.
export async function dispatchTeam(name: string): Promise<string[]> {
  const entry = readRegistry(name);
  if (!entry) return [`no team ${name}`];
  const only = onlyNow(entry.run);
  const release = await acquireSlot([join(entry.run, ".dispatch.lock")], { waitMin: 0, holder: DISPATCHER });
  if (!release) {
    writeFileSync(againFile(entry.run), "");
    return [];
  }
  const said: string[] = [];
  const log = (text: string): void => {
    said.push(text);
    appendFileSync(join(entry.run, "dispatch.log"), `${localTime()} ${text}\n`);
  };
  try {
    keepLedger(entry.run);
    for (let look = 0; look < 5; look++) {
      rmSync(againFile(entry.run), { force: true });
      const world = worldOf(entry);
      if (typeof world === "string") {
        if (!only) forget(entry.run);
        break;
      }
      if (only && !has(world.map, only)) break;
      // Before anything is done under it: the ledger names each version by its hash.
      noteMapVersion(world.home, world.run, world.team);
      for (const line of (await dispatchOnce(world, { only })).said) log(line);
      if (!existsSync(againFile(entry.run)) || onlyNow(entry.run) !== only) break;
    }
  } catch (error) {
    const why = inShort(error);
    const before = readDispatchState(entry.run);
    // Said once, not every minute.
    if (before?.error !== why) log(`couldn't dispatch: ${why}`);
    writeJson(stateFile(entry.run), {
      ...(before ?? { mode: "", quiet: false, pack: "", map: "", waiting: [], planner: [], plannerSince: "" }),
      at: new Date().toISOString(),
      error: why,
    });
  } finally {
    release();
  }
  return said;
}

// Something changed: a run of its own, not waited for. A no-op where the map gives code nothing, which is every team
// that hasn't chosen otherwise.
export function kick(name: string | undefined): void {
  if (!name || process.env.A6G_NO_DISPATCH === "1") return;
  try {
    const entry = readRegistry(name);
    if (!entry) return;
    const only = onlyNow(entry.run);
    // A map that doesn't load is the run's to say, in its log.
    let world: World | string | null = null;
    try {
      world = worldOf(entry);
    } catch {}
    if (only && (world === null || typeof world === "string" || !has(world.map, only))) return;
    if (typeof world === "string") return forget(entry.run);
    const log = openSync(join(entry.run, "dispatch.out"), "w");
    spawn(process.execPath, [entryOf(FACTORY_ROOT), "dispatch", "run", name], {
      cwd: entry.run,
      detached: true,
      stdio: ["ignore", log, log],
      env: dispatcherEnv(entry, world?.team ?? null),
    }).unref();
    closeSync(log);
  } catch {
    // The watchdog's next minute looks again; whatever kicked it has done its own work.
  }
}
