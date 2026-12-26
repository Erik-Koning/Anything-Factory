// The Macs a team runs on, as its page shows them and its actions judge them: the record each machine keeps of itself in
// the team's store (lib/tasks/on-team.ts), beside what its link reports here (lib/fleet.ts), for one linked to someone who
// runs the team. What each is and does, and whether something can be asked of it: if not, why, and what to run instead.
// Pure: the pages, the actions and the unit tests read it; server/macs.ts reads the two and asks.
import { machineSpentWords, machinesSpent } from "../../lib/budget.ts";
import { ONLINE_MIN, online } from "../../lib/fleet.ts";
import type { Control, Limits } from "../../lib/tasks/controls.ts";
import { macOpen, macsOf, type MacState, macWithdraws } from "../../lib/tasks/mac.ts";
import type { Task } from "../../lib/tasks/model.ts";
import { byNameNow, heardWords, isQuiet, NAME_KEPT_DAYS, oneMachine, type TeamMachine } from "../../lib/tasks/on-team.ts";
import { machineIn, type MachineSpend } from "../../lib/tasks/spend.ts";
import { githubRepoOf, readsOf } from "../../lib/tasks/start.ts";
import type { TeamDoc, TeamSubscriptions } from "../../lib/tasks/teams.ts";
import { hasSetup, macStanding, type OtherMac } from "../components/mac-standing.ts";
import { type InTheWay, UPDATE_FACTORY, waysOf } from "./machine-health.ts";
import type { Machine } from "./machines.ts";

// One machine of the team: its own record there, and its link here. One of the two is always there.
export interface OnTeam {
  record: TeamMachine | null;
  machine: Machine | null;
}
export const nameOf = ({ record, machine }: OnTeam): string => record?.name ?? machine?.name ?? "";
const recordsOf = (macs: readonly OnTeam[]): TeamMachine[] => macs.flatMap(({ record }) => record ?? []);
const reportOf = ({ machine }: OnTeam, team: string) => machine?.teams.find((t) => t.name === team) ?? null;

// Why something can't be asked now, in whole sentences, and what's run instead or first.
export interface NotNow {
  why: string;
  command?: string | null;
}

// Whether it leads: the machine the team's own report says does, or, before one says, by its record.
export function leads(team: TeamDoc, mac: OnTeam, macs: readonly OnTeam[]): boolean {
  const lead = team.status?.machines?.lead;
  return lead ? oneMachine(lead, nameOf(mac), recordsOf(macs)) : (mac.record?.part ?? reportOf(mac, team.name)?.part) === "lead";
}
export const leadOf = (team: TeamDoc, macs: readonly OnTeam[]): OnTeam | null => macs.find((mac) => leads(team, mac, macs)) ?? null;
const standsBy = (team: TeamDoc, mac: OnTeam, macs: readonly OnTeam[]): boolean =>
  (team.status?.machines?.may ?? []).some((name) => oneMachine(name, nameOf(mac), recordsOf(macs)));

const LEAD_OLD = "The team's lead has an older factory, which doesn't take this from here. Update it on that Mac, in the folder you installed it from:";

// Why a Mac of the team can't be asked a thing itself, or null.
function whyUnasked(mac: OnTeam): string | null {
  const name = nameOf(mac);
  const { machine } = mac;
  if (!machine) return `${name} isn't linked to this site by anyone who runs the team, so it can't be asked from here.`;
  if (!machine.projects) return `${name} hasn't been told that it may take work from here, which its operator says once, at its own terminal (a6g setup).`;
  return readsOf(machine.projects, "mac") ? null : `${name} has an older factory, which takes no such ask from here.`;
}
// The same with `there`: the command that does it at its own terminal.
function unasked(mac: OnTeam, there: string): NotNow | null {
  const why = whyUnasked(mac);
  return why ? { why: `${why} On it, this does the same:`, command: there } : null;
}

export const noLeave = (team: TeamDoc, mac: OnTeam, macs: readonly OnTeam[]): NotNow | null =>
  leads(team, mac, macs)
    ? { why: `${nameOf(mac)} leads the team, and a team can't do without its lead. Make another Mac its lead first, or stop the team.` }
    : unasked(mac, `a6g unregister ${team.name}`);

// When a Mac was last heard from, by its record or its link, whichever is later.
export const seenAt = ({ record, machine }: OnTeam): string | null =>
  [record?.seen, machine?.at]
    .filter((at) => typeof at === "string")
    .sort()
    .at(-1) ?? null;
// How long nobody has heard from a Mac that may be gone for good, in words; null for one heard from within a day, which is
// asked to leave.
export function goneWords(mac: OnTeam, now = Date.now()): string | null {
  const seen = seenAt(mac);
  return mac.record && seen !== null && isQuiet({ seen }, now) ? heardWords({ seen }, now) : null;
}

// A Mac the team's rules don't name as one that may lead is put in them by the lead first (lib/commands/name-lead.ts), which
// takes one that's linked and reports.
export function noLead(team: TeamDoc, mac: OnTeam, macs: readonly OnTeam[], now = Date.now()): NotNow | null {
  const name = nameOf(mac);
  const rules = team.status?.machines;
  if (leads(team, mac, macs)) return { why: `${name} leads the team already.` };
  if (!rules) return { why: LEAD_OLD, command: UPDATE_FACTORY };
  if (standsBy(team, mac, macs)) return unasked(mac, `a6g start ${team.name} --take-over`);
  const lead = leadOf(team, macs)?.machine ?? null;
  const why =
    whyUnasked(mac) ??
    (lead && online(lead, now)
      ? null
      : `${rules.lead}, which leads the team, puts that in when it's asked from here, and ${lead ? "isn't reporting now" : "isn't linked to this site by anyone who runs the team"}.`);
  if (!why) return null;
  const [named = rules.lead, ...others] = rules.may.length ? rules.may : [rules.lead];
  const tasks = `${rules.named ? "" : `"lead": "${named}", `}"standby": ${JSON.stringify([...others, name])}`;
  return {
    why: `The team's rules say who may lead it, and ${name} isn't among them. ${why} By hand: in the team's .a6g/team.json, put ${tasks} in "tasks" and commit that; then, in the team's checkout on each of its Macs:`,
    command: "a6g register",
  };
}

// What a Mac runs on, and what may be chosen there: the lead's is in the team's own report, another's in its record.
export const subscriptionsThere = (team: TeamDoc, mac: OnTeam, macs: readonly OnTeam[]): TeamSubscriptions | null =>
  (leads(team, mac, macs) ? team.status?.subscriptions : mac.record?.subscriptions) ?? null;
export function noSubscriptions(team: TeamDoc, mac: OnTeam, macs: readonly OnTeam[]): NotNow | null {
  const name = nameOf(mac);
  const there = `a6g subscriptions use ${team.name} <name>[,<name>…]`;
  if (!leads(team, mac, macs)) {
    if (!team.status?.machines) return { why: LEAD_OLD, command: UPDATE_FACTORY };
    if (!mac.machine)
      return {
        why: `${name} isn't linked to this site by anyone who runs the team, so its subscriptions are chosen on it, in the order it takes them:`,
        command: there,
      };
  }
  return subscriptionsThere(team, mac, macs)
    ? null
    : {
        why: `${name} doesn't say which subscriptions it has: its factory is an older one. They're chosen on it, in the order it takes them:`,
        command: there,
      };
}

// Its lead writes the limit down, and the Mac itself starts nobody past it.
export function noLimit(team: TeamDoc, mac: OnTeam): NotNow | null {
  if (!team.status?.machines) return { why: LEAD_OLD, command: UPDATE_FACTORY };
  const factory = mac.record?.factory ?? mac.machine?.factory ?? null;
  return factory === null || hasSetup(factory)
    ? null
    : {
        why: `${nameOf(mac)} has an older factory (${factory}), which wouldn't hold to a limit of its own. Update it there, in the folder you installed it from:`,
        command: UPDATE_FACTORY,
      };
}

// --- Another Mac ---------------------------------------------------------------------------------------------------------

const OFF_SITE: NotNow = {
  why: "The team is off this site, so no Mac leads it. On the Mac that led it, in the team's checkout, this puts it back:",
  command: "a6g register",
};
// What another Mac would get the team's code from, and what the lead does about it first; or why none can be put on it.
export interface JoinsFrom {
  repo: string;
  branch: string;
  lead: string;
  // Its lead names itself in the team's rules first, and the team begins to push all it does.
  first: boolean;
  // That waits for the lead, which isn't reporting now.
  waits: boolean;
}
// `off`: the team is off the site, deleted or taken off (views.ts offSite), and no Mac leads it.
export function joinsFrom(team: TeamDoc, macs: readonly OnTeam[], off = false, now = Date.now()): JoinsFrom | NotNow {
  const rules = team.status?.machines;
  if (off) return OFF_SITE;
  if (!rules)
    return {
      why: "Another Mac can be put on the team from here once its lead has the factory version that sees to it. Update it on that Mac, in the folder you installed it from:",
      command: UPDATE_FACTORY,
    };
  const on = team.repo?.url?.startsWith("https://github.com/") ? githubRepoOf(team.repo.name) : null;
  if (!rules.pushes || !team.repo)
    return {
      why: `The team pushes its work nowhere, so another Mac couldn't get it. Give it a repository on GitHub: in .a6g/team.json, name the remote ("push": {"remote": "origin"}) and commit that; then, in the team's checkout on ${rules.lead}:`,
      command: "a6g register",
    };
  if (!on) return { why: `Another Mac gets the team's code from GitHub, and this team's repository isn't there: it's ${team.repo.name}.` };
  const lead = leadOf(team, macs)?.machine ?? null;
  if (!rules.named && !lead)
    return {
      why: `${rules.lead} leads the team, and writes itself into the team's rules as its lead before another Mac can join. It isn't linked to this site by anyone who runs the team, so it couldn't tell that the ask is yours. On it:`,
      command: "a6g connect app",
    };
  return { repo: on.full, branch: team.branch, lead: rules.lead, first: !rules.named, waits: !rules.named && lead !== null && !online(lead, now) };
}

// Whether a repository is the GitHub account's own: another's code runs on a Mac only once its person says so.
export const ownRepo = (repo: string, github: string | null): boolean => repo.split("/")[0]?.toLowerCase() === github?.toLowerCase();

// A Mac of the person's that can be asked, as the page hands it to the form.
export interface JoinMac {
  id: string;
  name: string;
  up: boolean;
  dir: string;
  // The GitHub account it clones with (null: none).
  github: string | null;
  // The teams it runs already, by name.
  teams: string[];
  // What it would stop on now, as it stood at its last report.
  trouble: InTheWay[];
}
// Every Mac of `machines` that isn't on the team, and hasn't been asked to join it: those that can be asked, the likeliest
// first, and those that can't, each with why.
export function joining(
  machines: readonly Machine[],
  macs: readonly OnTeam[],
  asks: readonly MacState[],
  now = Date.now()
): { able: JoinMac[]; others: OtherMac[]; asked: string[] } {
  const on = new Set(macs.flatMap(({ machine }) => machine?.id ?? []));
  const open = new Set(asks.filter((state) => state.ask.do === "join" && macOpen(state)).map((state) => state.ask.machine));
  const able: JoinMac[] = [];
  const others: OtherMac[] = [];
  for (const machine of machines.filter(({ id }) => !on.has(id) && !open.has(id))) {
    const up = online(machine, now);
    const said = macStanding(machine, up);
    // It starts projects, and its factory is from before a Mac could be put on a team from here.
    const standing = (said === "ready" || said === "quiet") && !readsOf(machine.projects, "mac") ? "old" : said;
    const { asks: unseen, starts } = waysOf(machine.health);
    if (standing === "ready" || standing === "quiet") {
      const github = machine.projects?.github ?? null;
      const namesake = recordsOf(macs).find((m) => m.name === machine.name && now - Date.parse(m.seen) < NAME_KEPT_DAYS * 86_400_000);
      able.push({
        id: machine.id,
        name: machine.name,
        up,
        dir: machine.projects?.dir ?? "",
        github,
        teams: machine.teams.map((team) => team.name),
        trouble: [
          ...(up ? starts.filter(({ command }) => github || command !== "gh auth login") : []),
          ...(github ? [] : [{ said: "It isn't signed in to GitHub, where it gets the team's code.", command: "gh auth login" }]),
          ...(namesake
            ? [
                {
                  said: `Another Mac of the team is called ${machine.name} (${heardWords(namesake, now)}), and two can't share a name. Give this one another:`,
                  command: "a6g connect mongo --machine <name>",
                },
              ]
            : []),
        ],
      });
    } else
      others.push({
        id: machine.id,
        name: machine.name,
        standing,
        up,
        factory: machine.factory,
        database: machine.teams.some((team) => team.store === "mongo"),
        way: unseen,
      });
  }
  const upFirst = (a: { up: boolean; name: string }, b: { up: boolean; name: string }): number =>
    Number(b.up) - Number(a.up) || a.name.localeCompare(b.name);
  return {
    able: able.sort((a, b) => Number(b.up) - Number(a.up) || a.trouble.length - b.trouble.length || a.name.localeCompare(b.name)),
    others: others.sort(upFirst),
    asked: machines.filter(({ id }) => open.has(id)).map(({ name }) => name),
  };
}

// --- The panel -------------------------------------------------------------------------------------------------------------

// How long what became of an ask stays on the team's page: long enough to be read once it's done, and for one that
// stopped, long enough to be put right.
const DONE_HOURS = 24;
const STOPPED_DAYS = 7;
export function shownAsks(controls: readonly Control[], macs: readonly OnTeam[], team: TeamDoc, now = Date.now()): MacState[] {
  return macsOf(controls, now).filter((state) => {
    if (state.withdrawn) return false;
    const since = now - Date.parse(state.at);
    const leaves = state.ask.do === "leave" && state.step !== "done" && state.step !== "refused" && state.step !== "expired";
    // One that stopped as it left starts nobody (lib/macs.ts staysOn), however long ago that was; and one that isn't on the
    // team or linked any more says nothing further.
    if (leaves && macs.some(({ machine }) => machine?.id === state.ask.machine)) return true;
    if (macOpen(state) && !(leaves && since >= STOPPED_DAYS * 86_400_000)) return true;
    if (since >= (state.step === "done" ? DONE_HOURS * 3_600_000 : STOPPED_DAYS * 86_400_000)) return false;
    // What the Mac's own line says already, whoever saw to it (one that stopped here may be carried through at its terminal).
    const mac = macs.find(({ machine }) => machine?.id === state.ask.machine);
    if (state.ask.do === "join") return !mac?.record || mac.record.since < state.asked;
    if (state.ask.do === "lead") return !mac || !leads(team, mac, macs);
    return state.step === "done" ? !mac : Boolean(mac);
  });
}

export type Part = "leads" | "stands by" | "builds";
export interface MacRow {
  // The app's id for it, which an ask is addressed to: null for one that isn't linked.
  id: string | null;
  name: string;
  part: Part;
  // The lead lets it lead first, in the team's rules.
  named: boolean;
  // When it was last heard from, and whether that's longer ago than a Mac that's on leaves between two reports.
  seen: string | null;
  quiet: boolean;
  // How long, once it may be gone for good, and it isn't the lead.
  gone: string | null;
  factory: string | null;
  // The members at work there, by role, and the tasks they hold.
  members: [string, number][];
  tasks: { id: string; title: string }[];
  spent: MachineSpend | null;
  limit: { daily: number | null; weekly: number | null } | null;
  // It has spent what the team may there, and until when it starts nobody, in words.
  full: string | null;
  subscriptions: TeamSubscriptions | null;
  // What it was asked last, while that's still worth saying.
  ask: MacState | null;
  no: { subscriptions: NotNow | null; limit: NotNow | null; lead: NotNow | null; leave: NotNow | null };
}

const PARTS: Part[] = ["leads", "stands by", "builds"];
export function macRows(
  {
    team,
    macs,
    tasks,
    controls,
    limits,
    off = false,
  }: { team: TeamDoc; macs: readonly OnTeam[]; tasks: readonly Task[]; controls: readonly Control[]; limits: Limits | null; off?: boolean },
  now = Date.now()
): MacRow[] {
  const records = recordsOf(macs);
  const spend = team.status?.spend ?? null;
  const full = machinesSpent(limits, spend);
  const caps = byNameNow(limits?.machines ?? {}, records);
  const asks = shownAsks(controls, macs, team, now);
  const stopped = team.status?.state === "paused";
  return macs
    .map((mac): MacRow => {
      const name = nameOf(mac);
      const lead = leads(team, mac, macs);
      const report = reportOf(mac, team.name);
      const seen = seenAt(mac);
      const quiet = seen === null || now - Date.parse(seen) >= ONLINE_MIN * 60_000;
      // The lead's members are in the team's report; another's in its own, when it's linked.
      const members = quiet || stopped ? {} : ((lead ? team.status?.members : report?.members) ?? {});
      const ask = asks.find(({ ask: its }) => its.machine === mac.machine?.id) ?? null;
      const no = {
        subscriptions: noSubscriptions(team, mac, macs),
        limit: noLimit(team, mac),
        lead: off && !lead ? OFF_SITE : (noLead(team, mac, macs, now) ?? busyWith(ask)),
        leave: noLeave(team, mac, macs) ?? busyWith(ask, true),
      };
      const [, spent] = machineIn(spend?.machines, name) ?? [];
      return {
        id: mac.machine?.id ?? null,
        name,
        part: lead ? "leads" : standsBy(team, mac, macs) ? "stands by" : "builds",
        named: lead || standsBy(team, mac, macs),
        seen,
        quiet,
        gone: lead ? null : goneWords(mac, now),
        factory: mac.record?.factory ?? mac.machine?.factory ?? null,
        members: Object.entries(members).filter(([, n]) => n > 0),
        tasks: tasks
          .filter((t) => t.status === "building" && t.claim && Date.parse(t.claim.until) > now && oneMachine(t.claim.machine, name, records))
          .map(({ id, title }) => ({ id, title })),
        spent: spent ?? null,
        limit: caps[name] ?? null,
        full: full[name] ? `${machineSpentWords(name, full[name]).replace(/^t/, "T")}.` : null,
        subscriptions: subscriptionsThere(team, mac, macs),
        ask,
        no,
      };
    })
    .sort((a, b) => PARTS.indexOf(a.part) - PARTS.indexOf(b.part) || a.name.localeCompare(b.name));
}
// The asks of Macs that aren't on the team: those joining it, and those that left.
export const askedApart = (controls: readonly Control[], macs: readonly OnTeam[], team: TeamDoc, now = Date.now()): MacState[] =>
  shownAsks(controls, macs, team, now).filter(({ ask }) => !macs.some(({ machine }) => machine?.id === ask.machine));

// What an ask of a Mac to do `what` would do now, while an earlier one is being carried out there: null when it may be
// asked. Those who finish their work there can still be told to stop.
export function busyWith(state: MacState | null, stopsNow = false): NotNow | null {
  if (!state || !macOpen(state) || (stopsNow && state.ask.do === "leave" && state.ask.stop === "finish")) return null;
  const { do: what, name } = state.ask;
  return {
    why: `${name} was asked to ${what === "join" ? "join the team" : what === "lead" ? "take the lead" : "leave the team"} already, and isn't done: ${macWithdraws(state) ? "withdraw that first, or ask this once it's over" : "this can be asked once that's over"}.`,
  };
}
