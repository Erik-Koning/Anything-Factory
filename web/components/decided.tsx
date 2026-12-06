// One decision the team made in the operator's place, from server/decided.ts: the question, what it chose and what
// that follows from, what was weighed, how it's undone, its tasks, and why the operator wasn't asked; then the review,
// if there is one, and for those who review, the forms. One a council settled (lib/tasks/council.ts) says so, shows
// each option's score, and opens what every seat reasoned. The day it was made, the tasks it was decided on and the
// work that followed from it are its place in the task graph, which draws it too. The forms write through the team's
// server actions.
import Link from "next/link";
import type { ReactNode } from "react";
import { tally } from "../../lib/tasks/council.ts";
import { reviewAction } from "../app/t/[team]/actions.ts";
import { LIMITS } from "../server/access.ts";
import { unknowns } from "../server/council-view.ts";
import { type Decided, underAgreement } from "../server/decided.ts";
import { ActionForm } from "./action-form.tsx";
import { Confidence } from "./confidence.tsx";
import { CouncilDialog, CouncilOpen } from "./council.tsx";
import { LeavingItem } from "./leaving.tsx";
import { LocalDay } from "./local-moment.tsx";
import { SubmitButton } from "./submit-button.tsx";
import { Ago, Chip } from "./ui.tsx";

// One review of a decision, with its words: agreeing may say why, overturning says what to do instead.
function Review({ team, id, verdict }: { team: string; id: string; verdict: "agreed" | "overturned" }) {
  const input = `${verdict}-${id}`;
  const overturn = verdict === "overturned";
  return (
    <ActionForm action={reviewAction}>
      <input type="hidden" name="team" value={team} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="verdict" value={verdict} />
      <label htmlFor={input}>{overturn ? "What to do instead" : "Note (optional)"}</label>
      <input id={input} name="note" required={overturn} maxLength={LIMITS.note} autoComplete="off" />
      <div>
        <SubmitButton className={overturn ? "reject" : undefined}>{overturn ? `Overturn ${id}` : `Agree with ${id}`}</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function DecidedItem({
  team,
  d,
  titles,
  review,
  agreement,
  led = [],
  drawn = false,
  folded = false,
}: {
  team: string;
  d: Decided;
  // The team's tasks' titles, by id, for the tasks a decision names.
  titles: ReadonlyMap<string, string>;
  // The work that followed from it (the tasks that name it), and whether the task graph draws it.
  led?: string[];
  drawn?: boolean;
  // The viewer reviews (an admin, as the operator): "you" is them, and the forms are theirs.
  review: boolean;
  // The viewer may open the agreement.
  agreement: boolean;
  // The review's forms behind a line to open: for what was never flagged.
  folded?: boolean;
}) {
  const r = d.record;
  const base = `/t/${team}`;
  const who = review ? "You" : "The operator";
  const under = underAgreement(r.agreement);
  const overturned = d.review?.verdict === "overturned";
  // Settled by a council: its ranking of what was weighed, and its dialog on this page.
  const council = r.council ?? null;
  // Where its seats didn't agree and the operator's agreement left it to the lead planner, on their ranking.
  const byLead = Boolean(council?.outcome?.led);
  const ranked = council ? tally(council) : null;
  const dialog = `council-${team}-${r.id}`;
  // What its seats couldn't check: the planner finds it out, or asks; said here so the review has it.
  const unchecked = council ? unknowns(council) : [];
  const tasks = (ids: string[]): ReactNode =>
    ids.map((id, i) => (
      <span key={id}>
        {i ? ", " : ""}
        <Link href={`${base}/tasks/${id}`}>
          #{id}
          {titles.has(id) ? ` ${titles.get(id)}` : ""}
        </Link>
      </span>
    ));
  const forms: ReactNode =
    !review || overturned ? null : d.review ? (
      <details className="more">
        <summary>{`Overturn ${r.id} after all`}</summary>
        <div className="verdicts">
          <Review team={team} id={r.id} verdict="overturned" />
        </div>
      </details>
    ) : folded ? (
      <details className="more">
        <summary>{`Review ${r.id}`}</summary>
        <div className="verdicts">
          <Review team={team} id={r.id} verdict="agreed" />
          <Review team={team} id={r.id} verdict="overturned" />
        </div>
      </details>
    ) : (
      <div className="verdicts">
        <Review team={team} id={r.id} verdict="agreed" />
        <Review team={team} id={r.id} verdict="overturned" />
      </div>
    );
  // How it was reviewed, what's become of that, and the forms: beside the decision where there's room.
  const reviewed = Boolean(d.review || d.withPlanner || r.notes.length || forms);
  return (
    <LeavingItem id={r.id} name={r.id} className="decided to-decide">
      <div className="head">
        <span className="id">{r.id}</span>
        <h3 className="title">{r.question}</h3>
        <Chip tone="">{r.topic}</Chip>
        {council ? <Chip tone="">council</Chip> : null}
        {d.flagged ? <Chip tone="caution">flagged</Chip> : null}
        {d.review ? <Chip tone={overturned ? "warn" : "ok"}>{d.review.verdict}</Chip> : null}
      </div>
      <div className="about">
        <p className="small muted">
          {council ? (byLead ? "Decided by the lead planner, on its council's ranking," : "Settled by the council") : `Decided by the ${r.by}`} on{" "}
          <LocalDay at={r.at} /> (<Ago at={r.at} />) · {r.stakes} stakes, {r.confidence} confidence
        </p>
        <dl className="raised ruling">
          <div className="chose">
            <dt>{council ? (byLead ? "The seats didn't agree, and the lead planner decided on" : "The council settled on") : "The team decided"}</dt>
            <dd>{r.decision}</dd>
          </div>
          <div className="because">
            <dt>Because</dt>
            <dd>{r.because}</dd>
          </div>
        </dl>
        {/* Why it was settled without the operator is said below, with the rule; here, who weighed it, and the way in
            to what each of them reasoned. */}
        {council ? (
          <p className="small council-settled">
            <span>
              Weighed by {council.opinions.length} {council.opinions.length === 1 ? "seat" : "seats"}: {council.opinions.map((o) => o.seat).join(", ")}.
            </span>
            <CouncilOpen target={dialog}>How the council weighed it</CouncilOpen>
          </p>
        ) : null}
        <dl className="facts small">
          {council && ranked ? (
            <>
              <dt>Weighed</dt>
              <dd>
                <ul className="weighed scored">
                  {ranked.ranked.map((key) => {
                    const option = ranked.options.find((o) => o.key === key);
                    return option ? (
                      <li key={key}>
                        <span>
                          <b>({key})</b> {option.text}
                        </span>{" "}
                        <Confidence score={option.score} />
                      </li>
                    ) : null;
                  })}
                </ul>
              </dd>
            </>
          ) : r.options.length ? (
            <>
              <dt>Weighed</dt>
              <dd>
                <ul className="weighed">
                  {r.options.map((option) => (
                    <li key={option}>{option}</li>
                  ))}
                </ul>
              </dd>
            </>
          ) : null}
          {unchecked.length ? (
            <>
              <dt>Couldn&apos;t check</dt>
              <dd>
                <ul className="weighed">
                  {unchecked.map((u) => (
                    <li key={u.seat}>
                      {u.what} <span className="muted">({u.name.charAt(0).toLowerCase() + u.name.slice(1)})</span>
                    </li>
                  ))}
                </ul>
              </dd>
            </>
          ) : null}
          {r.undo ? (
            <>
              <dt>To undo</dt>
              <dd>{r.undo}</dd>
            </>
          ) : null}
          {r.tasks.length ? (
            <>
              <dt>Decided on</dt>
              <dd>{tasks(r.tasks)}</dd>
            </>
          ) : null}
          {led.length ? (
            <>
              <dt>Led to</dt>
              <dd>{tasks(led)}</dd>
            </>
          ) : null}
          {drawn ? (
            <>
              <dt>In the graph</dt>
              <dd>
                <Link href={`${base}/graph?at=${r.id}`}>A team decision, before what came after it</Link>
              </dd>
            </>
          ) : null}
          <dt>{review ? "Why you weren't asked" : "Why it wasn't asked"}</dt>
          <dd>
            {r.rule}, under {agreement ? <Link href={`${base}/agreement${r.agreement ? `#${r.agreement}` : ""}`}>{under}</Link> : under}
          </dd>
        </dl>
        {council ? <CouncilDialog id={dialog} council={council} you={review} /> : null}
      </div>
      {reviewed ? (
        <div className="decide">
          {d.review ? (
            <div className={`answered ${d.review.verdict}`}>
              <p className="small muted">
                {who} {overturned ? "overturned it" : "agreed"}, <Ago at={d.review.at} />
              </p>
              {d.review.note ? <p className="text">{d.review.note}</p> : null}
            </div>
          ) : null}
          {d.review?.pending ? (
            <p className="small">
              <Chip tone="caution">waiting for the team&apos;s Mac</Chip>{" "}
              {overturned ? "It writes this onto the record and tells the planner within a minute." : "It writes this onto the record within a minute."}
            </p>
          ) : d.withPlanner ? (
            <p className="small">
              <Chip tone="caution">with the planner</Chip> It undoes this as {review ? "you" : "the operator"} said, and notes here what it did.
            </p>
          ) : null}
          {r.notes.length ? (
            <ul className="plain rows small noted">
              {r.notes.map((n) => (
                <li key={`${n.by}-${n.at}`}>
                  <p className="muted">
                    The {n.by}, <Ago at={n.at} />
                  </p>
                  <p className="text">{n.text}</p>
                </li>
              ))}
            </ul>
          ) : null}
          {forms}
        </div>
      ) : null}
    </LeavingItem>
  );
}
