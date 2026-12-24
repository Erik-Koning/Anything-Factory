import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AllowCommit } from "../../../../../components/allow-commit.tsx";
import { CouncilDialog, CouncilOpen } from "../../../../../components/council.tsx";
import { GiveCheck } from "../../../../../components/give-check.tsx";
import { LocalDay } from "../../../../../components/local-moment.tsx";
import { opening, pointsOf } from "../../../../../components/ask-text.ts";
import { CaseFacts, hasCaseFacts } from "../../../../../components/case-facts.tsx";
import { JourneyRecord } from "../../../../../components/journey-record.tsx";
import { ScoreBars } from "../../../../../components/score-bars.tsx";
import { SecretPanel } from "../../../../../components/secret-panel.tsx";
import { Prototypes, TaskMarks } from "../../../../../components/task-marks.tsx";
import { Ago, Chip, Notice, type SearchParams } from "../../../../../components/ui.tsx";
import { awaitsStream, isHeld, journeyDue } from "../../../../../../lib/tasks/model.ts";
import { can, holds, TASK_ID } from "../../../../../server/access.ts";
import { outcomeWords } from "../../../../../server/council-view.ts";
import { journeyView } from "../../../../../server/journey-view.ts";
import { controlsFor, decisionsFor, storeFor, tasksFor } from "../../../../../server/factory.ts";
import { secretViewsOf } from "../../../../../server/secrets.ts";
import { waitsOnOperator } from "../../../../../../lib/tasks/answer.ts";
import { yourChecks } from "../../../../../../lib/tasks/your-checks.ts";
import { originsFor } from "../../../../../server/origin.ts";
import { PROPOSALS } from "../../../../../server/views.ts";
import { teamFor } from "../../team.ts";

export const metadata: Metadata = { title: "Task" };

// One task, as a6g task show prints it: what it is, where it stands, who holds it, and its history.
export default async function TaskPage({ params, searchParams }: { params: Promise<{ team: string; id: string }>; searchParams: SearchParams }) {
  const { team: name, id } = await params;
  const { viewer, team } = await teamFor(name);
  if (!can(viewer, "team:board", team.name) || !TASK_ID.test(id)) notFound();
  const store = storeFor(team.name);
  // What the team decided in the operator's place, for those who may read its log: the decision this work follows
  // from, and the ones made on it.
  const reads = can(viewer, "decisions:read", team.name);
  const [task, tasks, origins, decisions] = await Promise.all([
    store.tasks.get(id),
    tasksFor(team.name),
    originsFor(team.name, viewer),
    reads ? decisionsFor(team.name) : Promise.resolve([]),
  ]);
  if (!task) notFound();
  // A direction proposal has a page of its own, where it's reviewed and answered.
  if (task.kind === "direction") redirect(`/t/${team.name}/direction/${task.id}`);
  const follows = task.decision ? (decisions.find((d) => d.id === task.decision) ?? null) : null;
  const decidedHere = decisions.filter((d) => d.tasks.includes(task.id) && d.id !== follows?.id);
  const admin = holds(viewer, "proposals", team.name);
  const decide = admin && (PROPOSALS.includes(task.status) || task.status === "triage") && task.kind !== "journey" && task.kind !== "design";
  const answer = admin && waitsOnOperator(task);
  // Blocked on a secret only the operator holds: set here by an admin, as on Waiting on you.
  const secret =
    task.status === "blocked" && task.ask?.secret && holds(viewer, "secret", team.name)
      ? ((await secretViewsOf(team.name, [task], await controlsFor(team.name))).get(task.id) ?? null)
      : null;
  // Allowing a commit that checks less is a change to how the team runs: a right of its own.
  const control = holds(viewer, "allow", team.name);
  // How a check given or a commit allowed here went, beside its form.
  const mine = admin ? yourChecks(task) : [];
  const allowing = waitsOnOperator(task) && control && Boolean(task.ask?.allow);
  const controls = mine.length || allowing ? await controlsFor(team.name) : [];
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const base = `/t/${team.name}`;
  const ref = (tid: string) => (
    <Link href={`${base}/tasks/${tid}`}>
      #{tid} {byId.get(tid)?.title ?? "(gone)"}
    </Link>
  );
  const whole = journeyView(task, tasks);
  const children = task.kind === "journey" ? tasks.filter((t) => t.parent === task.id) : [];
  const dependents = tasks.filter((t) => t.after.includes(task.id));
  const placed = Boolean(
    task.parent ||
    task.after.length ||
    dependents.length ||
    task.group ||
    task.request ||
    task.claim ||
    task.branch ||
    task.area ||
    task.files.length ||
    task.approval ||
    follows ||
    decidedHere.length
  );
  const decision = (d: (typeof decisions)[number]) => (
    <>
      <Link href={`${base}/decided?all=yes#${d.id}`}>
        {d.id} {d.question}
      </Link>{" "}
      <span className="muted">
        → {d.decision} (<LocalDay at={d.at} />)
      </span>
    </>
  );
  return (
    <>
      <p className="small">
        <Link className="way" href={`${base}/board`}>
          ← Board
        </Link>
        {task.status === "rejected" ? null : (
          <>
            {" "}
            · <Link href={`${base}/graph?at=${task.id}`}>In the graph</Link>
          </>
        )}
      </p>
      <Notice searchParams={searchParams} />
      <article className={`panel${task.status === "blocked" ? " is-blocked" : ""}`} aria-labelledby="task-title">
        {/* The id inside the heading, so a long title wraps after it rather than leaving it on a line of its own. */}
        <div className="head">
          <h2 id="task-title" className="title">
            <span className="id">#{task.id}</span> {task.title}
          </h2>
        </div>
        {/* The title alone; under it one grey line, as on Waiting on you: its state and what's pressing, stencilled,
            then what it is, who added it and when. */}
        <p className="small muted facts-line">
          <Chip>{task.status}</Chip> {journeyDue(task, tasks) ? <Chip tone="caution">due its verification</Chip> : null} <TaskMarks task={task} />{" "}
          {task.kind}
          {task.severity ? (
            <>
              , <span className={task.severity === "blocker" || task.severity === "major" ? "weighty" : undefined}>{task.severity}</span>
            </>
          ) : null}
          {task.priority !== null ? ` · priority ${task.priority}` : null} · <span>{origins.of(task, true)}</span> · added <Ago at={task.createdAt} /> ·
          updated <Ago at={task.updatedAt} />
        </p>
        {/* Held out of code's hands (a6g task hands-off), on the team's Mac: why, and what lifts it. */}
        {task.handsOff && isHeld(task) ? (
          <p className="small">
            Held out of code&apos;s hands by the {task.handsOff.by}: {task.handsOff.reason.replace(/[.\s]+$/, "")}. Until it&apos;s given back, the planner
            moves it by hand, and only the team&apos;s own checks run on it by themselves. To give it back, on the team&apos;s Mac:{" "}
            <code>a6g task hands-on {task.id}</code>
          </p>
        ) : null}
        {/* A thinking stream: why the work is worth one, then the concept once it's in. Its record stays on the team's machine. */}
        {task.stream ? (
          <p className="small">
            {awaitsStream(task) ? "Held for a thinking stream: nobody builds it until its concept is settled. " : "Built from a thinking stream. "}
            {task.stream.move ?? task.stream.why}
          </p>
        ) : null}
        {/* The brief as Waiting on you opens it: its first paragraph, and the rest a line to open, each point apart. */}
        {task.body ? <Brief text={task.body} /> : <p className="empty">No description.</p>}
        {/* What must be true for it to be done, each with a test of its own (lib/criteria.ts). */}
        {task.criteria?.length ? (
          <>
            <h3>Done when</h3>
            <ul className="small">
              {task.criteria.map((criterion) => (
                <li key={criterion}>{criterion}</li>
              ))}
            </ul>
          </>
        ) : null}
        {/* A council weighed a question about it (lib/tasks/council.ts): what came of it, and each seat's reasoning,
            kept here once the question has left Waiting on you. */}
        {task.council ? (
          <>
            <p className="small council-settled">
              <span>
                {task.council.outcome ? "A council weighed" : "A council is weighing"} “{task.council.headline}”
                {task.council.outcome ? `. ${outcomeWords(task.council, admin)}` : " now."}
              </span>
              <CouncilOpen target={`council-${team.name}-${task.id}`}>How the council weighed it</CouncilOpen>
            </p>
            <CouncilDialog id={`council-${team.name}-${task.id}`} council={task.council} you={admin} />
          </>
        ) : null}
        {/* What it asks, in the operator's words, over the key that goes to answer it. */}
        {answer && task.ask?.headline ? (
          <p className="asks-you">
            <b>Asks you:</b> {task.ask.headline}
          </p>
        ) : null}
        {secret ? <SecretPanel team={team.name} id={task.id} view={secret} /> : null}
        {answer || decide ? (
          <p className="inline">
            {answer ? (
              <Link className="button primary" href={`${base}/inbox#task-${task.id}`}>
                Answer #{task.id}
              </Link>
            ) : null}
            {decide ? (
              <Link className={answer ? "button" : "button primary"} href={`${base}/proposals#task-${task.id}`}>
                Decide on #{task.id}
              </Link>
            ) : null}
          </p>
        ) : null}
        {/* A branch held for checking less: its commit can be allowed here as on Waiting on you. */}
        {allowing ? <AllowCommit team={team.name} task={task} controls={controls} /> : null}
      </article>

      {/* A check of the team's own that's the operator's to give, as on Waiting on you. */}
      {mine.map((check) => (
        <GiveCheck key={check.check} team={team.name} task={task} check={check} here controls={controls} />
      ))}

      {task.prototype ? <Prototypes prototype={task.prototype} /> : null}

      <div className="grid uneven">
        <section className="panel" aria-labelledby="where">
          <h2 id="where">Where it stands</h2>
          <dl className="facts small brief">
            {/* A task on its own: the three things it might have been placed by, each said as none. */}
            {placed || children.length ? null : (
              <>
                <dt>Journey</dt>
                <dd className="muted">none</dd>
                <dt>Comes after</dt>
                <dd className="muted">no other task</dd>
                <dt>Held by</dt>
                <dd className="muted">nobody yet</dd>
              </>
            )}
            {task.parent ? (
              <>
                <dt>Journey</dt>
                <dd>{ref(task.parent)}</dd>
              </>
            ) : null}
            {task.after.length ? (
              <>
                <dt>Comes after</dt>
                <dd>
                  {task.after.map((tid, i) => (
                    <span key={tid}>
                      {i ? ", " : ""}
                      {ref(tid)} {byId.get(tid) ? <Chip>{byId.get(tid)?.status ?? ""}</Chip> : null}
                    </span>
                  ))}
                </dd>
              </>
            ) : null}
            {dependents.length ? (
              <>
                <dt>Before</dt>
                <dd>
                  {dependents.map((t, i) => (
                    <span key={t.id}>
                      {i ? ", " : ""}
                      {ref(t.id)}
                    </span>
                  ))}
                </dd>
              </>
            ) : null}
            {task.group ? (
              <>
                <dt>{task.group.lead === task.id ? "Built with" : "Built on the branch of"}</dt>
                <dd>
                  {(task.group.lead === task.id ? (task.group.with ?? []) : [task.group.lead]).map((tid, i) => (
                    <span key={tid}>
                      {i ? ", " : ""}
                      {ref(tid)}
                    </span>
                  ))}
                </dd>
              </>
            ) : null}
            {follows ? (
              <>
                <dt>Follows from</dt>
                <dd>{decision(follows)}</dd>
              </>
            ) : null}
            {decidedHere.length ? (
              <>
                <dt>Decided here</dt>
                <dd>
                  {decidedHere.map((d, i) => (
                    <span key={d.id}>
                      {i ? "; " : ""}
                      {decision(d)}
                    </span>
                  ))}
                </dd>
              </>
            ) : null}
            {task.request ? (
              <>
                <dt>Request</dt>
                <dd>
                  <Link href={`${base}/requests/${task.request}`}>{task.request}</Link>
                </dd>
              </>
            ) : null}
            {task.claim ? (
              <>
                <dt>Held by</dt>
                <dd>
                  the {task.claim.role} on {task.claim.machine}, since <Ago at={task.claim.at} />
                </dd>
              </>
            ) : null}
            {task.branch ? (
              <>
                <dt>Branch</dt>
                <dd>
                  <code title={task.branch}>{`${task.branch}${task.sha ? ` @ ${task.sha.slice(0, 9)}` : ""}`}</code>
                </dd>
              </>
            ) : null}
            {task.rounds ? (
              <>
                <dt>Review</dt>
                <dd>{`${task.rounds} round${task.rounds === 1 ? "" : "s"} of changes`}</dd>
              </>
            ) : null}
            {task.risk ? (
              <>
                <dt>Risk</dt>
                <dd>{task.risk}</dd>
              </>
            ) : null}
            {task.area || task.files.length ? (
              <>
                <dt>Lands in</dt>
                <dd>{[task.area, ...task.files].filter(Boolean).join(", ")}</dd>
              </>
            ) : null}
            {task.approval ? (
              <>
                <dt>Approved</dt>
                <dd>
                  by the {task.approval.by}, <Ago at={task.approval.at} />
                  {/* A short note in the line; a long one a line to open, so the facts stay facts. */}
                  {task.approval.note && task.approval.note.length > 140 ? (
                    <details className="more approved-note">
                      <summary>What the {task.approval.by} said</summary>
                      <p>{task.approval.note}</p>
                    </details>
                  ) : task.approval.note ? (
                    `: ${task.approval.note}`
                  ) : (
                    ""
                  )}
                </dd>
              </>
            ) : null}
            {/* Neither gated nor scored yet: one line for both, saying who makes the case. */}
            {task.gate || task.score ? null : (
              <>
                <dt>The case</dt>
                <dd className="muted">not made yet: the planner writes it, then scores it</dd>
              </>
            )}
          </dl>
          {children.length ? (
            <>
              <h3>Its tasks</h3>
              <ul className="plain small">
                {children.map((t) => (
                  <li key={t.id}>
                    {ref(t.id)} <Chip>{t.status}</Chip>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </section>

        {/* The case, once the planner has made some of it; until then a line in Where it stands says so. */}
        {task.gate || task.score || hasCaseFacts(task) ? (
          <section className="panel" aria-labelledby="case">
            <h2 id="case">The case for it</h2>
            {task.gate?.headline ? (
              <p>
                <b>Asks you:</b> {task.gate.headline}
              </p>
            ) : null}
            {task.gate ? (
              <dl className="facts small">
                <dt>Who asked, why</dt>
                <dd>{task.gate.asked}</dd>
                <dt>Delete or simplify</dt>
                <dd>{task.gate.simplify}</dd>
                <dt>Simplest version</dt>
                <dd>{task.gate.simplest}</dd>
                <CaseFacts task={task} />
              </dl>
            ) : (
              <>
                <p className="small muted">Who asked for it, what could be dropped or made simpler, and its simplest version aren&apos;t written yet.</p>
                {hasCaseFacts(task) ? (
                  <dl className="facts small">
                    <CaseFacts task={task} />
                  </dl>
                ) : null}
              </>
            )}
            {task.score ? (
              <>
                <p className="small">
                  <b>Score:</b> {task.score.why}{" "}
                  <span className="muted">
                    (confidence {task.score.confidence}, size {task.score.size})
                  </span>
                </p>
                <ScoreBars score={task.score} />
              </>
            ) : task.gate ? (
              <p className="small muted">Not scored yet.</p>
            ) : null}
          </section>
        ) : null}
      </div>

      {whole ? <JourneyRecord view={whole} /> : null}

      <section className="panel" aria-labelledby="notes">
        <h2 id="notes">Notes and history</h2>
        {task.notes.length ? (
          <ul className="plain rows">
            {task.notes.map((n, i) => (
              <li key={`n${i}`}>
                <p className="small muted">
                  {n.by}
                  {n.kind === "answer" ? " (answer)" : ""} · <Ago at={n.at} />
                </p>
                <p className="text">{n.text}</p>
              </li>
            ))}
          </ul>
        ) : null}
        <details open={!task.notes.length}>
          <summary>History</summary>
          <ul className="plain small">
            {task.history
              .slice(-30)
              .reverse()
              .map((e, i) => (
                <li key={`h${i}`}>
                  <Ago at={e.at} /> · {e.by}: {origins.history(e.what)}
                </li>
              ))}
          </ul>
        </details>
      </section>
    </>
  );
}

// A task's brief: how it opens, and the rest behind a line, its paragraphs and numbered points each on their own.
function Brief({ text }: { text: string }) {
  const start = opening(text);
  return (
    <>
      <p className="text">{start.first}</p>
      {start.rest ? (
        <details className="more brief-rest">
          <summary>The rest of the brief</summary>
          <div className="points">
            {pointsOf(start.rest).map((point, i) => (
              <p key={i} className="text">
                {point}
              </p>
            ))}
          </div>
        </details>
      ) : null}
    </>
  );
}
