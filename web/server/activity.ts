// Whether a team is at work now, and on what, from the state its lead's watchdog last reported (lib/tasks/teams.ts
// TeamState): the planner in a turn, and the members running, by role. Only what a Mac reported: a team none runs now
// (views.ts quietSince), one paused, or one whose report says nobody is at work, isn't shown at work, whatever it was
// doing when it last reported.
import { atWorkNow } from "../../lib/tasks/graph.ts";
import type { Task } from "../../lib/tasks/model.ts";
import type { TeamState } from "../../lib/tasks/teams.ts";
import { quietSince } from "./views.ts";

// How often a page showing a team at work reads itself again while it's in view, and for how long after it was
// opened (components/refresh.tsx). A team's Mac reports every five minutes or so, so a minute is soon enough; a tab
// brought back into view is read at once. Members on a worker Mac aren't in the lead's report, so a team that builds
// on several Macs shows only the lead's; the tasks they hold are marked at work all the same (workingNow, below), and
// a page reads itself again while any is (app/t/[team]/layout.tsx).
export const WORK_REFRESH_S = 60;
export const WORK_REFRESH_MIN = 12 * 60;

export const WORK_KINDS = ["building", "testing", "reviewing", "exploring", "thinking"] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

// What each role's work looks like. A role the app doesn't know (a newer factory's) explores.
const KIND_OF: Record<string, WorkKind> = {
  builder: "building",
  scaffolder: "building",
  tester: "testing",
  reviewer: "reviewing",
  "security-reviewer": "reviewing",
  "ux-specialist": "reviewing",
  walker: "reviewing",
  architect: "reviewing",
  approver: "reviewing",
  innovator: "exploring",
  "business-lead": "exploring",
};
export const kindOf = (role: string): WorkKind => KIND_OF[role] ?? "exploring";

export interface Activity {
  // The work that leads, in WORK_KINDS' order: building over testing over reviewing over exploring, the planner's
  // thinking only when nobody else is at work.
  main: WorkKind;
  // Who is at work, each with their kind: the members by role, then the planner.
  who: { kind: WorkKind; words: string }[];
  // The same in one line: "2 builders, 1 reviewer and the planner at work".
  said: string;
}

const plural = (n: number, role: string): string => `${n} ${role.replace(/-/g, " ")}${n === 1 ? "" : "s"}`;

// The team's activity, or null when it isn't at work now.
export function activityOf(team: { status: TeamState | null; publishedAt?: string | null }, now = Date.now()): Activity | null {
  const status = team.status;
  if (!status || status.state === "paused" || quietSince(team, now)) return null;
  const members = Object.entries(status.members)
    .filter(([, n]) => n > 0)
    .sort(([a], [b]) => WORK_KINDS.indexOf(kindOf(a)) - WORK_KINDS.indexOf(kindOf(b)) || a.localeCompare(b));
  const thinking = status.planner === "running";
  if (!members.length && !thinking) return null;
  const who = [
    ...members.map(([role, n]) => ({ kind: kindOf(role), words: plural(n, role) })),
    ...(thinking ? [{ kind: "thinking" as const, words: "the planner" }] : []),
  ];
  const words = who.map((w) => w.words);
  const listed = words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : (words[0] ?? "");
  return { main: who[0]?.kind ?? "thinking", who, said: `${listed} at work` };
}

// The tasks someone is on now, which the graph's drawings mark as at work (lib/tasks/graph.ts atWorkNow): built under
// a lease its member's heartbeat keeps renewing, on whichever Mac; or in review while the team reports a reviewer at
// work. Work under way that nobody is on (a team stopped, a lease run out, a review not yet taken up) is still in
// progress, just not at work. A team reported paused (stopped, or a pause settled) has nobody at work, whatever lease
// is left: its members are stopped, and a lease runs ten minutes or more. One pausing still finishes what it began.
export function workingNow(tasks: Task[], team: { status: TeamState | null; publishedAt?: string | null }, now = Date.now()): Set<string> {
  if (team.status?.state === "paused") return new Set();
  const members = activityOf(team, now) ? (team.status?.members ?? {}) : {};
  const reviewing = (members["reviewer"] ?? 0) + (members["security-reviewer"] ?? 0) > 0;
  return new Set(tasks.filter((t) => atWorkNow(t, { now, reviewing })).map((t) => t.id));
}
