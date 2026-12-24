// The task graph as a list, in order, for a screen too narrow to draw it on: a section per journey (and one for the
// work in none), and in each the steps the work goes in, from the factory's own layout (lib/tasks/graph.ts). What can
// happen at the same time shares a step; what the team decided in the operator's place is a step of its own, with its
// day and the tasks it was decided on and led to, before them. Ideas not approved yet, which nothing waits on, come
// last, apart from the steps.
import Link from "next/link";
import type { ReactNode } from "react";
import {
  atWorkNow,
  blockedWhy,
  cardKind,
  type Decided,
  decidedBy,
  doneAt,
  heldWords,
  layout,
  LEVEL_KINDS,
  NO_JOURNEY,
  originOf,
  type QueuedView,
  standingOf,
  tasksIn,
  underWay,
} from "../../lib/tasks/graph.ts";
import { heldLabel, journeyDue, type Task } from "../../lib/tasks/model.ts";
import { LocalDay } from "./local-moment.tsx";
import { PixelLoader } from "./pixel-loader.tsx";
import { Ago } from "./ui.tsx";

// A card's kind (graph.ts) as the key's class (components/graph-key.tsx).
export function keyClass(task: Task, byId: Map<string, Task>): string {
  if (task.status === "done") return "k-done";
  const kind = cardKind(task, byId);
  return (
    {
      [LEVEL_KINDS.ready]: "k-ready",
      [LEVEL_KINDS.progress]: "k-task",
      [LEVEL_KINDS.waiting]: "k-waiting",
      [LEVEL_KINDS.unapproved]: "k-unapproved",
      [LEVEL_KINDS.question]: "k-question",
      [LEVEL_KINDS.blocked]: "k-blocked",
    }[kind] ?? "k-waiting"
  );
}

// Where a task stands, in a few words (lib/tasks/graph.ts).
export const standing = (task: Task, byId: Map<string, Task>, you: boolean): string => standingOf(task, byId, you);

// What waits on the operator in the graph: questions put to them and work blocked on them (what Waiting on you counts),
// then decisions made in their place for them to review. `fold`: a line saying how many, opening to the list.
export function NeedsYou({
  asked,
  toReview,
  blocked = [],
  you,
  taskHref,
  decisionHref,
  fold = false,
}: {
  asked: Task[];
  toReview: Decided[];
  // Work blocked on the operator: raised to them, as a question is.
  blocked?: Task[];
  you: boolean;
  taskHref?: (task: Task) => string;
  decisionHref?: (decision: Decided) => string;
  fold?: boolean;
}) {
  const waiting = [...asked, ...blocked];
  if (!waiting.length && !toReview.length) return null;
  const linked = (href: string | undefined, words: string) => (href ? <Link href={href}>{words}</Link> : <span>{words}</span>);
  const who = you ? "you" : "the operator";
  const lists = (
    <>
      {waiting.length ? (
        <>
          <h3>
            Waiting on {who} <span className="count">{waiting.length}</span>
          </h3>
          <ul>
            {asked.map((t) => (
              <li key={t.id}>
                {linked(taskHref?.(t), `#${t.id} ${t.title}`)} <span className="step-meta">a question</span>
              </li>
            ))}
            {blocked.map((t) => (
              <li key={t.id}>
                {linked(taskHref?.(t), `#${t.id} ${t.title}`)} <span className="step-meta">{blockedWhy(t) ? `blocked: ${blockedWhy(t)}` : "blocked"}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {toReview.length ? (
        <>
          <h3>
            Team decisions to review <span className="count">{toReview.length}</span>
          </h3>
          <ul>
            {toReview.map((d) => (
              <li key={d.id}>{linked(decisionHref?.(d), d.question)}</li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
  const label = you ? "Waiting on you" : "Waiting on the operator";
  return fold ? (
    <details className="steps-needs folded" aria-label={label}>
      <summary>
        {[
          waiting.length ? `${waiting.length} waiting on ${who}` : null,
          toReview.length ? `${toReview.length} team decision${toReview.length === 1 ? "" : "s"} to review` : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </summary>
      {lists}
    </details>
  ) : (
    <section className="steps-needs" aria-label={label}>
      {lists}
    </section>
  );
}

// The same, from the tasks and decisions as they are (for the drawings, above them).
export function NeedsYouIn({
  tasks,
  decisions = [],
  ...rest
}: { tasks: Task[]; decisions?: Decided[] } & Omit<Parameters<typeof NeedsYou>[0], "asked" | "toReview" | "blocked">) {
  const { placed, decided } = layout(tasks, { decisions });
  return (
    <NeedsYou
      asked={placed.filter((p) => p.task.status === "question").map((p) => p.task)}
      toReview={decided.filter((p) => p.decision.route === "tell" && !p.decision.review).map((p) => p.decision)}
      blocked={placed.filter((p) => p.task.status === "blocked" && p.task.ask).map((p) => p.task)}
      {...rest}
    />
  );
}

export function GraphSteps({
  tasks,
  decisions = [],
  origin,
  you,
  taskHref,
  decisionHref,
  only,
  all,
  queued,
  working,
}: {
  tasks: Task[];
  decisions?: Decided[];
  origin: (task: Task) => string;
  you: boolean;
  taskHref?: (task: Task) => string;
  decisionHref?: (decision: Decided) => string;
  // One band only (a journey's, j<id>, or "none"), with `all` the way back to every one.
  only?: string | null;
  all?: string;
  // Only the queue (graph.ts queuedView): what comes before a task and isn't listed is said on it, and the next marked.
  queued?: QueuedView | undefined;
  // The tasks someone is on now (server/activity.ts workingNow), wearing Claude's asterisk; else those built under a
  // live lease.
  working?: ReadonlySet<string> | undefined;
}) {
  const { bands, placed, decided } = layout(tasks, { decisions, only: queued?.ids });
  const onNow = (t: Task): boolean => (working ? working.has(t.id) : atWorkNow(t));
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const inQueue = new Set(queued?.queued.map((t) => t.id));
  const title = (href: string | undefined, id: string, text: string) => {
    const words = (
      <>
        <span className="id">{id}</span> {text}
      </>
    );
    return href ? (
      <Link className="step-title" href={href}>
        {words}
      </Link>
    ) : (
      <span className="step-title">{words}</span>
    );
  };
  const shown = only && bands.some((b) => b.id === only) ? bands.filter((b) => b.id === only) : bands;
  // For each task, the decisions drawn that were about it or that it follows from, by their day.
  // The day is the reader's own, as on the decision.
  const about = new Map<string, ReactNode[]>();
  for (const p of decided) {
    const when = <LocalDay at={p.decision.at} />;
    for (const id of p.on) about.set(id, [...(about.get(id) ?? []), <span key={`${p.decision.id}-on`}>a decision about it, {when}</span>]);
    for (const id of p.led) about.set(id, [...(about.get(id) ?? []), <span key={`${p.decision.id}-led`}>from the decision of {when}</span>]);
  }
  // Task numbers, each a link to its task.
  const refs = (list: string[]) =>
    list.map((id, i) => {
      const t = byId.get(id);
      return (
        <span key={id}>
          {i ? ", " : null}
          {t && taskHref ? <Link href={taskHref(t)}>#{id}</Link> : `#${id}`}
        </span>
      );
    });
  // What waits on the operator, first: questions put to them, and decisions made in their place for them to review.
  const inShown = (band: string) => shown.some((b) => b.id === band);
  const asked = placed.filter((p) => inShown(p.band) && p.task.status === "question").map((p) => p.task);
  const toReview = decided.filter((p) => inShown(p.band) && p.decision.route === "tell" && !p.decision.review).map((p) => p.decision);
  return (
    <div className="graph-steps">
      <NeedsYou
        asked={asked}
        toReview={toReview}
        blocked={placed.filter((p) => inShown(p.band) && p.task.status === "blocked" && p.task.ask).map((p) => p.task)}
        you={you}
        taskHref={taskHref}
        decisionHref={decisionHref}
      />
      {shown.length < bands.length && all ? (
        <p className="steps-all">
          <Link href={all}>← All journeys</Link>
        </p>
      ) : null}
      {shown.map((band) => {
        const steps = new Map<number, ReactNode[]>();
        // The decisions in each step: listed first, under a word of their own.
        const decidedAt = new Map<number, string[]>();
        // Whether every task in a step is done, and whether any is under way.
        const finished = new Map<number, boolean>();
        const going = new Set<number>();
        // How many tasks each step has: what can be done side by side (a decision isn't work).
        const work = new Map<number, number>();
        const ideas: ReactNode[] = [];
        const add = (step: number, item: ReactNode) => steps.set(step, [...(steps.get(step) ?? []), item]);
        for (const p of decided.filter((p) => p.band === band.id).sort((a, b) => a.col - b.col || a.row - b.row)) {
          const d = p.decision;
          decidedAt.set(p.step, [...(decidedAt.get(p.step) ?? []), d.id]);
          add(
            p.step,
            <li key={d.id} className="step-item k-decision">
              {title(decisionHref?.(d), "", d.question)}
              <span className="step-said">→ {d.decision}</span>
              <span className="step-meta">
                <b>Team decision</b> · <LocalDay at={d.at} /> · {decidedBy(d).replace(/ /g, "\u00a0")}
                {d.review ? ` · ${d.review.verdict}` : d.route === "tell" ? <em className="to-review"> · to review</em> : null}
              </span>
              <span className="step-meta">
                {p.on.length ? <>about {refs(p.on)}</> : null}
                {p.on.length && p.led.length ? " · " : null}
                {p.led.length ? <>led to {refs(p.led)}</> : null}
              </span>
            </li>
          );
        }
        for (const p of placed.filter((p) => p.band === band.id).sort((a, b) => a.col - b.col || a.row - b.row)) {
          const t = p.task;
          // With the queue, the task done last before a run of it: faded, with the work it leads into.
          const lead = queued?.led.has(t.id) ?? false;
          const into = lead ? tasks.filter((k) => k.after.includes(t.id) && queued?.ids.has(k.id) && k.kind !== "journey").map((k) => k.id) : [];
          const item = (
            <li key={t.id} className={`step-item ${keyClass(t, byId)}${lead ? " led" : ""}`}>
              {title(taskHref?.(t), `#${t.id}`, t.title)}
              <span className="step-meta">
                {queued?.next === t.id ? <span className="next-tag">Next</span> : null}
                {onNow(t) ? <PixelLoader kind="spark" size="s" /> : null}
                <b>{standing(t, byId, you)}</b>
                {lead ? (
                  <>
                    {" "}
                    <Ago at={doneAt(t)} />
                    {into.length ? <> · leads into {refs(into)}</> : null}
                  </>
                ) : null}
                {originOf(t) === "operator" ? (
                  <>
                    {" · "}
                    <span className="you-tag">{you ? "You" : "Operator"}</span>
                  </>
                ) : null}
                {originOf(t) === "operator" ? "" : ` · ${origin(t)}`}
                {t.claim ? ` · ${heldWords(t.claim, onNow(t))}` : ""}
                {heldLabel(t) ? ` · ${heldLabel(t)}` : ""}
                {(about.get(t.id) ?? []).map((words, i) => (
                  <span key={i}> · {words}</span>
                ))}
                {t.status !== "approved" && t.after.length ? <> · after {refs(t.after)}</> : null}
                {(queued?.before.get(t.id) ?? []).map((words) => (
                  <span key={words}> · {words}</span>
                ))}
              </span>
            </li>
          );
          if (p.loose) ideas.push(item);
          else {
            add(p.step, item);
            work.set(p.step, (work.get(p.step) ?? 0) + 1);
            finished.set(p.step, (finished.get(p.step) ?? true) && t.status === "done");
            if (t.status === "building" || t.status === "review") going.add(p.step);
          }
        }
        const j = band.journey;
        const inBand = placed.filter((p) => p.band === band.id).map((p) => p.task);
        const done = inBand.filter((t) => t.status === "done").length;
        return (
          <section key={band.id} className="steps-band" aria-label={j ? `Journey #${j.id}` : "Not in a journey"}>
            <h3>
              {j ? title(taskHref?.(j), `#${j.id}`, j.title) : "Not in a journey"}
              {j && originOf(j) === "operator" ? <span className="you-tag">{you ? "You" : "Operator"}</span> : null}
            </h3>
            <p className="steps-sum">
              {[
                j ? (journeyDue(j, tasks) ? "due its verification" : j.status) : null,
                queued
                  ? `${inBand.filter((t) => inQueue.has(t.id)).length} of ${tasksIn(tasks, j?.id ?? NO_JOURNEY)} tasks queued`
                  : inBand.length
                    ? `${done} of ${inBand.length} done`
                    : "no tasks yet",
                queued && inBand.some(underWay) ? `${inBand.filter(underWay).length} in progress` : null,
                inBand.filter((t) => t.status === "blocked").length ? `${inBand.filter((t) => t.status === "blocked").length} blocked` : null,
                inBand.filter((t) => ["triage", "proposed", "researching"].includes(t.status)).length
                  ? `${inBand.filter((t) => ["triage", "proposed", "researching"].includes(t.status)).length} not approved yet`
                  : null,
                j && originOf(j) !== "operator" ? origin(j) : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {steps.size ? (
              <ol className={steps.size > 1 ? "steps" : "steps single"} aria-label="In order">
                {[...steps.entries()]
                  .sort(([a], [b]) => a - b)
                  .map(([step, items], n) => (
                    <li key={step} className={finished.get(step) ? "finished" : going.has(step) ? "under-way" : undefined}>
                      {steps.size > 1 ? (
                        <p className="step-label">
                          Step {n + 1}
                          {(work.get(step) ?? 0) > 1 ? ` · ${work.get(step)} at the same time` : ""}
                        </p>
                      ) : null}
                      {(decidedAt.get(step) ?? []).length ? (
                        <>
                          <p className="step-sub">Decided for {you ? "you" : "the operator"} here</p>
                          <ul>{items.slice(0, decidedAt.get(step)!.length)}</ul>
                          {items.length > decidedAt.get(step)!.length ? <p className="step-sub">The work in this step</p> : null}
                          <ul>{items.slice(decidedAt.get(step)!.length)}</ul>
                        </>
                      ) : (
                        <ul>{items}</ul>
                      )}
                    </li>
                  ))}
              </ol>
            ) : null}
            {ideas.length ? (
              <div className="steps-ideas">
                <h4>Not approved yet, and nothing waits on {ideas.length === 1 ? "it" : "them"}</h4>
                <ul>{ideas}</ul>
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
