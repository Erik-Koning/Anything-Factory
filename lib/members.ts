// The members the factory's code starts itself (lib/dispatcher.ts), beside those the planner delegates to. T3 Code counts
// the planner's as its thread's subagents; these are threads of their own, kept here (members.json in the run folder)
// with what each was started for. Every count of a role's members goes through this file, so the two add up to one limit
// however a member was started. A team whose code starts nobody has no members.json, and its counts are T3 Code's alone.
import { join } from "node:path";
import { instancesOf, type Team } from "./config.ts";
import { acquireSlot } from "./lock.ts";
import * as t3 from "./t3.ts";
import { readJson, writeJson } from "./util.ts";

export interface Member {
  thread: string;
  role: string;
  instance: string;
  title: string;
  // What it was started for: the due's key (lib/dispatch.ts), its task and, for one that judges, the commit.
  key: string;
  task: string | null;
  sha: string | null;
  at: string;
  // What it runs on (missing for one started before this was kept).
  model?: string;
  // When it was first seen to have ended its turn, and whether what came of that has been settled (finished, or the
  // planner told).
  ended?: string;
  settled?: boolean;
  // Claude's own error it ended on, in Claude's words, when that was no try at its work (lib/outages.ts noTry).
  outage?: string;
}
interface Kept {
  // Ever started on each instance: a count that only grows, as T3 Code's own does (startedByInstance).
  started: Record<string, number>;
  members: Member[];
}
const KEEP_DAYS = 3;
export const membersFile = (run: string): string => join(run, "members.json");
const read = (run: string): Kept => {
  try {
    return readJson<Kept>(membersFile(run), { started: {}, members: [] });
  } catch {
    return { started: {}, members: [] };
  }
};
export const membersOf = (run: string): Member[] => read(run).members;

// One start by code at a time: the count and the start are one step. The planner's own go through the guard's count, just
// before T3 Code makes them, so one made in the same second as code's can pass a role's limit by one, for that member.
export const holdStarts = (run: string, holder: string, waitMin = 1): Promise<(() => void) | null> =>
  acquireSlot([join(run, ".starts.lock")], { waitMin, holder });

export function recordMember(run: string, member: Member): void {
  const kept = read(run);
  const since = Date.now() - KEEP_DAYS * 86_400_000;
  writeJson(membersFile(run), {
    started: { ...kept.started, [member.instance]: (kept.started[member.instance] ?? 0) + 1 },
    members: [...kept.members.filter((m) => !m.settled || Date.parse(m.at) > since), member],
  } satisfies Kept);
}
export function changeMember(run: string, thread: string, change: Partial<Member>): void {
  const kept = read(run);
  writeJson(membersFile(run), { ...kept, members: kept.members.map((m) => (m.thread === thread ? { ...m, ...change } : m)) } satisfies Kept);
}

export interface MemberNow extends Member {
  atWork: boolean;
  // Minutes since its thread last showed anything, for one at work.
  quiet?: number;
  // How it went, for a step that ended without a verdict (lib/steps.ts).
  said?: string;
}
// Each member with whether it's at work now; null when T3 Code's database couldn't be read. One started moments ago,
// whose thread isn't in the database yet, counts as at work.
const SETTLES_MS = 90_000;
export function membersNow(run: string, now = Date.now()): MemberNow[] | null {
  const members = membersOf(run);
  if (!members.length) return [];
  const runs = t3.threadRuns(members.map((m) => m.thread));
  if (!runs) return null;
  const by = new Map(runs.map((r) => [r.thread, r]));
  return members.map((m) => {
    const found = by.get(m.thread);
    const fresh = now - Date.parse(m.at) < SETTLES_MS;
    const atWork = found ? t3.runAtWork(found) || (fresh && found.status === null && !found.gone) : fresh;
    return { ...m, atWork, ...(atWork && found ? { quiet: Math.floor((now - Date.parse(found.updated)) / 60_000) } : {}) };
  });
}

// The task some words (a brief, a thread's title) are for: the first they name, as "#12", "task 12", a member's title
// ("b12 · …", "r12-…") or a branch (a6g/b12-…). Any other is one they only mention. A version ("v1-api") names none.
const NAMES_TASK = /(?:#|\btask\s+#?)(\d+)(?!\d|\.\d)|(?:^|[/\s(])(?:[a-uw-z]-?|x-[a-z-]+-)(\d+)(?=-[a-z]|\s·)/i;
export function taskIn(text: string): string | null {
  const found = NAMES_TASK.exec(text);
  return found ? (found[1] ?? found[2] ?? null) : null;
}

// Members at work on each instance, however they were started.
export function runningByInstance(run: string, ids: string[]): Record<string, number> | null {
  const planners = t3.runningByInstance(ids);
  const own = membersNow(run);
  if (!planners || !own) return null;
  return Object.fromEntries(ids.map((id) => [id, (planners[id] ?? 0) + own.filter((m) => m.instance === id && m.atWork).length]));
}
export function startedByInstance(run: string, ids: string[]): Record<string, number> | null {
  const planners = t3.startedByInstance(ids);
  if (!planners) return null;
  const { started } = read(run);
  return Object.fromEntries(ids.map((id) => [id, (planners[id] ?? 0) + (started[id] ?? 0)]));
}
// The planner's members and code's, by instance, for a report.
export function countsNow(run: string, planner: string): { instance: string; n: number }[] {
  const counts = new Map(t3.childCounts(planner).map(({ instance, n }) => [instance, n]));
  for (const m of membersNow(run) ?? []) if (m.atWork) counts.set(m.instance, (counts.get(m.instance) ?? 0) + 1);
  return [...counts].map(([instance, n]) => ({ instance, n }));
}
export const quietNow = (run: string, planner: string, quietMin: number, now = Date.now()): string[] => {
  const own = membersNow(run)?.filter((m) => m.atWork) ?? [];
  const runs = own.length ? (t3.threadRuns(own.map((m) => m.thread)) ?? []) : [];
  return [...t3.quietChildren(planner, quietMin), ...runs.filter((r) => now - Date.parse(r.updated) > quietMin * 60_000).map((r) => r.title)];
};
export const waitingNow = (run: string, planner: string, waitMin: number): t3.WaitingMember[] => [
  ...t3.waitingChildren(planner, waitMin),
  ...t3.waitingThreads(
    membersNow(run)
      ?.filter((m) => m.atWork)
      .map((m) => m.thread) ?? [],
    waitMin
  ),
];
// The latest member of a role that finished, however it was started.
export function lastFinishedOf(team: Pick<Team, "name" | "roles">, run: string, role: string): { started: string; ended: string } | null {
  const theirs = t3.lastFinished(instancesOf(team as Team, role));
  const own = membersOf(run)
    .filter((m) => m.role === role && m.ended)
    .map((m) => ({ started: m.at, ended: m.ended as string }))
    .sort((a, b) => b.ended.localeCompare(a.ended))[0];
  return own && (!theirs || own.ended > theirs.ended) ? own : theirs;
}
