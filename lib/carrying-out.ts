// What carrying out an ask of the web app's on this machine takes, whichever it is (lib/commands/projects.ts,
// lib/commands/macs.ts): one step's command and what it said, a step that can't go on, the team's Docker engine, and the
// database the asks are in.
import { spawnSync } from "node:child_process";
import { renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { loadTeam } from "./config.ts";
import { answers, contexts, forStart, type Pin, pinOf, running, startEngine } from "./docker.ts";
import { START_MARK } from "./orders.ts";
import { driver, type MongoClientLike } from "./tasks/mongo.ts";
import { readUri, uriTrouble } from "./tasks/mongoUri.ts";
import { plain } from "./untrusted.ts";
import { die } from "./util.ts";

// One command of a step: its exit status and everything it printed.
export type Sh = (command: string, args: string[], options: { cwd: string; timeoutMin?: number }) => { code: number; out: string };

// Runs it, and prints the command and what it said, which is the ask's log when the watchdog started this.
export const run: Sh = (command, args, { cwd, timeoutMin = 15 }) => {
  const done = spawnSync(command, args, { cwd, encoding: "utf8", timeout: timeoutMin * 60_000, maxBuffer: 32 * 1024 * 1024, env: process.env });
  const out = `${done.stdout ?? ""}${done.stderr ?? ""}${done.error ? `\n${done.error.message}` : ""}`;
  process.stdout.write(`$ ${[command.split("/").at(-1), ...args].join(" ")}\n${out}${out.endsWith("\n") ? "" : "\n"}`);
  return { code: done.error ? 1 : (done.status ?? 1), out };
};

// The end of what a command said, as one plain line for the web app: its last lines that say anything.
export function tail(out: string, max = 300): string {
  const lines = out
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    // A remote's address can hold a user and a token (https://x-access-token:…@github.com/…): never shown.
    .replace(/([a-z+]+:\/\/)[^\s@/]+@/gi, "$1")
    .split(/\r?\n/)
    .map((line) => plain(line).trim())
    .filter(Boolean);
  const text = lines.slice(-3).join(" · ");
  return text.length > max ? `…${text.slice(-(max - 1))}` : text || "it said nothing";
}

// A step that can't go on: why, in a sentence; what the command that failed last said, in its own words; and what
// the operator can do about it at this machine (the words, and the command).
export class Stop extends Error {
  said: string | null;
  fix: string | null;
  command: string | null;
  constructor(problem: string, said: string | null = null, fix: string | null = null, command: string | null = null) {
    super(problem);
    this.said = said;
    this.fix = fix;
    this.command = command;
  }
}

export const pause = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Clones a repository to `dir` by way of a folder beside it: one that's cut short leaves half a repository behind, which the
// next try would take for a whole one. `clone` does it, into the folder it's given.
export function cloneWhole(dir: string, clone: (into: string) => { code: number; out: string }): { code: number; out: string } {
  const into = join(dirname(dir), `.${basename(dir)}.cloning-a6g`);
  rmSync(into, { recursive: true, force: true });
  const cloned = clone(into);
  if (cloned.code === 0) renameSync(into, dir);
  else rmSync(into, { recursive: true, force: true });
  return cloned;
}

// The JSON object gh printed (gh api), or null.
export function jsonOf<T>(out: string): T | null {
  try {
    return JSON.parse(out.slice(out.indexOf("{"))) as T;
  } catch {
    return null;
  }
}

// Whether a team's rules say that it runs on Docker, as a6g register reads them.
export function needsDocker(checkout: string): boolean {
  try {
    const team = loadTeam(checkout, { strict: false });
    return team.environment.needsDocker || team.sandbox !== null;
  } catch {
    return false;
  }
}

// The Docker engine for a team being started here (lib/docker.ts forStart); null when there's none to choose or it
// can't be said which, and register then says so.
export function engineForStart(team: string, checkout: string): Pin | null {
  const engines = contexts();
  const chosen = forStart({ previous: pinOf(team, checkout), engines, up: running(engines), host: process.env.DOCKER_HOST });
  return "problem" in chosen ? null : chosen.pin;
}

// What to run when register couldn't choose between the Docker engines running here: register on the first of them, then
// the rest of the ask. Null when that isn't what stopped it.
export function engineByHand(out: string, register: string, carryOn: string, here: string): [string, string] | null {
  const engines = /Docker engines are running here \(([^)]+)\)/.exec(out)?.[1]?.split(", ") ?? [];
  if (engines.length < 2) return null;
  return [
    `Say which Docker engine is the team's (${engines.join(" or ")}). To carry on with it on ${engines[0]}, on ${here}:`,
    `${register} --docker ${engines[0]} && ${carryOn}`,
  ];
}

// How long a Docker app gets to come up once it's started.
const ENGINE_WAIT = { tries: 36, ms: 5_000 };

// Docker, for a project whose rules say it runs on it: started when it isn't running, as the watchdog does for a team.
export interface DockerDeps {
  // Whether the team's engine answers, and starting it; and the wait between tries.
  docker?: { answers: (pin: Pin | null) => boolean; start: (pin: Pin | null) => string } | undefined;
  wait?: ((ms: number) => void) | undefined;
}
export function lookForDocker(
  checkout: string,
  pin: Pin | null,
  { docker = { answers, start: startEngine }, wait = pause, here, carryOn, team }: DockerDeps & { here: string; carryOn: string; team: string }
): void {
  if (!needsDocker(checkout) || docker.answers(pin)) return;
  // Every team's here from now on, so it isn't this start's to end when it's called off.
  const { [START_MARK]: mark } = process.env;
  delete process.env[START_MARK];
  const said = docker.start(pin);
  if (mark) process.env[START_MARK] = mark;
  console.info(`a6g: ${team}: ${said}`);
  for (let tries = 0; tries < ENGINE_WAIT.tries; tries++) {
    wait(ENGINE_WAIT.ms);
    if (docker.answers(pin)) return;
  }
  throw new Stop(`The project needs Docker, which isn't running on ${here}.`, plain(said), `Start it, then, on ${here}:`, carryOn);
}

// This machine's connection to the task graphs, where the asks are (a6g connect mongo).
export async function graph(): Promise<MongoClientLike> {
  const uri = readUri();
  if (!uri) die(uriTrouble() ?? "the asks are in MongoDB, and this machine isn't connected to it: a6g connect mongo");
  const { MongoClient } = await driver();
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000, appName: "a6g" });
  await client.connect();
  return client;
}
