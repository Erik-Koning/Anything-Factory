// What a member started by the factory's code is told (lib/dispatcher.ts). Its role's own instructions say how to work;
// this says what on: the task, the branch and commit, the round and what the last one asked for, what else is under way
// on the same files, the notes the planner left for its role (a6g task note --for), and the team's standing brief for
// the role (.a6g/briefs/<role>.md), which the planner keeps. It starts with no memory of anyone's conversation, so what
// isn't here or on the task, it doesn't know.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Due } from "./dispatch.ts";
import { textIn } from "./inside.ts";
import { teamDir } from "./paths.ts";
import { conflictOf, type Task } from "./tasks/model.ts";
import { quoted } from "./untrusted.ts";
import type { Team } from "./config.ts";

export const standingBrief = (home: string, role: string): string => join(teamDir(home), "briefs", `${role}.md`);
const STANDING_MOST = 4000;
const NOTES_MOST = 6;

const lastNote = (t: Task, by: string[]): string | null =>
  t.notes.findLast((n) => (by.includes(n.by) ? /changes requested|found issues/ : /^changes requested \(round \d+ of \d+\): the check "/).test(n.text))
    ?.text ?? null;

// The last thing said to someone, in its own words and cut, never as an instruction of the factory's.
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}… (a6g task show has it whole)` : text);

function work(due: Due, all: Task[], team: Pick<Team, "branch" | "review">): string[] {
  const t = due.task;
  const id = t?.id ?? "";
  const at = due.sha?.slice(0, 12) ?? "";
  const others = t ? all.filter((x) => ["building", "review"].includes(x.status) && x.id !== t.id && conflictOf(t, [x])) : [];
  const beside = others.length
    ? [
        `Under way on the same files: ${others.map((x) => `#${x.id}${x.branch ? ` (${x.branch})` : ""}`).join(", ")}. Say so if one changes what this may assume.`,
      ]
    : [];
  const round = t?.rounds ? [`It has been sent back ${t.rounds} time${t.rounds === 1 ? "" : "s"} (the limit is ${team.review.maxRounds}).`] : [];
  switch (due.event) {
    case "task.submitted": {
      const last = t ? lastNote(t, ["reviewer", "security-reviewer"]) : null;
      return [
        `Review task ${id}: branch ${due.branch}, at ${at}. Record your verdict on that commit (a6g verdict review ${due.branch} …) before you answer: the factory's code merges on it.`,
        ...round,
        ...(last ? [`What the last round asked for, to check first: ${cut(last, 1500)}`] : []),
        ...beside,
      ];
    }
    case "security.needed":
      return [
        `Security review of task ${id}: branch ${due.branch}, at ${at}. Record your verdict on that commit (a6g verdict security ${due.branch} …) before you answer.`,
        ...(t?.security?.files.length ? [`Security paths it changes: ${t.security.files.slice(0, 20).join(", ")}.`] : []),
        ...(t?.security?.sent ? ["Its reviewer sent it on to you; their note on the task says what worried them."] : []),
        ...round,
        ...beside,
      ];
    case "check":
      return due.branch
        ? [
            `Check "${due.title}" on task ${id}: branch ${due.branch}, at ${at}. Nothing merges until you record it on that commit: a6g verdict check ${due.check} ${due.branch} pass|issues --sha ${at} --note "…".`,
            ...round,
          ]
        : [
            `Check "${due.title}" on ${t?.status === "triage" ? "finding" : "proposal"} ${id}. It isn't approved until you record it: a6g verdict check ${due.check} task:${id} pass|issues --note "…".`,
          ];
    case "task.ready":
      return [
        `Claim task ${id} and build it: a6g task claim ${id}, then hand it in with a6g task submit ${id}. If the claim is refused, say why and stop.`,
        ...beside,
      ];
    case "review.changes":
      return [
        `Task ${id} came back with changes asked for. Claim it (a6g task claim ${id}), carry on from its branch ${due.branch}, make every change its last review lists, and hand it in again.`,
        ...round,
        ...beside,
      ];
    case "merge.conflict":
      return [
        `Task ${id} conflicts with ${team.branch}. Claim it (a6g task claim ${id}), rebase its branch ${due.branch} onto ${team.branch}, and hand it in again. Change nothing the conflict doesn't need: an approved change that's only rebased merges without another review.`,
        ...beside,
      ];
    case "proposals.waiting":
      return [
        `Decide the proposals waiting: ${(due.tasks ?? []).map((x) => `#${x}`).join(", ")}. The oldest first; take each to its end before the next.`,
      ];
    case "feature.unread":
      return [`A business read of ${(due.tasks ?? []).map((x) => `#${x}`).join(", ")}.`];
    case "ideas.low":
      return [
        t
          ? `An innovation pass on task ${id}.`
          : "An innovation pass: the queue of ideas is under what the team keeps. Read what's queued and what was turned down before you file.",
      ];
    case "council.opened":
      // Nothing else: a seat that heard someone's view first would score it, not the question.
      return [`Council on task ${id}, seat: ${due.seat}.`];
    case "stream.wanted":
      return [`A thinking stream on task ${id}.`];
    case "journey.due":
      return [`Audit journey ${id}: every task of it is done. Walk it as the people it's for would, and record your verdict.`];
    case "journey.unwalked":
      return [
        `Walk journey ${id} on a ${due.device ?? "phone"}: a6g walk start ${id} --persona "…" --goal "…" --device ${due.device ?? "phone"}. Its own words say who it's for: be one of them, and one a6g walk status doesn't show has walked it already, if there is one. Record the walk before you answer: until it's recorded, nobody has walked it.`,
      ];
    case "fault.new":
      return [
        `Look into fault ${due.fault}: a6g release fault ${due.fault} has it. Bring a test that shows it (a6g release fault ${due.fault} reproduced …), or say what you tried (… unexplained): it becomes a task by one of the two.`,
      ];
    default:
      return [due.brief ?? due.title];
  }
}

export function briefFor(due: Due, { home, team, all }: { home: string; team: Pick<Team, "branch" | "review">; all: Task[] }): string {
  const role = due.role ?? "";
  const lines = work(due, all, team);
  if (due.event === "council.opened") return lines.join("\n");
  if (due.look?.url)
    lines.push(
      due.event === "journey.due"
        ? `The last cycle is up as a preview, at ${due.look.sha.slice(0, 12)}, with made-up data: ${due.look.url} (a6g walk start … --preview ${due.look.name}).`
        : `This commit is up as a preview, with made-up data: ${due.look.url}. Look at what it changes there; the verdict is still on the commit.`
    );
  if (due.brief && !lines.includes(due.brief)) lines.push(due.brief);
  for (const note of (due.task?.notes ?? []).filter((x) => x.for === role).slice(-NOTES_MOST)) lines.push(`From the ${note.by}: ${cut(note.text, 1500)}`);
  const standing = standingBrief(home, role);
  if (existsSync(standing)) lines.push(`Standing brief for the ${role} on this team:\n${cut(textIn(home, standing).trim(), STANDING_MOST)}`);
  return lines.join("\n\n");
}

export const titleFor = (due: Due, role: string): string => {
  const t = due.task;
  const what = t ? `${role[0]}${t.id} · ${t.title.slice(0, 60)}` : `${role} · ${due.title}${due.fault ? ` (${due.fault})` : ""}`;
  return due.seat ? `${due.seat} seat · ${quoted(t?.title ?? "", 50)}` : what;
};
