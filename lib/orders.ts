// This machine's side of an ask to start a team from the web app (lib/tasks/start.ts, docs/plans/run-from-the-site.md).
//
// A machine takes asks only once its operator said so at its terminal: `a6g connect app --projects <dir>` keeps the
// folder in ~/.a6g/app.json, and from then on its report names the repositories in that folder (lib/fleet.ts). The
// asks are controls of kind `start` in the task graphs' database, where the app writes its other controls; the
// watchdog reads those addressed to this machine at each full run and starts one at a time, in a process of its own
// (a6g projects start <team>, lib/commands/projects.ts), which says each step as a control of kind `starting`. The
// machine's link to the app stays one way: nothing the app answers a report with is acted on.
//
// One under way can be called off (a control of kind `stop-start`), until its team is registered: that's a process of its
// own too (a6g projects stop <team>), since ending what the start began can take a while.
//
// Per ask, in ~/.a6g/orders: <team>.log (everything its steps printed), <team>.pid (the process carrying it out, and when it started),
// <team>.stop.pid (the same, of the one calling it off), <team>.settled (which came first, that or registering the team) and
// <team>.json (what it made, so a second try doesn't refuse its own repository).
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { appSettings } from "./app.ts";
import { type MachineProjects, REPORT_LIMITS } from "./fleet.ts";
import { sameProcess, startOf as processStart } from "./lock.ts";
import { machineName } from "./machine.ts";
import { A6G_HOME, FACTORY_ROOT, readRegistry, type RegistryEntry } from "./paths.ts";
import { unprovenStart } from "./signed-asks.ts";
import { accounts, subscriptionState } from "./subscriptions.ts";
import { holdOf, startingControl, startOf, type StartState, startUnderWay } from "./tasks/controls.ts";
import { type MongoClientLike, storeOver } from "./tasks/mongo.ts";
import {
  GITHUB_LOGIN,
  githubRepoOf,
  READS,
  REPO_NAME,
  repoOf,
  shellWord,
  START_TEAM,
  type StartAsk,
  startFrom,
  type StartStep,
  STEP_WORDS,
  subscriptionsIn,
} from "./tasks/start.ts";
import type { Store } from "./tasks/store.ts";
import { readJson, writeJson } from "./util.ts";

export const ORDERS = join(A6G_HOME, "orders");
export const orderLog = (team: string): string => join(ORDERS, `${team}.log`);
const orderPid = (team: string): string => join(ORDERS, `${team}.pid`);
const stopPid = (team: string): string => join(ORDERS, `${team}.stop.pid`);
const settledFile = (team: string): string => join(ORDERS, `${team}.settled`);
const orderFile = (team: string): string => join(ORDERS, `${team}.json`);
// The database a project from the web app keeps its tasks in: team.json's default (lib/config.ts).
export const ORDERS_DATABASE = "a6g";

// A path under the home folder as ~/…: the home folder's own path names its user.
export const underHome = (path: string): string => (path.startsWith(`${homedir()}/`) ? `~/${path.slice(homedir().length + 1)}` : path);

// The same path as a word of a command to paste: quoted where a shell would split it, with ~/ outside the quotes, where it
// still means the home folder.
export function pathWord(path: string): string {
  const said = underHome(path);
  return said.startsWith("~/") ? `~/${shellWord(said.slice(2))}` : shellWord(said);
}

// Folders macOS asks before letting a background job read: the watchdog is one, so a project in them can't be started.
// Compared by their real paths as the disk has them (realpathSync.native): a Mac's takes either case, so ~/documents is
// ~/Documents, and realpathSync alone gives back the case it was asked with.
const GUARDED = ["Documents", "Desktop", "Downloads"];
export function guardedFolder(dir: string): string | null {
  let home = homedir();
  try {
    home = realpathSync.native(home);
  } catch {}
  return GUARDED.find((name) => `${dir}/`.startsWith(`${join(home, name)}/`)) ?? null;
}

export interface ProjectsSetting {
  // The folder, by its real path.
  dir: string;
  // This machine as the app knows it.
  machine: { id: string; name: string };
}

// Where this machine starts projects for the web app, or null: not linked, not said, or the folder is gone.
export function projectsSetting(): ProjectsSetting | null {
  let settings: ReturnType<typeof appSettings> = null;
  try {
    settings = appSettings();
  } catch {}
  const dir = settings?.projects?.dir;
  if (!settings || typeof dir !== "string" || !dir.startsWith("/")) return null;
  try {
    const real = realpathSync.native(dir);
    return statSync(real).isDirectory() ? { dir: real, machine: settings.machine } : null;
  } catch {
    return null;
  }
}

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};
// Whether a folder already holds a team, or is one's checkout: its rules are in it, or its checkout is beside it.
const hasTeam = (dir: string, name: string): boolean => existsSync(join(dir, name, ".a6g", "team.json")) || existsSync(join(dir, `${name}-a6g`));

// The repositories directly inside `dir` a team could be started on: each a repository of its own (a worktree's .git is
// a file), with a name an ask may carry, and no team yet.
export function offeredRepos(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => REPO_NAME.test(name) && !name.endsWith("-a6g") && isDir(join(dir, name, ".git")) && !hasTeam(dir, name))
    .sort((a, b) => a.localeCompare(b))
    .slice(0, REPORT_LIMITS.repos);
}

// The GitHub account this machine's gh is signed in as, which clones, forks and makes repositories for an ask; null
// when there's none. The watchdog reports it every five minutes, so GitHub is asked at most hourly while there's one,
// and every five minutes while there isn't (an answer kept in ~/.a6g/orders/github.json); a failed asking keeps the
// account it had for a day, and is tried again in ten minutes.
const GITHUB_FILE = join(ORDERS, "github.json");
const askGithub = (): string | null | undefined => {
  const done = spawnSync("gh", ["api", "user", "--jq", ".login"], { encoding: "utf8", timeout: 15_000 });
  if (done.error) return null;
  const login = (done.stdout ?? "").trim();
  if (done.status === 0) return GITHUB_LOGIN.test(login) ? login : null;
  // Signed out says so; anything else (no network, GitHub down) is a failed asking.
  return /not logged|gh auth login|authenticat/i.test(done.stderr ?? "") ? null : undefined;
};
export function githubAccount(now = Date.now(), ask: () => string | null | undefined = askGithub): string | null {
  type Kept = { login: string | null; at: string; tried?: string };
  let kept: Kept | null = null;
  try {
    kept = readJson<Kept | null>(GITHUB_FILE, null);
  } catch {}
  const age = (at: string | undefined) => (at ? now - Date.parse(at) : Infinity);
  // An account is kept an hour; none, five minutes, so signing in shows soon.
  if (kept && age(kept.at) < (kept.login ? 3_600_000 : 300_000)) return kept.login;
  if (kept && age(kept.tried) < 600_000) return age(kept.at) < 86_400_000 ? kept.login : null;
  const login = ask();
  const at = new Date(now).toISOString();
  try {
    mkdirSync(ORDERS, { recursive: true });
    writeJson(GITHUB_FILE, login === undefined ? { login: kept?.login ?? null, at: kept?.at ?? at, tried: at } : { login, at });
  } catch {}
  if (login !== undefined) return login;
  return kept && age(kept.at) < 86_400_000 ? kept.login : null;
}

// What this machine offers the web app (lib/fleet.ts), or null when it starts no projects for it. `github` also says
// this version reads an ask's newer settings (lib/tasks/start.ts NEWER_ASK).
export function machineProjects(now = new Date(), github: () => string | null = () => githubAccount(now.getTime())): MachineProjects | null {
  const setting = projectsSetting();
  if (!setting) return null;
  const { readings } = subscriptionState();
  return {
    dir: underHome(setting.dir),
    repos: offeredRepos(setting.dir),
    subscriptions: accounts()
      .slice(0, REPORT_LIMITS.subscriptions)
      .map(({ name }) => {
        const reading = readings[name];
        return { name, percent: reading && Date.parse(reading.resetsAt) > now.getTime() ? reading.percent : null };
      }),
    github: github(),
    reads: [...READS],
  };
}

// What a try at an ask made, so the next try knows its own: the repository it created, the checkout, and whether the
// team's draft is in it with everything the ask chose recorded (its budget, subscriptions, agreement and wait), which is
// the operator's to change from then on.
export interface OrderMade {
  control: string;
  repo?: string;
  checkout?: string;
  drafted?: boolean;
}
export const orderMade = (team: string): OrderMade | null => {
  try {
    return readJson<OrderMade | null>(orderFile(team), null);
  } catch {
    return null;
  }
};
export function keepOrderMade(team: string, made: OrderMade): void {
  mkdirSync(ORDERS, { recursive: true });
  writeJson(orderFile(team), made);
}

// Where an ask's repository and the team's checkout are, in this machine's projects folder.
export const orderPaths = (ask: Pick<StartAsk, "repo">, dir: string): { repo: string; checkout: string } => {
  const { name } = repoOf(ask);
  return { repo: join(dir, name), checkout: join(dir, `${name}-a6g`) };
};

// The team registered here that the ask `control` made, in the checkout it made for it, or null: what's left of its start
// is that ask's to finish.
export function registeredBy(control: string, team: string): RegistryEntry | null {
  const entry = readRegistry(team);
  const made = orderMade(team);
  return entry && made?.control === control && made.checkout === entry.home ? entry : null;
}

// Why this machine won't start `team` as asked, in words for the operator, or null when it will. What an earlier ask
// under the same name made (its repository, its checkout) is that name's own, not someone else's: an ask made again
// after one stopped carries on with it. `control` is the ask's own id, for one carried on once its team is registered.
export function refusalOf(
  ask: StartAsk,
  team: string,
  setting: ProjectsSetting,
  github: () => string | null = () => githubAccount(),
  control: string | null = null
): string | null {
  const here = machineName();
  if (!START_TEAM.test(team)) return `${team} isn't a team's name: lowercase letters, digits and dashes, starting with a letter.`;
  if (readRegistry(team) && !(control && registeredBy(control, team)))
    return `${here} already runs a team named ${team}. Give this one another short name.`;
  const { name, create } = repoOf(ask);
  if (!REPO_NAME.test(name)) return `${name} isn't a folder's name ${here} takes.`;
  const { repo, checkout } = orderPaths(ask, setting.dir);
  const mine = orderMade(team);
  if (create) {
    if (existsSync(repo) && mine?.repo !== repo)
      return `${underHome(repo)} is there already on ${here}. Choose it as the repository, or give the new one another name.`;
  } else {
    let real: string;
    try {
      real = realpathSync(repo);
    } catch {
      return `${underHome(repo)} isn't on ${here} any more.`;
    }
    // A link in the folder that leads out of it is outside it.
    if (real !== repo || !isDir(join(repo, ".git"))) return `${underHome(repo)} isn't a repository of its own in ${here}'s projects folder.`;
    if (existsSync(join(repo, ".a6g", "team.json"))) return `${underHome(repo)} has a team's rules in it already (.a6g/team.json).`;
  }
  if (existsSync(checkout) && mine?.checkout !== checkout)
    return `${underHome(checkout)} is there already on ${here}: a team's checkout is made beside its repository, under that name.`;
  const known = accounts().map((a) => a.name);
  const unknown = subscriptionsIn(ask).filter((sub) => !known.includes(sub));
  if (unknown.length) return `${here} has no subscription named ${unknown.join(", ")} (it has ${known.join(", ")}).`;
  // GitHub, as this machine's own account: one to clone or fork, or a new one to make there.
  const fromGithub = "github" in ask.repo ? githubRepoOf(ask.repo.github) : null;
  if ("github" in ask.repo && !fromGithub) return `${ask.repo.github} isn't a GitHub repository's name (owner/name).`;
  if (fromGithub || ("create" in ask.repo && ask.repo.publish)) {
    const login = github();
    if (!login) return `${here} isn't signed in to GitHub: run gh auth login there, then ask again.`;
    // Someone else's code runs here as the team sets it up: only when the operator said they trust it.
    if (fromGithub && fromGithub.owner.toLowerCase() !== login.toLowerCase() && ask.trusted !== true)
      return `${fromGithub.full} isn't ${login}'s: ask again, ticking that you trust its code to run on ${here}.`;
  }
  return null;
}

// A process kept by its number and when it started: a number alone may be another program's by now. `control`: the ask
// that a start is carrying out. One an earlier version kept has no start, or no ask.
export interface Kept {
  pid: number;
  started: string | null;
  control: string | null;
}
function readKept(file: string): Kept | null {
  try {
    const [number = "", started = "", control = ""] = readFileSync(file, "utf8").split("\n");
    const pid = Number(number.trim());
    return Number.isInteger(pid) && pid > 0 ? { pid, started: started.trim() || null, control: control.trim() || null } : null;
  } catch {
    return null;
  }
}
const still = (kept: Kept | null): boolean => kept !== null && sameProcess(kept.pid, kept.started);
const keptText = (pid: number, control = ""): string => `${pid}\n${processStart(pid) ?? ""}\n${control ? `${control}\n` : ""}`;

// The process carrying out an ask, and whether it's still there.
export const orderOwner = (team: string): Kept | null => readKept(orderPid(team));
export const orderProcess = (team: string): number | null => orderOwner(team)?.pid ?? null;
export const orderRunning = (team: string): boolean => still(orderOwner(team));
export function keepOrderPid(team: string, pid: number, control = ""): void {
  mkdirSync(ORDERS, { recursive: true });
  const text = keptText(pid, control);
  // Another try: whether the one before it was called off says nothing of this one.
  if (!existsSync(orderPid(team)) || readFileSync(orderPid(team), "utf8") !== text) rmSync(settledFile(team), { force: true });
  writeFileSync(orderPid(team), text);
}
// The process calling one off.
export const stopRunning = (team: string): boolean => still(readKept(stopPid(team)));
export const stopProcess = (team: string): number | null => readKept(stopPid(team))?.pid ?? null;
export function keepStopPid(team: string, pid: number): void {
  mkdirSync(ORDERS, { recursive: true });
  writeFileSync(stopPid(team), keptText(pid));
}

// The names whose start, or the calling off of one, is at work on this machine now, whatever has become of its ask since.
function ordersAtWork(): string[] {
  let names: string[] = [];
  try {
    names = readdirSync(ORDERS);
  } catch {}
  const teams = names.flatMap((name) => /^([^.]+)(?:\.stop)?\.pid$/.exec(name)?.[1] ?? []).filter((team) => START_TEAM.test(team));
  return [...new Set(teams)].filter((team) => orderRunning(team) || stopRunning(team));
}

// Which came first for the ask `control`: calling it off, or registering its team, after which it isn't a start any more.
// Each asks here before it goes ahead, and whether it may is the answer. The file appears whole and is never replaced
// (a link to one that's there fails), so of two at once exactly one goes ahead.
export type Settled = "stop" | "register";
const settledAs = (team: string, control: string): Settled | null => {
  try {
    const [of, which] = readFileSync(settledFile(team), "utf8").trim().split(" ");
    return of === control && (which === "stop" || which === "register") ? which : null;
  } catch {
    return null;
  }
};
export function settleOrder(team: string, control: string, which: Settled): boolean {
  mkdirSync(ORDERS, { recursive: true });
  // One left by another ask under the name.
  if (existsSync(settledFile(team)) && settledAs(team, control) === null) rmSync(settledFile(team), { force: true });
  const mine = `${settledFile(team)}.${process.pid}`;
  writeFileSync(mine, `${control} ${which}\n`);
  try {
    linkSync(mine, settledFile(team));
  } catch {
  } finally {
    rmSync(mine, { force: true });
  }
  return settledAs(team, control) === which;
}
export const orderCalledOff = (team: string, control: string): boolean => settledAs(team, control) === "stop";

// What each program a start runs carries in its environment, and so does whatever that starts: how one it left running
// is told from anybody else's (lib/calling-off.ts).
export const START_MARK = "A6G_START";
export const startMark = (team: string, control: string): string => `${team}/${control}`;

// Starts `a6g projects <what> <team>` in a process of its own, which outlives this one; everything it prints goes to
// the ask's log. `key` names its files: the team's own for a start.
export function launch(what: string, team: string, keep: (key: string, pid: number) => void, key = team): void {
  mkdirSync(ORDERS, { recursive: true });
  const out = openSync(orderLog(key), "a");
  try {
    const child = spawn(process.execPath, [join(FACTORY_ROOT, "bin", "a6g.ts"), "projects", what, team], {
      detached: true,
      stdio: ["ignore", out, out],
      cwd: A6G_HOME,
      env: process.env,
    });
    if (child.pid) keep(key, child.pid);
    child.unref();
  } finally {
    closeSync(out);
  }
}
export const launchOrder = (team: string, control: string): void => launch("start", team, (name, pid) => keepOrderPid(name, pid, control));
export const launchStop = (team: string): void => launch("stop", team, keepStopPid);

// An ask about this machine's part in a team (lib/macs.ts) keeps its files under a key of its own, since a team may be
// started on a machine that's asked to leave it later.
export const macKey = (team: string): string => `${team}.mac`;
// Whether one is at work on this machine now: it and the starts take turns.
export function macsAtWork(): boolean {
  let names: string[] = [];
  try {
    names = readdirSync(ORDERS);
  } catch {}
  return names.some((name) => name.endsWith(".mac.pid") && orderRunning(name.slice(0, -".pid".length)));
}
export const startsAtWork = (): boolean => ordersAtWork().length > 0;

export interface Ask {
  team: string;
  store: Store;
  state: StartState;
}

// An ask this old says nothing any more: its team is long started, or it was dropped. Their stores aren't opened.
export const ASKS_KEPT_DAYS = 30;

// The asks addressed to `machine` (the app's id for it), each with where it stands, by team name.
export async function asksFor(client: MongoClientLike, database: string, machine: string, now = Date.now()): Promise<Ask[]> {
  const rows = await client.db(database).collection("controls").find({ kind: "start" }).toArray();
  // Each team's newest ask, read from the rows alone, says whether its controls are worth reading.
  const newest = new Map<string, Record<string, unknown>>();
  const numbered = (row: Record<string, unknown>): number => Number(/^k(\d+)$/.exec(String(row["id"] ?? ""))?.[1] ?? 0);
  for (const row of rows) {
    const team = String(row["team"] ?? "");
    const before = newest.get(team);
    if (START_TEAM.test(team) && (!before || numbered(row) > numbered(before))) newest.set(team, row);
  }
  const teams = [...newest]
    .filter(([, row]) => {
      const start = row["start"] as { machine?: unknown } | null | undefined;
      return start?.machine === machine && now - Date.parse(String(row["at"] ?? "")) < ASKS_KEPT_DAYS * 86_400_000;
    })
    // As they were asked, the oldest first: so they're taken, and so the web app says whose turn it is.
    .sort(([a, one], [b, other]) => String(one["at"]).localeCompare(String(other["at"])) || a.localeCompare(b))
    .map(([team]) => team);
  const asks: Ask[] = [];
  for (const team of teams) {
    const store = storeOver(client, { name: team, tasks: { store: "mongo", database, lead: null } });
    const state = startOf(await store.controls.all(), now);
    if (state && state.ask.machine === machine) asks.push({ team, store, state });
  }
  return asks;
}

// Whether the team an ask made runs here: registered, and its planner started or the team waiting for its operator.
async function runsHere(team: string, store: Store, control: string): Promise<boolean> {
  const entry = registeredBy(control, team);
  return entry !== null && (existsSync(join(entry.run, "planner-thread")) || holdOf(await store.controls.all()) !== null);
}

// Whether a start can still be called off: not once its team is being registered here, when it's stopped as a team is.
export const mayStop = (team: string, state: StartState): boolean => state.step !== "register" && registeredBy(state.control.id, team) === null;

// The watchdog's part, at each of its runs: an ask nobody has picked up is refused in words, or picked up and started
// (one at a time: the rest wait for the next run); one whose process is gone without a last word is said to have
// stopped; one asked to be called off is, as is one whose ask was cleared or made again; and one that stopped, whose team its operator then set up and started here by
// hand, is said to have started. `launch` starts an ask's process, `stop` the one that calls it off, and `tell` lets the
// operator know through this machine's own channels.
export async function takeOrders(deps: {
  client: MongoClientLike;
  database?: string;
  log: (text: string) => void;
  launch?: (team: string, control: string) => void;
  stop?: (team: string) => void;
  tell?: (team: string, ask: StartAsk, repo: string) => Promise<void> | void;
  now?: number;
}): Promise<void> {
  const setting = projectsSetting();
  if (!setting) return;
  const here = machineName();
  const database = deps.database ?? ORDERS_DATABASE;
  const asks = await asksFor(deps.client, database, setting.machine.id, deps.now);
  // One at a time, whatever it's for, and whatever has become of its ask.
  const atWork = ordersAtWork();
  let busy = atWork.length > 0 || macsAtWork();
  // One whose ask was cleared, or made again, is at something nobody wants any more: it's ended, and the next waits for that.
  for (const team of atWork) {
    const of = orderOwner(team)?.control ?? null;
    const ask = asks.find((a) => a.team === team);
    if (!of || ask?.state.control.id === of || stopRunning(team) || registeredBy(of, team)) continue;
    const store = ask?.store ?? storeOver(deps.client, { name: team, tasks: { store: "mongo", database, lead: null } });
    const newest = (await store.controls.all()).findLast((c) => c.kind === "start");
    if (!newest || newest.id === of || unprovenStart(newest)) continue;
    deps.log(`ending the start of ${team} that was under way: its ask was ${newest.start ? "made again" : "cleared"} on the web app`);
    (deps.stop ?? launchStop)(team);
  }
  for (const { team, store, state } of asks) {
    const say = (progress: Parameters<typeof startingControl>[2]) => store.controls.create(startingControl(team, here, progress));
    const of = state.control.id;
    if (state.step === "waiting") {
      const checked = startFrom(state.ask);
      const refusal = "problem" in checked ? checked.problem : (unprovenStart(state.control) ?? refusalOf(checked, team, setting));
      if (refusal || "problem" in checked) {
        await say({ of, step: "refused", problem: refusal });
        deps.log(`refused the web app's ask to start ${team}: ${refusal}`);
        continue;
      }
      if (busy) continue;
      await say({ of, step: "picked-up", problem: null });
      busy = true;
      const { repo } = orderPaths(checked, setting.dir);
      deps.log(`picked up the web app's ask to start ${team} (${checked.title}) on ${underHome(repo)}: a6g projects shows how it goes`);
      (deps.launch ?? launchOrder)(team, of);
      await deps.tell?.(team, checked, repo);
    } else if (stopRunning(team)) {
      // It says what came of it itself.
    } else if (state.stopping && mayStop(team, state)) {
      const forged = unprovenStart(state.stopping);
      if (forged) deps.log(`left the start of ${team} to go on, though it was asked to stop: ${forged}`);
      else {
        deps.log(`stopping the start of ${team}, as asked from the web app`);
        (deps.stop ?? launchStop)(team);
      }
    } else if (startUnderWay(state) && !orderRunning(team)) {
      const at = state.step as StartStep;
      await say({
        of,
        step: "failed",
        stoppedAt: at,
        problem: `It stopped while ${STEP_WORDS[at].toLowerCase()}, without saying why.`,
        fix: `Its log is ${underHome(orderLog(team))} on ${here}. To carry on from where it stopped, there:`,
        command: `a6g projects start ${team}`,
      });
      deps.log(`the start of ${team} stopped at "${state.step}" without a last word: said so to the web app`);
    } else if (state.step === "failed" && !orderRunning(team) && (await runsHere(team, store, of))) {
      await say({ of, step: "started", problem: null });
      deps.log(`${team} was finished and started by hand after its start stopped: said so to the web app`);
    }
  }
}
