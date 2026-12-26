import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { retiredOf } from "../../../../../lib/tasks/controls.ts";
import { macsOf } from "../../../../../lib/tasks/mac.ts";
import { Command } from "../../../../components/command.tsx";
import { JOINS } from "../../../../components/mac-standing.ts";
import { Refresh } from "../../../../components/refresh.tsx";
import { Notice, param, type SearchParams } from "../../../../components/ui.tsx";
import { holds } from "../../../../server/access.ts";
import { config } from "../../../../server/config.ts";
import { linkedMachines, machineSubscriptions } from "../../../../server/machines.ts";
import { macsOn } from "../../../../server/macs.ts";
import { type JoinsFrom, joining, joinsFrom, ownRepo } from "../../../../server/macs-view.ts";
import { offSite } from "../../../../server/views.ts";
import { controlsFor, teamFor } from "../team.ts";
import { JoinForm, type JoinOption } from "./join-form.tsx";

export const metadata: Metadata = { title: "Put another Mac on the team" };

// Whoever runs the team asks one of their own linked Macs to build for it. Every one of them is there, one that can't be
// asked with why and what to run on it; and what the team does differently from then on is said before anyone agrees to it.
export default async function AnotherMacPage({ params, searchParams }: { params: Promise<{ team: string }>; searchParams: SearchParams }) {
  const { team: name } = await params;
  const { viewer, team } = await teamFor(name);
  if (!holds(viewer, "run", team.name)) notFound();
  const [macs, linked, controls, query] = await Promise.all([macsOn(team), linkedMachines(), controlsFor(team.name), searchParams]);
  const from = joinsFrom(team, macs, offSite(team, retiredOf(controls)) !== null);
  const mine = linked.filter((machine) => machine.userId === viewer.userId);
  const { able, others, asked } = joining(mine, macs, macsOf(controls));
  const closed = await machineSubscriptions(able.map(({ id }) => id));
  const options = able.map((mac): JoinOption => ({
    ...mac,
    theirs: "why" in from ? false : !ownRepo(from.repo, mac.github),
    subscriptions: (mine.find(({ id }) => id === mac.id)?.projects?.subscriptions ?? []).map((sub) => {
      const its = closed.get(mac.id)?.find((each) => each.name === sub.name)?.closed;
      return { ...sub, closed: its?.why ?? null, resetsAt: its?.until ?? null };
    }),
  }));
  const title = team.title || team.name;
  return (
    <>
      <p className="small">
        <Link className="way" href={`/t/${team.name}#macs`}>
          ← Overview
        </Link>
      </p>
      <Notice searchParams={searchParams} />
      {"why" in from ? (
        <section className="panel" aria-labelledby="not-yet">
          <h2 id="not-yet">Not yet</h2>
          <p>{from.why}</p>
          {from.command ? <Command>{from.command}</Command> : null}
        </section>
      ) : (
        <div className="add-layout">
          <section className="panel" aria-labelledby="another-mac">
            <h2 id="another-mac">Put another Mac on {title}</h2>
            <JoinForm
              team={team.name}
              macs={options}
              others={others}
              asked={asked}
              from={from}
              wanted={param(query["machine"]) || null}
              baseURL={config().baseURL}
              joins={JOINS}
            />
            {/* One that's turned on, or linked, meanwhile shows by itself. */}
            <Refresh every={20} forMinutes={20} />
          </section>
          <aside className="panel add-side" aria-labelledby="what-happens">
            <h2 id="what-happens">What happens next</h2>
            <Steps from={from} />
            <p className="hint">Each step shows on the team&apos;s overview as it goes. One that stops says why, and what to run.</p>
          </aside>
        </div>
      )}
    </>
  );
}

function Steps({ from: { repo, branch, lead, first, waits } }: { from: JoinsFrom }) {
  return (
    <ol className="plain timeline">
      <li>
        <span>Within a minute the Mac has the ask, and checks that it can do it.</span>
      </li>
      <li>
        <span>
          {first
            ? `${lead} puts its own name in the team's rules as its lead, commits that on ${branch}, and pushes it. ${
                waits ? `It isn't reporting now, so this waits until it's on with its watchdog running.` : "It does so once: a later Mac finds it there."
              }`
            : `The team's rules name ${lead} as its lead already, so there's nothing to wait for.`}
        </span>
      </li>
      <li>
        <span>The Mac clones {repo} from GitHub, into a checkout of the team&apos;s own.</span>
      </li>
      <li>
        <span>It registers with the team, and its builders take tasks beside the others. The planner, the reviews and the merges stay on {lead}.</span>
      </li>
    </ol>
  );
}
