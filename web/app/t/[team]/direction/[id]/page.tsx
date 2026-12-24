import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CouncilDialog, councilDialogId, CouncilOpen } from "../../../../../components/council.tsx";
import { DirectionAnswer } from "../../../../../components/direction-answer.tsx";
import { CompassIcon } from "../../../../../components/direction-card.tsx";
import { LocalDay } from "../../../../../components/local-moment.tsx";
import { Chip } from "../../../../../components/ui.tsx";
import { directionOptions, PROPOSAL_WORDS, TRIGGERS, VERDICT_WORDS } from "../../../../../../lib/tasks/direction.ts";
import { can, holds, TASK_ID } from "../../../../../server/access.ts";
import { optionView } from "../../../../../server/council-view.ts";
import { type Part, wordDiff } from "../../../../../server/direction-view.ts";
import { storeFor } from "../../../../../server/factory.ts";
import { teamFor } from "../../team.ts";

export const metadata: Metadata = { title: "Direction proposal" };

const STARTED: Record<(typeof TRIGGERS)[number], string> = {
  thin: "The team's ideas within the direction ran thin",
  cycles: "A regular step back, after some cycles",
  idle: "The team had nothing left to build",
  asked: "Asked for",
};
const GRADE: Record<string, string> = { low: "low", medium: "medium", high: "high" };

function Marked({ parts, as }: { parts: Part[]; as: "del" | "ins" }) {
  return (
    <>
      {parts.map((part, i) =>
        part.changed ? as === "del" ? <del key={i}>{part.text}</del> : <ins key={i}>{part.text}</ins> : <span key={i}>{part.text}</span>
      )}
    </>
  );
}

// One direction proposal, reviewed: the move, the direction today beside the direction proposed with what changes
// marked, why now, its opportunities and risks, what it would build first and what it costs, the business lead's read,
// the council's, and the answer: the operator's form, or what they said.
export default async function ProposalPage({ params }: { params: Promise<{ team: string; id: string }> }) {
  const { team: name, id } = await params;
  const { viewer, team } = await teamFor(name);
  if (!can(viewer, "team:board", team.name) || !TASK_ID.test(id)) notFound();
  const task = await storeFor(team.name).tasks.get(id);
  if (!task || task.kind !== "direction" || !task.proposal) notFound();
  const you = holds(viewer, "direction", team.name);
  const p = task.proposal;
  const d = p.draft;
  const back = (
    <p className="small">
      <Link className="way" href={`/t/${team.name}/direction`}>
        ← Direction
      </Link>
    </p>
  );
  if (!d)
    return (
      <section className="panel" aria-labelledby="proposal">
        {back}
        <h2 id="proposal">#{task.id} is being researched</h2>
        <p>
          {STARTED[p.trigger]}
          {p.trigger === "asked" ? "" : `: ${p.why}`}. The innovator drafts it, the business lead reads it and the council weighs it; then it&apos;s here{" "}
          {you ? "for you" : "for the operator"}.
        </p>
        {p.focus ? <p className="small muted">Focus: {p.focus}</p> : null}
      </section>
    );
  const diff = wordDiff(d.now, d.becomes);
  const options = directionOptions(d);
  const council = task.council?.outcome && task.council.opinions.length ? task.council : null;
  const dialog = council ? councilDialogId(team.name, task.id, council) : "";
  const waiting = task.status === "question" && !p.answer;
  const answer = p.answer;
  return (
    <>
      <section className="panel direction-review" aria-labelledby="proposal">
        {back}
        <p className="direction-kicker">
          <CompassIcon />
          <span className="kind">{PROPOSAL_WORDS[d.kind]}</span>
          <span className="muted">
            #{task.id} · proposed <LocalDay at={d.at} /> by the {d.by}
          </span>
        </p>
        <h2 id="proposal" className="direction-headline">
          {d.headline}
        </h2>
        <p className="small muted">
          {STARTED[p.trigger]}
          {p.trigger === "asked" ? (p.focus ? `, with a focus: ${p.focus}` : "") : `: ${p.why}`}.
        </p>
        {answer ? (
          <p className={`notice inline ${answer.verdict === "accept" || answer.verdict === "smaller" ? "ok" : ""}`}>
            <span>
              <b>{VERDICT_WORDS[answer.verdict]}</b> <LocalDay at={answer.at} />
              {answer.until ? (
                <>
                  : nothing like it before <LocalDay at={answer.until} />
                </>
              ) : null}
              {answer.reason ? `. ${answer.reason}` : "."}
              {p.written
                ? " Written into the team's direction."
                : task.status === "approved"
                  ? " In force now; the team writes it into its direction."
                  : ""}
            </span>
          </p>
        ) : null}
      </section>

      <section className="panel" aria-labelledby="the-direction">
        <h2 id="the-direction">The direction, today and proposed</h2>
        <div className="direction-diff">
          <figure>
            <figcaption>Today</figcaption>
            <blockquote>
              <Marked parts={diff.today} as="del" />
            </blockquote>
          </figure>
          <figure>
            <figcaption>{answer?.wording && answer.wording !== d.becomes ? "Proposed (you accepted it in your own words, below)" : "Proposed"}</figcaption>
            <blockquote>
              <Marked parts={diff.proposed} as="ins" />
            </blockquote>
          </figure>
        </div>
        {answer?.wording && answer.wording !== d.becomes ? (
          <p className="small">
            <b>The direction from now on:</b> {answer.wording}
          </p>
        ) : null}
        {d.smaller ? (
          <p className="small direction-smaller">
            <b>The smaller step:</b> {d.smaller.what}. <span className="muted">Its wording: &ldquo;{d.smaller.becomes}&rdquo;</span>
          </p>
        ) : null}
      </section>

      <section className="panel" aria-labelledby="why">
        <h2 id="why">Why now</h2>
        <ul className="direction-grounds">
          {d.why.map((g) => (
            <li key={g.ground}>
              {g.ground} <span className="muted small">({g.source})</span>
            </li>
          ))}
        </ul>
      </section>

      <div className="direction-weigh">
        <section className="panel" aria-labelledby="opportunities">
          <h2 id="opportunities">
            Opportunities <span className="muted">{d.opportunities.length}</span>
          </h2>
          <ul className="plain rows">
            {d.opportunities.map((o) => (
              <li key={o.what}>
                <div className="head">
                  <span className="title">{o.what}</span>
                  <Chip>{o.size === "L" ? "large" : o.size === "M" ? "medium" : "small"}</Chip>
                </div>
                <p className="small">For {o.who}.</p>
                <p className="small muted">{o.evidence}</p>
              </li>
            ))}
          </ul>
        </section>
        <section className="panel" aria-labelledby="risks">
          <h2 id="risks">
            Risks <span className="muted">{d.risks.length}</span>
          </h2>
          <ul className="plain rows">
            {d.risks.map((r, i) => (
              <li key={r.what}>
                {i === 0 ? <p className="small direction-loses">What the current plan loses</p> : null}
                <div className="head">
                  <span className="title">{r.what}</span>
                </div>
                <p className="small">
                  <Chip tone={r.likelihood === "high" ? "warn" : r.likelihood === "medium" ? "caution" : undefined}>likely: {GRADE[r.likelihood]}</Chip>{" "}
                  <Chip tone={r.impact === "high" ? "warn" : r.impact === "medium" ? "caution" : undefined}>impact: {GRADE[r.impact]}</Chip>
                </p>
                <p className="small muted">{r.mitigation}</p>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section className="panel" aria-labelledby="first">
        <h2 id="first">What it would build first</h2>
        <ul className="direction-first">
          {d.first.map((j) => (
            <li key={j.title}>
              <b>{j.title}</b>
              <span className="small">{j.does}</span>
            </li>
          ))}
        </ul>
        <p className="small">
          <b>Cost:</b> {d.cost}
        </p>
        <p className="small">
          <Link className="way" href={`/t/${team.name}/graph?show=proposal`}>
            Show them in the graph →
          </Link>
        </p>
      </section>

      {p.business ? (
        <section className="panel" aria-labelledby="business">
          <h2 id="business">The business lead&apos;s read</h2>
          <p className="prose">{p.business.read}</p>
        </section>
      ) : null}

      {council ? (
        <section className="panel" aria-labelledby="council">
          <h2 id="council">The council&apos;s read</h2>
          <ul className="plain rows direction-council">
            {council.options.map((o) => {
              const view = optionView(council, o.key);
              return (
                <li key={o.key}>
                  <div className="head">
                    <span className="id">({o.key})</span>
                    <span className="title">{o.text}</span>
                    {view ? <Chip>{`${view.ranked.score} of 100`}</Chip> : null}
                  </div>
                  {view && view.voters ? (
                    <p className="small muted">
                      First choice of {view.ranked.firsts.length} of the {view.voters} seats that weighed it.
                      {o.by !== "planner" ? ` Added by the council's ${o.by} seat.` : ""}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <CouncilOpen target={dialog}>The whole council, and what each seat reasoned</CouncilOpen>
          <CouncilDialog id={dialog} council={council} you={you} />
        </section>
      ) : task.ask?.recommendation ? (
        <section className="panel" aria-labelledby="council">
          <h2 id="council">The planner&apos;s recommendation</h2>
          <p>{task.ask.recommendation}</p>
        </section>
      ) : null}

      <section className="panel" aria-labelledby="answer">
        <h2 id="answer">{waiting ? (you ? "Your answer" : "The operator's answer") : "The answer"}</h2>
        {waiting && you ? (
          <DirectionAnswer team={team.name} id={task.id} seen={d.at} becomes={d.becomes} smaller={d.smaller} />
        ) : waiting ? (
          <p>The operator answers it; the team goes on as it is meanwhile.</p>
        ) : answer ? (
          <p>
            {VERDICT_WORDS[answer.verdict]}
            {answer.wording ? `: “${answer.wording}”` : "."}
          </p>
        ) : (
          <p>{task.status === "rejected" ? "The planner withdrew it before it reached the operator." : "It isn't with the operator yet."}</p>
        )}
        <p className="small muted">Its options: {options.map((o, i) => `(${String.fromCharCode(97 + i)}) ${o}`).join(" · ")}</p>
      </section>

      <section className="panel" aria-labelledby="sources">
        <h2 id="sources">Sources</h2>
        <ul className="small">
          {d.sources.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      </section>
    </>
  );
}
