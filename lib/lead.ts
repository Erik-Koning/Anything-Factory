// The team's lead, for a team that names machines to stand by (team.json tasks.standby): what this machine knows of the
// lease (lib/tasks/lead.ts), and the check that keeps an old lead from acting. A team that never named one has no lease:
// tasks.lead is the lead, as it always was. But a lease outlives the setting. It's in the store until the machine that
// has it lets it go (lib/takeover.ts letLeaseGo), so on any team with a tasks.lead the store is asked, whatever its file
// says by now: two checkouts of it needn't say the same.
//
// Two layers. A copy of the lease in the run folder, which the watchdog renews every minute, says who leads to whatever
// can't wait on the database: isLead, the guard. It's a minute old at worst while the watchdog runs, and as old as it
// likes on a Mac that slept. So whatever settles the team's work (the merge queue, the dispatcher, the watchdog, every
// write of the roles that run on the lead) also asks the store, at the moment it acts.
//
// A check and the act after it are two steps, and a machine can stop between them. What closes that gap is on the other
// side (lib/takeover.ts): a new lead first makes the old one's writes fail by themselves, in the remote and in the store.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { isThisMachine, machineName, sameMachine } from "./machine.ts";
import { defaultRunDir, readRegistry, type RegistryEntry } from "./paths.ts";
import { ROLES, type Team } from "./config.ts";
import type { Lease } from "./tasks/lead.ts";
import { type Doc, Refused } from "./tasks/model.ts";
import type { Collection, Store } from "./tasks/store.ts";
import { readJson, writeJson } from "./util.ts";

type Tasks = Team["tasks"];
type Named = Pick<Team, "name" | "tasks">;

// The machines that may lead: the one team.json names, then those that stand by. Empty for a team that names none.
export const mayLead = (tasks: Tasks | undefined): string[] => (tasks?.lead && tasks.standby?.length ? [tasks.lead, ...tasks.standby] : []);
export const leased = (tasks: Tasks | undefined): boolean => mayLead(tasks).length > 0;

// What this machine last read of the lease. `ready`: it leads, and has finished taking over. `seen`: since when, by its
// own clock, it has read the same beat.
export interface LeaseCopy {
  lease: Lease;
  ready: boolean;
  seen: { beat: number; since: string };
}
const copyFile = (run: string): string => join(run, "lease.json");
export function leaseCopy(run: string): LeaseCopy | null {
  try {
    return readJson<LeaseCopy | null>(copyFile(run), null);
  } catch {
    return null;
  }
}
export function keepCopy(run: string, lease: Lease, ready: boolean, now = new Date()): LeaseCopy {
  const was = leaseCopy(run);
  const same = was !== null && was.lease.number === lease.number && was.seen.beat === lease.beat;
  const copy: LeaseCopy = { lease, ready, seen: same ? was.seen : { beat: lease.beat, since: now.toISOString() } };
  writeJson(copyFile(run), copy);
  return copy;
}

export const dropCopy = (run: string): void => rmSync(copyFile(run), { force: true });

// Whether this machine has the team's lease: also while it's still taking over, when its registry has it as a worker yet.
export const holdsLead = (entry: Pick<RegistryEntry, "name" | "run">): boolean => {
  const lease = leaseCopy(entry.run)?.lease;
  return lease !== undefined && !lease.released && isThisMachine(lease.machine, entry.name);
};

const runOf = (team: string): string => process.env.A6G_RUN || readRegistry(team)?.run || defaultRunDir(team);

// Whether the store may hold a lease of the team's, so that it's asked; and whether nothing here says there ever was
// one: then a store that can't be read changes nothing, as for a team that has none.
export const asksWhoLeads = (tasks: Tasks | undefined, run: string): boolean =>
  tasks?.store === "mongo" && (tasks.lead !== null || leaseCopy(run) !== null);
export const neverLeased = (tasks: Tasks | undefined, run: string): boolean => !leased(tasks) && leaseCopy(run) === null;
// The lease while one is in force: one that was let go says only which number it had got to.
export const inForce = (lease: Lease | null | undefined): Lease | null => (lease && !lease.ended ? lease : null);

// The machine that leads, as this one knows it.
const copyOf = (team: Named): LeaseCopy | null => (team.tasks.store === "mongo" ? leaseCopy(runOf(team.name)) : null);
export const leaderOf = (team: Named): string | null => copyOf(team)?.lease.machine ?? team.tasks.lead;
export function leadsHere(team: Named): boolean {
  const copy = copyOf(team);
  if (copy) return isThisMachine(copy.lease.machine, team.name) && copy.ready;
  return team.tasks.store !== "mongo" || team.tasks.lead === null || isThisMachine(team.tasks.lead, team.name);
}

// Whether a lease keeps this machine from leading, as far as it knows; a team that never had one is as it always was.
export const ledElsewhere = (team: Named): boolean => (leased(team.tasks) || copyOf(team) !== null) && !leadsHere(team);

// A team's first lease, which nobody held before: whoever has it leads from the start. Any other is taken over first,
// and the copy says whether that's done.
const isFirst = (lease: Lease): boolean => lease.by === "start" && lease.from === null;
export const isReady = (lease: Lease, copy: LeaseCopy | null): boolean =>
  copy?.lease.number === lease.number && sameMachine(copy.lease.machine, lease.machine) ? copy.ready : isFirst(lease);

// Why this machine isn't the lead that lease `number` made it, or null while it is. Number 0: it led without a lease,
// as tasks.lead.
export function notLeading(lease: Lease | null, number: number, team: string): string | null {
  const mine = isThisMachine(lease?.machine, team);
  if (mine && lease?.number === number) return null;
  if (number === 0 && (!inForce(lease) || (mine && lease && isFirst(lease)))) return null;
  if (!lease) return `the team's lease is gone from its store, so ${machineName()} can't tell that it leads`;
  return mine
    ? `${machineName()} stopped leading the team and took it over again since this began (lease ${lease.number}, not ${number})`
    : `${lease.machine} leads the team now (lease ${lease.number}, since ${lease.since.slice(0, 16).replace("T", " ")} UTC); ${machineName()} stood in as lease ${number}`;
}

// --- Writes that only the lead may make ------------------------------------------------------------------------------

// The teams this process acts for as their lead, each with the number of the lease it began under.
const acting = new Map<string, number>();
export const actAsLead = (team: string, number: number): void => void acting.set(team, number);

// Who runs only on the lead: everyone but the operator, and the roles that build on a branch of their own, whose claims
// are in the store and hold whichever machine leads.
function runsOnLead(): boolean {
  const role = process.env.A6G_ROLE;
  return Boolean(role) && !ROLES[role ?? ""]?.worktree && process.env.A6G_BASE !== "writes";
}

// The store as this process may use it: where it acts as the team's lead, each write asks first whether it still is.
export const fenced = (store: Store, team: Named, run: string): Store => {
  const number = acting.get(team.name);
  if (number !== undefined) return fence(store, number, team.name);
  return asksWhoLeads(team.tasks, run) && runsOnLead() ? fence(store, null, team.name, leased(team.tasks)) : store;
};

// `number`: the lease the writer began under; null for one that began now (a member's command). `needed`: the team names
// machines to stand by, so there's a lease or nobody leads.
export function fence(store: Store, number: number | null, team: string, needed = true): Store {
  const { lead } = store;
  if (!lead) return store;
  let mine = number;
  const hold = async (): Promise<void> => {
    const lease = await lead.read();
    mine ??= inForce(lease)?.number ?? 0;
    const nobody = needed && !inForce(lease) && !isThisMachine(lease?.machine, team);
    const why = nobody ? notLeading(null, -1, team) : notLeading(lease, mine, team);
    if (why) throw new Refused(`${why}. Nothing was changed: what the lead settles is that machine's now`);
  };
  const guarded = <T extends Doc>(c: Collection<T>): Collection<T> => ({
    all: c.all,
    get: c.get,
    create: async (fields) => (await hold(), c.create(fields)),
    createAs: async (id, fields) => (await hold(), c.createAs(id, fields)),
    replace: async (doc) => (await hold(), c.replace(doc)),
  });
  return {
    ...store,
    tasks: guarded(store.tasks),
    requests: guarded(store.requests),
    stakeholders: guarded(store.stakeholders),
    cycles: guarded(store.cycles),
    controls: guarded(store.controls),
    decisions: guarded(store.decisions),
    publish: async (settings) => (await hold(), store.publish(settings)),
    report: async (state) => (await hold(), store.report(state)),
  };
}

// --- Holding the lead through one piece of work ----------------------------------------------------------------------

export interface LeadHold {
  number: number;
  // Asks the store again: why this machine no longer leads, or null while it does. `elsewhere`: another lease is in
  // force, so it certainly doesn't; without it, that can't be told.
  lost(): Promise<{ why: string; elsewhere: boolean } | null>;
}

// The lease in force, or the first one, which only the machine team.json names in tasks.lead ever takes by itself, and
// only where it names others to stand by; anyone's after that is taken over. The first isn't always the first there
// was. Where this machine has seen another lead since, or another has answered what the operator asked, the store has
// lost the lease (put back from a backup of its own, or tidied by hand), and this one counts on from there and says whom
// it's `from`, so it's taken over like any other.
export async function firstLease(store: Store, team: Named): Promise<Lease | null> {
  const { lead } = store;
  if (!lead) return null;
  const now = await lead.read();
  const me = machineName();
  if (inForce(now) || !leased(team.tasks) || !isThisMachine(team.tasks.lead, team.name)) return inForce(now);
  const at = new Date().toISOString();
  const copy = now ? null : leaseCopy(runOf(team.name));
  const last = now ?? copy?.lease ?? null;
  let from = last && !isThisMachine(last.machine, team.name) ? last.machine : copy && !copy.ready ? (last?.from ?? me) : null;
  if (!now) from ??= await answeredElsewhere(store, team.name);
  const number = now && from === null ? now.number : (last?.number ?? 0) + 1;
  const first: Lease = { number, machine: me, beat: (now?.beat ?? 0) + 1, at, since: at, by: "start", from };
  return (await lead.swap(first, now)) ? first : inForce(await lead.read());
}
// The machine that last said how something the operator asked for went, where that's another than this one.
async function answeredElsewhere(store: Store, team: string): Promise<string | null> {
  const by = (await store.controls.all()).findLast((c) => c.kind === "acted")?.by.replace(/^machine:/, "");
  return by && !isThisMachine(by, team) ? by : null;
}

// Begins work that only the lead does: null for a team on one machine, or why this one can't.
export async function holdLead(team: Named, open: () => Promise<Store>): Promise<LeadHold | string | null> {
  const run = runOf(team.name);
  if (!asksWhoLeads(team.tasks, run)) return null;
  const never = neverLeased(team.tasks, run);
  const read = async (first: boolean): Promise<Lease | null> => {
    const store = await open();
    try {
      return first ? await firstLease(store, team) : ((await store.lead?.read()) ?? null);
    } finally {
      await store.close();
    }
  };
  let lease: Lease | null = null;
  try {
    lease = await read(true);
  } catch (error) {
    if (!never)
      return `the team's store couldn't be read (${(error as Error).message.split("\n")[0] ?? ""}), so it isn't known whether ${machineName()} still leads the team`;
  }
  if (lease && !isThisMachine(lease.machine, team.name)) return `${lease.machine} leads the team now (lease ${lease.number}); this is ${machineName()}`;
  if (lease && !isReady(lease, leaseCopy(run)))
    return `${machineName()} holds the lead (lease ${lease.number}) and hasn't finished taking over: its watchdog goes on with that, and a6g status says what it waits for`;
  if (!lease && leased(team.tasks)) return `no machine leads the team yet: a6g register it on ${team.tasks.lead}, whose lease is the first`;
  const number = lease?.number ?? 0;
  actAsLead(team.name, number);
  return {
    number,
    lost: async () => {
      let now: Lease | null;
      try {
        now = await read(false);
      } catch (error) {
        if (never && !number) return null;
        const said = (error as Error).message.split("\n")[0] ?? "";
        return { why: `the team's store couldn't be read (${said}), so it isn't known whether this machine still leads the team`, elsewhere: false };
      }
      const why = notLeading(now, number, team.name);
      return why === null ? null : { why, elsewhere: inForce(now) !== null };
    },
  };
}
