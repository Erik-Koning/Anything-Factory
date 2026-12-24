import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { TeamInbox } from "../../../../components/inbox.tsx";
import { Notice, QuietNote, type SearchParams } from "../../../../components/ui.tsx";
import { decides, holds, seesRules } from "../../../../server/access.ts";
import { controlsFor } from "../../../../server/factory.ts";
import { doneByItsMac, inbox } from "../../../../server/inbox.ts";
import { secretViewsOf } from "../../../../server/secrets.ts";
import { quietSince } from "../../../../server/views.ts";
import { readAhead, tasksOf, teamFor } from "../team.ts";

export const metadata: Metadata = { title: "Waiting on you" };

// What waits on the operator on this team: questions to answer, blocked work, and what the planner has yet to act on.
export default async function TeamInboxPage({ params, searchParams }: { params: Promise<{ team: string }>; searchParams: SearchParams }) {
  const { team: name } = await params;
  readAhead(name);
  const { viewer, team } = await teamFor(name);
  if (!decides(viewer, team.name)) notFound();
  const tasks = await tasksOf(team.name);
  const titles = new Map(tasks.map((t) => [t.id, t.title]));
  const quiet = quietSince(team);
  const box = inbox(tasks);
  // Blocked work that waits on a secret, for an admin to set here.
  const secrets =
    holds(viewer, "secret", team.name) && tasks.some((t) => t.status === "blocked" && t.ask?.secret)
      ? await secretViewsOf(team.name, tasks, await controlsFor(team.name))
      : undefined;
  return (
    <>
      <Notice searchParams={searchParams} />
      <p className="lede small">You answer as the operator; the team keeps working on everything else meanwhile.</p>
      <details className="guide">
        <summary>How this works</summary>
        <p>
          Each item reads from the top down: its title, why it&apos;s yours, and the answer, with the team&apos;s reason under the option it recommends.
          More detail, under the answer, opens what else the team said, a layer at a time.
        </p>
        <p>
          The planner gets each answer within a minute, records it in its decisions and moves the task on. Blocked work is stopped until something changes:
          say what will, approve it again, or drop it. Proposals to approve are on <Link href={`/t/${team.name}/proposals`}>Decisions</Link>; how you hear
          about new ones is in <Link href="/account/notifications">Notifications</Link>.
        </p>
        <p>
          Where the team&apos;s council weighed a question first, each option shows its confidence: the council&apos;s score for it, out of 100. The score
          opens what each seat made of it.
        </p>
      </details>
      {quiet ? <QuietNote last={quiet.last} /> : null}
      <TeamInbox
        team={team.name}
        box={box}
        back={`/t/${team.name}/inbox`}
        titles={titles}
        agreement={seesRules(viewer, team.name)}
        answers={holds(viewer, "proposals", team.name)}
        allows={holds(viewer, "allow", team.name)}
        waits={quiet !== null}
        secrets={secrets}
        controls={doneByItsMac(box) ? await controlsFor(team.name) : undefined}
      />
    </>
  );
}
