// This machine: its id, which never changes, and its name in a team's task graph: who holds a claim, and whether this is
// the team's lead (the always-on machine that merges), and on the web app (a6g connect app). ~/.a6g/machine.json holds
// both; `a6g connect mongo|app --machine <name>` writes the name, and until then it goes by the host's.
//
// What a team keeps is keyed by the name (claims, leases, tasks.lead, usage), and a name can change. So this machine
// remembers those it had while it ran teams, and whatever asks "is this me?" asks isThisMachine, never the name alone:
// what was written under an earlier name is still its own. Except on a team where another machine has that name now
// (lib/on-team.ts): there it means the other.
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { MACHINE_NAME, MACHINE_UID } from "./fleet.ts";
import { A6G_HOME, teamsDir } from "./paths.ts";
import { readJson, writeJson } from "./util.ts";

export const MACHINE_FILE = join(A6G_HOME, "machine.json");
export { MACHINE_NAME, MACHINE_UID };

interface Saved {
  id: string | null;
  name: string | null;
  // The names it had before, the newest first, while it ran teams.
  formerly: string[];
  // By team, those of them that another machine of the team has now.
  taken: Record<string, string[]>;
}
function saved(): Saved {
  let file: { id?: unknown; name?: unknown; formerly?: unknown; taken?: unknown } = {};
  try {
    file = readJson<typeof file>(MACHINE_FILE, {}) ?? {};
  } catch {}
  const named = (value: unknown): value is string => typeof value === "string" && MACHINE_NAME.test(value);
  return {
    id: typeof file.id === "string" && MACHINE_UID.test(file.id) ? file.id : null,
    name: named(file.name) ? file.name : null,
    formerly: Array.isArray(file.formerly) ? file.formerly.filter(named) : [],
    taken:
      file.taken && typeof file.taken === "object"
        ? Object.fromEntries(Object.entries(file.taken).map(([team, names]) => [team, Array.isArray(names) ? names.filter(named) : []]))
        : {},
  };
}
const keep = ({ id, name, formerly, taken }: Saved): void =>
  writeJson(MACHINE_FILE, {
    ...(id ? { id } : {}),
    ...(name ? { name } : {}),
    ...(formerly.length ? { formerly } : {}),
    ...(Object.keys(taken).length ? { taken } : {}),
  });

// The name saved for this machine, or null while it goes by its host's.
export const savedMachineName = (): string | null => saved().name;

export function machineName(): string {
  const own = savedMachineName();
  if (own) return own;
  return (
    hostname()
      .replace(/\.local$/, "")
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 41) || "this-mac"
  );
}

// The names this machine had before, the newest first; on `team`, those that are still its own there.
export function formerNames(team?: string): string[] {
  const { formerly, taken } = saved();
  const theirs = team === undefined ? [] : (taken[team] ?? []);
  return formerly.filter((name) => !theirs.includes(name));
}
// Every name it answers to, the one it has now first: for the pure modules, which can't ask here.
export const machineNames = (team?: string): string[] => [machineName(), ...formerNames(team)];
// The same without a team to ask of: not the names that are another machine's on any team this one runs.
export const namesAnywhere = (): string[] => {
  const theirs = new Set(Object.values(saved().taken).flat());
  return machineNames().filter((name, index) => index === 0 || !theirs.has(name));
};
// Notes the names other machines of `team` have now: those this one had before mean the others there.
export function namesTaken(team: string, names: readonly string[]): void {
  const now = saved();
  const theirs = now.formerly.filter((name) => names.includes(name));
  if (theirs.join() === (now.taken[team] ?? []).join()) return;
  const { [team]: _was, ...rest } = now.taken;
  keep({ ...now, taken: theirs.length ? { ...rest, [team]: theirs } : rest });
}

// Whether `name`, as a claim, a lease or team.json of `team` has it, is this machine: by its name now, or one it had.
export const isThisMachine = (name: string | null | undefined, team?: string): boolean =>
  Boolean(name) && (name === machineName() || formerNames(team).includes(name as string));
// Whether two names are one machine's, as far as this one can tell: its own names are.
export const sameMachine = (a: string | null, b: string | null, team?: string): boolean => a === b || (isThisMachine(a, team) && isThisMachine(b, team));

// This machine's id, made the first time it's asked for.
export function machineId(): string {
  const now = saved();
  if (now.id) return now.id;
  const id = randomUUID();
  keep({ ...now, id });
  return id;
}

// The teams this machine runs, by the names they're registered under.
export const teamsHere = (): string[] =>
  existsSync(teamsDir)
    ? readdirSync(teamsDir)
        .filter((file) => file.endsWith(".json"))
        .map((file) => file.slice(0, -5))
        .sort()
    : [];

// Gives this machine a name. The one it had, its host's too, is remembered when it runs teams: their records may hold it.
export function saveMachineName(name: string): void {
  const now = saved();
  const before = machineName();
  const formerly = [...(before !== name && teamsHere().length ? [before] : []), ...now.formerly].filter(
    (was, n, all) => was !== name && all.indexOf(was) === n
  );
  keep({ ...now, name, formerly });
}
