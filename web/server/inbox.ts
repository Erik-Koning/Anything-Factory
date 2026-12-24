// What waits on the operator, worked out from a team's graph (never stored): the questions the planner or the approver
// asked them, the blocked work raised to them, what they answered that the planner hasn't acted on yet, and what was settled
// lately. Pure: the inbox pages, the header's count and the notifier read it, and the unit tests prove it.
import { createHash } from "node:crypto";
import { answersOn, waitingSince, waitsOnOperator } from "../../lib/tasks/answer.ts";
import { type Council, type Option, tally } from "../../lib/tasks/council.ts";
import { type Note, OPERATOR, type Status, type Task } from "../../lib/tasks/model.ts";
import { type YourCheck, yourChecks } from "../../lib/tasks/your-checks.ts";

// One of the options a question offers ("(a) keep them hidden …"), as the answer form shows it. Where a council weighed
// the question (lib/tasks/council.ts), also what it made of this option: its score, 0 to 100, from the seats' own
// scores and their weights; how many seats ranked it first; and who put it forward, the planner or a seat.
export interface Choice {
  key: string;
  text: string;
  recommended: boolean;
  score?: number;
  firsts?: number;
  by?: Option["by"];
}

export interface Waiting {
  task: Task;
  // When it came to wait on the operator, who raised it and why: the reason the team gave (required since tasks carry
  // an ask), else the reason on its move, from before; null when there's none at all.
  since: string;
  askedBy: string;
  why: string | null;
  // Where the reason and the recommendation come from: the ask the team gave ("asked"), the move or the task's text
  // ("inferred"), or nowhere (null).
  whyFrom: "asked" | "inferred" | null;
  recommendationFrom: "asked" | "inferred" | null;
  // The decision in a line, as the team put it (asks from 0.8.9 on); null for older ones, which lead with the title.
  headline: string | null;
  // The text that puts the question: the newest note by the team with options or a recommendation in it, otherwise
  // the task's description; what it found there; and the text without them, to show with the reasoning. The answer
  // form's choices are the ask's own options when it gives them, else the ones found here.
  question: { text: string; by: string | null; at: string | null; shown: string };
  choices: Choice[];
  recommendation: string | null;
  // The operator's answers since it came to wait (an answered one waits on the planner now).
  answers: Note[];
  // Work that can't go on until it's settled: tasks that come after it, and its journey.
  holds: Task[];
  journey: Task | null;
  // Other tasks waiting on the operator that it mentions (#21 asks together with #39).
  related: Task[];
  // The council that weighed this question before it was raised (closed, and the one the ask names): its ranking is
  // the choices' scores and their order, and each seat's reasoning is a tap away. Null for a question no council
  // weighed, or one whose council was for an earlier question on the task. `weighedBy` is how many of its seats gave
  // an opinion: none, and the options carry no scores (a council was called, and nobody sat); fewer than make a
  // council (`short`), and the scores are those few seats' own.
  council: Council | null;
  weighedBy: number;
  short: boolean;
  // A council sitting on it now (opened on a question that already waits, to advise): its ranking isn't in yet.
  sitting: Council | null;
  // The principle the team reads as settling this question and others like it (the ask's own), which the operator's
  // answer may confirm: the team then settles the next one it covers itself. Null when it gave none.
  principle: string | null;
}

export interface Settled {
  task: Task;
  // What happened to it, by whom and when; and the operator's answer before, if they gave one.
  to: Status;
  by: string;
  at: string;
  answer: Note | null;
}

export interface Inbox {
  questions: Waiting[];
  blocked: Waiting[];
  // The team's own checks that are the operator's to give, the longest waiting first.
  checks: { task: Task; check: YourCheck }[];
  // Answered, waiting for the planner to act.
  answered: Waiting[];
  settled: Settled[];
}

const MARK = /(?:^|[\s:;,—-])\(([a-e])\)\s+/g;

// The options in `text`, "(a) … (b) …", from "Options:" when it says so, up to the recommendation: at least two, from
// (a) on in order, or none.
export function choicesIn(text: string): { key: string; text: string }[] {
  const start = text.search(/\boptions\b[^:\n]{0,20}:/i);
  const from = start >= 0 ? start : 0;
  const rest = text.slice(from);
  const stop = rest.search(/\brecommend(?:ation|ed)?\b/i);
  const segment = stop > 0 ? rest.slice(0, stop) : rest;
  const marks = [...segment.matchAll(MARK)].map((m) => ({ key: m[1] ?? "", at: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
  const run: typeof marks = [];
  for (const m of marks) if (m.key === String.fromCharCode(97 + run.length)) run.push(m);
  if (run.length < 2) return [];
  return run.map((m, i) => ({
    key: m.key,
    text: tidy(segment.slice(m.end, run[i + 1]?.at ?? segment.length)),
  }));
}

const tidy = (text: string): string =>
  text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s;,]+(or|and)$/i, "")
    .replace(/[\s;,.]+$/, "");

// Where the team's recommendation is in `text`: from "Recommendation:" (or "recommendation if yes:") to the end of
// the sentence after it, and that sentence.
function recommendationAt(text: string): { text: string; start: number; end: number } | null {
  const found = /\brecommend(?:ation|ed)?\b[^:\n]{0,24}:\s*/i.exec(text);
  if (!found) return null;
  const from = found.index + found[0].length;
  const rest = text.slice(from);
  const stop = rest.search(/(?<=[.!?])\s+(?=[A-Z])|\n\n/);
  const sentence = (stop >= 0 ? rest.slice(0, stop) : rest).trim();
  return sentence ? { text: sentence.replace(/\s+/g, " "), start: found.index, end: stop >= 0 ? from + stop : text.length } : null;
}
export const recommendationIn = (text: string): string | null => recommendationAt(text)?.text ?? null;

// `text` without the options and the recommendation, which the answer form offers instead: what comes before them,
// and what follows the recommendation's sentence.
export function withoutChoices(text: string): string {
  const options = choicesIn(text).length ? text.search(/\boptions\b[^:\n]{0,20}:/i) : -1;
  const recommendation = recommendationAt(text);
  const starts = [options, recommendation?.start ?? -1].filter((i) => i >= 0);
  if (!starts.length) return text;
  const before = text
    .slice(0, Math.min(...starts))
    .trim()
    .replace(/[\s;,:]+$/, "");
  const after = recommendation ? text.slice(recommendation.end).trim() : "";
  return [before && !/[.!?)]$/.test(before) ? `${before}.` : before, after].filter(Boolean).join(" ");
}

// Which option a recommendation names first: "(b) with any edits …" → b.
export const recommendedKey = (recommendation: string | null): string | null => /^\(?([a-e])\)/.exec(recommendation ?? "")?.[1] ?? null;

// Where the question is put: the newest note by the team (not the operator) with options or a recommendation,
// otherwise the description.
function questionOf(task: Task): Waiting["question"] & { choices: Choice[]; recommendation: string | null } {
  const sources: Omit<Waiting["question"], "shown">[] = [
    ...task.notes
      .filter((n) => n.by !== OPERATOR)
      .reverse()
      .map((n) => ({ text: n.text, by: n.by, at: n.at })),
    { text: task.body, by: null, at: null },
  ];
  const found = sources.find((s) => choicesIn(s.text).length || recommendationIn(s.text)) ?? { text: task.body, by: null, at: null };
  const recommendation = recommendationIn(found.text);
  const key = recommendedKey(recommendation);
  const choices = choicesIn(found.text).map((c) => ({ ...c, recommended: c.key === key }));
  return { ...found, shown: choices.length || recommendation ? withoutChoices(found.text) : found.text, recommendation, choices };
}

// What the answer form is drawn with, as a short token the form sends back: when it came to wait, why, the question's
// text, its options and the recommendation. The team can change any of them while the page is open (a note with new
// options, a recommendation set again), and an answer is read against the task as it is then: one whose token no
// longer matches is shown again instead of being recorded in words the operator never saw.
// A council's ranking is part of what's offered: one that arrived while the page was open (an advising council closed,
// or the question went to a second) is a form the operator hasn't read.
export const shownAs = (
  w: Pick<Waiting, "since" | "why" | "headline" | "question" | "choices" | "recommendation"> & { council?: Council | null; principle?: string | null }
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        w.since,
        w.why,
        w.headline,
        w.question.shown,
        // By key, so the order the page shows them in (by score, under a council) changes nothing.
        [...w.choices].sort((a, b) => a.key.localeCompare(b.key)).map((c) => [c.key, c.text]),
        w.recommendation,
        ...(w.council ? [[w.council.id, [...w.choices].sort((a, b) => a.key.localeCompare(b.key)).map((c) => c.score ?? null)]] : []),
        // A principle is confirmed as it was read: one the team changed since is a form the operator hasn't seen.
        ...(w.principle ? [w.principle] : []),
      ])
    )
    .digest("hex")
    .slice(0, 16);

// The task ids `text` mentions ("#21", "tasks 56, 59").
export const mentions = (text: string): string[] => [...new Set([...text.matchAll(/#([1-9]\d{0,8})\b/g)].map((m) => m[1] ?? ""))];

export function waitingOf(task: Task, all: Task[]): Waiting {
  const byId = new Map(all.map((t) => [t.id, t]));
  const since = waitingSince(task);
  const moved = task.history.findLast((e) => e.to === task.status);
  const movedWhy = moved ? (/^\S+ → \S+: (.+)$/s.exec(moved.what)?.[1] ?? null) : null;
  const { choices: offered, recommendation: written, ...question } = questionOf(task);
  const asked = task.ask ?? null;
  const why = asked?.reason.trim() || movedWhy;
  const recommendation = asked?.recommendation.trim() || written;
  // The ask's own options, keyed in order, over any found in the text.
  const listed = asked?.options?.length ? asked.options.map((text, i) => ({ key: String.fromCharCode(97 + i), text, recommended: false })) : null;
  // The option the recommendation names, whichever said it.
  const key = recommendedKey(recommendation);
  const text = [task.body, ...task.notes.map((n) => n.text)].join("\n");
  // The council on the task: the one this question came out of, and one still at work on it.
  const held = task.council ?? null;
  // (One that stood down decided nothing and asked nothing: no ask names it, and its scores are nobody's ranking.)
  const council = held?.outcome && held.outcome.result !== "moot" && asked?.council === held.id ? held : null;
  const counted = council ? tally(council) : null;
  const marked = (listed ?? offered).map((c): Choice => {
    const ranked = counted?.options.find((o) => o.key === c.key);
    return {
      ...c,
      recommended: key !== null && c.key === key,
      ...(ranked && counted?.voters.length ? { score: ranked.score, firsts: ranked.firsts.length, by: ranked.by } : ranked ? { by: ranked.by } : {}),
    };
  });
  // Under a council the options come in its ranking's order, the highest score first; each keeps its letter.
  const order = counted?.voters.length ? counted.ranked : null;
  const place = (c: Choice): number => (order?.includes(c.key) ? order.indexOf(c.key) : (order?.length ?? 0));
  return {
    task,
    since,
    askedBy: asked?.by ?? moved?.by ?? task.by,
    why,
    whyFrom: asked?.reason.trim() ? "asked" : why ? "inferred" : null,
    recommendationFrom: asked?.recommendation.trim() ? "asked" : recommendation ? "inferred" : null,
    headline: asked?.headline?.trim() || null,
    question,
    choices: order ? [...marked].sort((a, b) => place(a) - place(b)) : marked,
    recommendation,
    answers: answersOn(task),
    holds: all.filter((t) => t.after.includes(task.id) && t.status !== "done" && t.status !== "rejected"),
    journey: task.parent ? (byId.get(task.parent) ?? null) : null,
    related: mentions(text)
      .filter((id) => id !== task.id)
      .flatMap((id) => {
        const t = byId.get(id);
        return t && waitsOnOperator(t) ? [t] : [];
      }),
    council,
    weighedBy: counted?.voters.length ?? 0,
    short: counted !== null && counted.voters.length < counted.quorum,
    sitting: held && !held.outcome ? held : null,
    principle: asked?.principle?.trim() || null,
  };
}

// The team's inbox: unanswered questions and blocked work (longest waiting first), what's answered, and what left the
// inbox in the last `settledDays` days, newest first.
export function inbox(tasks: Task[], { now = Date.now(), settledDays = 7 } = {}): Inbox {
  const waiting = tasks.filter(waitsOnOperator).map((t) => waitingOf(t, tasks));
  const oldestFirst = (a: Waiting, b: Waiting) => a.since.localeCompare(b.since) || Number(a.task.id) - Number(b.task.id);
  const after = new Date(now - settledDays * 86_400_000).toISOString();
  const settled = tasks
    .filter((t) => t.kind !== "journey" && !waitsOnOperator(t))
    .flatMap((t): Settled[] => {
      const left = t.history.findLast((e) => (e.from === "question" || e.from === "blocked") && e.at >= after);
      if (!left?.to) return [];
      const answer = t.notes.findLast((n) => n.kind === "answer" && n.at <= left.at) ?? null;
      return [{ task: t, to: left.to as Status, by: left.by, at: left.at, answer }];
    })
    .sort((a, b) => b.at.localeCompare(a.at));
  return {
    questions: waiting.filter((w) => w.task.status === "question" && !w.answers.length).sort(oldestFirst),
    blocked: waiting.filter((w) => w.task.status === "blocked" && !w.answers.length).sort(oldestFirst),
    checks: tasks
      .flatMap((task) => yourChecks(task).map((check) => ({ task, check })))
      .sort((a, b) => a.check.at.localeCompare(b.check.at) || Number(a.task.id) - Number(b.task.id)),
    answered: waiting.filter((w) => w.answers.length).sort((a, b) => (a.answers.at(-1)?.at ?? "").localeCompare(b.answers.at(-1)?.at ?? "")),
    settled,
  };
}

// How many things wait on the operator now (answered ones are the planner's).
export const waitingCount = (tasks: Task[]): number =>
  tasks.reduce((n, t) => n + Number(waitsOnOperator(t) && !answersOn(t).length) + yourChecks(t).length, 0);
// Whether something in it is done by the team's Mac once it's given here (a check, a commit allowed), so its card says how
// the last ask went.
export const doneByItsMac = (box: Pick<Inbox, "questions" | "blocked" | "checks">): boolean =>
  box.checks.length > 0 || [...box.questions, ...box.blocked].some((w) => w.task.ask?.allow);
// The same count of one team's inbox.
export const openIn = (box: Pick<Inbox, "questions" | "blocked" | "checks">): number => box.questions.length + box.blocked.length + box.checks.length;

// Whether an answer from the form is the team's recommendation as it stood: the recommendation itself, or the option it
// names, with nothing added. The hints on the working agreement count these (lib/tasks/decisions.ts): a condition or a
// change added to it is the operator's own answer.
export function asRecommended(
  pick: string,
  extra: string,
  { choices, recommendation }: { choices: { key: string }[]; recommendation: string | null }
): boolean {
  if (!recommendation || extra.trim()) return false;
  if (pick === "recommended") return true;
  return choices.some((c) => c.key === pick) && recommendedKey(recommendation) === pick;
}

// The answer as the planner reads it, from the form: the option chosen (or the recommendation) and what was added.
export function answerText(
  pick: string,
  extra: string,
  { choices, recommendation }: { choices: { key: string; text: string }[]; recommendation: string | null }
): { text: string } | { problem: string } {
  const added = extra.trim();
  const choice = choices.find((c) => c.key === pick);
  let lead: string;
  if (pick === "recommended" && recommendation) lead = `Go with your recommendation: ${recommendation}`;
  else if (choice) lead = `(${choice.key}) ${choice.text}.`;
  else if (pick === "" || pick === "other") lead = "";
  else return { problem: "Choose one of the options, or write your own answer." };
  if (!lead && !added) return { problem: choices.length || recommendation ? "Choose an option, or write your answer." : "Write your answer." };
  return { text: [lead, added].filter(Boolean).join("\n\n") };
}
