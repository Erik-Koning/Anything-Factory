import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DirectionAsk } from "../../../../components/direction-answer.tsx";
import { CompassIcon, DirectionCard, directionHref } from "../../../../components/direction-card.tsx";
import { LocalDay } from "../../../../components/local-moment.tsx";
import { Chip } from "../../../../components/ui.tsx";
import { directionSetting, directionWords } from "../../../../../lib/tasks/agreement.ts";
import { openProposal, PROPOSAL_WORDS, proposalsOf, VERDICT_WORDS } from "../../../../../lib/tasks/direction.ts";
import { can, holds } from "../../../../server/access.ts";
import { agreementOf } from "../../../../server/factory.ts";
import { controlsFor, readAhead, tasksOf, teamFor } from "../team.ts";

export const metadata: Metadata = { title: "Direction" };

// Where the product goes next (lib/tasks/direction.ts): the proposal under way or waiting on the operator, how often the
// team proposes under the working agreement, asking for one, and every proposal so far with its answer.
export default async function DirectionPage({ params }: { params: Promise<{ team: string }> }) {
  const { team: name } = await params;
  readAhead(name, "controls");
  const { viewer, team } = await teamFor(name);
  if (!can(viewer, "team:board", team.name)) notFound();
  const you = holds(viewer, "direction", team.name);
  const [tasks, controls] = await Promise.all([tasksOf(team.name), controlsFor(team.name)]);
  const setting = directionSetting(agreementOf(controls).agreement, team.mode);
  const all = proposalsOf(tasks);
  const open = openProposal(tasks);
  const past = all.filter((t) => t !== open);
  return (
    <>
      <section className="panel direction-page" aria-labelledby="direction">
        <h2 id="direction">
          <CompassIcon size={20} /> Direction
        </h2>
        <p>
          When the team has capacity it proposes where the product goes next: a bigger scope (more journeys, a new kind of person, a channel) or a new
          direction, as one decision for {you ? "you" : "the operator"}, with its reasons, opportunities and risks, and keeping on as now beside it. The
          team never changes its direction itself: only {you ? "your" : "the operator's"} answer does.
        </p>
        <p className="small muted">
          Proposals on this team: {directionWords(setting)}
          {can(viewer, "team:control", team.name) ? (
            <>
              {" "}
              (<Link href={`/t/${team.name}/agreement#change`}>the working agreement</Link>)
            </>
          ) : null}
          .
        </p>
        {open?.proposal?.draft ? (
          <DirectionCard team={team.name} task={open} you={you} />
        ) : open ? (
          <p className="notice inline">
            <span>
              <b>#{open.id} is being researched</b>
              {open.proposal?.focus ? `, with a focus: ${open.proposal.focus}` : ""}. The innovator drafts it, the business lead reads it and the council
              weighs it; then it&apos;s here {you ? "for you" : "for the operator"}.
            </span>
          </p>
        ) : you && setting.reviews !== "off" ? (
          <DirectionAsk team={team.name} />
        ) : setting.reviews === "off" ? (
          <p className="empty">Direction proposals are off in this team&apos;s working agreement.</p>
        ) : (
          <p className="empty">No proposal is under way.</p>
        )}
      </section>
      {past.length ? (
        <section className="panel" aria-labelledby="past">
          <h2 id="past">
            Every proposal <span className="muted">{all.length}</span>
          </h2>
          <ul className="plain rows">
            {past.map((t) => {
              const p = t.proposal;
              return (
                <li key={t.id}>
                  <div className="head">
                    <span className="id">#{t.id}</span>
                    <Link className="title" href={directionHref(team.name, t)}>
                      {p?.draft?.headline ?? t.title}
                    </Link>
                    {p?.draft ? <Chip>{PROPOSAL_WORDS[p.draft.kind]}</Chip> : null}
                    <Chip tone={p?.answer?.verdict === "accept" || p?.answer?.verdict === "smaller" ? "ok" : undefined}>
                      {p?.answer ? VERDICT_WORDS[p.answer.verdict] : t.status === "rejected" ? "Withdrawn" : t.status}
                    </Chip>
                  </div>
                  <p className="small muted">
                    Asked for <LocalDay at={t.createdAt} />
                    {p?.answer ? (
                      <>
                        {" "}
                        · answered <LocalDay at={p.answer.at} />
                      </>
                    ) : null}
                    {p?.written ? " · written into the direction" : ""}
                  </p>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </>
  );
}
