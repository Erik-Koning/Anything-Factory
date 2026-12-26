// What linked Macs were asked about their part in a team (lib/tasks/mac.ts), whichever the team: withdrawn with a link, and
// counted where a Mac does one thing at a time. A team's own page reads its own from its controls (macs-view.ts).
import { macOf, macOpen, macsOf, type MacState, macWithdraws } from "../../lib/tasks/mac.ts";
import { START_TEAM } from "../../lib/tasks/start.ts";
import { graphDb } from "./db.ts";
import { macFromWeb, macWithdrawnFromWeb, storeFor, type TeamDoc, type Yes } from "./factory.ts";
import { busyWith, leads, nameOf, noLeave, type OnTeam } from "./macs-view.ts";
import { queueOn, starts } from "./starts.ts";

interface MacAsked {
  team: string;
  state: MacState;
}

// The newest ask of each of `machines` (their ids here) about each team.
async function asksOf(machines: readonly string[]): Promise<MacAsked[]> {
  if (!machines.length) return [];
  const teams = await graphDb()
    .collection("controls")
    .distinct("team", { kind: "mac", "mac.machine": { $in: [...machines] } });
  const each = await Promise.all(
    teams
      .filter((team): team is string => typeof team === "string" && START_TEAM.test(team))
      .map(async (team) => macsOf(await storeFor(team).controls.all()).map((state) => ({ team, state })))
  );
  return each.flat().filter(({ state }) => machines.includes(state.ask.machine) && !state.withdrawn);
}

// Withdraws what `machines` were asked and hadn't begun, once they're unlinked: as whoever asked each. An unlinked Mac looks
// at no ask again, so one that waits, for the team's lead or for those at work there to finish, isn't gone on with either.
// Resolves to those it withdrew.
export async function withdrawMacsOf(machines: readonly string[]): Promise<MacAsked[]> {
  const asked = (await asksOf(machines)).filter(({ state }) => macOpen(state) && macWithdraws(state) && [null, "waits", "leaving"].includes(state.own));
  for (const { team, state } of asked) await macWithdrawnFromWeb(team, state.control.id, { from: state.control.by.replace(/^web:/, "") });
  return asked;
}

// The teams `machines` are joining right now, by the Mac's id: a Mac does that, or starts a project, one at a time
// (lib/macs.ts takeMacAsks). One that waits for its team's lead holds nothing up.
const JOINING = new Set<MacState["step"]>(["picked-up", "repository", "register"]);
export async function joiningNow(machines: readonly string[]): Promise<Map<string, string[]>> {
  const now = new Map<string, string[]>();
  for (const { team, state } of await asksOf(machines))
    if (state.ask.do === "join" && macOpen(state) && JOINING.has(state.step)) now.set(state.ask.machine, [...(now.get(state.ask.machine) ?? []), team]);
  return now;
}

// What each of `asks`' Macs does before it joins `team`, by the Mac's id: the projects it's starting or has to start, and any
// other team it's joining. Only for those that wait for their Mac.
export async function aheadOfJoins(team: string, asks: readonly MacState[]): Promise<Record<string, string[]>> {
  const waiting = asks.filter((state) => state.ask.do === "join" && macOpen(state) && (state.step === "waiting" || state.step === "named"));
  if (!waiting.length) return {};
  const machines = waiting.map(({ ask }) => ask.machine);
  const [all, joining] = await Promise.all([starts(new Set()), joiningNow(machines)]);
  return Object.fromEntries(
    machines.map((id) => [id, [...queueOn(id, all).map((start) => start.ask.title), ...(joining.get(id) ?? []).filter((other) => other !== team)]])
  );
}

// A team is deleted: its lead's Mac takes it off there (lib/actions.ts), and its others are each asked to leave it now. What
// a Mac was asked to do for it and hadn't begun is withdrawn. Resolves to the names of those asked, and of those only their
// own terminal can take off it.
export async function othersLeave(team: TeamDoc, macs: readonly OnTeam[], from: string, yes: Yes): Promise<{ asked: string[]; there: string[] }> {
  const controls = await storeFor(team.name).controls.all();
  const said = { asked: [] as string[], there: [] as string[] };
  for (const state of macsOf(controls))
    if (state.ask.do !== "leave" && macOpen(state) && macWithdraws(state)) await macWithdrawnFromWeb(team.name, state.control.id, { from, yes });
  for (const mac of macs.filter((one) => !leads(team, one, macs))) {
    const name = nameOf(mac);
    const { machine } = mac;
    const state = machine ? macOf(controls, machine.id) : null;
    const going = state !== null && state.ask.do === "leave" && macOpen(state);
    if (machine && !noLeave(team, mac, macs) && !busyWith(going || (state && macWithdraws(state)) ? null : state)) {
      if (!(going && state.ask.stop === "now")) await macFromWeb(team.name, { do: "leave", machine: machine.id, name, stop: "now" }, { from, yes });
      said.asked.push(name);
    } else said.there.push(name);
  }
  // One that's being registered for the team right now has no record on it yet, and can't be stopped at that: it leaves next.
  for (const { ask, ...state } of macsOf(controls)) {
    if (ask.do !== "join" || !macOpen(state) || macWithdraws({ ask, ...state }) || macs.some(({ machine }) => machine?.id === ask.machine)) continue;
    await macFromWeb(team.name, { do: "leave", machine: ask.machine, name: ask.name, stop: "now" }, { from, yes });
    said.asked.push(ask.name);
  }
  return said;
}
