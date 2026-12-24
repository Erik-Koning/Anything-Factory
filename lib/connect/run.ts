// A team's connections, looked at once a minute on the machine that leads it: a job of its own (a6g connect run <team>),
// so a slow service never holds the watchdog up, and one at a time for a team. Each connection's turn stands alone: one
// that fails is said (a6g connect shows it, and the team's watchdog.log when it starts and stops) and tried again.
import { spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, openSync } from "node:fs";
import { join } from "node:path";
import { acquireSlot } from "../lock.ts";
import { entryOf, FACTORY_ROOT, readRegistry, type RegistryEntry } from "../paths.ts";
import type { Control } from "../tasks/controls.ts";
import type { Cycle, FeatureRequest, Task } from "../tasks/model.ts";
import { openStore, type Store } from "../tasks/store.ts";
import { localTime, teamEnv } from "../util.ts";
import {
  type Connections,
  connectionsOf,
  healthOf,
  keyed,
  type KindId,
  readKeyOf,
  recordHealth,
  removeConnection,
  type Settings,
  workOf,
} from "./connections.ts";
import { loadTeam } from "../config.ts";
import { drain, type Event } from "./intake.ts";
import { keepListening, listenerProblem } from "./listen.ts";
import { chatChannels, runChat, takeChat } from "./chat.ts";
import { githubIssues } from "./issues.ts";
import { jira } from "./jira.ts";
import { linear } from "./linear.ts";
import { HOST_KINDS, reachOf, repositoryOf } from "./hosts.ts";
import { runOtel } from "./otel.ts";
import { runTracker } from "./trackers.ts";
import { tellTroubles } from "./trouble.ts";
import { runWebhooks } from "./webhooks.ts";
import { channels } from "../channels.ts";
import { platform } from "../platform/index.ts";
import { addRequest, stakeholderFor } from "../tasks/requests.ts";

export interface Run {
  team: string;
  title: string;
  home: string;
  branch: string;
  dir: string;
  now: number;
  connections: Connections;
  store: Store;
  // Read once a run, and again after `fresh()`, for a connection that changed them.
  tasks(): Promise<Task[]>;
  requests(): Promise<FeatureRequest[]>;
  controls(): Promise<Control[]>;
  cycles(): Promise<Cycle[]>;
  fresh(): void;
  log(text: string): void;
  // Turns a connection off.
  stop(kind: KindId): void;
}

const once = <T>(read: () => Promise<T>) => {
  let kept: Promise<T> | null = null;
  return { get: () => (kept ??= read()), clear: () => void (kept = null) };
};

export function runOf(entry: RegistryEntry, store: Store, connections: Connections, now = Date.now()): Run {
  const tasks = once(() => store.tasks.all());
  const requests = once(() => store.requests.all());
  const controls = once(() => store.controls.all());
  const cycles = once(() => store.cycles.all());
  return {
    team: entry.name,
    title: entry.title,
    home: entry.home,
    branch: entry.branch ?? "",
    dir: entry.run,
    now,
    connections,
    store,
    tasks: tasks.get,
    requests: requests.get,
    controls: controls.get,
    cycles: cycles.get,
    fresh: () => {
      for (const one of [tasks, requests, controls, cycles]) one.clear();
    },
    log: (text) => appendFileSync(join(entry.run, "watchdog.log"), `${localTime()} ${text}\n`),
    stop: (kind) => void removeConnection(entry.name, kind),
  };
}

// What each connection does with its turn. `events` has none: what it took is dealt with first. Nor has a host: a merge
// says how it does (./hosts.ts), and one that failed is asked again every few minutes until it answers.
const HOST_AGAIN_MS = 5 * 60_000;
const TURNS: Partial<Record<KindId, (run: Run, settings: Settings) => Promise<void>>> = {
  jira: (run, settings) => runTracker(run, "jira", jira(settings, keyFor(run.team, "jira"))),
  linear: (run, settings) => runTracker(run, "linear", linear(settings, keyFor(run.team, "linear"))),
  issues: (run, settings) => runTracker(run, "issues", githubIssues(repositoryOf(run.home), settings)),
  slack: (run, settings) => runChat(run, "slack", settings),
  teams: (run, settings) => runChat(run, "teams", settings),
  otel: (run, settings) => runOtel(run, settings, keyed("otel", settings) ? keyFor(run.team, "otel") : null),
  webhooks: runWebhooks,
};
function keyFor(team: string, kind: KindId): string {
  const key = readKeyOf(team, kind);
  if (!key) throw new Error("its key isn't in the machine's secret store any more: connect it again");
  return key;
}

async function useTaken(run: Run, taken: Event): Promise<void> {
  if (taken.chat !== undefined && (taken.source === "slack" || taken.source === "teams")) return takeChat(run, taken.source, taken.chat);
  if (taken.item) {
    const { takeIn, tookWords } = await import("../release/intake.ts");
    const team = loadTeam(run.home, { strict: false });
    run.log(`${taken.source}: ${tookWords(await takeIn({ home: run.home, run: run.dir, team }, [taken.item], run.store))}`);
    return run.fresh();
  }
  if (!taken.request) return;
  const from = await stakeholderFor(run.store, run.team, {
    name: "Your own tools",
    email: "events@connections.invalid",
    role: "a tool of the operator's",
  });
  const request = await addRequest(run.store, run.team, { ...taken.request, from: from.id, by: from.id });
  run.log(`a signed event added request ${request.id}`);
  run.fresh();
}

export async function runTeam(run: Run): Promise<Record<string, string | null>> {
  const said: Record<string, string | null> = {};
  const turn = async (kind: KindId, act: () => Promise<void>): Promise<void> => {
    let problem: string | null = null;
    try {
      await act();
    } catch (error) {
      problem = (error as Error).message.split("\n")[0]?.slice(0, 500) || "it failed";
    }
    said[kind] = problem;
    const before = healthOf(run.team)[kind]?.problem ?? null;
    // One turned off in its own turn keeps no record.
    if (connectionsOf(run.team)[kind]) recordHealth(run.team, kind, problem, new Date(run.now).toISOString());
    if (problem && !before) run.log(`${kind}: ${problem}`);
    if (!problem && before) run.log(`${kind}: works again`);
  };
  if (run.connections.events)
    await turn("events", async () => {
      await drain(run.team, (taken) => useTaken(run, taken), { log: run.log, now: run.now });
      const deaf = await listenerProblem(run.team);
      if (deaf) throw new Error(deaf);
    });
  for (const kind of HOST_KINDS) {
    const last = healthOf(run.team)[kind];
    if (!run.connections[kind] || !last?.problem || run.now - Date.parse(last.at) < HOST_AGAIN_MS) continue;
    await turn(kind, async () => {
      const problem = await reachOf(kind, run.home);
      if (problem) throw new Error(problem);
    });
  }
  for (const [kind, act] of Object.entries(TURNS) as [KindId, (run: Run, settings: Settings) => Promise<void>][]) {
    const settings = run.connections[kind];
    if (settings) await turn(kind, () => act(run, settings));
  }
  return said;
}

// a6g connect run <team>: one look. False when another is at it.
export async function runConnections(name: string): Promise<Record<string, string | null> | false> {
  const entry = readRegistry(name);
  const connections = connectionsOf(name);
  if (!entry?.tasks || entry.worker || !Object.keys(connections).length) return {};
  await keepListening();
  const release = await acquireSlot([join(workOf(name), ".lock")], { waitMin: 0, holder: "connections" });
  if (!release) return false;
  try {
    const store = await openStore({ name, tasks: entry.tasks }, entry.run);
    try {
      const run = runOf(entry, store, connections);
      const said = await runTeam(run);
      await tellTroubles(run, () => [...channels(), ...chatChannels(name)], platform.notify, run.log);
      return said;
    } finally {
      await store.close();
    }
  } finally {
    release();
  }
}

// The watchdog's part, every minute: nothing at all for a team with no connection.
export function kickConnections(name: string): void {
  try {
    if (!Object.keys(connectionsOf(name)).length) return;
    const entry = readRegistry(name);
    if (!entry?.tasks || entry.worker || !existsSync(entry.run)) return;
    const log = openSync(join(workOf(name), "run.out"), "w");
    spawn(process.execPath, [entryOf(FACTORY_ROOT), "connect", "run", name], {
      cwd: entry.run,
      detached: true,
      stdio: ["ignore", log, log],
      env: teamEnv({ A6G_TEAM: undefined, A6G_ROLE: undefined, A6G_HOME_DIR: undefined, A6G_RUN: undefined }),
    }).unref();
    closeSync(log);
  } catch {
    // The next minute looks again.
  }
}
