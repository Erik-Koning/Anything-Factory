// What this machine needs before it can start a project, asked in one place: a6g setup sees to each in turn, the report to
// the web app carries them (lib/fleet.ts MachineNeed), and a start goes through them before it spends anything. The
// words are worked out from facts gathered first, so the tests can give any.
//
// Quick on purpose: the watchdog asks every five minutes. What takes longer (a browser started, a team's rules loaded)
// is a6g doctor's.
import { spawnSync } from "node:child_process";
import { statfsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { appSettings, readAppLink } from "./app.ts";
import { claudeCodeVersion } from "./claude-code.ts";
import * as docker from "./docker.ts";
import { type MachineNeed, NEED_IDS, type NeedFix, type NeedId, ONLINE_MIN, outOfRange } from "./fleet.ts";
import { savedMachineName } from "./machine.ts";
import { shortLine } from "./machine-health.ts";
import { asksFor, githubAccount, ORDERS_DATABASE, projectsSetting, underHome } from "./orders.ts";
import { A6G_HOME, type FactoryPackage, PACKAGE } from "./paths.ts";
import { accounts, gate, loginOf, onOwn, subscriptionLimits, subscriptionState, untilWords } from "./subscriptions.ts";
import * as t3 from "./t3.ts";
import { driver } from "./tasks/mongo.ts";
import { hasUri, readUri } from "./tasks/mongoUri.ts";
import { inShort, readJson } from "./util.ts";

export interface MachineFacts {
  // The installed factory's version (null: none).
  factory: string | null;
  claude: string | null;
  t3: { version: string | null; answers: boolean };
  // The name its operator gave it (null: only the host's).
  name: string | null;
  // The task database: not connected, or what a ping came to (null: it answered).
  database: { connected: boolean; problem: string | null };
  link: { url: string; name: string } | null;
  // Where it starts projects, and one it was told that's gone since.
  folder: { dir: string | null; gone: string | null };
  watchdog: { installed: boolean; lastRun: string | null };
  // Each subscription: whether it's signed in to its own account, and why it's closed to the teams now (null: open).
  subscriptions: { name: string; signedIn: boolean; closed: string | null }[];
  // Who git commits as here, anywhere on the machine. `some`: its settings differ by folder (includeIf), which only a
  // repository in one of them shows.
  git: { found: boolean; name: string | null; email: string | null; some: boolean };
  github: string | null;
  docker: boolean;
  freeGb: number | null;
}

// Room for a checkout, its dependencies and a few members' worktrees; under the first nothing starts.
export const LEAST_GB = 5;
export const WANTED_GB = 20;

type Said = [level: MachineNeed["level"], says: string, fix?: NeedFix | undefined];
export function needsOf(facts: MachineFacts, now = Date.now()): MachineNeed[] {
  const said: Record<NeedId, Said> = {
    factory: facts.factory ? ["ready", `Anything Factory ${facts.factory} is installed`] : ["stop", "Anything Factory isn't installed here yet"],
    claude: claudeNeed(facts.claude),
    t3: t3Need(facts.t3),
    name: facts.name ? ["ready", `It's called ${facts.name}`] : ["look", "It has no name of its own yet, only the host's"],
    database: !facts.database.connected
      ? ["stop", "It isn't connected to the task database, where a project keeps its tasks"]
      : facts.database.problem
        ? ["stop", `The task database can't be used: ${facts.database.problem}`]
        : ["ready", "The task database answers"],
    link: facts.link ? ["ready", `Linked to ${facts.link.url} as ${facts.link.name}`] : ["stop", "It isn't linked to your account on the web app"],
    folder: facts.folder.dir
      ? ["ready", `It starts projects in ${underHome(facts.folder.dir)}`]
      : facts.folder.gone
        ? ["stop", `${underHome(facts.folder.gone)}, where it starts projects, isn't there any more`]
        : ["stop", "It hasn't been told that it may start projects, or in which folder"],
    watchdog: watchdogNeed(facts.watchdog, now),
    subscription: subscriptionNeed(facts.subscriptions),
    git: !facts.git.found
      ? ["stop", "git isn't installed", "install"]
      : facts.git.name && facts.git.email
        ? ["ready", `git commits as ${facts.git.name}`]
        : facts.git.some
          ? ["look", `git has a ${!facts.git.name ? "name" : "email address"} to commit with in some folders only: the projects folder has to be one`]
          : ["stop", `git has no ${!facts.git.name ? "name" : "email address"} to commit with`],
    github: facts.github
      ? ["ready", `GitHub is signed in as ${facts.github}`]
      : ["look", "GitHub isn't signed in: a project can start from a folder here, but not from a repository there, and it can't push"],
    docker: facts.docker
      ? ["ready", "Docker answers"]
      : ["look", "Docker isn't running: a project with a database or another service of its own needs it"],
    disk:
      facts.freeGb === null
        ? ["look", "How much room is left on its disk isn't known"]
        : facts.freeGb < LEAST_GB
          ? ["stop", `Only ${facts.freeGb} GB is free on its disk; a project needs ${WANTED_GB}`]
          : [facts.freeGb < WANTED_GB ? "look" : "ready", `${facts.freeGb} GB is free on its disk`],
  };
  return NEED_IDS.map((id) => {
    const [level, says, fix] = said[id];
    return { id, level, says: shortLine(says), ...(fix ? { fix } : {}) };
  });
}

function claudeNeed(version: string | null): Said {
  if (!version) return ["stop", "Claude Code (claude) isn't installed, or isn't on the PATH", "install"];
  const range = PACKAGE.a6g.claudeCode;
  const side = outOfRange(version, range);
  if (!side) return ["ready", `Claude Code ${version}`];
  // A newer one is no fault of its own: a newer factory will know it.
  return ["look", `Claude Code ${version} is ${side} than what this factory is tested with (${range})`, side === "newer" ? "none" : undefined];
}
function t3Need({ version, answers }: MachineFacts["t3"]): Said {
  if (!version) return ["stop", "T3 Code (t3), which runs the members, isn't installed, or isn't on the PATH", "install"];
  const side = outOfRange(version, t3.SUPPORTED);
  if (side) return ["stop", `T3 Code ${version} is ${side} than this factory supports (${t3.SUPPORTED})`, side === "older" ? "update" : "none"];
  return answers ? ["ready", `T3 Code ${version} answers`] : ["stop", `T3 Code ${version} is installed, but its server doesn't answer`];
}
function watchdogNeed({ installed, lastRun }: MachineFacts["watchdog"], now: number): Said {
  if (!installed) return ["stop", "Its watchdog isn't installed, which takes up what's asked and looks after the teams"];
  if (lastRun && now - Date.parse(lastRun) > ONLINE_MIN * 60_000)
    return ["stop", `Its watchdog last ran ${Math.round((now - Date.parse(lastRun)) / 60_000)} minutes ago; it runs every five`];
  return ["ready", "Its watchdog runs"];
}
function subscriptionNeed(subs: MachineFacts["subscriptions"]): Said {
  const signedIn = subs.filter((sub) => sub.signedIn);
  if (!signedIn.length)
    return ["stop", subs.length ? `No subscription is signed in (${subs.map((sub) => sub.name).join(", ")})` : "No Claude login was found here"];
  const open = signedIn.filter((sub) => !sub.closed);
  // A start stops at one that's closed too: its setup agent has nothing to work on until one opens.
  if (!open.length) return ["stop", `No subscription is open: ${signedIn.map((sub) => sub.closed).join("; ")}`];
  return ["ready", `${open.map((sub) => sub.name).join(", ")} ${open.length === 1 ? "is" : "are"} open`];
}

// --- The facts ---------------------------------------------------------------------------------------------------------

const PING_MS = 5000;
// Whether the task database answers, and shows this machine what's asked of it: null when it does, else why not, with
// nothing of the address in it. Asked twice when nothing answers: one moment off the network would have the site say for
// five minutes that nobody can ask this machine for anything.
async function ping(uri: string, again = true): Promise<string | null> {
  let answered = false;
  try {
    const { MongoClient } = await driver();
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: PING_MS, appName: "a6g" });
    try {
      await client.connect();
      answered = true;
      const id = appSettings()?.machine.id;
      if (id) await asksFor(client, ORDERS_DATABASE, id);
      return null;
    } finally {
      await client.close();
    }
  } catch (error) {
    return again && !answered ? ping(uri, false) : whyNot(inShort(error), answered);
  }
}
// Why the task database can't be used, in words that hold nothing of what it said itself: its address has a password.
export function whyNot(said: string, answered: boolean): string {
  if (answered)
    return /not authorized|not allowed/i.test(said)
      ? "its user may not read what's asked of this machine there"
      : "what's asked of this machine there couldn't be read";
  if (/auth/i.test(said)) return "it refused the user or the password";
  if (/timed? ?out|selection/i.test(said)) return "nothing answered in five seconds (is this address allowed in its network access?)";
  return /ENOTFOUND|EAI_AGAIN|querySrv/i.test(said) ? "its address wasn't found (is there a network?)" : "it refused the connection";
}

// Who git commits as here, asked outside any repository, so it's what a new one gets: from the person's settings, what
// those include, and the machine's own.
export function gitHere(): MachineFacts["git"] {
  if (spawnSync("git", ["--version"], { stdio: "ignore", timeout: 10_000 }).status !== 0) return { found: false, name: null, email: null, some: false };
  const config = (...args: string[]): string | null =>
    spawnSync("git", ["config", ...args], { cwd: "/", encoding: "utf8", timeout: 10_000 }).stdout?.trim() || null;
  return {
    found: true,
    name: config("--get", "user.name"),
    email: config("--get", "user.email"),
    some: config("--get-regexp", "^includeif\\.") !== null,
  };
}
function freeGb(): number | null {
  try {
    const { bavail, bsize } = statfsSync(homedir());
    return Math.floor((bavail * bsize) / 1024 ** 3);
  } catch {
    return null;
  }
}

// `watchdog` is its own word (lib/commands/watchdog.ts), as only it knows where its job and its last run are.
export async function machineFacts(watchdog: MachineFacts["watchdog"], now = new Date()): Promise<MachineFacts> {
  const quietly = <T>(read: () => T, otherwise: T): T => {
    try {
      return read();
    } catch {
      return otherwise;
    }
  };
  const uri = quietly(() => (hasUri() ? readUri() : null), null);
  const [database, serverUp] = await Promise.all([uri ? ping(uri) : null, t3.serverUp()]);
  const settings = quietly(appSettings, null);
  const linked = quietly(() => Boolean(settings && readAppLink()), false);
  const list = quietly(accounts, []);
  const state = quietly(subscriptionState, { readings: {}, estimates: [], week: null });
  const limits = quietly(subscriptionLimits, {});
  const names = list.map((account) => account.name);
  const told = settings?.projects?.dir ?? null;
  const dir = quietly(projectsSetting, null)?.dir ?? null;
  return {
    factory: quietly(() => readJson<FactoryPackage>(join(A6G_HOME, "current", "package.json"))?.version ?? null, null),
    claude: claudeCodeVersion(),
    t3: { version: t3.installedVersion(), answers: serverUp },
    name: savedMachineName(),
    database: { connected: uri !== null, problem: database },
    link: settings && linked ? { url: settings.url, name: settings.machine.name } : null,
    folder: { dir, gone: dir ? null : told },
    watchdog,
    subscriptions: list.map((account) => {
      // A route paid by use has a key in place of a login.
      const login = account.route ? null : quietly(() => loginOf(account), null);
      const open = gate(account.name, state, limits, names, now);
      return {
        name: account.name,
        signedIn: Boolean(account.route) || (login !== null && onOwn(account, login)),
        closed: open.open ? null : `${open.why ?? `${account.name} is closed`}${open.until ? ` (${untilWords(open.until)})` : ""}`,
      };
    }),
    git: gitHere(),
    github: quietly(() => githubAccount(now.getTime()), null),
    docker: docker.answers(),
    freeGb: freeGb(),
  };
}
