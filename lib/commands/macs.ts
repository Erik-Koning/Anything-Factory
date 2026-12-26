// a6g projects join | leave | lead <team>
//
// Carries out what the web app asked of this machine's part in a team (lib/macs.ts): the watchdog runs it in a process of
// its own, and the operator runs it to carry on one that stopped. Each step is said to the web app as a control of kind
// `mac-said`; one that fails says why, and what to run here.
//
//   join   waits until the team's rules on GitHub name its lead, clones its integration branch to
//          <projects>/<repository>-a6g, sets the subscriptions it was asked to build on, registers it as a worker
//          (a6g register --worker) and runs its watchdog. Run again, it does what's left.
//   leave  starts nobody more here, waits for those at work or stops them, hands back what they had claimed, and takes
//          the team off this machine (a6g unregister). Its checkout stays.
//   lead   waits until the team's rules on its remote say this machine may lead, takes them in, and runs
//          a6g start <team> --take-over.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join as path } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { interruptTeam } from "../actions.ts";
import { type LastWord, took, tookOf } from "../asks-taken.ts";
import { cloneWhole, type DockerDeps, engineByHand, engineForStart, graph, jsonOf, lookForDocker, run, type Sh, Stop, tail } from "../carrying-out.ts";
import { channels } from "../channels.ts";
import { loadTeam } from "../config.ts";
import { type Pin, useEngine } from "../docker.ts";
import { inTheWay, type MachineNeed, type NeedId } from "../fleet.ts";
import { holdsLead, inForce, leaseCopy, mayLead } from "../lead.ts";
import { leaving, stopLeaving } from "../leaving.ts";
import { isThisMachine, machineName, machineNames } from "../machine.ts";
import { asSigned, joinPath, macOrders, macRefusal } from "../macs.ts";
import {
  githubAccount,
  keepOrderMade,
  keepOrderPid,
  macKey,
  orderLog,
  orderMade,
  orderProcess,
  orderRunning,
  ORDERS_DATABASE,
  pathWord,
  type ProjectsSetting,
  projectsSetting,
  underHome,
} from "../orders.ts";
import { FACTORY_ROOT, readRegistry, type RegistryEntry } from "../paths.ts";
import { platform } from "../platform/index.ts";
import { runner } from "../runner.ts";
import { unproven } from "../signed-asks.ts";
import { accounts, loginOf, setTeamUses, teamUses } from "../subscriptions.ts";
import * as t3 from "../t3.ts";
import { macSaidControl } from "../tasks/controls.ts";
import { type MacAsk, type MacDoes, macAskWords, macEnded, macFrom, macOf, type MacState, type MacStep, macStepWords } from "../tasks/mac.ts";
import { fetchRemote, remoteOf, strangeRules } from "../tasks/machines.ts";
import { move, OPERATOR, type Task } from "../tasks/model.ts";
import { SILENT_MINUTES } from "../tasks/start.ts";
import type { Store } from "../tasks/store.ts";
import { die } from "../util.ts";
import { githubRepo, remoteUrl } from "./pr.ts";
import { machineNeeds } from "./watchdog.ts";

export interface MacDeps extends DockerDeps {
  store: Store;
  setting: ProjectsSetting;
  // Stand-ins for the tests, as a start has them (lib/commands/projects.ts CarryDeps).
  sh?: Sh;
  github?: () => string | null;
  needs?: () => Promise<MachineNeed[] | undefined>;
  engine?: (team: string, checkout: string) => Pin | null;
  // Who of the team is at work here, by role, or null when T3 Code can't say; and stopping them.
  atWork?: (entry: RegistryEntry) => string[] | null;
  interrupt?: typeof interruptTeam;
}

// The ask was withdrawn or made again, or another was made of this machine, while this was at it: the newer word stands.
class Withdrawn extends Error {}
// Nothing more can be done now: the watchdog takes it up again (lib/macs.ts).
class Waits extends Error {}

// What leading needs of this machine: what a start does. Joining needs GitHub too, which its members push to.
const TO_LEAD: readonly NeedId[] = ["claude", "t3", "subscription", "git", "disk"];
const TO_JOIN: readonly NeedId[] = [...TO_LEAD, "github"];
// Stops at everything in the way here, said at once and before anything is changed. One whose subscriptions are used up for
// now goes on all the same: its members start once one is open.
async function nothingInTheWay(
  { deps, here, carryOn }: Pick<Carrying, "deps" | "here" | "carryOn">,
  needs: readonly NeedId[],
  doing: string
): Promise<void> {
  const signedIn = accounts().some((account) => account.route || loginOf(account));
  const faults = inTheWay((await (deps.needs ?? machineNeeds)()) ?? [])
    .filter(({ id }) => needs.includes(id) && !(id === "subscription" && signedIn))
    .map(({ says }) => says);
  if (faults.length)
    throw new Stop(
      faults.length === 1 ? `${faults[0]}.` : `${faults.length} things are in the way on ${here}.`,
      faults.length === 1 ? null : faults.join("; "),
      `a6g setup says what puts each right, and does what it can; ${doing} then carries on. On ${here}:`,
      `a6g setup; ${carryOn[1]}`
    );
}

interface Carrying {
  team: string;
  ask: MacAsk;
  deps: MacDeps;
  here: string;
  // What it's carried on with, once what stopped it is put right.
  carryOn: readonly [string, string];
  sh: Sh;
  a6g: (args: string[], cwd: string) => { code: number; out: string };
  begin: (step: MacStep, note?: string | null) => Promise<void>;
  // Says why it waits, once, and ends this process.
  wait: (step: "waits" | "leaving" | "leading", why: string) => Promise<never>;
}

// The team's rules, as every Mac of it reads them. Until they name a lead, this Mac would lead the team too.
async function rulesNameALead(
  { team, deps, here, carryOn, wait }: Pick<Carrying, "team" | "deps" | "here" | "carryOn" | "wait">,
  { repo, branch, gh }: { repo: string; branch: string; gh: (args: string[]) => { code: number; out: string } }
): Promise<void> {
  const read = gh(["api", `repos/${repo}/contents/.a6g/team.json?ref=${encodeURIComponent(branch)}`]);
  const file = read.code === 0 ? jsonOf<{ content?: string }>(read.out) : null;
  const rules = file?.content ? jsonOf<{ name?: string; tasks?: { lead?: string | null } }>(Buffer.from(file.content, "base64").toString("utf8")) : null;
  // A branch the team has never pushed isn't there yet: its lead pushes it as it names itself.
  if (rules && rules.name !== team)
    throw new Stop(`${branch} of ${repo} holds the rules of another team than ${team}.`, null, "Ask again from the team's page.");
  const lead = rules?.tasks?.lead;
  if (!lead)
    await wait(
      "waits",
      "The team's rules don't name its lead yet, which another Mac needs before it can build. The lead puts that in and pushes it, which takes a few minutes while it runs."
    );
  // One that led the team once builds for it like any other, since whoever leads now has the lead by its lease.
  const held = isThisMachine(lead, team) ? inForce(await deps.store.lead?.read()) : null;
  if (isThisMachine(lead, team) && !(held && !isThisMachine(held.machine, team)))
    throw new Stop(
      `The team's rules name ${lead} as its lead, which is what ${here} is called.`,
      null,
      `Give this Mac another name (a6g connect mongo --machine <name>), then, on ${here}:`,
      carryOn[1]
    );
}

async function joinTeam({ team, ask, deps, here, carryOn, sh, a6g, begin, wait }: Carrying): Promise<string | null> {
  const repo = ask.repo ?? "";
  const branch = ask.branch ?? "";
  const checkout = joinPath(repo, deps.setting.dir);
  const github = deps.github ?? (() => githubAccount());
  const gh = (args: string[], timeoutMin?: number) => sh("gh", args, { cwd: deps.setting.dir, ...(timeoutMin === undefined ? {} : { timeoutMin }) });
  const registered = readRegistry(team);
  if (!registered) {
    await nothingInTheWay({ deps, here, carryOn }, TO_JOIN, "joining");
    // As this machine's GitHub account: its members push their work there, for the lead to review and merge.
    const who = github() ?? `${platform.here}'s GitHub account`;
    const seen = gh(["api", `repos/${repo}`]);
    const info = seen.code === 0 ? jsonOf<{ full_name?: string; archived?: boolean; permissions?: Record<string, boolean> }>(seen.out) : null;
    if (!info)
      throw new Stop(`GitHub says ${who} can't see ${repo}.`, tail(seen.out), `Ask its owner to give ${who} access. Then, on ${here}:`, carryOn[1]);
    if (typeof info.full_name === "string" && info.full_name.toLowerCase() !== repo.toLowerCase())
      throw new Stop(`GitHub says ${repo} is ${info.full_name} now.`, null, "Point the team's checkout on its lead at that, then ask again.");
    if (!(info.permissions?.["push"] || info.permissions?.["maintain"] || info.permissions?.["admin"]))
      throw new Stop(
        `${who} can read ${repo} but not push to it, and what's built on ${here} reaches the team's lead through it.`,
        null,
        `Ask its owner to let ${who} write to it. Then, on ${here}:`,
        carryOn[1]
      );
    await rulesNameALead({ team, deps, here, carryOn, wait }, { repo, branch, gh });
  }

  await begin("repository");
  if (!registered && existsSync(path(checkout, ".git"))) {
    // From an earlier try: used again when it's the same repository, and brought up to date.
    const url = remoteUrl(checkout, "origin");
    if ((url ? githubRepo(url) : null)?.toLowerCase() !== repo.toLowerCase())
      throw new Stop(`${underHome(checkout)} holds another repository than ${repo}.`, null, `Move it out of the way, then, on ${here}:`, carryOn[1]);
    const moved = sh("git", ["pull", "--quiet", "--ff-only", "origin", branch], { cwd: checkout });
    if (moved.code !== 0) throw new Stop(`git couldn't bring ${underHome(checkout)} up to date.`, tail(moved.out), ...carryOn);
  } else if (!registered) {
    const cloned = cloneWhole(checkout, (into) => gh(["repo", "clone", repo, into, "--", "--branch", branch, "--quiet"], 30));
    if (cloned.code !== 0) throw new Stop(`gh couldn't clone ${repo} into ${underHome(checkout)}.`, tail(cloned.out), ...carryOn);
  }

  await begin("register");
  // What it's to build on here, and nothing left from when it was on the team before.
  if (ask.use?.length || !registered) {
    const { [team]: _was, ...others } = teamUses();
    setTeamUses(ask.use?.length ? { ...others, [team]: { "*": ask.use } } : others);
  }
  const home = registered?.home ?? checkout;
  const engine = (deps.engine ?? engineForStart)(team, home);
  useEngine(engine);
  lookForDocker(home, engine, { docker: deps.docker, wait: deps.wait, here, carryOn: carryOn[1], team });
  const taken = a6g(["register", home, "--worker"], home);
  if (taken.code !== 0)
    throw new Stop(
      "a6g register didn't take it.",
      tail(taken.out),
      ...(engineByHand(taken.out, `a6g register ${pathWord(home)} --worker`, carryOn[1], here) ?? carryOn)
    );
  const started = a6g(["start", team], home);
  if (started.code !== 0) throw new Stop(`${here} is registered with the team, but its watchdog didn't run for it.`, tail(started.out), ...carryOn);
  return null;
}

// Whom T3 Code has at work for the team here, by role.
function membersAtWork(entry: RegistryEntry): string[] | null {
  const roles = t3.teamInstances(entry.name);
  if (!roles) return null;
  const roleOf = new Map(Object.entries(roles).map(([role, { id }]) => [id, role]));
  return runner.atWork(entry.project, [...roleOf.keys()])?.map((thread) => roleOf.get(thread.instance) ?? "member") ?? null;
}

async function leaveTeam({ team, ask, deps, here, carryOn, a6g, begin, wait }: Carrying): Promise<string | null> {
  const entry = readRegistry(team);
  // An earlier try got that far.
  if (!entry) return null;
  // From here on nobody is started here (lib/commands/watchdog.ts fillWorkerSlots).
  leaving(entry.run);
  const unknown = (): Stop => new Stop(`T3 Code can't say who is at work on ${here}.`, null, ...carryOn);
  if (ask.stop === "now") {
    await begin("leaving");
    const { outcome, said } = await (deps.interrupt ?? interruptTeam)(entry, async () => []);
    if (outcome === "failed") throw new Stop(`Not everybody at work on ${here} could be stopped.`, tail(said), ...carryOn);
  } else {
    const at = (deps.atWork ?? membersAtWork)(entry) ?? null;
    if (at === null) throw unknown();
    if (at.length)
      await wait(
        "leaving",
        `${at.length === 1 ? `The ${at[0]}` : `${at.length} members`} at work on ${here} ${at.length === 1 ? "finishes" : "finish"} first.`
      );
  }
  // From here on it's done, whatever is asked: the last moment it can be taken back.
  if (ask.stop !== "now") await begin("leaving");
  // What they hadn't handed in, for any Mac to claim.
  const names = machineNames(team);
  const freed: Task[] = [];
  for (const task of await deps.store.tasks.all()) {
    if (task.status !== "building" || !task.claim || !names.includes(task.claim.machine)) continue;
    const written = await deps.store.tasks.replace(move(task, "approved", "release", OPERATOR, { all: [] }, { why: `${here} left the team` }));
    if (written) freed.push(written);
  }
  const gone = a6g(["unregister", team], entry.home);
  if (gone.code !== 0) throw new Stop(`a6g unregister didn't take ${team} off ${here}.`, tail(gone.out), ...carryOn);
  stopLeaving(entry.run);
  return [
    `The team's checkout stays on ${here}, in ${underHome(entry.home)}.`,
    ...(freed.length
      ? [
          `${freed.map((t) => `#${t.id}`).join(", ")} ${freed.length === 1 ? "is" : "are"} free to claim again; what was built of ${freed.length === 1 ? "it" : "them"} and not handed in is in the worktrees there.`,
        ]
      : []),
  ].join(" ");
}

// Whether this machine may lead, by the team's rules with these tasks.
const mayHere = (tasks: { lead?: string | null; standby?: readonly string[] } | undefined, team: string): boolean =>
  [tasks?.lead, ...(tasks?.standby ?? [])].some((name) => isThisMachine(name, team));
// Whether the only change of the team's rules in `tip` beside this checkout's is that this machine may lead: what the ask
// is for, as the lead put it in (lib/commands/name-lead.ts).
function onlyLetsItLead(home: string, tip: string, team: string, sh: Sh): boolean {
  type Raw = { tasks?: { standby?: string[] } & Record<string, unknown> };
  const [was, is] = ["HEAD", tip].map((at) => jsonOf<Raw>(sh("git", ["show", `${at}:.a6g/team.json`], { cwd: home }).out));
  if (!was || !is) return false;
  const without = ({ tasks: { standby: _standby, ...tasks } = {}, ...raw }: Raw): object => ({ ...raw, tasks });
  const [before, after] = [was.tasks?.standby ?? [], is.tasks?.standby ?? []];
  return (
    isDeepStrictEqual(without(was), without(is)) &&
    before.every((name) => after.includes(name)) &&
    after.every((name) => before.includes(name) || isThisMachine(name, team))
  );
}
async function readyToLead(entry: RegistryEntry, { team, deps, here, carryOn, sh, a6g, begin, wait }: Carrying): Promise<void> {
  await nothingInTheWay({ deps, here, carryOn }, TO_LEAD, "taking the lead");
  if (!mayLead(entry.tasks).some((name) => isThisMachine(name, team))) {
    const own = loadTeam(entry.home, { strict: false });
    const remote = remoteOf(own);
    const tip = fetchRemote(entry.home, remote, own.branch);
    if (!tip) throw new Stop(`${here} can't read ${own.branch} from ${remote}.`, null, ...carryOn);
    const rules = jsonOf<{ tasks?: { lead?: string | null; standby?: string[] } }>(sh("git", ["show", `${tip}:.a6g/team.json`], { cwd: entry.home }).out);
    if (!mayHere(rules?.tasks, team))
      await wait(
        "waits",
        `The team's rules don't say yet that ${here} may lead it. The lead puts that in and pushes it, which takes a few minutes while it runs.`
      );
    // Where the team merges through its host, others can change the rules there: those wait for this machine's operator.
    const strange =
      strangeRules(entry.home, own, tip, "HEAD", [".a6g/team.json"]) ??
      (onlyLetsItLead(entry.home, tip, team, sh) ? null : strangeRules(entry.home, own, tip, "HEAD"));
    if (strange) throw new Stop(`${strange}.`, null, ...carryOn);
    await begin("register");
    const moved = sh("git", ["merge", "--quiet", "--ff-only", tip], { cwd: entry.home });
    if (moved.code !== 0) throw new Stop(`git couldn't bring ${underHome(entry.home)} up to date.`, tail(moved.out), ...carryOn);
    const taken = a6g(["register", entry.home, "--worker"], entry.home);
    if (taken.code !== 0) throw new Stop("a6g register didn't take the team's rules.", tail(taken.out), ...carryOn);
  }
  if (!(await deps.store.lead?.read()))
    await wait("waits", "The team's lead hasn't said yet that another may take over from it, which takes it a minute while it runs.");
  await begin("leading");
}
async function leadTeam(carrying: Carrying): Promise<string | null> {
  const { team, here, carryOn, a6g, wait } = carrying;
  const entry = readRegistry(team);
  if (!entry) throw new Stop(`${here} isn't on ${team} any more.`);
  // It finished taking over by itself since an earlier look.
  if (!entry.worker) return null;
  // Once it has the lead nothing is in the way any more: what's left of taking over is gone on with.
  if (!holdsLead(entry)) await readyToLead(entry, carrying);
  const began = a6g(["start", team, "--take-over"], entry.home);
  // The lease says who leads, whatever else that command had to do and couldn't.
  const now = readRegistry(team) ?? entry;
  if (!holdsLead(now)) throw new Stop(`${here} didn't take the lead.`, tail(began.out), ...carryOn);
  if (now.worker)
    await wait(
      "leading",
      `${here} has the lead now, and is still taking over: ${leaseCopy(now.run)?.lease.waits ?? tail(began.out)}. It tries again each minute.`
    );
  return began.code === 0 ? null : `Its watchdog didn't run for the team right after, and tries again each minute: ${tail(began.out)}`;
}

const CARRY: Record<MacDoes, (carrying: Carrying) => Promise<string | null>> = { join: joinTeam, leave: leaveTeam, lead: leadTeam };

// Carries out the ask `state` of `team`, saying each step as it begins. Resolves to what became of it: "waits" when the
// watchdog is to take it up again.
export async function carryOutMac(team: string, state: MacState, deps: MacDeps): Promise<"done" | "waits" | "stopped"> {
  const here = machineName();
  const of = state.control.id;
  const sh = deps.sh ?? run;
  let step: MacStep = "picked-up";
  const said = (word: LastWord) => deps.store.controls.create(macSaidControl(team, here, { of, ...word }));
  const say = (next: MacStep, more: Partial<LastWord> = {}) => said({ step: next, problem: null, ...more });
  // The last word is kept here too: when the store is away for it, the watchdog says it again (lib/macs.ts).
  const end = async (is: "over" | "stopped", word: LastWord): Promise<void> => {
    took(state.control, is, { said: word });
    try {
      await said(word);
    } catch (error) {
      console.error(`a6g: and couldn't say so to the web app yet: ${tail((error as Error).message)}`);
    }
  };
  const stillAsked = async (): Promise<MacState> => {
    const now = macOf(asSigned(await deps.store.controls.all()), state.ask.machine);
    if (now?.control.id !== of) throw new Withdrawn("another ask was made of this machine");
    if (now.withdrawn) throw new Withdrawn("the ask was withdrawn");
    return now;
  };
  const checked = macFrom(state.ask);
  const refusal = "problem" in checked ? checked.problem : (unproven(state.control) ?? macRefusal(checked, team, deps.setting, deps.github));
  // One that leaves may have been taken off the team by an earlier try, which didn't get to say so.
  const on = readRegistry(team);
  const left = state.ask.do === "leave" && on === null && ["leaving", "picked-up", "failed"].includes(state.own ?? "");
  // And one that was still taking over leads now.
  const led = state.ask.do === "lead" && on !== null && !on.worker && (state.own === "waits" || state.own === "leading" || state.own === "failed");
  if ("problem" in checked || (refusal && !left && !led)) {
    await end("over", { step: "refused", problem: refusal });
    console.info(`a6g: refused the ask of ${macAskWords(state.ask)} (${team}): ${refusal}`);
    return "stopped";
  }
  const carryOn = [`Once that's put right, on ${here}:`, `a6g projects ${checked.do} ${team}`] as const;
  if (checked.do === "join" && !readRegistry(team)) keepOrderMade(macKey(team), { control: of, checkout: joinPath(checked.repo ?? "", deps.setting.dir) });
  let note: string | null;
  try {
    note = await CARRY[checked.do]({
      ...{ team, ask: checked, deps, here, carryOn, sh },
      a6g: (args, cwd) => sh(process.execPath, [path(FACTORY_ROOT, "bin", "a6g.ts"), ...args], { cwd }),
      begin: async (next, remark = null) => {
        await stillAsked();
        step = next;
        await say(next, remark ? { note: remark } : {});
        console.info(`a6g: ${team}: ${macStepWords({ ask: checked, step: next }).toLowerCase()}`);
      },
      wait: async (next, why) => {
        const { step: last, problem, at } = await stillAsked();
        // The lead said that it can't (lib/commands/name-lead.ts): that's the last word on the ask.
        if (macEnded({ step: last })) throw new Withdrawn("the team's lead said it can't");
        // One that has the lead says so again now and then, or it would count as gone quiet (lib/tasks/mac.ts silentAfter).
        const long = next === "leading" && Date.now() - Date.parse(at) > (SILENT_MINUTES / 2) * 60_000;
        if (last !== next || problem !== why || long) await say(next, { problem: why });
        throw new Waits(why);
      },
    });
  } catch (error) {
    if (error instanceof Waits) {
      console.info(`a6g: ${team} waits: ${error.message}`);
      return "waits";
    }
    if (error instanceof Withdrawn) {
      took(state.control, "over");
      console.info(`a6g: ${team} stops here: ${error.message}`);
      return "stopped";
    }
    const word: LastWord = {
      ...{ step: "failed", stoppedAt: step },
      ...(error instanceof Stop
        ? { problem: error.message, said: error.said, fix: error.fix, command: error.command }
        : { problem: `Something went wrong on ${here}.`, said: tail((error as Error).message), fix: carryOn[0], command: carryOn[1] }),
    };
    console.error(
      `a6g: ${team} stopped while ${macStepWords({ ask: checked, step }).toLowerCase()}: ${word.problem}${word.said ? ` (${word.said})` : ""}`
    );
    await end("stopped", word);
    await tellStopped(team, checked, word.problem ?? "");
    return "stopped";
  }
  await end("over", { step: "done", problem: null, ...(note ? { note } : {}) });
  console.info(`a6g: ${team}: ${macStepWords({ ask: checked, step: "done" }).toLowerCase()}${note ? ` (${note})` : ""}`);
  return "done";
}

// One that stopped, through this machine's own channels: the web app shows it too, to whoever looks.
async function tellStopped(team: string, ask: MacAsk, problem: string): Promise<void> {
  for (const channel of channels()) {
    try {
      await channel.send(
        `[Anything Factory] ${team}: ${machineName()} stopped`,
        `The web app asked ${macAskWords(ask)} (${team}), and it stopped: ${problem}\n\nWhat to do is on the team's page on the web app, and in ${underHome(orderLog(macKey(team)))} on that machine.\n`
      );
    } catch {}
  }
}

export async function carryOnMac(what: MacDoes, team: string): Promise<number> {
  const setting = projectsSetting() ?? die("this machine takes no asks of the web app's: a6g connect app --projects <dir> lets it");
  const client = await graph();
  try {
    const order = (await macOrders(client, ORDERS_DATABASE, setting.machine.id)).find((each) => each.team === team);
    if (!order || order.state.ask.do !== what) die(`the web app hasn't asked this machine to ${what} ${team} (a6g projects lists what it asked)`);
    const { state, store } = order;
    if (state.withdrawn) die("that ask was withdrawn on the web app: ask again from there");
    if (state.step === "expired") die("that ask was never picked up, and was dropped after a day: ask again from the web app");
    const forged = unproven(state.control);
    if (forged) die(forged);
    if (state.step === "done") {
      console.info(`a6g: ${team}: ${macStepWords(state).toLowerCase()} already`);
      return 0;
    }
    const key = macKey(team);
    // This Mac's own word on it, not the store's (lib/asks-taken.ts).
    if (tookOf(state.control) === "over") die("that ask was acted on once already, and is over: ask again from the web app");
    // The watchdog wrote this process's own id before starting it; anyone else's is another try, still at it.
    if (orderRunning(key) && orderProcess(key) !== process.pid) die(`that's under way right now (its log: ${underHome(orderLog(key))})`);
    keepOrderPid(key, process.pid, state.control.id);
    took(state.control, "open");
    return (await carryOutMac(team, state, { store, setting })) === "stopped" ? 1 : 0;
  } finally {
    await client.close();
  }
}
