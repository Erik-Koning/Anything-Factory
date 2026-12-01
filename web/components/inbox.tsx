// What waits on the operator on one team, from server/inbox.ts: each question first and alone, then its options to
// pick from (under a council, each with its score, and what every seat made of it behind the council's mark), then the
// answer; everything else the team said about it is behind Show more. Each blocked task the same; and what the planner
// has yet to act on or settled lately. The pages pass the team's inbox in; the forms write through the team's server
// actions.
import Link from "next/link";
import { phaseOf } from "../../lib/tasks/council.ts";
import { OPERATOR, type Task } from "../../lib/tasks/model.ts";
import { type Inbox, type Settled, shownAs, type Waiting } from "../server/inbox.ts";
import { AnswerForm } from "./answer-form.tsx";
import { CouncilDialog, councilDialogId, CouncilIcon, OptionBreakdown } from "./council.tsx";
import { DirectionCard } from "./direction-card.tsx";
import { LeavingItem } from "./leaving.tsx";
import { LinkedText } from "./linked-text.tsx";
import { Ago, Chip, clip } from "./ui.tsx";
import { Verdict } from "./verdict.tsx";

// Whether the operator could approve it as it stands: the move table approves only scored work (model.ts), and a
// research question has nothing to build.
const approvable = (t: Task): boolean => t.kind !== "research" && Boolean(t.score || (t.kind !== "feature" && t.severity));

// `agreement`: the viewer may open the team's working agreement, so a question that says why it was asked links to it.
// `waits`: no Mac runs the team now (server/views.ts quietSince), so an answer waits for one instead of reaching the
// planner within a minute.
export function TeamInbox({
  team,
  box,
  back,
  titles,
  agreement = false,
  waits = false,
}: {
  team: string;
  box: Inbox;
  back: string;
  titles: ReadonlyMap<string, string>;
  agreement?: boolean;
  waits?: boolean;
}) {
  const base = `/t/${team}`;
  const open = box.questions.length + box.blocked.length;
  // A direction proposal is answered on its own review page: its card leads, apart from the questions.
  const directions = box.questions.filter((w) => w.task.kind === "direction");
  const questions = box.questions.filter((w) => w.task.kind !== "direction");
  return (
    <>
      {open === 0 && box.answered.length === 0 ? (
        <div className="panel empty">
          <p>Nothing is waiting on you here.</p>
          <p className="hint">
            When the planner or the approver needs a decision, or work is blocked, it shows up here.{" "}
            <Link href="/account/notifications">Notifications</Link> say how you hear about it.
          </p>
        </div>
      ) : null}
      {directions.map((w) => (
        <DirectionCard key={w.task.id} team={team} task={w.task} you />
      ))}
      {questions.length ? (
        <section className="panel" aria-labelledby={`${team}-questions`}>
          <h2 id={`${team}-questions`}>
            Questions for you <span className="muted">{questions.length}</span>
          </h2>
          <ul className="plain rows">
            {questions.map((w) => (
              <WaitingItem key={w.task.id} team={team} base={base} w={w} back={back} titles={titles} agreement={agreement} waits={waits} />
            ))}
          </ul>
        </section>
      ) : null}
      {box.blocked.length ? (
        <section className="panel" aria-labelledby={`${team}-blocked`}>
          <h2 id={`${team}-blocked`}>
            Blocked <span className="muted">{box.blocked.length}</span>
          </h2>
          <p className="hint">Stopped until something changes: say what will, approve it again, or drop it.</p>
          <ul className="plain rows">
            {box.blocked.map((w) => (
              <WaitingItem key={w.task.id} team={team} base={base} w={w} back={back} titles={titles} agreement={agreement} waits={waits} />
            ))}
          </ul>
        </section>
      ) : null}
      {box.answered.length ? (
        <section className="panel" aria-labelledby={`${team}-answered`}>
          <h2 id={`${team}-answered`}>
            Answered, with the planner <span className="muted">{box.answered.length}</span>
          </h2>
          <ul className="plain rows">
            {box.answered.map((w) => (
              <AnsweredItem key={w.task.id} team={team} base={base} w={w} back={back} titles={titles} waits={waits} />
            ))}
          </ul>
        </section>
      ) : null}
      {box.settled.length ? (
        <details className="panel settled">
          <summary>
            <h2 className="inline-heading">Settled this week</h2> <span className="muted">{box.settled.length}</span>
          </summary>
          <ul className="plain rows small">
            {box.settled.map((s) => (
              <SettledItem key={`${s.task.id}-${s.at}`} base={base} s={s} titles={titles} />
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

function Heading({ base, task, journey }: { base: string; task: Task; journey: Task | null }) {
  return (
    <div className="head">
      <span className="id">#{task.id}</span>
      <h3 className="title">
        <Link href={`${base}/tasks/${task.id}`}>{task.title}</Link>
      </h3>
      <Chip tone="">{task.kind}</Chip>
      {task.severity ? <Chip tone={task.severity === "blocker" ? "warn" : ""}>{task.severity}</Chip> : null}
      {journey ? (
        <Link className="chip link" href={`${base}/tasks/${journey.id}`}>
          {journey.title}
        </Link>
      ) : null}
    </div>
  );
}

// What a waiting task is, in a line over its question: its number and the team's name for it (the number alone when the
// title is itself the question below), what kind of work, and its journey.
function Context({ base, task, journey, titled }: { base: string; task: Task; journey: Task | null; titled: boolean }) {
  return (
    <div className="head context">
      {titled ? (
        <>
          <span className="id">#{task.id}</span>
          <Link className="title" href={`${base}/tasks/${task.id}`}>
            {task.title}
          </Link>
        </>
      ) : (
        <Link className="id" href={`${base}/tasks/${task.id}`} aria-label={`Task #${task.id}`}>
          #{task.id}
        </Link>
      )}
      <Chip tone="">{task.kind}</Chip>
      {task.severity ? <Chip tone={task.severity === "blocker" ? "warn" : ""}>{task.severity}</Chip> : null}
      {journey ? (
        <Link className="chip link" href={`${base}/tasks/${journey.id}`}>
          {journey.title}
        </Link>
      ) : null}
    </div>
  );
}

const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`.replace(/[.\s]+$/, "");

// What a council still at work on a question is doing, in a few words.
const SITTING: Record<string, string> = {
  proposing: "adding any option the team missed",
  weighing: "scoring the options, each seat on its own",
  debating: "reading each other's reasoning",
  ready: "finished, and waiting for the planner to close it",
  closed: "closed",
};

function WaitingItem({
  team,
  base,
  w,
  back,
  titles,
  agreement,
  waits,
}: {
  team: string;
  base: string;
  w: Waiting;
  back: string;
  titles: ReadonlyMap<string, string>;
  agreement: boolean;
  waits: boolean;
}) {
  const t = w.task;
  const fromNote = w.question.by !== null;
  const others = t.notes.filter((n) => n.at !== w.question.at || n.by !== w.question.by);
  // When the reason is the very note that asks (raised before tasks carried their own), the task says the rest.
  const repeats = Boolean(w.why && fromNote && w.question.text.includes(w.why));
  const shown = repeats ? t.body : w.question.shown;
  const byOperator = t.ask?.by === OPERATOR;
  // The council that weighed it: each option opens what the seats made of it, and from there the whole council. One
  // that was called and that nobody sat on scored nothing: the question reads as any other, and says so in a line.
  const council = w.council && w.weighedBy > 0 ? w.council : null;
  const dialog = council ? councilDialogId(team, t.id, council) : null;
  const choices = w.choices.map((c) => ({
    key: c.key,
    text: c.text,
    recommended: c.recommended,
    score: c.score,
    detail: council && dialog ? <OptionBreakdown council={council} optionKey={c.key} dialog={dialog} /> : undefined,
  }));
  return (
    <LeavingItem id={`task-${t.id}`} name={`#${t.id}`} className="waiting">
      <Context base={base} task={t} journey={w.journey} titled={Boolean(w.headline)} />
      {/* The decision as the operator takes it in: the question, alone; its options, each with the council's score where
        one weighed it; and the answer. Who asked, why it's theirs, what the team recommends in its own words, the detail,
        the notes and deciding the task outright are kept whole behind Show more, between the question and the options. */}
      <div className="decide">
        <h3 className="headline title">{w.headline ?? t.title}</h3>
        <details className="more context">
          <summary>
            <span className="shut">Show more</span>
            <span className="opened">Show less</span>
          </summary>
          <div className="reasoning-body">
            <p className="small muted">
              {t.status === "question" ? "Asked" : "Blocked"} by the {w.askedBy} <Ago at={w.since} />
              {w.holds.length ? ` · holds up ${w.holds.length} task${w.holds.length === 1 ? "" : "s"}` : ""}
            </p>
            <dl className="raised">
              <div className="why">
                <dt>Why it&apos;s yours</dt>
                <dd>
                  {w.why ? (
                    <LinkedText text={w.why} base={base} titles={titles} />
                  ) : (
                    <span className="missing">
                      No reason was recorded. The team gives one now whenever it raises something to you; this one came before.
                    </span>
                  )}
                </dd>
              </div>
              <div className="recommends">
                <dt>The team recommends</dt>
                <dd>
                  {w.recommendation ? (
                    <LinkedText text={w.recommendation} base={base} titles={titles} />
                  ) : byOperator ? (
                    <span className="missing">Nothing: you raised it yourself.</span>
                  ) : (
                    <span className="missing">
                      No recommendation was recorded. The team gives one now whenever it raises something to you; the planner adds one to this (a6g task
                      ask).
                    </span>
                  )}
                  {w.recommendationFrom === "inferred" ? <span className="hint"> (from the task&apos;s own words)</span> : null}
                </dd>
              </div>
            </dl>
            {t.status === "question" && t.ask?.rule ? (
              /* A question the planner raised says which rule of the working agreement made it the operator's, and how
                it judged it (and what its council found, where one weighed it); one the approver escalated says the
                approval rule, which is the team's own setting and not the agreement's to change. */
              <p className="small muted asked-because">
                Asked because: {t.ask.rule}
                {t.ask.topic && t.ask.stakes && t.ask.confidence ? ` (${t.ask.topic}: ${t.ask.stakes} stakes, ${t.ask.confidence} confidence)` : ""}.{" "}
                {agreement && t.ask.agreement !== undefined ? <Link href={`${base}/agreement`}>Change what the team asks you</Link> : null}
              </p>
            ) : null}
            {shown ? (
              <div className="ask">
                {fromNote && !repeats ? (
                  <p className="small muted">
                    The {w.question.by} asks, <Ago at={w.question.at} />:
                  </p>
                ) : null}
                <p className="text">
                  <LinkedText text={clip(shown, 2400)} base={base} titles={titles} />
                </p>
              </div>
            ) : null}
            {w.holds.length || w.related.length ? (
              <dl className="facts small">
                {w.holds.length ? (
                  <>
                    <dt>Holds up</dt>
                    <dd>
                      {w.holds.map((h, i) => (
                        <span key={h.id}>
                          {i ? ", " : ""}
                          <Link href={`${base}/tasks/${h.id}`}>
                            #{h.id} {h.title}
                          </Link>
                        </span>
                      ))}
                    </dd>
                  </>
                ) : null}
                {w.related.length ? (
                  <>
                    <dt>Also waiting on you</dt>
                    <dd>
                      {w.related.map((r, i) => (
                        <span key={r.id}>
                          {i ? ", " : ""}
                          <a href={`#task-${r.id}`}>
                            #{r.id} {r.title}
                          </a>
                        </span>
                      ))}
                    </dd>
                  </>
                ) : null}
              </dl>
            ) : null}
            {fromNote && t.body && !repeats ? (
              <div className="ask">
                <p className="small muted">The task</p>
                <p className="text small">
                  <LinkedText text={clip(t.body, 2400)} base={base} titles={titles} />
                </p>
              </div>
            ) : null}
            {others.length ? (
              <div className="ask">
                <p className="small muted">Notes ({others.length})</p>
                <ul className="plain rows small">
                  {others.map((n) => (
                    <li key={`${n.by}-${n.at}`}>
                      <p className="muted">
                        {n.by}
                        {n.kind === "answer" ? " (answer)" : ""} · <Ago at={n.at} />
                      </p>
                      <p className="text">
                        <LinkedText text={n.text} base={base} titles={titles} />
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {/* The design check-in is answered, never approved or rejected (lib/tasks/model.ts). */}
            {t.kind === "design" ? null : (
              <details className="more">
                <summary>{`Or decide #${t.id} yourself`}</summary>
                <div className="verdicts">
                  {approvable(t) ? (
                    <Verdict
                      team={team}
                      id={t.id}
                      decision="approve"
                      label={t.status === "blocked" ? "Approve again" : "Approve"}
                      field="Note (optional)"
                      required={false}
                      back={back}
                      seen={t.version}
                    />
                  ) : null}
                  <Verdict
                    team={team}
                    id={t.id}
                    decision="reject"
                    label="Reject"
                    field="Why it's rejected"
                    required
                    className="reject"
                    back={back}
                    seen={t.version}
                  />
                </div>
                {approvable(t) ? null : (
                  <p className="hint">
                    {t.kind === "research"
                      ? "A question has nothing to build: answer it, or reject it."
                      : "It isn't scored yet, so it can't be approved: answer it instead."}
                  </p>
                )}
              </details>
            )}
          </div>
        </details>
        {w.council && w.weighedBy === 0 ? (
          <p className="small council-sitting">
            <Chip tone="caution">no council</Chip> A council was called on this, and no member weighed in in time: the options carry no scores.
          </p>
        ) : council && w.short ? (
          <p className="small council-sitting">
            <Chip tone="caution">few seats</Chip> {sentence(council.outcome?.why ?? "")}. The scores are those seats&apos; alone.
          </p>
        ) : null}
        {w.sitting ? (
          <p className="small council-sitting">
            <Chip tone="caution">council sitting</Chip> A council is weighing this now ({SITTING[phaseOf(w.sitting).phase]}): each option&apos;s score
            shows here once it has finished. You can answer before it does.
          </p>
        ) : null}
        <AnswerForm
          team={team}
          id={t.id}
          back={back}
          choices={choices}
          recommendation={w.recommendation}
          shown={shownAs(w)}
          waits={waits}
          mark={<CouncilIcon />}
          principle={w.recommendationFrom === "asked" ? w.principle : null}
        />
        {council && dialog ? <CouncilDialog id={dialog} council={council} /> : null}
      </div>
    </LeavingItem>
  );
}

// Past this, an answer the planner hasn't acted on is worth a word: it may be busy, paused or stopped.
const SLOW_MS = 15 * 60_000;

function AnsweredItem({
  team,
  base,
  w,
  back,
  titles,
  waits,
}: {
  team: string;
  base: string;
  w: Waiting;
  back: string;
  titles: ReadonlyMap<string, string>;
  waits: boolean;
}) {
  const last = w.answers.at(-1);
  const slow = last ? Date.now() - Date.parse(last.at) > SLOW_MS : false;
  return (
    <li id={`task-${w.task.id}`}>
      <Heading base={base} task={w.task} journey={w.journey} />
      {w.answers.map((a) => (
        <div key={a.at} className="answered">
          <p className="small muted">
            Your answer, <Ago at={a.at} />
          </p>
          <p className="text">
            <LinkedText text={a.text} base={base} titles={titles} />
          </p>
        </div>
      ))}
      <p className="small">
        {waits ? (
          <>
            <Chip tone="caution">waiting for a Mac</Chip> No Mac runs the team now: the planner gets it once one does.
          </>
        ) : slow ? (
          <>
            <Chip tone="caution">not acted on yet</Chip> The planner hasn&apos;t moved #{w.task.id} on: it may be busy, or the team paused. Its overview
            says how it&apos;s running.
          </>
        ) : (
          <>
            <Chip tone="ok">sent</Chip> The planner gets it within a minute, records it and moves #{w.task.id} on.
          </>
        )}
      </p>
      <details className="more">
        <summary>Add to your answer</summary>
        <AnswerForm team={team} id={w.task.id} back={back} choices={[]} recommendation={null} adding waits={waits} />
      </details>
    </li>
  );
}

const OUTCOME: Record<string, string> = {
  approved: "approved",
  rejected: "rejected",
  proposed: "proposed again",
  triage: "back in triage",
  researching: "being researched",
  building: "being built",
  review: "in review",
  done: "done",
  blocked: "blocked",
  question: "asked again",
};

function SettledItem({ base, s, titles }: { base: string; s: Settled; titles: ReadonlyMap<string, string> }) {
  return (
    <li>
      <div className="head">
        <span className="id">#{s.task.id}</span>
        <Link className="title" href={`${base}/tasks/${s.task.id}`}>
          {s.task.title}
        </Link>
        <Chip>{s.task.status}</Chip>
      </div>
      <p className="muted">
        {OUTCOME[s.to] ?? s.to} by the {s.by} <Ago at={s.at} />
      </p>
      {s.answer ? (
        <p>
          <span className="muted">Your answer: </span>
          <LinkedText text={clip(s.answer.text, 400)} base={base} titles={titles} />
        </p>
      ) : null}
    </li>
  );
}
