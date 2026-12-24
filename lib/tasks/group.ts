// Small related findings built together (a6g task group, lib/commands/group.ts): one branch, one review, and at the
// merge each closes with its own history. The planner groups them under one, the lead, which is the task a builder
// claims, submits and has reviewed. The others stay approved, held from claims, and follow it: they close when its
// branch merges, and they're free again if it's turned down or the group is taken apart.
//
// The web app reads this file with the model, so nothing here runs a program or reads a file.
import { CLAIMS, conflictOf, FINDINGS, type Task, WITHHELD } from "./model.ts";

export const GROUP_MOST = 5;
export interface Group {
  lead: string;
  // On the lead: the others, and the files it had before it took on theirs.
  with?: string[];
  files?: string[];
  by: string;
  at: string;
}
const over = (t: Task | undefined): boolean => !t || t.status === "done" || t.status === "rejected";

// The task that a grouped one is built with, while that's still to come; null for the lead, and for a task on its own.
export function leadOf(task: Pick<Task, "id" | "group">, byId: Map<string, Task>): Task | null {
  if (!task.group || task.group.lead === task.id) return null;
  const lead = byId.get(task.group.lead);
  return lead && !over(lead) && lead.group?.with?.includes(task.id) ? lead : null;
}
// Those built with it that are still open: they close when its branch merges.
export function builtWith(id: string, all: Task[]): string[] {
  const byId = new Map(all.map((t) => [t.id, t]));
  return (byId.get(id)?.group?.with ?? []).filter((other) => byId.get(other)?.group?.lead === id && !over(byId.get(other)));
}

// Whether a commit's words name a task, as "#12": how a branch says which of a group it built.
export const namesTask = (words: string, id: string): boolean => new RegExp(`#${id}(?!\\d)`).test(words);
export const unnamed = (id: string, all: Task[], words: string): string[] => builtWith(id, all).filter((other) => !namesTask(words, other));

export const groupLabel = (t: Pick<Task, "id" | "group">): string | null =>
  !t.group ? null : t.group.lead === t.id ? `built with ${(t.group.with ?? []).map((id) => `#${id}`).join(", ")}` : `built on #${t.group.lead}'s branch`;

// Why these can't be built as one, or null. Small, related and nobody's yet: a group saves a branch and a review each,
// and is never a way past one. `security` picks the paths the team's security rules are about.
export function groupRefusal(
  lead: Task,
  others: Task[],
  all: Task[],
  { roles, security }: { roles: string[]; security: (paths: string[]) => string[] }
): string | null {
  const tasks = [lead, ...others];
  if (!others.length) return `name the others too: a6g task group ${lead.id} <id> <id>`;
  if (tasks.length > GROUP_MOST) return `at most ${GROUP_MOST} in a group: past that, one review can't hold them`;
  const byId = new Map(all.map((t) => [t.id, t]));
  for (const t of tasks) {
    const no = (why: string): string => `#${t.id} ${why}`;
    if (!FINDINGS.includes(t.kind)) return no(`is ${t.kind} work: a group is of findings (${FINDINGS.join(", ")})`);
    if (t.status !== "approved" || t.branch) return no(`is ${t.branch ? "begun already" : t.status}: a group is of approved work nobody has begun`);
    if (t[WITHHELD]) return no(`isn't free: ${t[WITHHELD]}`);
    if (leadOf(t, byId) || builtWith(t.id, all).length) return no(`is in a group already: a6g task group ${t.id} off first`);
    if (t.stream || t.prototype) return no("is thought through before it's built, so it's built on its own");
    if (t.score?.size !== "S")
      return no(
        t.score
          ? `is size ${t.score.size}: only size S goes in a group`
          : `has no size yet, and only size S goes in a group: a6g task score ${t.id} … --size S, then approve it again, since scoring sends it back`
      );
    if (t.severity === "blocker") return no("is a blocker: it goes first, on its own");
    if (t.security || security(t.files).length || /\b(security|auth\w*|permissions?|sign-?in|log-?in)\b/i.test(t.area ?? ""))
      return no("touches security: it's built and reviewed on its own");
    if (t.critical.length) return no("touches one of the team's critical paths: it's reviewed on its own");
    if (t.after.some((id) => byId.get(id)?.status !== "done")) return no("waits for other work");
    if (t !== lead && !conflictOf(t, [lead])) return no(`shares no area or files with #${lead.id}`);
  }
  if (!roles.some((role) => tasks.every((t) => CLAIMS[role]?.includes(t.kind))))
    return `no one role on this team builds them all (${[...new Set(tasks.map((t) => t.kind))].join(", ")})`;
  return null;
}
