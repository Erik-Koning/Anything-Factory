// Spending that goes nowhere, stopped: a task that keeps costing while it doesn't move forward, because something loops
// (a member that fails the same way each time, a review sent back on the same point, agents talking past each other),
// and a team that spends with nothing moving anywhere. Work that costs and moves is never stopped, however much it
// costs: that's the budget's to limit (lib/budget.ts).
//
// What a task has spent since it last moved forward comes from what each dollar was for (lib/attribution.ts), hour by
// hour (UsageRow.hours, every machine's), counted from the hour after the step so that nothing spent before it counts;
// whether it moved, from its history. Only approved work is held to it (approved, building, in review): what's still
// proposed, researched or weighed by a council is the approver's and the operator's to settle, and a direction
// proposal has its own page. A task is stopped when it has spent the limit since then and its history shows a loop
// (sent back, let go, handed in again at the same commit, notes going back and forth), or twice the limit with nothing
// in its history at all (one member spinning). The team is paused when it has spent its limit with nothing moving
// anywhere: no task forward, none added, nothing raised to the operator, since then or since the operator last
// resumed it.
//
// Pure: the watchdog applies what this finds (a stopped task raised to the operator as a question, whose answer tries
// it again or gives it up; a pause by "loops").
import type { Limits } from "./tasks/controls.ts";
import type { Event, Status, Task } from "./tasks/model.ts";
import { round, type UsageDay } from "./tasks/spend.ts";

// A team's limits, in API-equivalent dollars since the last move forward; null turns one off.
export interface LoopLimits {
  task: number | null;
  team: number | null;
}
// What the factory holds a team to when it says nothing: well above what a task costs that moves (on a busy team, a
// merged task's whole life cost $4–5, rarely past $25, and its costliest day $34), and a few hours of a busy team's
// spend with nothing moving.
export const LOOP_DEFAULTS: LoopLimits = { task: 25, team: 60 };
export const loopLimitsOf = (limits: Pick<Limits, "loops"> | null): LoopLimits => ({ ...LOOP_DEFAULTS, ...(limits?.loops ?? {}) });
// The limits in words (a6g budget, the web app's word on a change).
export const describeLoops = (loops: LoopLimits): string =>
  `spending that goes nowhere stops a task after ${loops.task === null ? "no amount (off)" : `$${loops.task}`} and pauses the team after ${loops.team === null ? "no amount (off)" : `$${loops.team}`}`;

// How far along a status is: a move to a later one is a step forward; blocked and question say nothing either way.
const STAGE: Partial<Record<Status, number>> = { triage: 0, proposed: 1, researching: 1, approved: 2, building: 3, review: 4, done: 5 };
// Kinds whose cost isn't their own work: a journey's is verification spread over the team's, the design check-in waits
// on the operator, and a direction proposal is answered on its own page, never as a question.
const PASSED_OVER = new Set(["journey", "design", "direction"]);
// The statuses of approved work: the only ones a stop takes a task from, and "try it again" puts it back to approved.
export const HELD: ReadonlySet<Status> = new Set<Status>(["approved", "building", "review"]);

export interface TaskLoop {
  task: string;
  title: string;
  spent: number;
  // When it last moved forward.
  since: string;
  // What its history shows since then, in words ("sent back 3 times").
  signs: string[];
}
export interface TeamLoop {
  spent: number;
  since: string;
}

// When a task last moved forward, and the signs of a loop in its history since: each send-back (review to approved or
// building), each time a member let it go (building to approved), each hand-in at a commit it was handed in at before,
// and the notes left on it.
export function lastStep(task: Pick<Task, "createdAt" | "history">): {
  at: string;
  sentBack: number;
  letGo: number;
  again: number;
  notes: number;
  by: Set<string>;
} {
  let at = task.createdAt;
  let sentBack = 0;
  let letGo = 0;
  let again = 0;
  let notes = 0;
  const by = new Set<string>();
  const handedIn = new Set<string>();
  const reset = (e: Event) => {
    at = e.at;
    sentBack = letGo = again = notes = 0;
    by.clear();
  };
  for (const e of task.history) {
    const from = e.from ? STAGE[e.from as Status] : undefined;
    const to = e.to ? STAGE[e.to as Status] : undefined;
    if (e.to === "review" && e.sha) {
      if (handedIn.has(e.sha)) again += 1;
      else {
        handedIn.add(e.sha);
        reset(e);
      }
    } else if (e.from === "review" && (e.to === "approved" || e.to === "building")) sentBack += 1;
    else if (e.from === "building" && e.to === "approved") letGo += 1;
    // Taken up again after a send-back or a let-go: the loop going round, not a step.
    else if (e.from === "approved" && e.to === "building" && (sentBack || letGo)) continue;
    else if (to !== undefined && (from === undefined || to > from)) reset(e);
    else if (/^(?:review approved|security passed|added as )/.test(e.what)) reset(e);
    else if (e.what === "added a note") {
      notes += 1;
      by.add(e.by.split("@")[0] ?? e.by);
    }
  }
  return { at, sentBack, letGo, again, notes, by };
}

// What rows for `task` (or every row, with null) spent after the hour `since` falls in, every machine's: what was
// spent in that hour may have come before it, so it never counts (a stop comes later for it, never sooner). Rows
// counted before hours were kept can't be placed in time, so they count for nothing here.
export function spentSince(days: UsageDay[], since: string, task: string | null): number {
  const after = new Date(since).toISOString().slice(0, 13);
  let spent = 0;
  for (const day of days)
    for (const row of day.rows) {
      if (task !== null && row.task !== task) continue;
      for (const [hour, cost] of Object.entries(row.hours ?? {})) if (hour > after) spent += cost;
    }
  return round(spent);
}

const times = (n: number, what: string) => `${what} ${n === 1 ? "once" : n === 2 ? "twice" : `${n} times`}`;

// The tasks spending without moving, and the team, by `limits`. `resumedAt`: when the operator last resumed the team
// (a pause by "loops" included), which a team's stall is counted from at the earliest.
export function findLoops(opts: { tasks: Task[]; days: UsageDay[]; limits: LoopLimits; resumedAt?: string | null }): {
  tasks: TaskLoop[];
  team: TeamLoop | null;
} {
  const { tasks, days, limits } = opts;
  const found: TaskLoop[] = [];
  let teamSince = opts.resumedAt ?? "";
  for (const task of tasks) {
    const step = lastStep(task);
    // A question or a block raised to the operator moved it to them: that's the team's step.
    const raised = task.ask && (task.status === "question" || task.status === "blocked") ? task.ask.at : "";
    const latest = [step.at, raised].sort().at(-1) ?? step.at;
    if (latest > teamSince) teamSince = latest;
    if (limits.task === null || PASSED_OVER.has(task.kind) || !HELD.has(task.status)) continue;
    const spent = spentSince(days, step.at, task.id);
    if (spent < limits.task) continue;
    const signs: string[] = [];
    if (step.sentBack) signs.push(times(step.sentBack, "sent back"));
    if (step.letGo) signs.push(times(step.letGo, "let go by its member and taken up again"));
    if (step.again) signs.push(times(step.again, "handed in again at a commit it was handed in at before"));
    if (step.notes >= 6 && step.by.size >= 2) signs.push(`${step.notes} notes between ${[...step.by].sort().join(" and ")}`);
    const loops = step.sentBack + step.letGo + step.again + (step.notes >= 6 && step.by.size >= 2 ? 2 : 0) >= 2;
    if (loops || spent >= 2 * limits.task)
      found.push({ task: task.id, title: task.title, spent, since: step.at, signs: signs.length ? signs : ["nothing in its history since"] });
  }
  if (limits.team === null || !teamSince) return { tasks: found, team: null };
  const spent = spentSince(days, teamSince, null);
  return { tasks: found, team: spent >= limits.team ? { spent, since: teamSince } : null };
}

const hm = (iso: string) => new Date(iso).toISOString().slice(0, 16).replace("T", " ");
// To the cent: what a stop says is checked against what was spent.
const dollars = (n: number) => `$${n.toFixed(2)}`;

// What the operator reads when a task is stopped: the headline, the reason and the recommendation of its ask.
export function stopWords(loop: TaskLoop): { headline: string; reason: string; recommendation: string; options: string[] } {
  return {
    headline: `#${loop.task} cost ${dollars(loop.spent)} without moving forward: try it again, or drop it?`,
    reason: `The watchdog stopped #${loop.task} ("${loop.title}"): it has cost ${dollars(loop.spent)} since it last moved forward (${hm(loop.since)} UTC), and since then it was ${loop.signs.join(", ")}. That's spending that goes nowhere: something loops, or the team members working on it talk past each other. No member starts on it while it's stopped.`,
    recommendation: `Read its notes and history (a6g task show ${loop.task}) and say what to do differently when you answer: an answer in your own words goes to the planner; "try it again" sends it back to work as it is.`,
    options: ["Try it again, as it is", "Drop it"],
  };
}

export const teamStopWords = (loop: TeamLoop): string =>
  `Paused: the team spent ${dollars(loop.spent)} since ${hm(loop.since)} UTC with nothing moving forward (no task moved, none added, nothing raised to you). That's spending that goes nowhere: a loop, or members talking past each other. a6g metrics --spend shows where it went; resume the team when you've looked.`;
