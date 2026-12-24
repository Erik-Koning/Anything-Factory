// What waits on the operator on one team, from server/inbox.ts, each item read from the top down and clearer with each
// line: its title (the question, where the team put one), alone; a grey line of facts, what makes it pressing first
// (blocked, what it holds up), then which task and how long it has waited; under a title that only names the work,
// what the team proposes, whole, since there that is the ask; why it's the operator's, in the one line that says so;
// then the answer, its options each with the council's score where one weighed it, and on the one the team
// recommends its reason: the recommendation is said once, where it's acted on. Last, More detail, which opens in
// layers: how the task's brief opens, which task and who asked, the team's notes, the rest of the brief, and deciding
// the task outright, each behind its own line (ask-text.ts reads the words). Blocked work and what holds other work up come first.
// Answered items wait apart, folded, and what was settled lately too. The pages pass the team's inbox in; the forms
// write through the team's server actions.
import Link from "next/link";
import { phaseOf } from "../../lib/tasks/council.ts";
import type { Control } from "../../lib/tasks/controls.ts";
import { OPERATOR, type Task } from "../../lib/tasks/model.ts";
import { type Inbox, openIn, type Settled, shownAs, type Waiting } from "../server/inbox.ts";
import { GiveCheck } from "./give-check.tsx";
import { AllowCommit } from "./allow-commit.tsx";
import { AnswerForm } from "./answer-form.tsx";
import { opening, pointsOf, sentencesOf, unlabelled, unlettered, whyLead, yesOf } from "./ask-text.ts";
import { CouncilDialog, councilDialogId, CouncilIcon, OptionBreakdown } from "./council.tsx";
import { DirectionCard } from "./direction-card.tsx";
import { WhyYou } from "./gist.tsx";
import { LeavingItem } from "./leaving.tsx";
import { LinkedText } from "./linked-text.tsx";
import { SecretPanel } from "./secret-panel.tsx";
import type { SecretView } from "../server/secrets.ts";
import { Ago, Chip, clip } from "./ui.tsx";
import { Verdict } from "./verdict.tsx";

// Whether the operator could approve it as it stands: the move table approves only scored work (model.ts), and a
// research question has nothing to build.
const approvable = (t: Task): boolean => t.kind !== "research" && Boolean(t.score || (t.kind !== "feature" && t.severity));

// `agreement`: the viewer may open the team's working agreement, so a question that says why it was asked links to it.
// `waits`: no Mac runs the team now (server/views.ts quietSince), so an answer waits for one instead of reaching the
// planner within a minute. `answered`: the answered items follow, folded (Waiting on you across teams gathers them at
// the foot of the page instead). `secrets`: blocked work that waits on a secret, by task, with where it goes and the
// Mac it's sealed to (server/secrets.ts), for an admin to set it here. `controls`: the team's, for how a check given or a
// commit allowed here went.
export function TeamInbox({
  team,
  box,
  back,
  titles,
  agreement = false,
  answers = true,
  allows = true,
  waits = false,
  answered = true,
  secrets,
  controls,
}: {
  team: string;
  box: Inbox;
  back: string;
  titles: ReadonlyMap<string, string>;
  agreement?: boolean;
  // Whether the viewer answers the questions, and allows a commit one carries: an organisation may give each to others.
  answers?: boolean;
  allows?: boolean;
  waits?: boolean;
  answered?: boolean;
  secrets?: ReadonlyMap<string, SecretView>;
  controls?: readonly Control[] | undefined;
}) {
  const base = `/t/${team}`;
  const open = openIn(box);
  // A direction proposal is answered on its own review page: its card leads, apart from the questions.
  const directions = box.questions.filter((w) => w.task.kind === "direction");
  // One list: blocked work first, then what holds up the most work, then the longest waiting (server/inbox.ts's order).
  const asks = [...box.questions.filter((w) => w.task.kind !== "direction"), ...box.blocked]
    .map((w, i) => ({ w, i }))
    .sort((a, b) => Number(b.w.task.status === "blocked") - Number(a.w.task.status === "blocked") || b.w.holds.length - a.w.holds.length || a.i - b.i)
    .map(({ w }) => w);
  // Items here that go together: one names the other in its words. Said on both, whichever named which; an item it
  // names that isn't waiting here for an answer (answered already, or settled) isn't one to answer with it.
  const here = new Map(asks.map((w) => [w.task.id, w.task]));
  const pairs = new Map<string, Task[]>();
  const pair = (a: Task, b: Task): void => {
    const list = pairs.get(a.id) ?? [];
    if (!list.some((other) => other.id === b.id)) pairs.set(a.id, [...list, b]);
  };
  for (const w of asks)
    for (const r of w.related) {
      const other = here.get(r.id);
      if (!other) continue;
      pair(w.task, other);
      pair(other, w.task);
    }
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
      {box.checks.map(({ task, check }) => (
        <GiveCheck key={`${task.id}-${check.check}`} team={team} task={task} check={check} answers={answers} controls={controls ?? []} />
      ))}
      {directions.map((w) => (
        <DirectionCard key={w.task.id} team={team} task={w.task} you />
      ))}
      {asks.length ? (
        <ol className="plain asks">
          {asks.map((w) => (
            <WaitingItem
              key={w.task.id}
              team={team}
              base={base}
              w={w}
              related={pairs.get(w.task.id) ?? []}
              back={back}
              titles={titles}
              agreement={agreement}
              answers={answers}
              allows={allows}
              waits={waits}
              secret={secrets?.get(w.task.id) ?? null}
              controls={controls ?? []}
            />
          ))}
        </ol>
      ) : null}
      {answered && box.answered.length ? (
        <details className="foot-fold answered-fold">
          <summary>
            <h2 className="inline-heading">Answered, with the planner</h2> <span className="muted">{box.answered.length}</span>
          </summary>
          <AnsweredKey />
          <AnsweredItems team={team} list={box.answered} back={back} titles={titles} waits={waits} />
        </details>
      ) : null}
      {box.settled.length ? (
        <details className="foot-fold settled">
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

// What the operator answered and the planner hasn't acted on yet, on one team.
export function AnsweredItems({
  team,
  list,
  back,
  titles,
  waits,
}: {
  team: string;
  list: Waiting[];
  back: string;
  titles: ReadonlyMap<string, string>;
  waits: boolean;
}) {
  return (
    <ul className="plain rows">
      {list.map((w) => (
        <AnsweredItem key={w.task.id} team={team} base={`/t/${team}`} w={w} back={back} titles={titles} waits={waits} />
      ))}
    </ul>
  );
}

function Heading({ base, task, journey }: { base: string; task: Task; journey: Task | null }) {
  return (
    <div className="head">
      <span className="id">#{task.id}</span>
      <h3 className="title">
        <Link href={`${base}/tasks/${task.id}`}>{task.title}</Link>
      </h3>
      {/* Its kind and severity as Waiting on you says them: in words, major work in darker type. */}
      <span className="kind">
        {task.kind}
        {task.severity ? (
          <>
            , <span className={task.severity === "major" || task.severity === "blocker" ? "weighty" : undefined}>{task.severity}</span>
          </>
        ) : null}
      </span>
      {/* The journey it's part of, said as More detail says it: "in …". */}
      {journey ? (
        <span className="in-journey">
          in <Link href={`${base}/tasks/${journey.id}`}>{journey.title}</Link>
        </span>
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
  related,
  back,
  titles,
  agreement,
  answers,
  allows,
  waits,
  secret,
  controls,
}: {
  team: string;
  base: string;
  w: Waiting;
  // The other items waiting here that go with this one (TeamInbox).
  related: Task[];
  back: string;
  titles: ReadonlyMap<string, string>;
  agreement: boolean;
  answers: boolean;
  allows: boolean;
  waits: boolean;
  // The secret it waits on, to set here (TeamInbox).
  secret: SecretView | null;
  controls: readonly Control[];
}) {
  const t = w.task;
  const fromNote = w.question.by !== null;
  const why = w.why ? unlabelled(w.why) : null;
  // The notes but the one that asks, and any that only says again why it's the operator's (read already, above).
  const flat = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();
  const others = t.notes.filter(
    (n) => (n.at !== w.question.at || n.by !== w.question.by) && !(why && why.length >= 40 && flat(n.text).includes(flat(why)))
  );
  // When the reason is the very note that asks (raised before tasks carried their own), the task says the rest.
  const repeats = Boolean(w.why && fromNote && w.question.text.includes(w.why));
  const shown = repeats ? t.body : w.question.shown;
  const byOperator = t.ask?.by === OPERATOR;
  const blocked = t.status === "blocked";
  // The council that weighed it: each option opens what the seats made of it, and from there the whole council. One
  // that was called and that nobody sat on scored nothing: the question reads as any other, and says so in a line.
  const council = w.council && w.weighedBy > 0 ? w.council : null;
  const dialog = council ? councilDialogId(team, t.id, council) : null;
  // What the team recommends is said on the option it picks, and nowhere else: the option it names carries its
  // reason (what its recommendation says past the letter) under its name; a recommendation that names none is the yes
  // of a yes or no, its verdict beside the yes and the rest under it, without a letter for an option not offered here.
  const named = w.choices.find((c) => c.recommended);
  const because = named && w.recommendation ? unlettered(w.recommendation) : "";
  const reason = because && because.toLowerCase() !== named?.text.toLowerCase() ? because : null;
  const choices = w.choices.map((c) => ({
    key: c.key,
    text: c.text,
    recommended: c.recommended,
    score: c.score,
    reason: c.recommended && reason ? <LinkedText text={reason} base={base} titles={titles} /> : undefined,
    detail: council && dialog ? <OptionBreakdown council={council} optionKey={c.key} dialog={dialog} /> : undefined,
  }));
  const yes = !named && w.recommendation ? yesOf(w.choices.length ? w.recommendation : unlettered(w.recommendation)) : null;
  // The title as the item shows it: the question, where the team put one; and a related item's, wherever it's named.
  const title = w.headline ?? t.title;
  // What the recommendation says, its verdict in bold: under the yes, where the title asks and a yes answers it; or,
  // under a title that only names the work, over the options as what the team proposes, since there it is the ask.
  const asks = title.trim().endsWith("?");
  const said = yes ? (
    <>
      {yes.verdict ? <b>{yes.verdict}: </b> : null}
      <LinkedText text={yes.rest} base={base} titles={titles} />
    </>
  ) : null;
  const proposes = said !== null && !asks && w.choices.length === 0;
  const nameOf = (r: Task): string => r.ask?.headline?.trim() || r.title;
  // Major work is said with weight in the line of facts, where the rest is grey.
  const grave = t.severity === "major" || t.severity === "blocker";
  // Why it's the operator's: the sentence of the team's reason that says so, and the whole of it a "more" away.
  const lead = why ? whyLead(why) : null;
  // What More detail holds, said on its line before it's opened (deciding the task outright is always there), in the
  // order it reads: the question as the team put it, or the task's brief where that's all there is, then the team's
  // notes.
  const asked = fromNote && !repeats;
  const inside = [
    shown ? (asked ? "the question in full" : "the task's brief") : null,
    others.length ? `${others.length} note${others.length === 1 ? "" : "s"}` : null,
    asked && t.body ? "the task's brief" : null,
  ].filter(Boolean);
  // How the question or the brief opens, read first; the rest of it a line to open.
  const start = shown ? opening(clip(shown, 2400)) : null;
  // The team's notes, the newest first: the last three, and the earlier ones a line to open under them.
  const newest = [...others].reverse();
  const latest = newest.slice(0, 3);
  const earlier = newest.slice(3);
  return (
    <LeavingItem id={`task-${t.id}`} name={`#${t.id}`} className={`waiting${blocked ? " is-blocked" : w.holds.length ? " holds-up" : ""}`}>
      {/* Top down, each line clearer than the last: the title; the facts in a grey line; why it's the operator's; the
        answer, the team's recommendation on the option it picks; and under it More detail, a layer at a time. */}
      <h3 className="ask-title title">{title}</h3>
      {/* The title alone on top; under it, in a grey line, what makes it pressing first, each a chip (blocked, what it
        holds up), then which task, the other waiting item it goes with, and how long it has waited. */}
      <p className="ask-meta">
        {blocked ? <Chip tone="warn">blocked</Chip> : null}
        {w.holds.length ? (
          <Chip tone="caution">
            holds up {w.holds.length} task{w.holds.length === 1 ? "" : "s"}
          </Chip>
        ) : null}
        <span>
          <Link className="id" href={`${base}/tasks/${t.id}`} title={t.title}>
            #{t.id}
          </Link>{" "}
          {t.kind}
          {t.severity ? (
            <>
              , <span className={grave ? "weighty" : undefined}>{t.severity}</span>
            </>
          ) : null}
        </span>
        {/* Other items waiting on the operator that this one names, worth answering together: a link's mark and their
          numbers, the words behind the mark. */}
        {related.length ? (
          <span className="goes-with" title={`Goes with ${related.map((r) => `#${r.id}`).join(", ")}, also waiting: worth answering together`}>
            <LinkIcon />
            <span className="sr">goes with </span>
            {related.map((r, i) => (
              <span key={r.id}>
                {i ? ", " : ""}
                <a className="id" href={`#task-${r.id}`} title={nameOf(r)}>
                  #{r.id}
                </a>
              </span>
            ))}
            <span className="sr">, also waiting</span>
          </span>
        ) : null}
        <span>
          <Ago at={w.since} />
        </span>
      </p>
      {proposes ? (
        <p className="proposes">
          <b>The team proposes:</b> {said}
        </p>
      ) : null}
      {lead ? (
        <WhyYou
          lead={<LinkedText text={lead.lead} base={base} titles={titles} />}
          full={
            lead.more ? (
              <>
                <LinkedText text={lead.around[0]} base={base} titles={titles} />
                <span className="read">
                  <LinkedText text={lead.around[1]} base={base} titles={titles} />
                </span>
                <LinkedText text={lead.around[2]} base={base} titles={titles} />
              </>
            ) : null
          }
        />
      ) : (
        <p className="why-you missing">
          <b>Why you:</b> not recorded; this was raised before the team gave a reason with each.
        </p>
      )}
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
          <Chip tone="caution">council sitting</Chip> A council is weighing this now ({SITTING[phaseOf(w.sitting).phase]}): each option&apos;s score shows
          here once it has finished. You can answer before it does.
        </p>
      ) : null}
      {/* A key only the operator holds: set here, before any answer in words. */}
      {secret ? <SecretPanel team={team} id={t.id} view={secret} /> : null}
      {answers ? (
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
          asks={asks}
          because={proposes ? undefined : (said ?? undefined)}
        />
      ) : null}
      {/* A branch held for checking less: allowing its commit is one more answer, next to the usual ones. */}
      {allows ? <AllowCommit team={team} task={t} controls={controls} /> : null}
      <details className="layer">
        <summary>
          <span className="shut">More detail</span>
          <span className="opened">Less detail</span>
          {inside.length ? <span className="inside">{inside.join(" · ")}</span> : null}
        </summary>
        <div className="layer-body">
          {/* First, how the question or the brief opens, in the team's plain words: the most said in the fewest. */}
          {start ? (
            <div className="ask">
              <p className="small muted">
                {asked ? (
                  <>
                    The {w.question.by} asks, <Ago at={w.question.at} />:
                  </>
                ) : (
                  "The task's brief"
                )}
              </p>
              <p className="text">
                <LinkedText text={start.first} base={base} titles={titles} />
              </p>
            </div>
          ) : null}
          {/* Then which task it is, by its own name, where the title above is the question; its journey; and who asked. */}
          <p className="ask-meta task-line">
            {w.headline ? (
              <span>
                <span className="muted">The task:</span>{" "}
                <Link href={`${base}/tasks/${t.id}`}>
                  #{t.id} {t.title}
                </Link>
              </span>
            ) : null}
            {w.journey ? (
              <span className="journey">
                {w.headline ? "in" : "In the journey"} <Link href={`${base}/tasks/${w.journey.id}`}>{w.journey.title}</Link>
              </span>
            ) : null}
            <span>
              {w.headline || w.journey ? "asked" : "Asked"} by the {w.askedBy}
            </span>
          </p>
          {/* What the team said since, a line to open that says how the newest opens: the newest first, the earlier ones a
            line under them. */}
          {others.length ? (
            <details className="sub notes">
              <summary>
                {others.length} note{others.length === 1 ? "" : "s"} from the team
                {/* How the newest opens, on the line: enough to tell whether it's worth opening. */}
                {latest[0] ? (
                  <span className="inside">
                    the {latest[0].by}, <Ago at={latest[0].at} />: {clip(sentencesOf(latest[0].text)[0] ?? "", 96)}
                  </span>
                ) : null}
              </summary>
              <ul className="plain rows small">
                {latest.map((n) => (
                  <NoteItem key={`${n.by}-${n.at}`} n={n} base={base} titles={titles} />
                ))}
              </ul>
              {earlier.length ? (
                <details className="sub">
                  <summary>
                    {earlier.length} earlier note{earlier.length === 1 ? "" : "s"}
                  </summary>
                  <ul className="plain rows small">
                    {earlier.map((n) => (
                      <NoteItem key={`${n.by}-${n.at}`} n={n} base={base} titles={titles} />
                    ))}
                  </ul>
                </details>
              ) : null}
            </details>
          ) : null}
          {/* Last of the team's words, the rest of the question or the brief, a line to open. */}
          {start?.rest ? (
            <details className="sub">
              <summary>{asked ? "The rest of the question" : "The rest of the brief"}</summary>
              {/* A paragraph, or a numbered or dashed point, each on its own: a list reads as one. */}
              <div className="points">
                {pointsOf(start.rest).map((point, i) => (
                  <p key={i} className="text">
                    <LinkedText text={point} base={base} titles={titles} />
                  </p>
                ))}
              </div>
            </details>
          ) : null}
          {!w.recommendation && !byOperator ? (
            <p className="small missing">
              No recommendation was recorded. The team gives one now whenever it raises something to you; the planner adds one to this (a6g task ask).
            </p>
          ) : w.recommendationFrom === "inferred" ? (
            <p className="small muted">The recommendation is read from the task&apos;s own words.</p>
          ) : null}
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
          {w.holds.length ? (
            <dl className="facts small">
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
            </dl>
          ) : null}
          {fromNote && t.body && !repeats ? (
            <details className="sub">
              <summary>The task&apos;s brief</summary>
              <p className="text small">
                <LinkedText text={clip(t.body, 2400)} base={base} titles={titles} />
              </p>
            </details>
          ) : null}
          {/* The design check-in is answered, never approved or rejected (lib/tasks/model.ts). Deciding the task is the
            other way to settle it, apart from the answer: said so on its line. */}
          {t.kind === "design" ? null : (
            <details className="sub">
              <summary>{approvable(t) ? `Or skip the question: approve or reject #${t.id}` : `Or skip the question: reject #${t.id}`}</summary>
              <p className="hint">
                This decides the task itself, there and then, in place of an answer:{" "}
                {approvable(t)
                  ? blocked
                    ? "approve it again and the team carries on with it as written, or reject it and it's dropped."
                    : "approve it and the team builds it as written, or reject it and it's dropped."
                  : "reject it and it's dropped."}
              </p>
              <div className="verdicts">
                {approvable(t) ? (
                  <Verdict
                    team={team}
                    id={t.id}
                    decision="approve"
                    label={blocked ? "Approve again" : "Approve"}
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
      {council && dialog ? <CouncilDialog id={dialog} council={council} /> : null}
    </LeavingItem>
  );
}

// The mark of an item that goes with another: two links of a chain, drawn in the text's colour.
function LinkIcon() {
  return (
    <svg
      className="link-icon"
      viewBox="0 0 16 16"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M6.6 9.4 9.4 6.6" />
      <path d="M7.3 4.5 8.6 3.2a2.6 2.6 0 0 1 3.7 3.7L11 8.2" />
      <path d="M8.7 11.5 7.4 12.8a2.6 2.6 0 0 1-3.7-3.7L5 7.8" />
    </svg>
  );
}

// What an answered item's word means, said once under the fold's heading, a line to open.
export function AnsweredKey() {
  return (
    <details className="sub answered-key">
      <summary>What the words on an answer mean</summary>
      <p className="hint">
        <b>Sent</b>: the planner gets it within a minute, records it and moves the task on. <b>Not acted on yet</b>: the planner hasn&apos;t moved it on;
        it may be busy, or the team paused (its overview says how it&apos;s running). <b>Waiting for a Mac</b>: no Mac runs the team now; the planner gets
        it once one does.
      </p>
    </details>
  );
}

// One of the team's notes on a waiting task: who, when, and what it says.
function NoteItem({ n, base, titles }: { n: Waiting["task"]["notes"][number]; base: string; titles: ReadonlyMap<string, string> }) {
  return (
    <li>
      <p className="muted">
        {n.by}
        {n.kind === "answer" ? " (answer)" : ""} · <Ago at={n.at} />
      </p>
      <p className="text">
        <LinkedText text={n.text} base={base} titles={titles} />
      </p>
    </li>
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
  // Where the answer stands, in a word on the latest answer's first line, its edge lit to match (sent, or waiting for
  // a Mac); what each word means is said once, under the fold's heading (AnsweredKey).
  const state = waits ? "waits" : slow ? "slow" : "sent";
  const word =
    state === "waits" ? (
      <Chip tone="caution">waiting for a Mac</Chip>
    ) : state === "slow" ? (
      <Chip tone="caution quiet">not acted on yet</Chip>
    ) : (
      <Chip tone="ok">sent</Chip>
    );
  return (
    <li id={`task-${w.task.id}`} className={`answer-${state}`}>
      <Heading base={base} task={w.task} journey={w.journey} />
      {w.answers.map((a) => (
        <div key={a.at} className="answered">
          <p className="small muted">
            Your answer, <Ago at={a.at} />
            {a === last ? <span className="answer-state">{word}</span> : null}
          </p>
          <p className="text">
            <LinkedText text={a.text} base={base} titles={titles} />
          </p>
        </div>
      ))}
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
