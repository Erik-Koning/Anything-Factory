import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AnsweredItems, AnsweredKey, TeamInbox } from "../../components/inbox.tsx";
import { Chip, Notice, QuietNote, type SearchParams } from "../../components/ui.tsx";
import { decides, holds, seesRules } from "../../server/access.ts";
import { allTeams, controlsFor, pausedTeams, tasksFor } from "../../server/factory.ts";
import { doneByItsMac, inbox, openIn } from "../../server/inbox.ts";
import { secretViewsOf } from "../../server/secrets.ts";
import { requireViewer } from "../../server/viewer.ts";
import { quietSince } from "../../server/views.ts";

export const metadata: Metadata = { title: "Waiting on you" };

// Everything waiting on the operator, on every team they decide for: the teams with something first, each named in a
// line of links at the top. Those they've paused or stopped come after the rest and aren't counted (nor in the
// header's count): still there to answer. What they answered and the planner hasn't acted on yet is folded at the foot,
// apart from what still waits.
export default async function InboxPage({ searchParams }: { searchParams: SearchParams }) {
  // The teams are read beside the session, and shown only as the person may see them.
  const [viewer, every, held] = await Promise.all([requireViewer(), allTeams(), pausedTeams()]);
  const teams = every.filter((team) => decides(viewer, team.name));
  if (!teams.length && !viewer.admin) notFound();
  const boxes = await Promise.all(
    teams.map(async (team) => {
      const tasks = await tasksFor(team.name);
      const box = inbox(tasks);
      // Blocked work that waits on a secret, for an admin to set here.
      const secrets =
        holds(viewer, "secret", team.name) && box.blocked.some((w) => w.task.ask?.secret)
          ? await secretViewsOf(team.name, tasks, await controlsFor(team.name))
          : undefined;
      const controls = doneByItsMac(box) ? await controlsFor(team.name) : undefined;
      return { team, box, tasks, secrets, controls, open: openIn(box), noMac: quietSince(team), paused: held.has(team.name) };
    })
  );
  // Teams with blocked work first (it stops them), then the one whose oldest item has waited longest: what's stuck or
  // gone stale leads, not trails.
  const oldest = (b: (typeof boxes)[number]): string => [...b.box.questions, ...b.box.blocked].reduce((at, w) => (w.since < at ? w.since : at), "9999");
  const waiting = boxes
    .filter((b) => b.open)
    .sort(
      (a, b) =>
        Number(a.paused) - Number(b.paused) ||
        Number(b.box.blocked.length > 0) - Number(a.box.blocked.length > 0) ||
        oldest(a).localeCompare(oldest(b)) ||
        b.open - a.open
    );
  const quiet = boxes.filter((b) => !b.open);
  const answered = boxes.filter((b) => b.box.answered.length);
  const answers = answered.reduce((n, b) => n + b.box.answered.length, 0);
  const counted = waiting.filter((b) => !b.paused);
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
      {/* The teams with something waiting, each a link to its part of the page. */}
      {waiting.length > 1 ? (
        <div className="team-jumps">
          <nav aria-label="Teams with something waiting">
            {waiting.map(({ team, open }) => (
              <a key={team.name} href={`#team-${team.name}`}>
                {team.title || team.name} <span className="count">{open}</span>
              </a>
            ))}
          </nav>
        </div>
      ) : null}
      <Notice searchParams={searchParams} />
      {waiting.map(({ team, box, tasks, secrets, controls, open, noMac, paused }) => (
        <section key={team.name} id={`team-${team.name}`} className="team-inbox" aria-labelledby={`team-${team.name}-name`}>
          <div className="head">
            <h2 id={`team-${team.name}-name`} className="title">
              <Link href={`/t/${team.name}/inbox`}>{team.title || team.name}</Link>
            </h2>
            <span className="count">{open} waiting</span>
            {/* Paused from the moment it's asked: the state its Mac reports catches up within a minute, or never without
              one. A team at work says nothing: only one that isn't is worth a word. */}
            {paused ? (
              <Chip>paused</Chip>
            ) : team.status?.state && team.status.state !== "active" && team.status.state !== "idle" ? (
              <Chip>{team.status.state}</Chip>
            ) : null}
            {paused ? <span className="muted small">not counted while it&apos;s paused</span> : null}
          </div>
          {noMac ? <QuietNote last={noMac.last} /> : null}
          <TeamInbox
            team={team.name}
            box={{ ...box, settled: [] }}
            back="/inbox"
            titles={new Map(tasks.map((t) => [t.id, t.title]))}
            agreement={seesRules(viewer, team.name)}
            answers={holds(viewer, "proposals", team.name)}
            allows={holds(viewer, "allow", team.name)}
            waits={noMac !== null}
            answered={false}
            secrets={secrets}
            controls={controls}
          />
        </section>
      ))}
      {answers ? (
        <details className="foot-fold answered-fold">
          <summary>
            <h2 className="inline-heading">Answered, with the planner</h2> <span className="muted">{answers}</span>
          </summary>
          <AnsweredKey />
          {answered.map(({ team, box, tasks, noMac }) => (
            <section key={team.name} aria-label={team.title || team.name}>
              <h3 className="answered-team title">{team.title || team.name}</h3>
              <AnsweredItems
                team={team.name}
                list={box.answered}
                back="/inbox"
                titles={new Map(tasks.map((t) => [t.id, t.title]))}
                waits={noMac !== null}
              />
            </section>
          ))}
        </details>
      ) : null}
      {quiet.length ? (
        <p className="small muted quiet-teams">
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
      <details className="guide page-foot">
        <summary>How this works</summary>
        <p>
          You answer as the operator. Each item reads from the top down: its title, why it&apos;s yours, and the answer, with the team&apos;s reason under
          the option it recommends. More detail, under the answer, opens what else the team said, a layer at a time.
        </p>
        <p>
          The teams keep working on everything else meanwhile; the planner gets each answer within a minute, records it in its decisions and moves the task
          on. Blocked work is stopped until something changes: say what will, approve it again, or drop it.{" "}
          <Link href="/account/notifications">Notifications</Link> say how you hear about new ones.
        </p>
        <p>
          Where a team&apos;s council weighed a question first, each option shows its confidence: the council&apos;s score for it, out of 100. The score
          opens what each seat made of it.
        </p>
      </details>
      {!teams.length ? (
        <p className="panel empty">No team has published its settings yet: a6g register publishes a team whose tasks are in Mongo.</p>
      ) : null}
    </>
  );
}
