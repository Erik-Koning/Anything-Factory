// The machines a team runs on. Each says so itself in the team's shared store: one record per machine, by its id, which a
// rename doesn't change (lib/machine.ts), written when it registers and at every full run of its watchdog, and taken away
// when it unregisters (lib/on-team.ts). Types and judgments only, so the web app reads them as the CLI does.
//
// A record is a machine's own word, and an older factory writes none: what isn't there says nothing, and refuses nothing.
import type { Lease } from "./lead.ts";
import type { TeamSubscriptions } from "./teams.ts";

export interface TeamMachine {
  team: string;
  // The machine's id.
  machine: string;
  // What it's called now, and the names it had whose work is still its own on this team.
  name: string;
  formerly: string[];
  // The lead runs the planner, the reviews and the merge queue; a worker builds, or stands by.
  part: "lead" | "worker";
  // Since when it has had that part, and when it was last heard from, both by its own clock.
  since: string;
  seen: string;
  factory: string;
  // What the machine itself is called, which a copy of its ~/.a6g doesn't change; missing in records from before 0.10.0.
  host?: string;
  // The subscriptions there, and which of them the team runs on there. A machine whose record has them takes the ones asked
  // for it by itself (controls.ts SubscriptionsAsk.machine).
  subscriptions?: TeamSubscriptions;
}

export interface MachinesStore {
  // Empty, too, where this database user may not read them.
  all(): Promise<TeamMachine[]>;
  put(machine: TeamMachine): Promise<void>;
  remove(machine: string): Promise<void>;
}

// A name is a machine's own for this long after it was last heard from; then another may have it.
export const NAME_KEPT_DAYS = 30;
// Quiet for longer than this, a machine is said to be: its watchdog writes every five minutes.
export const QUIET_HOURS = 24;

const HOUR = 3_600_000;
// Two that wrote one record within this long are both running.
const AT_ONCE_MIN = 15;
const quietMs = (machine: Pick<TeamMachine, "seen">, now: number): number => Math.max(0, now - (Date.parse(machine.seen) || 0));
export const isQuiet = (machine: Pick<TeamMachine, "seen">, now: number): boolean => quietMs(machine, now) > QUIET_HOURS * HOUR;

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;
// "heard from 4 minutes ago", or "not heard from for 3 days" once that's worth knowing.
export function heardWords(machine: Pick<TeamMachine, "seen">, now: number): string {
  const minutes = Math.floor(quietMs(machine, now) / 60_000);
  const long =
    minutes < 60 ? count(minutes, "minute") : minutes < 48 * 60 ? count(Math.floor(minutes / 60), "hour") : count(Math.floor(minutes / 1440), "day");
  return isQuiet(machine, now) ? `not heard from for ${long}` : `heard from ${long} ago`;
}

// Why a machine can't be taken off the team's list from elsewhere, or null: that's for one that's gone for good, since one
// that still runs puts itself back with its next record.
export function noForget(team: string, machine: TeamMachine, leads: boolean, now: number): string | null {
  if (leads) return `${machine.name} leads ${team}, and a team can't do without its lead. Make another machine its lead first.`;
  if (isQuiet(machine, now)) return null;
  return `${machine.name} was ${heardWords(machine, now)}, and only one that's been quiet for ${QUIET_HOURS} hours is taken off from elsewhere. On it: a6g unregister ${team}`;
}

export type Named = Pick<TeamMachine, "machine" | "name">;
const others = (machines: readonly TeamMachine[], me: Pick<Named, "machine">): TeamMachine[] => machines.filter((m) => m.machine !== me.machine);

// The machine that has `me`'s name on the team, or had it: what it holds under that name is still its own. Null when the
// name is free there.
export const nameHolder = (machines: readonly TeamMachine[], me: Named, now: number): TeamMachine | null => {
  const near = others(machines, me).filter((m) => quietMs(m, now) < NAME_KEPT_DAYS * 24 * HOUR);
  return near.find((m) => m.name === me.name) ?? near.find((m) => m.formerly.includes(me.name)) ?? null;
};
// This machine's own record, where another one wrote it a moment ago: one that has its id, from a copy of its ~/.a6g.
// `wrote`: when this machine last wrote it itself, since a host's name can change.
export function twinOf(
  machines: readonly TeamMachine[],
  me: { machine: string; host: string; wrote: string | null },
  now: number
): (TeamMachine & { host: string }) | null {
  const { host, ...record } = machines.find((m) => m.machine === me.machine) ?? {};
  if (!("seen" in record) || !host || host === me.host || record.seen === me.wrote || quietMs(record, now) > AT_ONCE_MIN * 60_000) return null;
  return { ...record, host };
}
// The names other machines of the team have now: one this machine had before means the other there.
export const namesOfOthers = (machines: readonly TeamMachine[], me: Pick<Named, "machine">): string[] => others(machines, me).map((m) => m.name);

// The record of the machine called `name`: the one that has the name now, before one that had it.
const called = (name: string, machines: readonly TeamMachine[]): TeamMachine | null =>
  machines.find((m) => m.name === name) ?? machines.find((m) => m.formerly.includes(name)) ?? null;
// Whether two names are one machine's, as far as the records say.
export const oneMachine = (a: string, b: string, machines: readonly TeamMachine[]): boolean =>
  a === b || (called(a, machines) !== null && called(a, machines) === called(b, machines));

// What's kept by a machine's name, by the name it has now.
export const byNameNow = <T>(kept: Record<string, T>, machines: readonly TeamMachine[]): Record<string, T> =>
  Object.fromEntries(Object.entries(kept).map(([name, value]) => [called(name, machines)?.name ?? name, value]));

// Which machine leads a team, and what says so.
export interface TeamLead {
  name: string;
  // Its id, where it's on record.
  machine: string | null;
  // The lease (a team whose lead may change), team.json's tasks.lead, or, on a team that names none, its record.
  by: "lease" | "team.json" | "record";
  // Its record, or null.
  record: TeamMachine | null;
}
// Null when nothing says: a team that names no lead, with none on record. Where several are on record as the lead, it's
// the one that has been longest, before any that's quiet.
export function whoLeads(tasks: { lead: string | null }, machines: readonly TeamMachine[], lease: Lease | null = null, now = Date.now()): TeamLead | null {
  const held = lease && !lease.ended ? lease.machine : null;
  const named = held ?? tasks.lead;
  if (named) {
    const record = called(named, machines);
    return { name: record?.name ?? named, machine: record?.machine ?? null, by: held ? "lease" : "team.json", record };
  }
  const [first] = machines
    .filter((m) => m.part === "lead")
    .sort((a, b) => Number(isQuiet(a, now)) - Number(isQuiet(b, now)) || a.since.localeCompare(b.since) || a.machine.localeCompare(b.machine));
  return first ? { name: first.name, machine: first.machine, by: "record", record: first } : null;
}

// What's said of a team whose tasks.lead is a name that no machine on record has or had: its lead was renamed by a factory
// that kept no former names (before 0.9.1), or has none that writes a record. Null when one answers to it, when a lease
// says who leads, and for a store with no records.
export function leadUnanswered(
  team: string,
  tasks: { lead: string | null },
  machines: readonly TeamMachine[],
  lease: Lease | null = null,
  now = Date.now()
): string | null {
  const lead = whoLeads(tasks, machines, lease, now);
  if (!machines.length || lead?.by !== "team.json" || lead.record) return null;
  const names = machines.map((m) => m.name).sort();
  const on = names.length === 1 ? `only ${names[0]} is on it` : `${names.slice(0, -1).join(", ")} and ${names.at(-1)} are on it`;
  return (
    `team.json names ${lead.name} as ${team}'s lead (tasks.lead), and no machine on record answers to that name (${on}), so the team may have no lead. ` +
    `If ${lead.name} is called something else now, put that name there, commit it, and run a6g register on each machine. If not, it has an older factory: a6g upgrade ${team} there.`
  );
}

// --- Why a machine can't join as it asks, in words -------------------------------------------------------------------

// Another machine of the team has this one's name. `again`: the command that goes on once that's settled.
export function nameTakenWords(team: string, name: string, holder: TeamMachine, now: number): string {
  const has =
    holder.name === name
      ? `another machine of ${team} is called ${name} (${heardWords(holder, now)})`
      : `${name} is the name ${holder.name}, another machine of ${team}, had before (${heardWords(holder, now)}), and what's under it there is still that machine's`;
  return `${has}. Tasks, the lead and what was used are kept by a machine's name, so two can't share one`;
}

// Another machine has this one's id.
export const twinWords = (team: string, twin: TeamMachine & { host: string }, now: number): string =>
  `another Mac runs ${team} as this one does (its host is ${twin.host}, ${heardWords(twin, now)}): both have the id in ~/.a6g/machine.json, as when one was set up from a copy of the other. What each claims, leads and uses can't be told apart`;
export const TWIN_STEPS = [
  "On the one that's the copy: a6g watchdog remove, which stops what it does for its teams.",
  "To use that one as a Mac of its own: move its ~/.a6g out of the way, then a6g setup there.",
];

// Another machine leads a team that names no lead.
export function ledAlreadyWords(team: string, lead: TeamMachine, now: number): string {
  return `${lead.name} leads ${team} already (${heardWords(lead, now)}), and with two leads both would merge`;
}
// How this machine builds for it instead, and how it takes the lead, a step a line.
export const joinSteps = (team: string, lead: string): string[] => [
  `To build for it here: in the team's .a6g/team.json, name ${lead} as "lead" in tasks, set push (its machines share code through the remote), and commit that; then a6g register on ${lead}, and a6g register --worker here.`,
  `To lead it from here instead: a6g unregister ${team} on ${lead} first.`,
  `If ${lead} is gone for good: a6g register --force here.`,
];
