// A team as the web app sees it, in the shared MongoDB beside its task graph: its settings, which the lead publishes
// when it registers (the app has no team.json), and its state, which the lead's watchdog refreshes every run.
import type { MapView } from "./map.ts";
import type { Team } from "../config.ts";
import { LEVELS } from "./agreement.ts";
import type { HoldState } from "./controls.ts";
import type { Spend } from "./spend.ts";
import { type ApprovalRules, DEFAULT_MIN_QUEUE } from "./model.ts";
import { githubRepoOf } from "./start.ts";
import type { Stuck } from "./stuck.ts";

export interface TeamSettings {
  name: string;
  title: string;
  mode: Team["mode"];
  approval: ApprovalRules;
  roles: string[];
  branch: string;
  factory: string;
  // Who the team works for (team.json operator), which the working agreement reads: a team published by a factory
  // version from before the agreement has none, and the app says its agreement isn't read yet.
  operator?: Team["operator"];
  // The repository it works on, from the remote its checkout pushes to (repoOfRemote): a team published by a factory
  // version from before this has none, nor has one whose checkout has no remote, and the app shows nothing for it.
  repo?: TeamRepo | null;
  // The ideas the planner keeps queued (team.json roles.innovator.minQueue), on a team with an innovator; null without
  // one. A team published by a factory version from before this has none, and the graph shows its count alone.
  minQueue?: number | null;
  // How many of the agreement's levels its factory version reads (agreement.ts LEVELS): a version from before the two
  // past hands-off publishes none, and reads an agreement set to one of them as its default level, which asks more,
  // not less. So the web app offers those two only where this says they'll be read.
  levels?: number;
  // Whether its journeys keep a record and close on their panel (team.json journeys.whole), so a journey added on the
  // web app is marked as one added by a member is. Missing from a version before them.
  whole?: boolean;
  // Whether its team.json asks for an audit trail (trail.ts), so what's done to it on the site is in it too.
  trail?: boolean;
  publishedAt: string;
}
// A repository as the web app shows it: owner/name on GitHub, or a remote's host and path elsewhere; and its page, when
// it has one to link to.
export interface TeamRepo {
  name: string;
  url: string | null;
}
// A planner's thread in one of these did its last turn and didn't end it well.
export const STOPPED: readonly string[] = ["failed", "cancelled", "interrupted"];
// How a team's app reaches its people, as its lead has it (lib/release/standing.ts): what a page needs to show it, and no
// more. `how`: how each stands, in words; `wrong`: it went wrong, and waits on the operator.
export interface ReleasesState {
  live: { id: string | null; commit: string; at: string; machine: string; how: string; wrong?: true } | null;
  // The last few, the newest first; `at`: when it ended, or went live, or was prepared.
  last: { id: string; commit: string; at: string; how: string; wrong?: true; why?: string }[];
  previews: { shows: string; task: string | null; sha: string; at: string; state: "making" | "up" | "failed" | "stuck"; url: string | null }[];
  // What goes wrong in the live app and nobody has dealt with, by the newest.
  faults: { id: string; title: string; count: number; last: string; task: string | null }[];
  rehearsals: { what: "restore" | "rollback"; ok: boolean; at: string; said: string }[];
}

export interface TeamState {
  // paused (by the operator, or a hold that settled), pausing (a graceful hold under way), complete (the finish line
  // held), idle (a cycles team waiting for work), or active.
  state: "active" | "pausing" | "paused" | "idle" | "complete";
  // The operator's latest pause while it's in force (controls.ts), as the watchdog last saw it.
  hold?: HoldState | null;
  // What it has spent (API-equivalent dollars, spend.ts), as of the watchdog's last full run.
  spend?: Spend | null;
  // The planner's thread as T3 Code reports it (running, completed, …), or null when there's none.
  planner: string | null;
  // Members at work, by role.
  members: Record<string, number>;
  // The subscriptions on the lead and which the team runs on (lib/steer.ts): a lead whose factory version takes a
  // `subscriptions` control reports it, so the web app offers the choice only where it will be read.
  subscriptions?: TeamSubscriptions | null;
  // The settings its organisation holds it to (lib/layers.ts), as its lead read them: each with what the team's own file
  // asked for where that was looser, else null. Missing from a lead whose factory version doesn't read them.
  held?: Record<string, unknown>;
  // Its lead ends a pause asked to end at the usage limit's reset (controls.ts Control.until): reported by a factory
  // version that does, so the web app offers it only where it will be read.
  untilReset?: boolean;
  // What its rules say of the machines it runs on: reported by a lead whose factory version leaves to another machine
  // what's asked of that one (controls.ts), names itself as the lead when asked, and holds each machine to a limit of its
  // own, so the web app offers those only where they will be read.
  machines?: MachinesRules;
  // Who does each hand-off (map.ts), as its lead has it: reported by a factory version that changes it when asked.
  map?: MapView | null;
  // The release its people have now, how that stands, and the machine that put it live (lib/release-elsewhere.ts): said on
  // a team whose lead may change, since only that machine can take it back. `id` null: what was there before the first.
  release?: { id: string | null; commit: string; at: string; state: string; machine: string };
  // The same whole, with its previews, faults and rehearsals: from the lead of a team that has a release.json.
  releases?: ReleasesState;
  // Its lead acts only on asks this app signed, and on those made at its own terminal (lib/signed-asks.ts).
  signedOnly?: boolean;
  // What its lead keeps on its own machine that the team's work goes through, by name and never by value: the connections to
  // other tools, and the secrets of its releases. Said on a team whose lead may change, so a machine that stands by can say
  // what it would be without (lib/takeover.ts).
  own?: LeadsOwn;
  // Why its lead goes by an earlier copy of its organisation's rules than the database has (lib/control-trust.ts).
  rulesStale?: string;
  // Why its ready work has started nobody for a quarter of an hour or more (lib/tasks/stuck.ts). Missing when nothing holds
  // it, and from an older factory.
  stuck?: Stuck;
  at: string;
}
export interface MachinesRules {
  // The machine that leads, by its name; and whether the rules name a lead (tasks.lead), as they do once another builds.
  lead: string;
  named: boolean;
  // Those that may lead, the lead's own among them (tasks.lead and tasks.standby): none when nobody stands by.
  may: string[];
  // Whether its work is pushed anywhere (push), which is where another machine gets it.
  pushes: boolean;
}
export interface LeadsOwn {
  connections: string[];
  secrets: string[];
}
// The Claude subscriptions on a team's lead, as the web app shows them (the folders behind them stay on the machine).
export interface TeamSubscriptions {
  // Each subscription there, by its name: how much of its week is used as last read (null before a reading), when
  // that resets, and why it's closed to the team now, when it is. `login`: which Claude account it is, as the hash the
  // machine's report has (lib/fleet.ts), so a machine that takes the lead finds the same one there under any name.
  available: { name: string; login?: string | null; percent: number | null; resetsAt: string | null; closed: string | null }[];
  // What the operator listed, in order: "*" for every role, or a role's own list. Empty: the lead's own login.
  use: Record<string, string[]>;
  // What each role runs on now (null: the lead's own login), where a role is moving once it's free, and the roles no
  // subscription is open to, with why and until when.
  roles: Record<string, string | null>;
  moving: Record<string, string | null>;
  waiting: Record<string, { why: string; until: string | null }>;
  // The roles on another model than their own for now (Opus, while the subscription has used up Fable's own limit):
  // the model and its name ("Opus"), until when, and why. Missing from a lead whose factory version doesn't fall back.
  models?: Record<string, { model: string; name?: string; until: string | null; why: string }>;
}
export interface TeamDoc extends TeamSettings {
  status: TeamState | null;
}

// `remote`: the address of the remote the team's checkout pushes to, as git has it (null: none).
export const settingsOf = (team: Team, factory: string, remote: string | null = null): TeamSettings => ({
  name: team.name,
  title: team.title,
  mode: team.mode,
  approval: team.approval,
  roles: Object.keys(team.roles),
  branch: team.branch,
  factory,
  operator: team.operator,
  repo: repoOfRemote(remote),
  minQueue: team.roles["innovator"] ? (team.roles["innovator"].minQueue ?? DEFAULT_MIN_QUEUE) : null,
  levels: LEVELS.length,
  whole: team.journeys.whole,
  ...(team.tasks.trail === undefined ? {} : { trail: team.tasks.trail }),
  publishedAt: new Date().toISOString(),
});

// The repository behind a git remote's address, fit to show anyone who can see the team: a GitHub remote, over https
// or ssh, as owner/name with its page; any other as its host and path, linked when it's on the web. Whatever the
// address carries besides (a user, a token, a query) is left out. A folder on the machine is no repository to show:
// its path names the operator's account there, so it's null, as no remote is.
export function repoOfRemote(remote: string | null | undefined): TeamRepo | null {
  const text = remote?.trim() ?? "";
  let host = "";
  let path = "";
  // The page's scheme, for an address on the web; null for ssh or git's own protocol.
  let web: string | null = null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return null;
    }
    if (url.protocol === "file:") return null;
    [host, path, web] = [url.host, url.pathname, url.protocol === "https:" || url.protocol === "http:" ? url.protocol : null];
  } else {
    // git's own short form, [user@]host:path.
    const short = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(\S+)$/.exec(text);
    if (!short) return null;
    [host, path] = [short[1] ?? "", short[2] ?? ""];
  }
  path = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  if (!host || !path) return null;
  const github = /^(?:www\.)?github\.com$/i.test(host) ? githubRepoOf(path) : null;
  if (github) return { name: github.full, url: `https://github.com/${github.full}` };
  return { name: `${host}/${path}`, url: web ? `${web}//${host}/${path}` : null };
}
