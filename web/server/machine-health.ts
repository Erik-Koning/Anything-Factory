// What the Machines page and the emails say of a machine's health (lib/fleet.ts MachineHealth), worked out from its
// last report (never stored): each problem in a sentence, what to do about it where the factory knows, and whether the
// machine has stopped looking after its teams, which is emailed (notifier.ts): gone quiet, or T3 Code not answering
// there, for QUIET_MIN minutes. A machine that's well has no problems, and the page says nothing more of it. Pure: the
// page and the notifier read it, and the unit tests prove it.
import {
  commandFor,
  inTheWay,
  type MachineHealth,
  type MachineNeed,
  type MachineTeam,
  type NeedId,
  type NeedFix,
  ONLINE_MIN,
  outOfRange,
} from "../../lib/fleet.ts";

// How long a machine that runs a team may say nothing (or say T3 Code doesn't answer) before its person is emailed:
// six of its reports missed, so a restart or a moment off the network isn't news. The page marks one "not reporting"
// after ONLINE_MIN.
export const QUIET_MIN = 30;
// What's in the way of a project asked of a machine, as its last report said (lib/fleet.ts MachineNeed), each with what's
// run there to put it right: of its seeing an ask at all, or of a start once it has. A factory from before 0.10.0 sends no
// such list, but does say how its watchdog, T3 Code and Claude Code are.
type Told = Pick<MachineHealth, "needs"> & Partial<Pick<MachineHealth, "watchdog" | "t3" | "claude">>;
function stopsOf(health: Told | null): MachineNeed[] {
  if (!health || health.needs) return inTheWay(health?.needs);
  const stop = (id: NeedId, wrong: boolean, says: string, fix?: NeedFix): MachineNeed[] =>
    wrong ? [{ id, level: "stop", says, ...(fix ? { fix } : {}) }] : [];
  return [
    ...stop("watchdog", health.watchdog?.installed === false, "Its watchdog isn't installed, which takes up what's asked and looks after the teams"),
    ...stop("t3", health.t3?.version === null, "T3 Code (t3), which runs the members, isn't installed, or isn't on the PATH", "install"),
    ...stop("t3", Boolean(health.t3?.version && health.t3.down), "T3 Code is installed, but its server doesn't answer"),
    ...stop("claude", health.claude?.version === null, "Claude Code (claude) isn't installed, or isn't on the PATH", "install"),
  ];
}
const SEEN_BY: readonly NeedId[] = ["database", "watchdog"];
export interface InTheWay {
  said: string;
  command: string | null;
}
export function waysOf(health: Told | null): { asks: InTheWay[]; starts: InTheWay[] } {
  const stops = stopsOf(health);
  const said = (seen: boolean): InTheWay[] =>
    stops.filter((need) => SEEN_BY.includes(need.id) === seen).map((need) => ({ said: `${need.says}.`, command: commandFor(need) }));
  return { asks: said(true), starts: said(false) };
}

// Those of them that `problems` (problemsOf) don't say already: the watchdog's, T3 Code's and Claude Code's own faults are
// the machine's, whatever is asked of it.
export function unsaidOf(health: Told | null, problems: readonly Problem[]): InTheWay[] {
  const said = new Set(problems.map(({ key }) => key.replace(/-.*/, "")));
  return stopsOf(health).flatMap((need) => (said.has(need.id) ? [] : [{ said: `${need.says}.`, command: commandFor(need) }]));
}

// The command that updates the factory on a Mac, as the Machines page gives it.
export const UPDATE_FACTORY = "git pull && npm install && node bin/a6g.ts self-install";

export interface Reported {
  at: string | null;
  factory?: string | null;
  teams: readonly MachineTeam[];
  health: MachineHealth | null;
}

// The teams in its last report that need it now: neither paused nor finished. `runs` says which of them it may speak
// for (access.ts runsTeam): a report names whichever teams it likes.
export const busyTeams = (machine: Pick<Reported, "teams">, runs: (team: string) => boolean = () => true): MachineTeam[] =>
  machine.teams.filter((team) => team.state !== "paused" && team.state !== "complete" && runs(team.name));

export interface Down {
  // Since when: its last report, or when T3 Code stopped answering there.
  since: string;
  why: "quiet" | "t3";
}
// Whether the machine has stopped looking after teams that need it: no report for QUIET_MIN minutes, or reports that
// say T3 Code hasn't answered for that long. Null otherwise, and for one whose last report named no team that needs it.
export function downOf(machine: Reported, now = Date.now(), runs?: (team: string) => boolean): Down | null {
  if (!machine.at || !busyTeams(machine, runs).length) return null;
  const long = (since: string): boolean => now - Date.parse(since) >= QUIET_MIN * 60_000;
  if (long(machine.at)) return { since: machine.at, why: "quiet" };
  const down = machine.health?.t3.down;
  return down && long(down) ? { since: down, why: "t3" } : null;
}

export interface Problem {
  key: string;
  // "stop": its teams don't run; "warn": something to look at before they can't.
  tone: "stop" | "warn";
  // The problem, in a sentence.
  text: string;
  // What to do about it, and the command to run on the machine, when the factory knows.
  fix: string | null;
  command: string | null;
  // More of it, a line each (doctor's findings), and when it was found, when that's not the report's time.
  detail: string[];
  at?: string;
}

// "45 minutes", "3 hours", "2 days".
export function span(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 120) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hours`;
  return `${Math.round(hours / 24)} days`;
}
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;
const listed = (names: string[]): string => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
const titleOf = (machine: Pick<Reported, "teams">, team: string): string => machine.teams.find((t) => t.name === team)?.title || team;

// What's wrong with a machine, worst first: nothing for one that's well. `up` is whether it's reporting (fleet.ts
// online); a machine that isn't says its last report's problems as they were, under the one that matters now.
export function problemsOf(machine: Reported, up: boolean): Problem[] {
  const problems: Problem[] = [];
  const health = machine.health;
  const busy = busyTeams(machine);
  const add = (problem: Omit<Problem, "detail"> & { detail?: string[] }): void => void problems.push({ detail: [], ...problem });
  if (!up && machine.at && busy.length)
    add({
      key: "quiet",
      tone: "stop",
      text: "It stopped reporting, so nothing looks after its teams.",
      fix: "It's asleep, off or offline, or its watchdog stopped. Once it's on, this says which:",
      command: "a6g doctor",
    });
  if (!health) return problems;
  // Said only while it reports: a quiet one's last report may say why it went quiet, but not that it still is.
  if (up && health.t3.down && busy.length)
    add({
      key: "t3-down",
      tone: "stop",
      text: "T3 Code isn't answering, so no team on it runs.",
      fix: "The watchdog restarts it every quarter of an hour. If it won't start, on it:",
      command: "t3 service restart",
    });
  if (!health.watchdog.installed && machine.teams.length)
    add({
      key: "watchdog",
      tone: "stop",
      text: "Its watchdog isn't installed, so nothing looks after its teams, and it reports only when it's linked again.",
      fix: "On it:",
      command: "a6g watchdog install",
    });
  else if (health.watchdog.lastRun && machine.at && Date.parse(machine.at) - Date.parse(health.watchdog.lastRun) > ONLINE_MIN * 60_000)
    add({
      key: "watchdog",
      tone: "stop",
      text: `Its watchdog had last run ${span(Date.parse(machine.at) - Date.parse(health.watchdog.lastRun))} before its report, so its teams aren't looked after.`,
      fix: "Installing it again starts it. On it:",
      command: "a6g watchdog install",
    });
  // Each engine that doesn't answer, once, with the teams that wait on it.
  const engines = new Map<string, MachineHealth["docker"]>();
  for (const engine of health.docker.filter((e) => !e.answers)) engines.set(engine.engine ?? "", [...(engines.get(engine.engine ?? "") ?? []), engine]);
  for (const [name, waiting] of engines) {
    const starts = waiting[0]?.starts ?? null;
    const teams = listed(waiting.map((e) => titleOf(machine, e.team)));
    add({
      key: `docker:${name}`,
      tone: "stop",
      text: `${name ? `Its Docker engine ${name}` : "Docker"} isn't running, so ${teams} ${waiting.length === 1 ? "waits" : "wait"}.`,
      fix: starts
        ? "The watchdog starts it when it finds it down. If it doesn't come up, on it:"
        : name
          ? "The watchdog doesn't know how to start it: start it on the machine."
          : "Start Docker on the machine.",
      command: starts ? ("app" in starts ? `open -a "${starts.app}"` : `colima start ${starts.colima}`) : null,
    });
  }
  const t3 = health.t3.version;
  const t3Side = t3 ? outOfRange(t3, health.t3.range) : null;
  if (!t3)
    add({
      key: "t3",
      tone: "stop",
      text: "Its watchdog can't find T3 Code (t3), which runs the teams' agents.",
      fix: "Install it, or put it on the watchdog's PATH. On it, this says more:",
      command: "a6g doctor",
    });
  else if (t3Side === "older")
    add({
      key: "t3",
      tone: "warn",
      text: `T3 Code ${t3} is older than this factory supports (${health.t3.range}).`,
      fix: "Update T3 Code on it:",
      command: "t3 update",
    });
  else if (t3Side === "newer")
    add({
      key: "t3",
      tone: "warn",
      text: `T3 Code ${t3} is newer than factory ${machine.factory ?? "it runs"} supports (${health.t3.range}).`,
      fix: "Update the factory on it, in the folder it was installed from:",
      command: UPDATE_FACTORY,
    });
  const claude = health.claude.version;
  const claudeSide = claude ? outOfRange(claude, health.claude.range) : null;
  if (!claude)
    add({
      key: "claude",
      tone: "warn",
      text: "Its watchdog can't find Claude Code (claude).",
      fix: "Install it, or put it on the watchdog's PATH. On it, this says more:",
      command: "a6g doctor",
    });
  else if (claudeSide === "older")
    add({
      key: "claude",
      tone: "warn",
      text: `Claude Code ${claude} is older than this factory is tested with (${health.claude.range}).`,
      fix: "Update it on the machine (Homebrew's: brew upgrade --cask claude-code):",
      command: "claude update",
    });
  else if (claudeSide === "newer")
    add({
      key: "claude",
      tone: "warn",
      text: `Claude Code ${claude} is newer than factory ${machine.factory ?? "it runs"} is tested with (${health.claude.range}).`,
      fix: "Update the factory on it, in the folder it was installed from:",
      command: UPDATE_FACTORY,
    });
  const doctor = health.doctor;
  if (doctor && doctor.fails.length + doctor.warns.length)
    add({
      key: "doctor",
      tone: doctor.fails.length ? "stop" : "warn",
      text: `a6g doctor found ${listed([doctor.fails.length ? plural(doctor.fails.length, "failure") : "", doctor.warns.length ? plural(doctor.warns.length, "warning") : ""].filter(Boolean))}.`,
      fix: "Each one says what to do. On it, for the whole of it:",
      command: "a6g doctor",
      detail: [...doctor.fails, ...doctor.warns],
      at: doctor.at,
    });
  return problems.sort((a, b) => Number(a.tone === "warn") - Number(b.tone === "warn"));
}
