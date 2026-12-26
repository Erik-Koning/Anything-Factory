// Where Anything Factory keeps things on this machine, and how a command finds the team it belongs to.
//
//   ~/.a6g/                     (A6G_HOME) outside ~/Documents, which launchd jobs can't read, and without spaces,
//     bin/a6g                   because T3 Code passes each agent's launch flags as one string
//     versions/<version>/       installed releases of the factory; each team runs the one its team.json pins
//     teams/<name>.json         the registry: one file per team, written by `a6g register`
//     runs/<name>/              per team: the planner's thread, prompts, heartbeats, outbox, pause and watchdog log
//
//   <team checkout>/.a6g/       the team's own sources (team.json, brief, notes, adapters) and run/ (gitignored)
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Team } from "./config.ts";
import type { Pin } from "./docker.ts";

// The launcher, the hooks and the watchdog start Node with its compile cache on (NODE_COMPILE_CACHE), so the .ts
// files aren't stripped of their types again on every call. It's for the factory's own process: what the factory
// starts (a gate, the team's scripts, T3 Code) runs without it.
if (process.env.A6G_NODE_CACHE) {
  delete process.env.NODE_COMPILE_CACHE;
  delete process.env.A6G_NODE_CACHE;
}

export const FACTORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export interface FactoryPackage {
  version: string;
  // `data`: the form this release keeps a team's data in (lib/data.ts); left out, the first.
  a6g: { t3code: string; claudeCode: string; data?: number };
}
export const PACKAGE = JSON.parse(readFileSync(join(FACTORY_ROOT, "package.json"), "utf8")) as FactoryPackage;
export const A6G_HOME = resolve(process.env.A6G_HOME ?? join(homedir(), ".a6g"));
export const binDir = join(A6G_HOME, "bin");
export const teamsDir = join(A6G_HOME, "teams");
export const versionsDir = join(A6G_HOME, "versions");
export const registryFile = (name: string): string => join(teamsDir, `${name}.json`);
export const defaultRunDir = (name: string): string => join(A6G_HOME, "runs", name);
export const versionDir = (version: string): string => join(versionsDir, version);
// The release every command, hook and watchdog of this machine starts from, or null when none is installed.
export function currentVersion(): string | null {
  try {
    return (JSON.parse(readFileSync(join(A6G_HOME, "current", "package.json"), "utf8")) as Partial<FactoryPackage>).version ?? null;
  } catch {
    return null;
  }
}
// What a team may pin (team.json "factory"): a release's version, or "dev". Never a path.
export const VERSION_NAME = /^(dev|\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?)$/;
export const pluginDir = (version: string): string => join(versionDir(version), "plugin");

// The team's sources and its runtime folder inside its checkout.
export const teamDir = (home: string): string => join(home, ".a6g");
export const teamFile = (home: string): string => join(home, ".a6g", "team.json");
export const handoffsFile = (home: string): string => join(home, ".a6g", "handoffs.json");
export const releaseFile = (home: string): string => join(home, ".a6g", "release.json");
export const workDir = (home: string): string => join(home, ".a6g", "run");
export const stateDir = (home: string): string => join(home, ".a6g", "run", "state");
export const boardDir = (home: string): string => join(home, ".a6g", "run", "board");
export const locksDir = (home: string): string => join(home, ".a6g", "run", "locks");

// The checkout a command works for. An agent's T3 instance sets A6G_HOME_DIR (its own worktree is a branch copy,
// and a branch must not change the rules it runs under). A person runs commands inside the checkout, or names
// the team (--team), which the registry resolves.
export function findHome({ cwd = process.cwd(), team }: { cwd?: string; team?: string | undefined } = {}): string | null {
  if (team) {
    const entry = readRegistry(team);
    if (!entry) throw new Error(`no team named ${team} is registered (a6g teams lists them)`);
    return entry.home;
  }
  if (process.env.A6G_HOME_DIR) return resolve(process.env.A6G_HOME_DIR);
  if (process.env.A6G_BOX) return null;
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (existsSync(teamFile(dir))) return realpathSync(dir);
    if (dirname(dir) === dir) return null;
  }
}

// A team's registry entry, written by `a6g register`.
export interface RegistryEntry {
  name: string;
  title: string;
  home: string;
  run: string;
  project: string;
  version: string;
  plannerInstance: string;
  // The planner's model (on a worker machine, the builder's): what a version before roles had models of their own
  // starts every thread on.
  model: string;
  // Each role's model (lib/models.ts). Missing in entries registered before roles had their own: `model` for all.
  models?: Record<string, string>;
  health: string[];
  needsDocker: boolean;
  // The Docker engine its containers run on, chosen when it's registered (lib/docker.ts). Missing in entries
  // registered before teams had one, and for a team that needs none: whichever engine a plain `docker` reaches.
  docker?: Pin;
  worktreesDir: string;
  watchdog: Team["watchdog"];
  // Its backups on a schedule (team.json backup), where it has them.
  backup?: NonNullable<Team["backup"]>;
  // Missing in entries registered before the setting existed: priority (registeredContact).
  contact?: Team["contact"];
  // Who the team works for (team.json operator), for the watchdog's message about a new working agreement. Missing in
  // entries registered before it was kept: a technical operator, as team.json's default.
  operator?: Team["operator"];
  // The task graph (0.4.0 on): where it lives and how the team works, for the watchdog, which can't read team.json.
  tasks?: Team["tasks"];
  mode?: Team["mode"];
  // A worker machine of a team whose lead is elsewhere: builders and testers only, started by the watchdog, up to their
  // limits, in worktrees of the integration branch.
  worker?: boolean;
  // This machine may lead the team (team.json tasks.lead or tasks.standby) and doesn't now, so it's a `worker` until it
  // does (lib/takeover.ts): it only stands by, or builds as well. Missing on any other team's.
  standsBy?: "waits" | "builds";
  limits?: Record<string, number>;
  // Its integration branch. Missing in the entry of a team that isn't a worker's, registered before 0.10.0: branchOf.
  branch?: string;
  startPrompt: string;
  registeredAt: string;
}

// A command run for a member in a container (A6G_BOX, lib/sandbox/broker.ts) works for that member's team. It knows no
// other here, and takes no folder it's named for a checkout: that one would be the member's own making, with rules, git
// settings and links of its choosing.
export function readRegistry(name: string): RegistryEntry | null {
  if (process.env.A6G_BOX && name !== process.env.A6G_TEAM) return null;
  const file = registryFile(name);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as RegistryEntry) : null;
}

// The team a checkout is registered as here, or null. `name`: what its team.json calls it, looked at first; a file that
// names another team is still the team it was registered as.
export function registeredAt(home: string, name: unknown): RegistryEntry | null {
  const at = (entry: RegistryEntry | null): boolean => entry?.home === home || (entry !== null && existsSync(home) && entry.home === realpathSync(home));
  const read = (one: string): RegistryEntry | null => {
    try {
      return readRegistry(one);
    } catch {
      return null;
    }
  };
  const named = typeof name === "string" && /^[a-z0-9-]+$/.test(name) ? read(name) : null;
  if (at(named)) return named;
  const all = process.env.A6G_BOX
    ? [process.env.A6G_TEAM ?? ""]
    : existsSync(teamsDir)
      ? readdirSync(teamsDir)
          .filter((f) => f.endsWith(".json"))
          .map((f) => f.slice(0, -5))
      : [];
  return all.map(read).find(at) ?? null;
}

// The checkout a command is named by its folder, or null.
export const checkoutAt = (named: string): string | null => (!process.env.A6G_BOX && existsSync(teamFile(resolve(named))) ? resolve(named) : null);

// A version's command line.
export function entryOf(root: string): string {
  return join(root, "bin", "a6g.ts");
}
