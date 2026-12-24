// The operator's answers to what waits on them: a question the planner or the approver asked (status question), or
// blocked work raised to them. An answer is a note by the operator, marked as one. Where it takes the option the asker
// marked as building the task or dropping it (model.ts Ask.builds, Ask.drops), the answer moves the task itself:
// approved by the operator, or rejected, in the same write, so nothing waits for the planner's turn and an answer to
// work only the operator may approve is their approval. Any other answer leaves the task where it is: the planner
// reads it, records it in decisions.md and moves the task on (approving or rejecting it outright is decide.ts). The
// web app and a6g task answer both answer through here. The lead's watchdog passes each new answer to the planner
// (lib/answers.ts), so it acts on it within a minute instead of at its next wake.
import {
  type Actor,
  answersOn,
  type Approval,
  type ApprovalRules,
  type Ask,
  move,
  type Note,
  nowIso,
  OPERATOR,
  recommendedOption,
  Refused,
  type Status,
  type Task,
} from "./model.ts";
import { type Right, rightRefusal } from "./organisation.ts";
import { confirmedPrinciple } from "./principles.ts";
import { type Store, update } from "./store.ts";

// What waits on the operator: every question, and blocked work raised to them (with an ask: a block that waits on
// other tasks, or that the planner sorts, isn't theirs); never a journey (journeys only group tasks).
export const WAITING: readonly Status[] = ["question", "blocked"];
export const waitsOnOperator = (t: Task): boolean => t.kind !== "journey" && (t.status === "question" || (t.status === "blocked" && Boolean(t.ask)));

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// The option an answer takes, by its letter, when it takes exactly one and adds nothing: the recommendation as it
// stood, or an answer that is only an option's letter or its words ("b", "(b)", "(b) Not now.", as the web app writes
// a choice). An answer that says more, a condition or a change, is the planner's to read.
export function optionTaken(ask: Pick<Ask, "options" | "recommendation">, note: Pick<Note, "text" | "took">): string | null {
  const options = ask.options ?? [];
  const among = (key: string | null | undefined): string | null => (key && key.charCodeAt(0) - 97 < options.length ? key : null);
  if (note.took === "recommendation") return among(recommendedOption(ask.recommendation));
  const same = (a: string, b: string): boolean => a.replace(/[.\s]+$/, "").toLowerCase() === b.replace(/[.\s]+$/, "").toLowerCase();
  const said = note.text.trim().replace(/\s+/g, " ");
  const lettered = /^\(?([a-e])\)?[.:]?(?: (.+))?$/i.exec(said);
  const key = among(lettered?.[1]?.toLowerCase());
  if (key && (!lettered?.[2] || same(lettered[2], options[key.charCodeAt(0) - 97] ?? ""))) return key;
  const worded = options.findIndex((option) => same(option, said));
  return worded < 0 ? null : String.fromCharCode(97 + worded);
}

// What an answer does to the task by itself: "build" (approved, as the operator's approval) or "drop" (rejected), when
// it takes the option the asker marked so. Null when the planner moves it on: no option marked, another one taken, an
// answer in the operator's own words, blocked work, or the design check-in (which is answered, never approved).
export function answerOutcome(t: Pick<Task, "status" | "kind" | "ask">, note: Pick<Note, "text" | "took">): "build" | "drop" | null {
  if (t.status !== "question" || t.kind === "design" || !t.ask) return null;
  const key = optionTaken(t.ask, note);
  return key === null ? null : key === t.ask.builds ? "build" : key === t.ask.drops ? "drop" : null;
}

// The operator answers task `id`. Throws a Refused saying why when it can't: nothing said, someone other than the
// operator, or a task that no longer waits on an answer (the planner moved it on meanwhile).
// `recommended`: the answer is the team's recommendation as it stood (the web app's choice, a6g task answer
// --recommended), in the recommendation's words; it takes none of the operator's own. `seen` is that recommendation
// as the operator read it: one the planner changed since is refused, never taken unread. `read`: the task as the
// caller read it just now (the web app's action reads it first), so it isn't read again. `approval`: the team's
// approval rules, for the move an answer makes by itself; `held` hears why such a move couldn't be made (the task isn't
// scored yet, say), and the answer then waits for the planner like any other. `principle`: the answer also confirms
// the principle that settles this question and others like it, so the team decides the next one itself
// (principles.ts): `true` for the team's own as the question carries it, or the operator's words.
export async function answer(
  store: Store,
  id: string,
  {
    who,
    text,
    recommended = false,
    seen,
    read,
    approval,
    held,
    principle,
    principleSeen,
    approvals = [],
    under,
  }: {
    who: Actor;
    text: string;
    // Whose answer this is, where the team's organisation says who may give it: the web app's to know, checked here.
    approvals?: Approval[] | undefined;
    // What the answer comes of, when that isn't answering: the lead's word that it allowed a commit or stored a secret,
    // which is held to who may ask for that, when they did.
    under?: { right: Right; at: string } | undefined;
    principle?: string | true | undefined;
    // The team's principle as the operator read it (the web app's page): one the team changed since isn't confirmed unread.
    principleSeen?: string | undefined;
    recommended?: boolean;
    seen?: string | undefined;
    read?: Task | undefined;
    approval?: ApprovalRules | undefined;
    held?: ((why: string) => void) | undefined;
  }
): Promise<Task> {
  const own = text.trim();
  if (who !== OPERATOR) throw new Refused("only the operator answers what waits on them");
  if (!own && !recommended) throw new Refused("say what your answer is");
  // In the operator's own words it's their answer, whatever it agrees with: only the recommendation as it stands is
  // counted as taken (the hints on the working agreement).
  if (own && recommended) throw new Refused("the team's recommendation is taken as it stands; to change it, say your answer in words instead");
  const organisation = await store.organisation();
  const wanted = id.replace(/^#/, "");
  const task = read?.id === wanted ? read : await store.tasks.get(wanted);
  if (!task) throw new Refused(`no task ${id}`);
  // A direction proposal is answered with its own verdicts, which say what's accepted (direction.ts).
  if (task.kind === "direction")
    throw new Refused(`#${task.id} is a direction proposal: answer it on its review page, or a6g direction answer ${task.id} accept|smaller|later|no`);
  return update(
    store.tasks,
    task.id,
    (t) => {
      if (!waitsOnOperator(t))
        throw new Refused(
          t.kind === "design" && t.status !== "done" && t.status !== "rejected"
            ? `#${t.id}, the design check-in, isn't with you now (it's ${t.status}): the planner raises it once the foundation is built, and again once any changes you asked for are made. To end it yourself: a6g task status ${t.id} done`
            : `#${t.id} is ${t.status} now and doesn't wait on an answer: the planner moved it on`
        );
      // The words are made on every try: when the write is tried again after someone else's, the task is read again.
      let said = own;
      if (recommended) {
        const recommendation = t.ask?.recommendation.trim();
        if (!recommendation) throw new Refused(`#${t.id} carries no recommendation to go with: say what your answer is`);
        if (seen !== undefined && seen.trim() !== recommendation)
          throw new Refused(`the team changed its recommendation on #${t.id} since you read it: read it again, then answer`);
        said = `Go with your recommendation: ${recommendation}`;
      }
      const at = nowIso();
      if (principle === true && principleSeen !== undefined && principleSeen.trim() !== (t.ask?.principle ?? "").trim())
        throw new Refused(`the team changed the principle on #${t.id} since you read it: read it again, then answer`);
      const confirmed = confirmedPrinciple(principle, t.ask?.principle, recommended);
      const note: Note = {
        at,
        by: who,
        text: said,
        kind: "answer",
        ...(recommended ? { took: "recommendation" } : {}),
        ...(t.ask?.topic ? { topic: t.ask.topic } : {}),
        ...(confirmed ? { principle: confirmed } : {}),
        ...(approvals.length ? { people: approvals } : {}),
      };
      // An answer that approves the work takes whatever approving it would.
      const withheld = under
        ? rightRefusal(organisation, under.right, approvals, under.at)
        : rightRefusal(organisation, "proposals", approvals, at, { one: answerOutcome(t, note) !== "build" });
      if (withheld) throw new Refused(withheld);
      const answered: Task = {
        ...t,
        notes: [...t.notes, note],
        updatedAt: at,
        history: [
          ...t.history,
          { at, by: who, what: `answered: ${clip(said.replace(/\s+/g, " "), 120)}${confirmed ? `; confirmed the principle p${t.id}` : ""}` },
        ].slice(-200),
      };
      const moved = movedBy(t, answered, note, approval);
      if (moved && "held" in moved) held?.(moved.held);
      return moved && !("held" in moved) ? moved : answered;
    },
    task
  );
}

// `answered` (the task `t` with the answer `note` on it) as that answer moves it by itself, why the rules refuse the
// move, or null when the answer moves nothing. The move is the operator's own verdict, by the same rules as a6g task
// approve and reject (model.ts): one they refuse leaves the answer for the planner.
function movedBy(t: Task, answered: Task, note: Note, approval?: ApprovalRules): Task | { held: string } | null {
  const outcome = answerOutcome(t, note);
  if (!outcome) return null;
  const key = optionTaken(t.ask ?? { recommendation: "" }, note) ?? "";
  const why = `their answer took (${key}) ${t.ask?.options?.[key.charCodeAt(0) - 97] ?? ""}, which ${outcome === "build" ? "builds it as written" : "drops it"}`;
  const ctx = { all: [t], ...(approval ? { approval } : {}) };
  try {
    return outcome === "build"
      ? move(answered, "approved", "approve", OPERATOR, ctx, {
          fields: {
            approval: {
              by: OPERATOR,
              at: nowIso(),
              note: clip(note.text.replace(/\s+/g, " "), 240),
              ...(note.people?.length ? { people: note.people } : {}),
            },
          },
          why,
        })
      : move(answered, "rejected", "reject", OPERATOR, ctx, { why });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { held: error.message };
  }
}

// An answer already on a question that left it where it was, though it takes the option marked as building or
// dropping the task: one given through a web app or a command from before 0.8.23. Moved now as answer() would have
// moved it, when it's still the question's latest answer. The lead's watchdog does this before it passes answers on
// (lib/answers.ts). Resolves to the task as moved, or null when there was nothing to move.
export async function settleAnswered(store: Store, id: string, approval?: ApprovalRules): Promise<Task | null> {
  try {
    const organisation = await store.organisation();
    return await update(store.tasks, id, (t) => {
      const note = answersOn(t).at(-1);
      const theirs = note?.by === OPERATOR && !rightRefusal(organisation, "proposals", note.people, note.at, { one: answerOutcome(t, note) !== "build" });
      const moved = note && theirs ? movedBy(t, t, note, approval) : null;
      if (!moved || "held" in moved) throw new Refused("nothing to move");
      return moved;
    });
  } catch (error) {
    if (error instanceof Refused) return null;
    throw error;
  }
}

// When `t` last came to wait on the operator, and their answers since (model.ts, which the move rules read too).
export { waitingSince } from "./model.ts";
export { answersOn };

export interface PendingAnswer {
  task: Task;
  note: Note;
  // Unique per answer: the watchdog's marker that it went to the planner.
  key: string;
}

// An answer's key: the name of the watchdog's marker that it went to the planner.
export const answerKey = (task: Pick<Task, "id">, note: Pick<Note, "at">): string => `answer-${task.id}-${Date.parse(note.at)}`;

// The answers to pass to the planner: on tasks still waiting on the operator, given at or after `since` (ISO), oldest
// first. The watchdog leaves out those it passed on already, by key.
export function answersSince(tasks: Task[], since: string): PendingAnswer[] {
  return tasks
    .filter(waitsOnOperator)
    .flatMap((task) => task.notes.filter((n) => n.kind === "answer" && n.at >= since).map((note) => ({ task, note, key: answerKey(task, note) })))
    .sort((a, b) => a.note.at.localeCompare(b.note.at));
}

// The operator's decisions on what waited for them to decide (a proposal, or one escalated to them): approved,
// rejected or sent back for research, from the web app or a6g task approve|reject|research. Passed on like answers, so
// approved work is started within a minute rather than at the planner's next tick, which is slow while the team has
// nothing but their decisions to wait for (the watchdog).
export interface PendingDecision {
  task: Task;
  at: string;
  what: string;
  key: string;
}
const DECIDED = /^(proposed|question) → (approved|rejected|researching)\b/;
export function decisionsSince(tasks: Task[], since: string): PendingDecision[] {
  return tasks
    .flatMap((task) =>
      task.history
        .filter((h) => h.by === OPERATOR && h.at >= since && DECIDED.test(h.what))
        .map((h) => ({ task, at: h.at, what: h.what, key: `decided-${task.id}-${Date.parse(h.at)}` }))
    )
    .sort((a, b) => a.at.localeCompare(b.at));
}

// One message to the planner for every answer that came since it last heard.
export function answersMessage(answers: PendingAnswer[]): string {
  const lines = answers.map(({ task, note }, i) => `${i + 1}. #${task.id} "${task.title}" (${task.status}): ${note.text}`);
  return [
    `The operator answered what waits on them:`,
    "",
    ...lines,
    "",
    `Each answer is a note on its task already (a6g task show <id>), so don't note it again. Act on it as your rules say: add it to .a6g/decisions.md, re-check the other open questions against it, and move each task on.`,
  ].join("\n");
}

// One message to the planner for the operator's decisions since it last heard.
export function decisionsMessage(decisions: PendingDecision[]): string {
  const lines = decisions.map(({ task, what }, i) => `${i + 1}. #${task.id} "${task.title}": ${what}`);
  return [
    `The operator decided on what waited for them:`,
    "",
    ...lines,
    "",
    `Each is on its task already (a6g task show <id>). Start what's approved as your rules say, and take a rejection's or a research request's reasons into what you propose next. One that says "their answer took" was a question they answered: the answer is a note on the task, so add it to .a6g/decisions.md and re-check the other open questions against it, as for any answer.`,
  ].join("\n");
}
