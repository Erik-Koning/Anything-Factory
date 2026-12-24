// How the whole of it is, in one answer that says what isn't as it should be: the site's database, each team's Mac and
// each linked machine, as their last reports left them. The status page shows it (app/status), and a program reads it
// with a token at /api/v1/status. Pure: whoever calls it gives it only what the person or the token may see.
import { online } from "../../lib/fleet.ts";
import { STOPPED, type TeamDoc } from "../../lib/tasks/teams.ts";
import { busyTeams, problemsOf } from "./machine-health.ts";
import type { Machine } from "./machines.ts";
import { quietSince } from "./views.ts";

export type State = "ok" | "degraded" | "down";
export interface StatusPart {
  kind: "database" | "team" | "machine";
  name: string;
  state: State;
  // What's wrong with it, or how it is.
  says: string;
  since: string | null;
}
export interface StatusAnswer {
  // The worst of its parts: "down" for the site itself or every team that's meant to run, "degraded" for some of it.
  status: State;
  at: string;
  parts: StatusPart[];
}

// A team is down when it's meant to run and no machine runs it; paused or complete, it's as it should be.
function teamPart(team: TeamDoc, now: number): StatusPart {
  const state = team.status?.state ?? "active";
  const about = { kind: "team", name: team.name } as const;
  if (state === "paused" || state === "complete") return { ...about, state: "ok", says: state, since: null };
  const quiet = quietSince(team, now);
  if (quiet)
    return {
      ...about,
      state: "down",
      says: quiet.last ? "No machine runs it: its lead stopped reporting." : "No machine has run it yet.",
      since: quiet.last,
    };
  if (team.status && !team.status.planner && state === "active")
    return { ...about, state: "degraded", says: "It has no planner at work.", since: team.status.at };
  if (team.status?.planner && STOPPED.includes(team.status.planner) && state !== "idle")
    return { ...about, state: "degraded", says: `Its planner's last turn ${team.status.planner === "failed" ? "failed" : `was ${team.status.planner}`}.`, since: team.status.at }; // prettier-ignore
  return { ...about, state: "ok", says: state, since: null };
}

function machinePart(machine: Machine, now: number): StatusPart | null {
  // One that runs no team that needs it may be off.
  if (!busyTeams(machine).length) return null;
  const worst = problemsOf(machine, online(machine, now))[0];
  return {
    kind: "machine",
    name: machine.name,
    state: !worst ? "ok" : worst.tone === "stop" ? "down" : "degraded",
    says: worst?.text ?? "reporting",
    since: worst ? (worst.at ?? machine.at) : null,
  };
}

export function statusOf({
  database,
  teams,
  machines,
  now = Date.now(),
}: {
  database: boolean;
  teams: readonly TeamDoc[];
  machines: readonly Machine[];
  now?: number;
}): StatusAnswer {
  const parts: StatusPart[] = [
    { kind: "database", name: "The site's database", state: database ? "ok" : "down", says: database ? "answers" : "It doesn't answer.", since: null },
    ...teams.map((team) => teamPart(team, now)),
    ...machines.flatMap((machine) => machinePart(machine, now) ?? []),
  ];
  const running = parts.filter((part) => part.kind === "team");
  const down = !database || (running.length > 0 && running.every((part) => part.state === "down"));
  return { status: down ? "down" : parts.some((part) => part.state !== "ok") ? "degraded" : "ok", at: new Date(now).toISOString(), parts };
}
