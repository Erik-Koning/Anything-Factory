import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { TeamInbox } from "../../components/inbox.tsx";
import { Chip, Notice, QuietNote, type SearchParams } from "../../components/ui.tsx";
import { can } from "../../server/access.ts";
import { allTeams, pausedTeams, tasksFor } from "../../server/factory.ts";
import { inbox } from "../../server/inbox.ts";
import { requireViewer } from "../../server/viewer.ts";
import { quietSince } from "../../server/views.ts";

export const metadata: Metadata = { title: "Waiting on you" };

// Everything waiting on the operator, on every team they decide for: the teams with something first. Those they've
// paused or stopped come after the rest and aren't counted (nor in the header's count): still there to answer.
export default async function InboxPage({ searchParams }: { searchParams: SearchParams }) {
  // The teams are read beside the session, and shown only as the person may see them.
  const [viewer, every, held] = await Promise.all([requireViewer(), allTeams(), pausedTeams()]);
  const teams = every.filter((team) => can(viewer, "proposals:decide", team.name));
  if (!teams.length && !viewer.admin) notFound();
  const boxes = await Promise.all(
    teams.map(async (team) => {
      const tasks = await tasksFor(team.name);
      const box = inbox(tasks);
      return { team, box, tasks, open: box.questions.length + box.blocked.length, noMac: quietSince(team), paused: held.has(team.name) };
    })
  );
  const waiting = boxes.filter((b) => b.open || b.box.answered.length).sort((a, b) => Number(a.paused) - Number(b.paused) || b.open - a.open);
  const quiet = boxes.filter((b) => !b.open && !b.box.answered.length);
  const counted = waiting.filter((b) => b.open && !b.paused);
  const total = counted.reduce((n, b) => n + b.open, 0);
  const across = counted.length;
  const onPaused = waiting.reduce((n, b) => n + (b.paused ? b.open : 0), 0);
  return (
    <>
      <h1>Waiting on you</h1>
      <p className="lede">
        {total
          ? `${total} waiting for your answer${across > 1 ? `, across ${across} teams` : ""}.`
          : "Nothing is waiting on you. The teams ask here when they need a decision."}
        {onPaused ? ` ${onPaused} more on teams you've paused or stopped, below: not counted until you resume them.` : ""}
      </p>
      <details className="guide">
        <summary>How this works</summary>
        <p>
          You answer as the operator. The teams keep working on everything else meanwhile; the planner gets each answer within a minute, records it in its
          decisions and moves the task on. <Link href="/account/notifications">Notifications</Link> say how you hear about new ones.
        </p>
        <p>
          Where a team&apos;s council weighed a question first, each option shows its confidence: the council&apos;s score for it, out of 100. The mark
          beside an option opens what each seat made of it. Everything else the team said is behind Show more.
        </p>
      </details>
      <Notice searchParams={searchParams} />
      {waiting.map(({ team, box, tasks, open, noMac, paused }) => (
        <section key={team.name} className="team-inbox" aria-labelledby={`team-${team.name}`}>
          <div className="head">
            <h2 id={`team-${team.name}`} className="title">
              <Link href={`/t/${team.name}/inbox`}>{team.title || team.name}</Link>
            </h2>
            {/* Paused from the moment it's asked: the state its Mac reports catches up within a minute, or never without one. */}
            <Chip>{paused ? "paused" : (team.status?.state ?? "no status yet")}</Chip>
            <span className="muted small">{open ? `${open} waiting${paused ? ", not counted while it's paused" : ""}` : "all answered"}</span>
          </div>
          {open && noMac ? <QuietNote last={noMac.last} /> : null}
          <TeamInbox
            team={team.name}
            box={{ ...box, settled: [] }}
            back="/inbox"
            titles={new Map(tasks.map((t) => [t.id, t.title]))}
            agreement={can(viewer, "team:control", team.name)}
            waits={noMac !== null}
          />
        </section>
      ))}
      {quiet.length ? (
        <p className="small muted">
          Nothing waiting on{" "}
          {quiet.map(({ team }, i) => (
            <span key={team.name}>
              {i ? ", " : ""}
              <Link href={`/t/${team.name}`}>{team.title || team.name}</Link>
            </span>
          ))}
          .
        </p>
      ) : null}
      {!teams.length ? (
        <p className="panel empty">No team has published its settings yet: a6g register publishes a team whose tasks are in Mongo.</p>
      ) : null}
    </>
  );
}
