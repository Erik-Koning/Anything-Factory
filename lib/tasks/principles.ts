// Principles: what a team has learned of how its operator decides, confirmed by them. A question raised to the operator
// may carry the principle that would settle it and others like it (Ask.principle), read out of what they've said; their
// answer may confirm it, as it stands or in their own words (Note.principle). From then on a council's seat may rest
// its first choice on it (council.ts Opinion.follows), and on a question that is the operator's wherever it moves what
// they guard, seats that all do settle it: decided, and flagged for their review, instead of asked.
//
// A principle ends when the operator withdraws it, or overturns a decision that followed it: their review is the
// measure of whether it was read right, as it is for a council (decisions.ts councilOverturned). It isn't brought back:
// the team proposes a narrower one with its next question like it. Kept where they were given, on the answers, so
// nothing is stored twice. Free of the CLI, so the web app lists and withdraws with the same code.
import type { Topic } from "./agreement.ts";
import type { Control } from "./controls.ts";
import { firstOf } from "./council.ts";
import { type DecisionRecord, reviewOf } from "./decisions.ts";
import { type Actor, type Approval, ASK_LIMITS, nowIso, OPERATOR, Refused, type Task } from "./model.ts";
import { rightRefusal } from "./organisation.ts";
import { type Store, update } from "./store.ts";

export interface Principle {
  // "p" and the task whose answer confirmed it: one for a question, so its id says where it came from.
  id: string;
  text: string;
  topic: Topic | null;
  task: string;
  at: string;
  // Why it's no longer in force, when it isn't.
  ended?: string;
}

export const principleId = (task: string): string => `p${task}`;
export const isPrincipleId = (value: string): boolean => /^p\d+$/.test(value);

// A decision that followed principle `id`: one a council settled with a seat resting its first choice on it, or one
// the planner recorded naming it in what the decision follows from (as its rules say to). Where the seats didn't
// agree and the lead planner decided (Outcome.led), a seat whose first choice lost followed the principle to another
// answer: overturning what was decided doesn't count against it.
// Whether a seat's first choice, by its own scores, was `option`.
const chose = (o: { scores?: Record<string, number> }, option: string): boolean =>
  Object.keys(o.scores ?? {}).length > 0 && firstOf(o as Parameters<typeof firstOf>[0]) === option;
export const followed = (d: Pick<DecisionRecord, "council" | "because">, id: string): boolean =>
  d.council
    ? d.council.outcome?.result === "settled" &&
      d.council.opinions.some((o) => o.follows === id && (!d.council?.outcome?.led || chose(o, d.council.outcome.recommended)))
    : new RegExp(String.raw`(?<![\w-])${id}(?![\w-])`).test(d.because ?? "");

// Every principle the operator confirmed, oldest first, each with why it ended when it has.
export function principlesOf(tasks: Task[], decisions: DecisionRecord[] = [], controls: Control[] = []): Principle[] {
  return tasks
    .flatMap((t): Principle[] => {
      const note = t.notes.findLast((n) => n.kind === "answer" && n.principle);
      if (!note?.principle) return [];
      const id = principleId(t.id);
      const undone = decisions.find((d) => d.at >= note.at && followed(d, id) && reviewOf(d, controls)?.verdict === "overturned");
      const ended = note.withdrawn
        ? `the operator withdrew it on ${note.withdrawn.slice(0, 10)}`
        : undone
          ? `the operator overturned ${undone.id}, which followed it`
          : null;
      return [{ id, text: note.principle, topic: note.topic ?? null, task: t.id, at: note.at, ...(ended ? { ended } : {}) }];
    })
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}
export const principlesInForce = (tasks: Task[], decisions: DecisionRecord[] = [], controls: Control[] = []): Principle[] =>
  principlesOf(tasks, decisions, controls).filter((p) => !p.ended);

// The principle an answer confirms, from what the operator gave: the team's own as they read it (`true`), which goes
// with its recommendation, or their words. Null for none. Throws a Refused saying what's wrong with it.
export function confirmedPrinciple(given: string | true | undefined, proposed: string | undefined, recommended: boolean): string | null {
  if (given === undefined) return null;
  if (given === true) {
    if (!proposed?.trim()) throw new Refused('the team gave no principle with this question: say it in your own words (--principle "…")');
    if (!recommended)
      throw new Refused(
        'the team\'s principle goes with its recommendation: with an answer of your own, say the principle in your own words (--principle "…")'
      );
    return proposed.trim();
  }
  const own = given.replace(/\s+/g, " ").trim();
  if (!own) throw new Refused('say the principle in a line: --principle "<what settles this question and others like it>"');
  if (own.length > ASK_LIMITS.principle)
    throw new Refused(`keep the principle to ${ASK_LIMITS.principle} characters (it's ${own.length}): one line the team can decide by`);
  return own;
}

// The operator withdraws principle `id`: the team stops deciding by it from now on (what it settled stands, and is
// theirs to review). Throws a Refused saying why when it can't.
export async function withdrawPrinciple(store: Store, id: string, who: Actor, approvals: Approval[] = []): Promise<Principle> {
  if (who !== OPERATOR) throw new Refused("only the operator withdraws a principle they confirmed");
  const withheld = rightRefusal(await store.organisation(), "proposals", approvals, nowIso(), { one: true });
  if (withheld) throw new Refused(withheld);
  const wanted = id.trim().toLowerCase();
  if (!isPrincipleId(wanted)) throw new Refused(`a principle is named p<the task it came from>, as a6g principle list shows them; "${id}" isn't one`);
  const task = await store.tasks.get(wanted.slice(1));
  const found = task ? principlesOf([task]).at(0) : null;
  if (!task || !found) throw new Refused(`no principle ${wanted} (a6g principle list)`);
  if (found.ended) throw new Refused(`${wanted} isn't in force any more: ${found.ended}`);
  const at = nowIso();
  const written = await update(store.tasks, task.id, (t) => {
    const index = t.notes.findLastIndex((n) => n.kind === "answer" && n.principle);
    if (index < 0) throw new Refused(`no principle ${wanted} (a6g principle list)`);
    return {
      ...t,
      notes: t.notes.map((n, i) => (i === index ? { ...n, withdrawn: at } : n)),
      updatedAt: at,
      history: [...t.history, { at, by: who, what: `withdrew principle ${wanted}` }].slice(-200),
    };
  });
  return principlesOf([written])[0] ?? { ...found, ended: `the operator withdrew it on ${at.slice(0, 10)}` };
}

// The principles in force, for an agent's context: the planner's each wake, and a councillor's brief.
export function principleLines(principles: Principle[]): string[] {
  return principles.map((p) => `  ${p.id}${p.topic ? ` (${p.topic})` : ""}: ${p.text}`);
}
