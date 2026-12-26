// Whether a linked Mac can be asked to start a project, and if not, why: what Start a project says beside each of the
// person's Macs, so one that can't be chosen is still there to see, with the way to change that. Worked out from its
// last report. Pure: the page, the form and the unit tests read it.
import { type MachineTeam, outOfRange } from "../../lib/fleet.ts";
import { type InTheWay, waysOf } from "../server/machine-health.ts";

// "ready": it starts projects and reports. "quiet": it starts them, but isn't reporting now: an ask waits for it.
// "cut-off": it starts them, and would see no ask: no database it can read, or no watchdog to look.
// "off": its operator hasn't said at its terminal that it may. "old": its factory can't. "silent": it's linked, and has
// never reported.
export type MacStanding = "ready" | "quiet" | "cut-off" | "off" | "old" | "silent";

export interface Reporting {
  projects: object | null;
  canStart: boolean;
  at: string | null;
  health?: Parameters<typeof waysOf>[0];
}
export function macStanding(machine: Reporting, up: boolean): MacStanding {
  if (machine.projects) return waysOf(machine.health ?? null).asks.length ? "cut-off" : up ? "ready" : "quiet";
  if (!machine.at) return "silent";
  return machine.canStart ? "off" : "old";
}

// A linked Mac that can't be asked yet, as the page hands it to the form.
export interface OtherMac {
  id: string;
  name: string;
  standing: Exclude<MacStanding, "ready" | "quiet">;
  // Whether it reports now, and its factory's version, when it said.
  up: boolean;
  factory: string | null;
  // Whether it keeps a team's tasks in the task database already, so it needn't be connected to it again.
  database: boolean;
  // What keeps one that's cut off from seeing an ask.
  way?: InTheWay[];
}
export const keepsTasksHere = (teams: readonly Pick<MachineTeam, "store">[]): boolean => teams.some((team) => team.store === "mongo");

export const OFF_WORDS: Record<OtherMac["standing"], { chip: string; how: string }> = {
  "cut-off": { chip: "can't see an ask", how: "How to put it right" },
  off: { chip: "not turned on", how: "How to turn it on" },
  old: { chip: "older factory", how: "How to update it and turn it on" },
  silent: { chip: "no report yet", how: "How to get it reporting" },
};
// What a Mac is wanted for, where that isn't a project to start: building for a team that's there (server/macs-view.ts).
export const JOINS = "join a team from here";
export const whyOff = ({ standing, factory, way = [] }: Pick<OtherMac, "standing" | "factory" | "way">, wanted = "start projects from here"): string =>
  standing === "cut-off"
    ? `It may start projects, but it wouldn't see an ask. ${way.map(({ said }) => said).join(" ")}`
    : standing === "off"
      ? "It's linked, but it hasn't been told that it may start projects. That's said once, at its own terminal."
      : standing === "old"
        ? `Its factory${factory ? ` (${factory})` : ""} is too old to ${wanted}.`
        : "It's linked, but it hasn't reported yet, so what it can do isn't known.";

// What's run at the Mac: one command, which asks for whatever is missing there, reports, and ends with what's left to do. A
// factory from before 0.10.0 doesn't have it, and is given the commands it knows, or updated first.
export const SET_UP = "a6g setup";
export const linkAndSetUp = (baseURL: string): string => `${SET_UP} --url ${baseURL}`;
export const hasSetup = (factory: string | null): boolean => factory !== null && outOfRange(factory, ">=0.10.0") === null;

// The commands of an older one. Each makes the folder first, since a6g refuses one that isn't there; a Mac that's linked already
// then reports at once, where its watchdog would take up to five minutes.
export const CONNECT_DATABASE = "a6g connect mongo";
export const REPORT_NOW = "a6g connect app --test";
export const TURN_ON = `mkdir -p ~/code && a6g connect app --projects ~/code && ${REPORT_NOW}`;

// "mini", "mini and attic", "mini, attic and studio".
export const listed = (words: readonly string[]): string => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : (words[0] ?? ""));
