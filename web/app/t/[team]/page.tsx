import type { Metadata } from "next";
import Link from "next/link";
import { DirectionCard } from "../../../components/direction-card.tsx";
import { originFor } from "../../../components/graph-key.tsx";
import { AtWork, PlannerState } from "../../../components/pixel-loader.tsx";
import { TaskGraph } from "../../../components/task-graph.tsx";
import { MacsPanel } from "../../../components/macs-panel.tsx";
import { ReleasesPanel } from "../../../components/releases-panel.tsx";
import { SpendPanel } from "../../../components/spend-panel.tsx";
import { StuckNote } from "../../../components/stuck-note.tsx";
import { controlsToSay, TeamControls } from "../../../components/team-controls.tsx";
import { Ago, Chip, Notice, type SearchParams } from "../../../components/ui.tsx";
import { WeekPace } from "../../../components/week-pace.tsx";
import { can, decides, holds, runs } from "../../../server/access.ts";
import { originsFor } from "../../../server/origin.ts";
import { activityOf, workingNow } from "../../../server/activity.ts";
import { inUnit, limitsOf, retiredOf, storeFor, usageOf } from "../../../server/factory.ts";
import { waitingCount } from "../../../server/inbox.ts";
import { aheadOfJoins } from "../../../server/mac-asks.ts";
import { macsOn } from "../../../server/macs.ts";
import { askedApart, joinsFrom, macRows } from "../../../server/macs-view.ts";
import { journeys, merges, offSite, progress, releasesShown, stuckShown } from "../../../server/views.ts";
import { proposalAccepted, proposalWaiting } from "../../../../lib/tasks/direction.ts";
import { queuedView } from "../../../../lib/tasks/graph.ts";
import { controlsFor, decisionsFor, readAhead, tasksOf, teamFor } from "./team.ts";

export const metadata: Metadata = { title: "Overview" };

export default async function OverviewPage({ params, searchParams }: { params: Promise<{ team: string }>; searchParams: SearchParams }) {
  const { team: name } = await params;
  readAhead(name, "controls", "decisions");
  const { viewer, team } = await teamFor(name);
  const control = runs(viewer, team.name);
  // What's asked of its Macs is for whoever holds the right to it, which an organisation may give to others than those above.
  const may = { run: holds(viewer, "run", team.name), rules: holds(viewer, "rules", team.name) };
  const macsShown = control || may.rules;
  const [tasks, cycles, controls, decisions] = await Promise.all([
    tasksOf(team.name),
    team.mode === "cycles" ? storeFor(team.name).cycles.all() : Promise.resolve([]),
    macsShown ? controlsFor(team.name) : Promise.resolve([]),
    // What the team decided in the operator's place is part of the graph, for those who may read its decision log.
    can(viewer, "decisions:read", team.name) ? decisionsFor(team.name) : Promise.resolve([]),
  ]);
  const limits = limitsOf(controls);
  // Every day counted since the budget began (or ever), and at least the chart's last 14.
  const from = limits ? [limits.since.slice(0, 10), new Date(Date.now() - 15 * 86_400_000).toISOString().slice(0, 10)].sort()[0] : undefined;
  const off = offSite(team, retiredOf(controls)) !== null;
  const [usage, macs] = await Promise.all([control ? usageOf(team.name, from ?? "0000-00-00") : [], macsShown ? macsOn(team) : []]);
  const apart = askedApart(controls, macs, team);
  const ahead = await aheadOfJoins(team.name, apart);
  const status = team.status;
  const atWork = status ? Object.entries(status.members).filter(([, n]) => n > 0) : [];
  // At work now, as its Mac last reported: the pictures play only then (server/activity.ts).
  const activity = activityOf(team);
  const details = can(viewer, "team:board", team.name);
  const shownJourneys = journeys(tasks);
  const waiting = decides(viewer, team.name) ? waitingCount(tasks) : 0;
  // Where the product goes next: a proposal waiting on the operator, or one they accepted that's in force, first.
  const proposal = details ? (proposalWaiting(tasks) ?? proposalAccepted(tasks)) : null;
  const queued = details ? queuedView(tasks).queued.length : 0;
  const releases = details ? releasesShown(team, tasks) : null;
  // What wakes an idle or finished team: new work, from whoever may give it some.
  const adds = can(viewer, "tasks:add", team.name) ? "add a task" : can(viewer, "tasks:suggest", team.name) ? "suggest a task" : null;
  const asks = can(viewer, "requests:send", team.name);
  const wake =
    adds || asks ? (
      <>
        {adds ? <Link href={`/t/${team.name}/add`}>{adds.replace(/^./, (c) => c.toUpperCase())}</Link> : null}
        {adds && asks ? " or " : null}
        {asks ? <Link href={`/t/${team.name}/requests`}>{adds ? "send a request" : "Send a request"}</Link> : null}.
      </>
    ) : null;
  // A journey's title opens its page for those who may see the board.
  const journeysPanel = (
    <section className="panel" aria-labelledby="journeys">
      <h2 id="journeys">Journeys</h2>
      {shownJourneys.length ? (
        <ul className="plain rows">
          {shownJourneys.map((j) => (
            <li key={j.id}>
              {/* Its number in its title's line, as a task's page has it; its state with its progress, in a grey line. */}
              <div className="head">
                <span className="title">
                  <span className="id">#{j.id}</span> {details ? <Link href={`/t/${team.name}/tasks/${j.id}`}>{j.title}</Link> : j.title}
                </span>
              </div>
              <p className="small muted facts-line">
                <Chip>{j.status}</Chip> {j.due ? <Chip tone="caution">due its verification</Chip> : null} {j.done} of {j.total} task
                {j.total === 1 ? "" : "s"} done
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">
          No journeys yet. The planner groups work into journeys as it plans, each one verified once its tasks are done
          {can(viewer, "tasks:add", team.name) ? (
            <>
              ; you can <Link href={`/t/${team.name}/add`}>add one</Link> too
            </>
          ) : null}
          .
        </p>
      )}
    </section>
  );
  return (
    <>
      <Notice searchParams={searchParams} />
      {proposal ? <DirectionCard team={team.name} task={proposal} you={holds(viewer, "direction", team.name)} /> : null}
      {waiting ? (
        <div className="notice attention inline">
          <span>
            <b>{waiting === 1 ? "One thing is" : `${waiting} things are`} waiting on you.</b> The team goes on with everything else, and settles{" "}
            {waiting === 1 ? "it" : "them"} once you answer.
          </span>
          <Link className="button primary" href={`/t/${team.name}/inbox`}>
            {waiting === 1 ? "Answer it" : "Answer them"}
          </Link>
        </div>
      ) : null}
      <div className="grid lead">
        <section className="panel" aria-labelledby="status">
          <h2 id="status">Status</h2>
          {/* Its state is the chip beside its name; a team with nothing to do says what starts it again. */}
          {status?.state === "idle" ? (
            <p className="small state-note">
              <b>Idle:</b> it has built what it had, and waits for new work to wake it. {wake}
            </p>
          ) : status?.state === "complete" ? (
            <p className="small state-note">
              <b>Complete:</b> its finish line holds, and it checks it nightly; new work starts it again. {wake}
            </p>
          ) : null}
          <StuckNote stuck={control ? stuckShown(team) : null} />
          <dl className="facts brief">
            <dt>Planner</dt>
            <dd>{activity ? <PlannerState planner={status?.planner} /> : (status?.planner ?? "not running")}</dd>
            <dt>At work</dt>
            <dd>
              {activity && atWork.length ? (
                <AtWork activity={activity} />
              ) : atWork.length ? (
                atWork.map(([role, n]) => `${n} ${role}${n === 1 ? "" : "s"}`).join(", ")
              ) : (
                "nobody"
              )}
            </dd>
            <dt>Aim</dt>
            <dd>{team.mode === "cycles" ? `cycles: cycle ${cycles.length + 1}${cycles.length ? `, ${cycles.length} closed` : ""}` : "its finish line"}</dd>
            <dt>Updated</dt>
            <dd>
              <Ago at={status?.at} />
            </dd>
            {/* For its admins: how far its subscriptions are through their week, and when at this pace they run out. */}
            {control && status?.spend?.subscriptions?.length ? (
              <>
                <dt>This week</dt>
                <dd>
                  <WeekPace subscriptions={status.spend.subscriptions} />
                  <Link className="way small" href={`/t/${team.name}/settings#budget`}>
                    {limits ? "The budget →" : "Set a budget →"}
                  </Link>
                </dd>
              </>
            ) : null}
          </dl>
        </section>
        <section className="panel" aria-labelledby="progress">
          <h2 id="progress">Progress</h2>
          <ul className="counts">
            {progress(tasks).map(({ label, count }) => (
              <li key={label} className={count ? undefined : "none"}>
                <b>{count}</b>
                <span className="small muted">{label}</span>
              </li>
            ))}
          </ul>
          {details ? (
            <p className="small">
              <Link className="way" href={`/t/${team.name}/board`}>
                Open the board →
              </Link>
            </p>
          ) : null}
        </section>
      </div>

      {/* The work: its journeys and what merged lately, beside the graph, which takes the width its drawing needs. */}
      {details ? (
        <div className="work">
          <div className="work-side">
            {journeysPanel}
            <section className="panel" aria-labelledby="merges">
              <h2 id="merges">Recent merges</h2>
              {merges(tasks).length ? (
                <ul className="plain rows">
                  {merges(tasks).map(({ task, at }) => (
                    <li key={task.id}>
                      <span className="id">#{task.id}</span> <Link href={`/t/${team.name}/tasks/${task.id}`}>{task.title}</Link>{" "}
                      <span className="muted small">
                        · <Ago at={at} />
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="empty">
                  Nothing merged yet. Work shows here once it&apos;s built, reviewed and merged; the <Link href={`/t/${team.name}/board`}>board</Link> has
                  what&apos;s under way.
                </p>
              )}
            </section>
          </div>
          <section className="panel" aria-labelledby="graph">
            <h2 id="graph">Graph</h2>
            <TaskGraph
              tasks={tasks}
              working={workingNow(tasks, team)}
              decisions={decisions}
              origin={originFor(holds(viewer, "proposals", team.name), (await originsFor(team.name, viewer)).of)}
              you={holds(viewer, "proposals", team.name)}
              taskHref={details ? (t) => `/t/${team.name}/tasks/${t.id}` : undefined}
              decisionHref={(d) => `/t/${team.name}/decided?all=yes#${d.id}`}
            />
            <p className="small graph-ways">
              <Link className="way" href={`/t/${team.name}/graph`}>
                Each journey&apos;s work, on the Graph tab →
              </Link>
              <Link className="way" href={`/t/${team.name}/graph?show=queued`}>
                {queued === 1 ? "1 feature" : `${queued} features`} queued →
              </Link>
            </p>
          </section>
        </div>
      ) : (
        journeysPanel
      )}

      {/* What people have of it, for a team that says how its app reaches them. */}
      {releases ? <ReleasesPanel team={team.name} shown={releases} /> : null}

      {/* Under the work, for its admins: where its controls stand, when there's something to say of them, the Macs it runs
          on, then what it spent. What it may spend, the subscriptions it runs on, the agreement and its place on the site are on
          Settings. */}
      {control && controlsToSay(team, controls) ? (
        <section className="panel runs" aria-labelledby="runs">
          <h2 id="runs">How it runs</h2>
          <TeamControls team={team} controls={controls} />
        </section>
      ) : null}
      {macsShown ? (
        <MacsPanel
          team={team}
          rows={macRows({ team, macs, tasks, controls, limits, off })}
          apart={apart}
          from={joinsFrom(team, macs, off)}
          may={may}
          ahead={ahead}
          limits={limits}
          week={status?.spend?.subscriptionWeek ?? null}
          unit={inUnit(limits)}
          own={status?.own ?? null}
        />
      ) : null}
      {control ? <SpendPanel team={team.name} spend={team.status?.spend ?? null} usage={usage} limits={limits} tasks={tasks} /> : null}
    </>
  );
}
