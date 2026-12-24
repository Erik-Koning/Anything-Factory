// What happened on a team, as the events its connections tell others of. Worked out from the state the team keeps
// already (each task's history, the controls, the cycles, the releases, the repository's tags), never noted down where it happens: so
// nothing in the team's own path waits on a connection, and one that was down misses nothing. Each has an id made from
// what it is, so the same thing looked at twice is the same event.
import { spawnSync } from "node:child_process";
import type { Control } from "../tasks/controls.ts";
import { type Cycle, type Event, MERGE, type Task } from "../tasks/model.ts";
import type { Release } from "../release/record.ts";
import { waitsOnOperator } from "../tasks/answer.ts";
import { hash } from "../util.ts";

// The events there are, and what each carries beside `team` (docs/connections.md says the same).
export const EVENTS = {
  "task.moved": "a task goes from one status to another: task, from, to, by",
  verdict: "a reviewer or the security reviewer judges a commit: task, kind, verdict, commit",
  merge: "a task's branch lands on the integration branch: task, branch, commit",
  question: "the team asks you something: task, question, options, recommendation",
  cycle: "a cycle closes: cycle, tasks",
  release: "a release goes live, is taken back or fails, or a version is tagged on the team's work: what, commit, and release and tasks, or tag",
  budget: "a spending limit is near, reached, or changed: what",
} as const;
export type EventType = keyof typeof EVENTS;
export const isEventType = (value: string): value is EventType => Object.hasOwn(EVENTS, value);

export interface Happened {
  id: string;
  type: EventType;
  at: string;
  data: Record<string, unknown>;
}
// A turn a release took (lib/release/record.ts).
export interface Turn {
  release: string;
  what: "live" | "rolled-back" | "failed";
  // The same one is known by this: a release put live again takes its turns again.
  mark: string;
  at: string;
  commit: string;
  tasks: string[];
}
export interface Tag {
  name: string;
  commit: string;
}

const CHANGES = /: (?:changes requested \(round (\d+) of \d+\)|more than \d+ rounds of changes)/;
const ISSUES = /security review of \w+ found issues/;
// One of the team's own checks (.a6g/handoffs.json), which isn't the reviewer's word.
const CHECK = /changes requested \(round \d+ of \d+\): the check "/;

function ofTask(team: string, task: Task, event: Event): Omit<Happened, "id">[] {
  const about = { team, task: task.id, title: task.title };
  const out: Omit<Happened, "id">[] = [];
  const say = (type: EventType, data: Record<string, unknown>): void => void out.push({ type, at: event.at, data: { ...about, ...data } });
  // A person from the web app is by their stakeholder id, never by name (Article 8).
  if (event.to && event.to !== event.from) say("task.moved", { from: event.from ?? null, to: event.to, by: event.by });
  if (event.what === "review approved") say("verdict", { kind: "review", verdict: "approve", commit: event.sha ?? null });
  else if (event.what === "security passed") say("verdict", { kind: "security", verdict: "pass", commit: event.sha ?? null });
  else if (CHANGES.test(event.what)) {
    const kind = CHECK.test(event.what) ? "check" : ISSUES.test(event.what) ? "security" : "review";
    say("verdict", {
      kind,
      verdict: kind === "review" ? "changes" : "issues",
      round: Number(CHANGES.exec(event.what)?.[1]) || null,
    });
  }
  if (event.to === "done" && event.by === MERGE && event.sha) say("merge", { branch: task.branch, commit: event.sha });
  if (event.to === "question" || event.to === "blocked") {
    // The question's words go when it's answered: they're told while it still waits.
    const ask = waitsOnOperator(task) && task.history.findLast((e) => e.to === event.to)?.at === event.at ? task.ask : null;
    if (event.to === "question" || ask)
      say("question", { question: ask?.headline ?? ask?.reason ?? null, options: ask?.options ?? [], recommendation: ask?.recommendation ?? null });
  }
  return out;
}

function ofControl(team: string, control: Control): Omit<Happened, "id">[] {
  if (control.kind === "warning") return [{ type: "budget", at: control.at, data: { team, what: "warning", says: control.note } }];
  if (control.kind === "budget") return [{ type: "budget", at: control.at, data: { team, what: control.limits ? "changed" : "cleared" } }];
  if (control.by === "budget" && (control.kind === "pause" || control.kind === "resume"))
    return [{ type: "budget", at: control.at, data: { team, what: control.kind === "pause" ? "paused" : "resumed", limit: control.trigger ?? null } }];
  return [];
}

// Everything since `since`, oldest first.
export function happened(
  team: string,
  { tasks, controls, cycles }: { tasks: Task[]; controls: Control[]; cycles: Cycle[] },
  since: string,
  // The tags nobody was told of yet, and when they were seen: a tag's own date is often its commit's.
  tags: { fresh: Tag[]; at: string } = { fresh: [], at: "" },
  // And the turns releases took that nobody was told of yet.
  turns: Turn[] = []
): Happened[] {
  const found: { key: string; event: Omit<Happened, "id"> }[] = [];
  for (const task of tasks)
    for (const event of task.history)
      if (event.at > since) for (const one of ofTask(team, task, event)) found.push({ key: `${task.id} ${event.at} ${event.what}`, event: one });
  for (const control of controls)
    if (control.at > since) for (const one of ofControl(team, control)) found.push({ key: `control ${control.id}`, event: one });
  for (const cycle of cycles)
    if (cycle.at > since)
      found.push({ key: `cycle ${cycle.id}`, event: { type: "cycle", at: cycle.at, data: { team, cycle: cycle.id, tasks: cycle.done } } });
  for (const tag of tags.fresh)
    found.push({
      key: `tag ${tag.name} ${tag.commit}`,
      event: { type: "release", at: tags.at, data: { team, what: "tagged", tag: tag.name, commit: tag.commit } },
    });
  for (const { mark, at, release, what, commit, tasks } of turns)
    found.push({ key: `turn ${mark}`, event: { type: "release", at, data: { team, what, release, commit, tasks } } });
  return found.map(({ key, event }) => ({ id: `evt_${hash(team, event.type, key)}`, ...event })).sort((a, b) => a.at.localeCompare(b.at));
}

// The turns the team's releases took: when each went live, and how it ended where it didn't hold. One cut off while it was
// being put live counts as failed: what people have isn't known.
export const turnsOf = (all: readonly Release[]): Turn[] =>
  all.flatMap((r) => {
    const turn = (what: Turn["what"], at: string | undefined): Turn[] =>
      at ? [{ release: r.id, what, mark: `${r.id} ${what} ${r.promotedAt ?? ""}`, at, commit: r.commit, tasks: r.tasks.map((t) => t.id) }] : [];
    return [
      ...turn("live", r.liveAt),
      ...(r.state === "rolled-back" ? turn("rolled-back", r.endedAt) : []),
      ...(r.state === "failed" || r.state === "cut-off" ? turn("failed", r.history.at(-1)?.at) : []),
    ];
  });

// The version tags (v1, 1.2.3, app-v1.2.3) on what the integration branch holds. [] when the checkout can't be read:
// launchd's watchdog can't reach every folder.
export function releaseTags(home: string, branch: string): Tag[] {
  const listed = spawnSync(
    "git",
    ["for-each-ref", "refs/tags", "--merged", `refs/heads/${branch}`, "--format=%(refname:short)%09%(objectname)%09%(*objectname)"],
    { cwd: home, encoding: "utf8", timeout: 15_000 }
  );
  if (listed.status !== 0) return [];
  return listed.stdout
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      const [name = "", object = "", peeled = ""] = line.split("\t");
      return /(?:^|[-/@])v?\d+(?:\.\d+){0,3}(?:[-+][\w.]+)?$/.test(name) ? [{ name, commit: peeled || object }] : [];
    });
}
