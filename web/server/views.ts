// What the pages show of a team's graph, worked out from the factory's documents (never stored).
import {
  allowsRules,
  answersOn,
  type ApprovalRules,
  claimRank,
  type FeatureRequest,
  journeyDue,
  MERGE,
  operatorsToApprove,
  type Status,
  type Task,
} from "../../lib/tasks/model.ts";
import { ACTION_WORDS, type Control, describeHold, isTeamAction } from "../../lib/tasks/controls.ts";
import { ONLINE_MIN } from "../../lib/fleet.ts";
import type { UsageDay } from "../../lib/tasks/spend.ts";
import { mapAskWords, type MapView } from "../../lib/tasks/map.ts";
import { checkAskWords } from "../../lib/tasks/your-checks.ts";
import { macAskWords } from "../../lib/tasks/mac.ts";
import { type StuckView, stuckView } from "../../lib/tasks/stuck.ts";
import type { ReleasesState, TeamState } from "../../lib/tasks/teams.ts";

// How many tasks are where, in words a contributor reads (journeys aren't counted: they group tasks).
export const PROGRESS: { label: string; statuses: Status[] }[] = [
  { label: "Triage", statuses: ["triage"] },
  // The board's word for them: most are the approver's to settle, so nothing here says they're the reader's.
  { label: "Proposed", statuses: ["proposed", "researching", "question"] },
  { label: "To build", statuses: ["approved"] },
  { label: "Building", statuses: ["building"] },
  { label: "In review", statuses: ["review"] },
  { label: "Blocked", statuses: ["blocked"] },
  { label: "Done", statuses: ["done"] },
];
export function progress(tasks: Task[]): { label: string; count: number }[] {
  // A direction proposal isn't work: it's on a card of its own (components/direction-card.tsx).
  const work = tasks.filter((t) => t.kind !== "journey" && t.kind !== "direction");
  return PROGRESS.map(({ label, statuses }) => ({ label, count: work.filter((t) => statuses.includes(t.status)).length }));
}

export interface JourneyView {
  id: string;
  title: string;
  status: Status;
  due: boolean;
  done: number;
  total: number;
}
export function journeys(tasks: Task[]): JourneyView[] {
  return tasks
    .filter((t) => t.kind === "journey" && t.status !== "rejected")
    .map((j) => {
      const children = tasks.filter((t) => t.parent === j.id && t.status !== "rejected");
      return {
        id: j.id,
        title: j.title,
        status: j.status,
        due: journeyDue(j, tasks),
        done: children.filter((t) => t.status === "done").length,
        total: children.length,
      };
    });
}

// The merge queue's merges, newest first.
export function merges(tasks: Task[], limit = 5): { task: Task; at: string }[] {
  return tasks
    .flatMap((task) => {
      const event = task.history.findLast((e) => e.by === MERGE && e.to === "done");
      return event ? [{ task, at: event.at }] : [];
    })
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, limit);
}

// How a request is going, as its sender reads it: built once every task it became is done.
export function requestState(request: FeatureRequest, byId: Map<string, Task>): string {
  if (request.status !== "promoted") return request.status;
  const statuses = request.tasks.map((id) => byId.get(id)?.status);
  if (statuses.length && statuses.every((s) => s === "done" || s === "rejected") && statuses.includes("done")) return "built";
  return "being built";
}

// Why the planner rejected a request: its note, as `a6g request reject` writes it.
export const rejectionOf = (request: FeatureRequest): string | null =>
  request.status === "rejected" ? (request.notes.findLast((n) => n.text.startsWith("rejected: "))?.text.slice("rejected: ".length) ?? null) : null;

// The proposals an admin decides on, highest priority first; journeys need no decision.
export const PROPOSALS: Status[] = ["question", "proposed", "researching"];
export function proposals(tasks: Task[]): Task[] {
  return tasks
    .filter((t) => PROPOSALS.includes(t.status) && t.kind !== "journey" && t.kind !== "design" && t.kind !== "direction")
    .sort((a, b) => PROPOSALS.indexOf(a.status) - PROPOSALS.indexOf(b.status) || (b.priority ?? -1) - (a.priority ?? -1) || Number(a.id) - Number(b.id));
}

// Whose turn it is on a proposal, in the order the Decisions page shows them: the operator's (escalated to them and not
// answered yet, or theirs to approve by the team's rules), the approver's, or the planner's (answered, being researched,
// in triage). An answered question keeps its status until the planner acts on it, and waits on nobody else meanwhile.
export const TURNS = ["escalated", "approve", "approver", "answered", "researching", "triage"] as const;
export type Turn = (typeof TURNS)[number];
export function turnOf(task: Task, approval?: ApprovalRules): Turn {
  if (task.status === "question") return answersOn(task).length ? "answered" : "escalated";
  if (task.status === "researching" || task.status === "triage") return task.status;
  return operatorsToApprove(task, approval) ? "approve" : "approver";
}
export const operatorsTurn = (turn: Turn): boolean => turn === "escalated" || turn === "approve";
// How many proposals wait on the operator: what Teams says beside Decisions.
export const toDecide = (tasks: Task[], approval?: ApprovalRules): number => proposals(tasks).filter((t) => operatorsTurn(turnOf(t, approval))).length;

// --- The board ----------------------------------------------------------------------------------------------------
// A column per step of a task's way through the team, left to right: the planner triages, the approver (or the
// operator) decides, members claim and build, the reviewer reviews, the merge queue merges. Journeys aren't cards (they
// group them: each card names its journey). Done shows the newest `doneLimit`; rejected work is counted, or a lane of
// its own when asked for.

export type Lane = "triage" | "proposed" | "approved" | "building" | "review" | "blocked" | "done" | "rejected";
export const LANES: { lane: Lane; label: string; statuses: Status[]; hint: string }[] = [
  { lane: "triage", label: "Triage", statuses: ["triage"], hint: "Suggestions and findings, for the planner to sort" },
  { lane: "proposed", label: "Proposed", statuses: ["question", "proposed", "researching"], hint: "Waiting for a decision" },
  { lane: "approved", label: "Approved", statuses: ["approved"], hint: "In the order members claim them" },
  { lane: "building", label: "Building", statuses: ["building"], hint: "Claimed by a member" },
  { lane: "review", label: "Review", statuses: ["review"], hint: "Waiting for the reviewer" },
  { lane: "blocked", label: "Blocked", statuses: ["blocked"], hint: "Stopped until something changes" },
  { lane: "done", label: "Done", statuses: ["done"], hint: "Newest first" },
  { lane: "rejected", label: "Rejected", statuses: ["rejected"], hint: "Turned down, newest first" },
];

export interface Card {
  task: Task;
  // A building task whose member's lease ran out: the watchdog hands it back on its next run.
  lapsed: boolean;
  // The tasks it comes after that aren't done yet.
  waits: { id: string; status: Status | "missing" }[];
  // When it got where it is (done: when it was done).
  since: string;
}
export interface Column {
  lane: Lane;
  label: string;
  hint: string;
  cards: Card[];
  // Cards past the limit (done only).
  more: number;
}

const enteredAt = (t: Task): string => t.history.findLast((e) => e.to === t.status)?.at ?? t.createdAt;

// The board's columns; `rejected` adds a lane of the rejected work, otherwise only counted.
export function kanban(tasks: Task[], { now = Date.now(), doneLimit = 8, rejected = false } = {}): { columns: Column[]; rejected: number } {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const work = tasks.filter((t) => t.kind !== "journey" && t.kind !== "direction");
  const card = (task: Task): Card => ({
    task,
    lapsed: task.status === "building" && task.claim !== null && Date.parse(task.claim.until) <= now,
    waits: task.after.flatMap((id) => {
      const status: Status | "missing" = byId.get(id)?.status ?? "missing";
      return status === "done" ? [] : [{ id, status }];
    }),
    since: task.status === "building" && task.claim ? task.claim.at : enteredAt(task),
  });
  const claims = claimRank(tasks);
  const order: Record<Lane, (a: Card, b: Card) => number> = {
    triage: (a, b) => b.task.createdAt.localeCompare(a.task.createdAt),
    // Escalated first, then by priority, as on the Decisions page.
    proposed: (a, b) => PROPOSALS.indexOf(a.task.status) - PROPOSALS.indexOf(b.task.status) || (b.task.priority ?? -1) - (a.task.priority ?? -1),
    // In the order builders will claim them.
    approved: (a, b) => claims(a.task, b.task),
    building: (a, b) => a.since.localeCompare(b.since),
    review: (a, b) => a.since.localeCompare(b.since),
    blocked: (a, b) => b.since.localeCompare(a.since),
    done: (a, b) => b.since.localeCompare(a.since),
    rejected: (a, b) => b.since.localeCompare(a.since),
  };
  const columns = LANES.map(({ lane, label, statuses, hint }) => {
    const cards = work
      .filter((t) => statuses.includes(t.status))
      .map(card)
      .sort(order[lane]);
    const limit = lane === "done" ? doneLimit : cards.length;
    return { lane, label, hint, cards: cards.slice(0, limit), more: Math.max(0, cards.length - limit) };
  }).filter((c) => (c.lane === "blocked" ? c.cards.length > 0 : c.lane === "rejected" ? rejected : true));
  return { columns, rejected: rejected ? 0 : work.filter((t) => t.status === "rejected").length };
}

// The pause and resume panel: the latest pause or resume asked for since the team's Mac last reported (it hasn't been
// applied yet), and the latest pauses, resumes and budgets, newest first. A change to the working agreement and a
// review of a decision are controls too, with pages of their own (Agreement, Decided for you).
const RUNS: readonly Control["kind"][] = ["pause", "resume", "budget"];
export function controlsView(status: TeamState | null, controls: Control[], limit = 6): { pending: Control | null; recent: Control[] } {
  const last = controls.findLast((c) => c.kind === "pause" || c.kind === "resume") ?? null;
  return {
    pending: last && (!status || last.at > status.at) ? last : null,
    recent: controls
      .filter((c) => RUNS.includes(c.kind))
      .slice(-limit)
      .reverse(),
  };
}

// What a control asked for or did, as a line of a list begins: every kind in its own words, never one as another.
export function controlSaid(c: Control): string {
  if (c.kind === "resume") return c.by === "reset" ? "Resumed at the usage limit's reset" : "Asked to resume";
  if (c.kind === "action") return actionSaid(c);
  if (c.kind === "acted") return "Said how an action went";
  if (c.kind === "budget") return "Asked to set the budget";
  if (c.kind === "agreement") return "Changed the working agreement";
  if (c.kind === "review") return `${c.review?.verdict === "overturned" ? "Overturned" : "Agreed with"} ${c.review?.decision ?? "a decision"}`;
  if (c.kind === "subscriptions") return `Asked to change the subscriptions${c.subscriptions?.machine ? ` on ${c.subscriptions.machine.name}` : ""}`;
  if (c.kind === "start") return c.start ? "Asked to start the team" : "Withdrew the ask to start the team";
  if (c.kind === "starting") return "Said how far the team's start had got";
  if (c.kind === "stop-start") return "Asked to stop the team's start";
  if (c.kind === "mac") return c.mac ? `Asked ${macAskWords(c.mac)}` : "Asked a Mac of the team to do something";
  if (c.kind === "mac-said") return "Said how far what was asked of a Mac had got";
  if (c.kind === "retire") return "Took the team off the site";
  if (c.kind === "restore") return "Put the team back on the site";
  if (c.kind === "warning") return "Warned about the budget";
  if (c.kind === "secret") return `Set the secret #${c.secret?.task ?? "?"} waits on`;
  const until = c.until === "reset" ? ", until its usage limit resets" : "";
  return c.scope === "now" || !c.scope
    ? `Asked to pause now${until}`
    : `Asked to pause after ${describeHold({ scope: c.scope, tasks: c.tasks, journeys: c.journeys })}${until}`;
}

// Whether a person has the team paused or stopped and hasn't resumed it since (in the terminal or here, or a start set
// up to wait): what waits on such a team isn't counted as waiting on you. Read from the controls, as claims read them,
// so it holds from the moment it's asked, with or without a Mac to apply it. A pause the budget made isn't a person's
// (the team starts again by itself), nor is one for spending that went nowhere (the operator's to look into, so what
// waits still shows), nor the watchdog's record of one settling. Controls oldest first.
export const operatorPaused = (controls: Control[]): boolean =>
  controls
    .slice(controls.findLastIndex((c) => c.kind === "resume") + 1)
    .some((c) => c.kind === "pause" && Boolean(c.scope) && c.by !== "budget" && c.by !== "loops" && c.by !== "watchdog");

// What an action asked for, as a line of a list begins (lib/tasks/controls.ts ACTION_WORDS); allowing a commit names it.
// `map`: the team's map as its Mac last reported it, which gives a changed hand-off its title.
export const actionSaid = (c: Control, map: MapView | null = null): string =>
  c.action === "allow" && c.allow
    ? `Asked to allow ${c.allow.branch} at ${c.allow.sha.slice(0, 9)} ${allowsRules(c.allow) ? "to change the team's rules" : "to check less"} (#${c.allow.task})`
    : c.action === "check" && c.check
      ? `Said ${checkAskWords(c.check)} (#${c.check.task})`
      : c.action === "map" && c.map
        ? `Asked to ${c.map.only === "try" ? "try a change to who does each hand-off" : "change who does each hand-off"}: ${mapAskWords(c.map, map).join("; ")}`
        : isTeamAction(c.action)
          ? ACTION_WORDS[c.action].asked
          : "Asked the team's Mac to do something";

// When no Mac runs the team now: its lead reports its state on every full watchdog run (about every five minutes), so
// none for ONLINE_MIN minutes, or none at all that long after it was published, means none does. `last` is when it was
// last heard from (null: never). Null while a Mac runs it, or too soon after it was published to say.
export function quietSince(team: { status: { at: string } | null; publishedAt?: string | null }, now = Date.now()): { last: string | null } | null {
  const last = team.status?.at ?? null;
  const from = last ?? team.publishedAt ?? null;
  if (from === null) return { last: null };
  return now - Date.parse(from) >= ONLINE_MIN * 60_000 ? { last } : null;
}

// Why its ready work starts nobody, as its lead last said (lib/tasks/stuck.ts): not once it's paused or has nothing to do,
// nor when its Mac has gone quiet, whose last word on it is old.
export const stuckShown = (team: { name: string; status: TeamState | null }, now = Date.now()): StuckView | null =>
  team.status?.state === "active" && !quietSince(team, now) ? stuckView(team.status.stuck, team.name) : null;

// Whether a team's Mac runs a factory version from before organisations: it reads none of an organisation's rules, nor
// whose yes an ask carries. One that hasn't reported yet isn't known to.
export const beforeOrganisations = (team: { status: Pick<TeamState, "held"> | null }): boolean => team.status !== null && team.status.held === undefined;
// Those among `names`, by title, for the pages that say what holds an organisation's teams.
export const unheld = (teams: readonly { name: string; title: string; status: Pick<TeamState, "held"> | null }[], names: readonly string[]): string[] =>
  teams.filter((t) => names.includes(t.name) && beforeOrganisations(t)).map((t) => t.title || t.name);
export const unheldWords = (titles: readonly string[], to: string): string => {
  const one = titles.length === 1;
  return `${titles.join(", ")} ${one ? "isn't" : "aren't"} held to ${to} yet: ${one ? "its Mac runs" : "their Macs run"} a factory version from before this. Upgrade ${one ? "it" : "them"} first.`;
};

// Who asked for a control, in words.
export const askedBy = (by: string): string =>
  by === "budget"
    ? "the budget"
    : by === "loops"
      ? "the team's Mac, for spending that went nowhere"
      : by === "watchdog"
        ? "the team's Mac, as the pause settled"
        : by === "reset"
          ? "the team's Mac, as the pause asked"
          : by.startsWith("web:")
            ? "an admin, here"
            : by.startsWith("machine:")
              ? `the Mac ${by.slice("machine:".length)}`
              : "the operator, in the terminal";

// Spend each day for the `n` days ending `last` (the lead's day, YYYY-MM-DD), every machine's added up; a day with
// nothing counted is $0.
export function dailySpend(days: UsageDay[], last: string, n = 14): { day: string; cost: number }[] {
  const end = Date.parse(`${last}T12:00:00Z`);
  const keys = Array.from({ length: n }, (_, i) => new Date(end - (n - 1 - i) * 86_400_000).toISOString().slice(0, 10));
  const sums = new Map(keys.map((day) => [day, 0]));
  for (const d of days) if (sums.has(d.day)) sums.set(d.day, (sums.get(d.day) ?? 0) + d.rows.reduce((sum, r) => sum + r.cost, 0));
  return keys.map((day) => ({ day, cost: Math.round((sums.get(day) ?? 0) * 100) / 100 }));
}

// A chart's top and its ticks: clean steps (1, 2, 2.5 or 5 of a power of ten), three or four of them, covering `max`.
export function axis(max: number): { top: number; ticks: number[] } {
  if (!(max > 0)) return { top: 1, ticks: [0, 1] };
  const raw = max / 3;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? 10 * power;
  const top = Math.ceil(max / step) * step;
  return { top, ticks: Array.from({ length: Math.round(top / step) + 1 }, (_, i) => Math.round(i * step * 1e6) / 1e6) };
}

export { dollars } from "../../lib/tasks/spend.ts";
export { offSite } from "../../lib/tasks/controls.ts";

// What the overview shows of how the team's app reaches its people, or null for a team that says nothing of it: as its
// lead last reported, `quiet` where no Mac has said since; the faults less those whose task has been closed meanwhile;
// and an address only where it's one of the web's.
export interface ReleasesShown extends ReleasesState {
  quiet: { last: string | null } | null;
}
const CLOSED: Status[] = ["done", "rejected"];
export function releasesShown(
  team: { status: TeamState | null; publishedAt?: string | null },
  tasks: Pick<Task, "id" | "status">[],
  now = Date.now()
): ReleasesShown | null {
  const said = team.status?.releases;
  if (!said) return null;
  const closed = new Set(tasks.flatMap((t) => (CLOSED.includes(t.status) ? [t.id] : [])));
  return {
    ...said,
    previews: said.previews.map((p) => ({ ...p, url: p.url && /^https?:\/\//i.test(p.url) ? p.url : null })),
    faults: said.faults.filter((f) => !f.task || !closed.has(f.task)),
    quiet: quietSince(team, now),
  };
}
