// The asks to start a team (lib/tasks/start.ts) as the pages show them: each one's newest ask and where the machine it
// names has got with it. An ask is a control under the new team's name, by the admin who made it; the machine answers
// with one control per step. The page that asks is app/new; the Teams page shows them until the team has published its
// settings, and for a fortnight after one stopped, so its reason can be read.
import { type Control, startOf, type StartState } from "../../lib/tasks/controls.ts";
import { START_EXPIRES_HOURS, START_TEAM, startEnded } from "../../lib/tasks/start.ts";
import { graphDb } from "./db.ts";
import { startFromWeb } from "./factory.ts";
import { waysOf } from "./machine-health.ts";
import { type Machine, stillLinked } from "./machines.ts";

export interface Start extends StartState {
  team: string;
}

// How long one that ended (or was dropped) stays on the Teams page, and how many may be open on one person's machines.
export const SHOWN_DAYS = 14;
export const OPEN_STARTS = 3;
export const STARTS_A_DAY = 10;

const numbered = (id: string): number => Number(/^k(\d+)$/.exec(id)?.[1] ?? 0);

// Every ask that still says something: under way, waiting, or over (ended, dropped or lost) within SHOWN_DAYS. `published` are the teams
// that have their own card by now; one of those that started is left to it. One that stopped stays, registered or not: its
// start hasn't ended, and what's left of it is only said here. Its machine says it started once it runs, whoever
// finished it (lib/orders.ts takeOrders). Newest first.
export async function starts(published: ReadonlySet<string>, now = Date.now()): Promise<Start[]> {
  const shown = (await readStarts({}, now)).filter((start) => {
    if (start.step === "started" && published.has(start.team)) return false;
    return startOpen(start) || now - Date.parse(start.at) <= SHOWN_DAYS * 86_400_000;
  });
  return shown.sort((a, b) => b.asked.localeCompare(a.asked));
}

// The newest ask under each team's name, of the controls `which` picks, with where it stands: withdrawn ones left out.
async function readStarts(which: Record<string, unknown>, now: number): Promise<Start[]> {
  const rows = await graphDb()
    .collection("controls")
    .find({ ...which, kind: { $in: ["start", "starting", "stop-start"] } })
    .toArray();
  const byTeam = new Map<string, Control[]>();
  for (const { _id: _ignored, ...doc } of rows) {
    const control = doc as unknown as Control;
    if (!START_TEAM.test(control.team)) continue;
    byTeam.set(control.team, [...(byTeam.get(control.team) ?? []), control]);
  }
  const found = [...byTeam].flatMap(([team, controls]): Start[] => {
    const state = startOf(
      controls.sort((a, b) => numbered(a.id) - numbered(b.id)),
      now
    );
    return state ? [{ ...state, team }] : [];
  });
  // One whose machine isn't linked any more is over: it won't see the ask, or say another step.
  const open = found.filter(startOpen);
  if (!open.length) return found;
  const linked = await stillLinked(
    open.map((start) => start.ask.machine),
    new Date(now)
  );
  return found.map((start) => (startOpen(start) && !linked.has(start.ask.machine) ? { ...start, lost: "unlinked" as const } : start));
}

// The asks with anything new since `since` (ISO), each with where it stands, for the notifier (notifier.ts): those with a
// step written since, or asked within the day before it, which may have expired since with nothing written. Each such
// team's every ask and step is read, as its newest step may answer an older ask.
export async function startsChangedSince(since: string, now = Date.now()): Promise<Start[]> {
  const from = new Date(Date.parse(since) - START_EXPIRES_HOURS * 3_600_000).toISOString();
  const teams = (
    await graphDb()
      .collection("controls")
      .distinct("team", { kind: { $in: ["start", "starting"] }, at: { $gte: from } })
  ).filter((team): team is string => typeof team === "string" && START_TEAM.test(team));
  return teams.length ? readStarts({ team: { $in: teams } }, now) : [];
}

// Withdraws the asks `machines` (their ids here) hadn't picked up, once they're unlinked: as whoever asked each, so a
// machine that takes only signed asks takes that too. Resolves to those it withdrew.
export async function withdrawStartsOf(machines: readonly string[], now = Date.now()): Promise<Start[]> {
  const asked = (await readStarts({}, now)).filter((start) => start.step === "waiting" && machines.includes(start.ask.machine));
  for (const start of asked) await startFromWeb(start.team, null, start.control.by.replace(/^web:/, ""));
  return asked;
}

// Whether an ask is still open: waiting for its machine, or being carried out. One that isn't gives back its place and
// its name.
export const startOpen = (start: Pick<Start, "step" | "lost">): boolean => start.step !== "expired" && !startEnded(start.step) && !start.lost;

// Why a start under way can't be stopped from the site, or null when it can. `reads`: whether its machine's version acts
// on the ask (lib/tasks/start.ts READS); `published`: whether its team has its own row by now.
export function noStop(start: Pick<Start, "step" | "ask">, { reads, published }: { reads: boolean; published: boolean }): string | null {
  if (published) return "Its team is registered, so it isn't a start any more: stop the team, from its row below.";
  if (start.step === "register") return "Its team is being registered, so it's too late to stop the start: stop the team once its row shows below.";
  if (!reads) return `${start.ask.machineName} runs an older factory, which can't stop a start. Update it there, or stop the team once it's registered.`;
  return null;
}

// The open asks of one machine in the order it takes them, one at a time (lib/orders.ts takeOrders): the one it's at, then
// those that wait, as they were asked.
export function queueOn(machine: string, all: readonly Start[]): Start[] {
  const waits = (start: Start): number => (start.step === "waiting" ? 1 : 0);
  return all
    .filter((start) => start.ask.machine === machine && startOpen(start))
    .sort((a, b) => waits(a) - waits(b) || a.asked.localeCompare(b.asked) || a.team.localeCompare(b.team));
}
// Those a start that waits is behind, the next to be done first.
export function aheadOf(start: Start, all: readonly Start[]): Start[] {
  const queue = queueOn(start.ask.machine, all);
  const place = queue.findIndex((each) => each.team === start.team);
  return start.step === "waiting" && place > 0 ? queue.slice(0, place) : [];
}

// The machines of `userId`'s that start projects: linked to their own account, and offering to (their operator said so
// at the machine's terminal, and its last report still says it), with nothing in the way of their seeing an ask.
export const startingMachines = (machines: readonly Machine[], userId: string): Machine[] =>
  machines.filter((machine) => machine.userId === userId && machine.projects !== null && !waysOf(machine.health).asks.length);

// The one team's ask, with where it stands; null when there's none, or it was withdrawn.
export const startFor = async (team: string, now = Date.now()): Promise<Start | null> =>
  START_TEAM.test(team) ? ((await readStarts({ team }, now))[0] ?? null) : null;
