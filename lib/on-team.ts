// This machine on the teams it runs (lib/tasks/on-team.ts has what the records say): it keeps its own record in each
// team's shared store, and before it registers, starts or takes another name, it looks whether another machine of the
// team has that name, or leads the team already. Two that share a name would overwrite each other's use and hold each
// other's claims, and two leads would both merge.
//
// Nothing here stops a team: a store that can't be read, or a machine whose factory writes no record, says nothing.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { formerNames, machineId, machineName, namesTaken } from "./machine.ts";
import { PACKAGE, type RegistryEntry } from "./paths.ts";
import type { Team } from "./config.ts";
import { subscriptionsView } from "./steer.ts";
import { notAllowed } from "./tasks/mongo.ts";
import {
  isQuiet,
  joinSteps,
  leadUnanswered,
  ledAlreadyWords,
  nameHolder,
  namesOfOthers,
  nameTakenWords,
  type TeamLead,
  type TeamMachine,
  TWIN_STEPS,
  twinOf,
  twinWords,
  whoLeads,
} from "./tasks/on-team.ts";
import { openStore, type Store } from "./tasks/store.ts";
import { readJson, writeJson } from "./util.ts";

type Shared = Pick<Team, "name" | "tasks">;
type Part = TeamMachine["part"];

// When this machine last wrote its record, and whether another one with its id has since (tasks/on-team.ts twinOf).
const wroteFile = (run: string): string => join(run, "on-team.json");
const twinHere = (all: readonly TeamMachine[], run: string, now: number): ReturnType<typeof twinOf> =>
  twinOf(all, { machine: machineId(), host: hostname(), wrote: readJson<{ at?: string }>(wroteFile(run), {}).at ?? null }, now);

// Writes this machine's record, and notes which of the names it had are another's there now. Resolves to every machine
// on record, this one with them; null for a store no other machine shares. A record another machine is writing as this one
// is left as it is.
export async function keepRecord(
  store: Store,
  team: string,
  run: string,
  part: Part,
  now = new Date(),
  subscriptions: TeamMachine["subscriptions"] = undefined
): Promise<TeamMachine[] | null> {
  if (!store.machines) return null;
  const all = await store.machines.all();
  if (twinHere(all, run, now.getTime())) return all;
  const machine = machineId();
  namesTaken(team, namesOfOthers(all, { machine }));
  const at = now.toISOString();
  const was = all.find((m) => m.machine === machine);
  const mine: TeamMachine = {
    ...{ team, machine, name: machineName(), formerly: formerNames(team), part },
    ...{ since: was?.part === part ? was.since : at, seen: at, factory: PACKAGE.version, host: hostname() },
    ...(subscriptions ? { subscriptions } : {}),
  };
  // Before the record itself: stopped between the two, it doesn't take its own for another's.
  mkdirSync(run, { recursive: true });
  writeJson(wroteFile(run), { at });
  await store.machines.put(mine);
  return [...all.filter((m) => m !== was), mine];
}

// That no machine on record answers to the team's tasks.lead, as this machine last read the records: kept in the run
// folder for a6g status and a6g doctor, which reads no store.
const leadFile = (run: string): string => join(run, "lead-unanswered");
export async function noteLead(store: Store, team: Shared, run: string, machines: TeamMachine[] | null): Promise<void> {
  const says = machines && leadUnanswered(team.name, team.tasks, machines, (await store.lead?.read()) ?? null);
  if (says) writeFileSync(leadFile(run), `${says}\n`);
  else rmSync(leadFile(run), { force: true });
}
export const leadTrouble = (run: string): string | null => (existsSync(leadFile(run)) ? readFileSync(leadFile(run), "utf8").trim() || null : null);

// Which machine leads a team, and what says so (its lease, team.json or the record), as its store has it now; null when
// nothing does.
export const leadOfTeam = async (store: Store, tasks: Pick<Team["tasks"], "lead">): Promise<TeamLead | null> =>
  whoLeads(tasks, (await store.machines?.all()) ?? [], (await store.lead?.read()) ?? null);

// What's on record against this machine on a team as it asks: under `name`, and with its `part`.
export interface InTheWay {
  machine: TeamMachine;
  why: string;
  // What to do about it, a step a line.
  steps: string[];
}
async function against(store: Store, team: Shared, run: string, part: Part, name = machineName(), now = Date.now()): Promise<InTheWay | null> {
  const all = (await store.machines?.all()) ?? [];
  const twin = twinHere(all, run, now);
  if (twin) return { machine: twin, why: twinWords(team.name, twin, now), steps: TWIN_STEPS };
  const me = { machine: machineId(), name };
  const holder = nameHolder(all, me, now);
  if (holder)
    return {
      machine: holder,
      why: nameTakenWords(team.name, name, holder, now),
      steps: [
        `Give this one a name of its own (a6g connect mongo --machine <name>), then go on.`,
        `If that was this machine before it was set up again, or it's gone for good: a6g register --force here takes the name over.`,
      ],
    };
  // A team that names its lead settles who that is by its team.json and its lease (lib/takeover.ts).
  if (team.tasks.lead !== null || part !== "lead") return null;
  // This machine, asking now, isn't quiet, whenever it last wrote.
  const here = all.map((m) => (m.machine === me.machine ? { ...m, seen: new Date(now).toISOString() } : m));
  const lead = whoLeads(team.tasks, here, (await store.lead?.read()) ?? null, now);
  if (!lead?.record || lead.machine === me.machine) return null;
  return { machine: lead.record, why: ledAlreadyWords(team.name, lead.record, now), steps: joinSteps(team.name, lead.name) };
}

async function withStore<T>(team: Shared, run: string, use: (store: Store) => Promise<T>): Promise<T | null> {
  if (team.tasks.store !== "mongo") return null;
  const store = await openStore(team, run);
  try {
    return await use(store);
  } finally {
    await store.close();
  }
}

// Why this machine can't run the team like that, or null, as when the store can't be read.
export async function inTheWay(team: Shared, run: string, part: Part): Promise<InTheWay | null> {
  try {
    return await withStore(team, run, (store) => against(store, team, run, part));
  } catch {
    return null;
  }
}
// The same of a name this machine would take, on a team it runs.
export const nameInTheWay = (team: Shared, run: string, name: string): Promise<InTheWay | null> =>
  withStore(team, run, (store) => against(store, team, run, "worker", name));
export const inTheWayWords = ({ why, steps }: InTheWay): string => `${why}.\n${steps.map((step) => `  - ${step}`).join("\n")}`;

// The operator said the machine in the way is gone (a6g register --force): its record goes.
export const takeOffRecord = (team: Shared, run: string, machine: TeamMachine): Promise<unknown> =>
  withStore(team, run, async (store) => store.machines?.remove(machine.machine));

interface Says {
  log(text: string): void;
  alert(kind: string, text: string): Promise<void>;
  once(name: string, minutes: number): boolean;
}
// The watchdog, at every full run: this machine's record; and where another machine that's running has its name, or leads
// the same team, the operator hears of it once a day. Neither is stopped: which one is to go is theirs to say.
export async function sayOnTeam(entry: RegistryEntry, { log, alert, once }: Says): Promise<void> {
  const { tasks } = entry;
  if (!tasks) return;
  const team = { name: entry.name, tasks };
  const part: Part = entry.worker ? "worker" : "lead";
  try {
    await withStore(team, entry.run, async (store) => {
      const all = await keepRecord(store, entry.name, entry.run, part, new Date(), subscriptionsView(entry));
      if (!all) return;
      await noteLead(store, team, entry.run, all);
      const found = await against(store, team, entry.run, part);
      if (!found || isQuiet(found.machine, Date.now()) || !once("on-team", 24 * 60)) return;
      log(`${found.why}. ${found.steps.join(" ")}`);
      await alert("on-team", inTheWayWords(found));
    });
  } catch (error) {
    // The run itself says when the store can't be reached.
    if (notAllowed(error) && once("on-team-unwritten", Infinity))
      log(
        `this machine's database user may not write which machines run the team (the collection "machines"), so two leads or two machines with one name go unnoticed: let it write there`
      );
  }
}
