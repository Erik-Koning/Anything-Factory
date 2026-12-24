// The team's own checks that are the operator's to give (.a6g/handoffs.json `checks` with "ask operator"), as they wait
// on them: the lead writes one on its task when it asks (lib/dispatcher.ts), and it's over once a verdict is in, or the
// work has moved on. It's given at the lead's terminal (a6g verdict check) or on the web app, which reads this file, so
// nothing here runs a program or reads a file.
import type { Task } from "./model.ts";

export interface YourCheck {
  check: string;
  title: string;
  before: "approved" | "merging";
  // The branch, or "task:<id>" for a proposal; and what's judged: its commit, or the hash of the proposal's words.
  subject: string;
  sha: string;
  // What the map tells whoever gives it.
  brief: string | null;
  at: string;
}
// The operator's word on one, as they gave it on the web app: `sha` is what they were shown.
export interface CheckAsk {
  task: string;
  check: string;
  title: string;
  subject: string;
  sha: string;
  verdict: "pass" | "issues";
  note: string;
}

const waits = (t: Task, c: YourCheck): boolean =>
  (c.before === "merging" ? t.status === "review" && t.sha === c.sha : t.status === "proposed" || t.status === "triage") &&
  t.checks?.[c.check]?.of !== c.sha;
export const yourChecks = (t: Task): YourCheck[] => (t.yourChecks ?? []).filter((c) => waits(t, c));

// The task with one more to give (in place of an earlier one of the same check), and with one given. What was said of the
// check before goes with the asking: it was on another commit, or on a machine that led before and whose record isn't
// here, and left there it would pass for the answer.
export const askedFor = (t: Task, check: YourCheck): Task => {
  const { [check.check]: _, ...checks } = t.checks ?? {};
  return { ...t, ...(t.checks ? { checks } : {}), yourChecks: [...(t.yourChecks ?? []).filter((c) => c.check !== check.check), check] };
};
export const given = (t: Task, check: string): Task => (t.yourChecks ? { ...t, yourChecks: t.yourChecks.filter((c) => c.check !== check) } : t);

// The command that gives one from the team's checkout; and one that waits, in a line, with how it's answered.
export const passWith = (c: Pick<YourCheck, "check" | "subject" | "sha" | "before">): string =>
  `a6g verdict check ${c.check} ${c.subject} pass${c.before === "merging" ? ` --sha ${c.sha.slice(0, 12)}` : ""}`;
export const waitsOnYou = (t: Pick<Task, "id" | "title">, c: Pick<YourCheck, "check" | "title" | "subject" | "sha" | "before">): string =>
  `${c.before === "merging" ? `the merge of #${t.id} ${t.title.slice(0, 60)} (${c.subject})` : `the approval of #${t.id} ${t.title.slice(0, 60)}`} waits for your word, "${c.title}": ${passWith(c)} (or issues, with --note "what's wrong"), from the team's checkout`;

// What a branch's or a proposal's check is about, in words; and what's asked, for the record.
export const aboutWords = (c: Pick<CheckAsk, "subject" | "sha" | "task">): string =>
  c.subject === `task:${c.task}` ? `#${c.task} as it's written` : `${c.subject} at ${c.sha.slice(0, 9)}`;
export const checkAskWords = (c: CheckAsk): string => `"${c.title}" ${c.verdict === "pass" ? "passed" : "found issues"} on ${aboutWords(c)}`;
