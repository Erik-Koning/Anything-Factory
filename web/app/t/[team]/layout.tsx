import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { DirectionKey } from "../../../components/direction-card.tsx";
import { Tabs } from "../../../components/tabs.tsx";
import { TeamActions } from "../../../components/team-actions.tsx";
import { TeamRepo } from "../../../components/team-repo.tsx";
import { type SwitchTo, TeamSwitcher } from "../../../components/team-switcher.tsx";
import Link from "next/link";
import { Working } from "../../../components/pixel-loader.tsx";
import { Refresh } from "../../../components/refresh.tsx";
import { Ago, Chip, QuietMark } from "../../../components/ui.tsx";
import { can, decides, deletes, holds, roleIn, runs, seesRules, TEAM_PARAM, type Viewer } from "../../../server/access.ts";
import { allTeams, retiredOf } from "../../../server/factory.ts";
import { waitingCount } from "../../../server/inbox.ts";
import { activityOf, WORK_REFRESH_MIN, WORK_REFRESH_S, workingNow } from "../../../server/activity.ts";
import { offSite, quietSince } from "../../../server/views.ts";
import { toReview } from "../../../../lib/tasks/decisions.ts";
import { proposalWaiting } from "../../../../lib/tasks/direction.ts";
import { controlsFor, decisionsFor, tasksOf, teamFor } from "./team.ts";

// A team's pages, by what the person may do there: the first part of the path after /t/<team>, and what opens it.
// Adding a task has no tab: the board's button opens it. Nor have the working agreement and who does each hand-off:
// they're settings, and the Settings tab stays marked on their pages. Nor has the direction: its key is at the top right
// of every page, and stands out while a proposal waits on the operator.
const SECTIONS: [string, (viewer: Viewer, team: string) => boolean][] = [
  ["", () => true],
  ["inbox", (v, t) => decides(v, t)],
  ["board", (v, t) => can(v, "team:board", t)],
  ["graph", (v, t) => can(v, "team:board", t)],
  ["requests", () => true],
  ["add", (v, t) => can(v, "tasks:add", t) || can(v, "tasks:suggest", t)],
  ["proposals", (v, t) => holds(v, "proposals", t)],
  ["decided", (v, t) => can(v, "decisions:read", t)],
  ["agreement", (v, t) => seesRules(v, t)],
  ["direction", (v, t) => can(v, "team:board", t)],
  ["map", (v, t) => seesRules(v, t)],
  ["settings", (v, t) => seesRules(v, t) || runs(v, t) || deletes(v, t)],
];
const sectionsFor = (viewer: Viewer, team: string): string[] => SECTIONS.filter(([, open]) => open(viewer, team)).map(([s]) => s);

export default async function TeamLayout({ children, params }: { children: ReactNode; params: Promise<{ team: string }> }) {
  const { team: name } = await params;
  // What this layout and most of the team's pages read, started beside the session and the team's settings rather than
  // after them (each is read once per request); none of it is shown before teamFor says the person may see the team.
  const reads = TEAM_PARAM.test(name) ? Promise.all([tasksOf(name), decisionsFor(name), controlsFor(name), allTeams()]) : null;
  // Awaited below, unless teamFor turns the person away first.
  reads?.catch(() => {});
  const { viewer, team, role } = await teamFor(name);
  // teamFor turns away a name that isn't a team's, so the reads were started.
  const [tasks, decisions, controls, teams] = (await reads) ?? notFound();
  const base = `/t/${team.name}`;
  const open = sectionsFor(viewer, team.name);
  const waiting = open.includes("inbox") ? waitingCount(tasks) : 0;
  // What the team decided and flagged, for those who review it: how many they haven't yet.
  const reviews = holds(viewer, "proposals", team.name);
  const unreviewed = reviews && open.includes("decided") ? toReview(decisions, controls).length : 0;
  // Off the site: its pages still open from a link, and say so (components/site-panel.tsx puts it back).
  const retired = offSite(team, retiredOf(controls));
  const quiet = retired ? null : quietSince(team);
  const activity = retired ? null : activityOf(team);
  // A task someone is on now, which the graph marks (a builder on a worker Mac, which the lead's report leaves out; a
  // lease still running when the lead went quiet): the page follows that too, so the mark goes once the lease runs out.
  const onTasks = workingNow(tasks, team).size > 0;
  const switchTo: SwitchTo[] = teams
    .filter((t) => roleIn(viewer, t.name) !== null)
    .map((t) => ({ name: t.name, title: t.title, state: t.status?.state ?? "no status yet", sections: sectionsFor(viewer, t.name) }));
  const LABELS: Record<string, string> = {
    "": "Overview",
    inbox: "Waiting on you",
    board: "Board",
    graph: "Graph",
    requests: "Requests",
    proposals: "Decisions",
    // Decided for the operator: whoever reviews it reads "for you"; a member reads the same log.
    decided: reviews ? "Decided for you" : "Decision log",
    agreement: "Agreement",
    map: "Hand-offs",
    settings: "Settings",
  };
  return (
    <>
      <div className="head team-head">
        <h1>{team.title || team.name}</h1>
        {/* Its state only when it isn't the usual one: a team at work says nothing, one that's paused says so. */}
        {team.status?.state === "active" ? null : <Chip>{team.status?.state ?? "no status yet"}</Chip>}
        {quiet ? <QuietMark last={quiet.last} /> : null}
        {activity ? <Working activity={activity} /> : null}
        <span className="muted small">you: {role}</span>
        <TeamRepo repo={team.repo} branch={team.branch} />
        {/* The controls and the switcher: at the right of the name, or on a line of their own under it on a phone. */}
        <div className="team-tools">
          {/* A deleted team's own controls are gone with it: it's put back from its Settings, or by a6g register. */}
          {runs(viewer, team.name) && retired?.kind !== "action" ? (
            <TeamActions team={team} controls={controls} tasks={tasks} mayDelete={deletes(viewer, team.name)} />
          ) : null}
          {/* Where the product goes next: a proposal waiting on the operator stands out here, on every page. */}
          {open.includes("direction") ? (
            <DirectionKey team={team.name} waiting={proposalWaiting(tasks)} you={holds(viewer, "direction", team.name)} />
          ) : null}
          {/* How it runs (its budget, subscriptions, agreement and place on the site), beside what's done to it: a
              mark alone, its name in its title, as the Settings tab under it says the word. */}
          {open.includes("settings") ? (
            <Link className="button s settings-key" href={`${base}/settings`} aria-label={`Settings for ${team.title || team.name}`} title="Settings">
              {/* Three sliders, each with its knob: how it's set. */}
              <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" focusable="false">
                <path d="M2 4h12M2 8h12M2 12h12" />
                <path className="knob" d="M10 2.5v3M5 6.5v3M11 10.5v3" />
              </svg>
            </Link>
          ) : null}
          <TeamSwitcher current={team.name} teams={switchTo} />
        </div>
      </div>
      {retired ? (
        <p className="notice attention off-site">
          <span>
            <b>Taken off the site</b> <Ago at={retired.at} />. It isn&apos;t on Teams or in Waiting on you, and nobody is emailed about it.
          </span>
          {deletes(viewer, team.name) ? (
            <Link className="button" href={`${base}/settings#site`}>
              Put it back
            </Link>
          ) : null}
        </p>
      ) : null}
      <Tabs
        links={open
          .filter((s) => !["add", "agreement", "direction", "map"].includes(s))
          .map((s) => ({
            href: s ? `${base}/${s}` : base,
            label: LABELS[s] ?? s,
            exact: s === "",
            count: s === "inbox" ? waiting : s === "decided" ? unreviewed : 0,
            // Putting another Mac on the team is its overview's; a task's page and adding one are the board's; the agreement
            // is one of the settings.
            also:
              s === ""
                ? [`${base}/macs`]
                : s === "board"
                  ? [`${base}/tasks`, `${base}/add`]
                  : s === "settings"
                    ? [`${base}/agreement`, `${base}/map`]
                    : [],
          }))}
      />
      {children}
      {/* At work: every page of the team reads itself again each minute while it's in view, so a tab left open
          follows the team, and stops showing it at work once its Mac says it stopped, and a task as someone's once
          its lease has run out (server/activity.ts). */}
      {activity || onTasks ? <Refresh every={WORK_REFRESH_S} forMinutes={WORK_REFRESH_MIN} /> : null}
    </>
  );
}
