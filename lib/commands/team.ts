// The operator's commands for a team's life: register (alias sync), unregister, start, pause, resume, rotate,
// status, teams, prompt and upgrade.
import { platform } from "../platform/index.ts";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { agentOf, instanceId, isBlind, loadTeam, MEMBER_COMMAND_MIN, modelsOf, type RawTeam, type Team, teamVars } from "../config.ts";
import * as docker from "../docker.ts";
import { defaultModel } from "../models.ts";
import {
  defaultRunDir,
  A6G_HOME,
  currentVersion,
  entryOf,
  FACTORY_ROOT,
  findHome,
  PACKAGE,
  pluginDir,
  readRegistry,
  type RegistryEntry,
  registryFile,
  teamFile,
  teamsDir,
  versionDir,
} from "../paths.ts";
import { interruptAndKeep } from "../actions.ts";
import { connectionsOf, isKind, KINDS } from "../connect/connections.ts";
import { capsFor, describeLimits, describeLoops, groupCaps, pausedUntil } from "../budget.ts";
import { budgetRefusal } from "../layers.ts";
import { loopLimitsOf } from "../loops.ts";
import { keptOrganisation } from "../organisation.ts";
import { applied, readHold, readLimits, resetWords } from "../holds.ts";
import {
  barredOn,
  routeFolders,
  accounts,
  chooseFor,
  describeFallback,
  describeWait,
  paidByUse,
  SUBSCRIPTION_NAME,
  subscriptionLimits,
  subscriptionState,
  subscriptionWeek,
  teamUses,
} from "../subscriptions.ts";
import { outageWords } from "../outages.ts";
import { heldFallbacks, machineLimitWords, plannerBusy, readSteering, retirePlanner, steer } from "../steer.ts";
import { describeSpend, type Spend } from "../tasks/spend.ts";
import { blindSettings, compile, promptFile, writePrompt } from "../prompts.ts";
import { plannerWindow } from "../room.ts";
import { dittoServer, hasToken, writeMcpConfig } from "../ditto.ts";
import { stillGoesOn, yourWord } from "../dispatcher.ts";
import { operatorOnly } from "../session.ts";
import { runner } from "../runner.ts";
import { countsNow } from "../members.ts";
import { releaseTroubles, stillUp } from "../release/standing.ts";
import { stuckNow } from "../stuck.ts";
import { stuckAdvice } from "../tasks/stuck.ts";
import * as t3 from "../t3.ts";
import { die, git, localTime, type Options, parseArgs, readJson, writeJson } from "../util.ts";
import { acquireSlot } from "../lock.ts";
import { answers, applyTeamControls, ensureWatchdog, keptWorktrees, mergedWorktrees, reportTeamState, watchOnce } from "./watchdog.ts";
import { isThisMachine, MACHINE_NAME, machineId, machineName } from "../machine.ts";
import { byNameNow, isQuiet, noForget, whoLeads } from "../tasks/on-team.ts";
import { inTheWay, inTheWayWords, keepRecord, leadTrouble, noteLead, takeOffRecord } from "../on-team.ts";
import { holdLead, holdsLead, mayLead } from "../lead.ts";
import { stopLeaving } from "../leaving.ts";
import { bringForward, dataUnfitFor, noteUpgrade, settingsLostIn, upgradeDone, upgradeRecord, wentBack } from "../upgrade.ts";
import { describeBackup } from "./backup.ts";
import { describeLead, learnWhoLeads, leaseInTheWay, letLeaseGo, releaseLead, subscriptionsAtRegister, takeOver } from "../takeover.ts";
import { isLead, leadName, multiMachine, remoteOf } from "../tasks/machines.ts";
import { noteTrail } from "../trail.ts";
import { underHome } from "../orders.ts";
import {
  actionControl,
  budgetControl,
  type Control,
  describeHold,
  type HoldScope,
  holdOf,
  type Limits,
  limitsOf,
  pauseControl,
  restoreControl,
  resumeControl,
  retireControl,
  retiredOf,
} from "../tasks/controls.ts";
import { fileDesignCheckIn } from "../tasks/design.ts";
import { designOpen, nowIso, OPERATOR, Refused } from "../tasks/model.ts";
import { openStore, type Store } from "../tasks/store.ts";
import { writeRouteLauncher } from "../routes.ts";
import { prepareSandbox } from "../sandbox/register.ts";
import { repoOfRemote, settingsOf } from "../tasks/teams.ts";
import { inStep, openTeamStore } from "../tasks/ops.ts";
import { checkDue, fileGaps, readVerifyLog } from "../verify.ts";

const quote = (text: string): string => (/[\s"']/.test(text) ? `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"` : text);

// --docker <name>: the Docker engine the team's containers run on, by its context's name or its address.
function engineOption(value: Options[string]): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) die("--docker takes a Docker context's name (docker context ls lists them) or an engine's address");
  return value.trim();
}

function homeFrom(arg: string | undefined): string {
  if (arg && process.env.A6G_BOX) die(`no team ${arg}: a member asks about its own`);
  const home = arg ? realpathSync(resolve(arg)) : findHome();
  if (!home) die("run this in a team's checkout, or name it: a6g register <checkout>");
  return home;
}

// The factory version a team runs: its team.json pin ("dev" is the linked source checkout), else this one.
export function versionFor(team: Team): string {
  const version = team.factory ?? PACKAGE.version;
  if (!existsSync(versionDir(version)))
    die(
      `the team pins Anything Factory ${version}, which isn't installed (${versionDir(version)}); run a6g self-install${version === "dev" ? " --link" : ""} from that version's checkout`
    );
  return version;
}

// A member's environment: team.json's vars, then the factory's own, so a var never decides who a member is, where
// its team lives or which Docker engine its containers run on. A member other than the planner runs nothing in the
// background: its turn is its task, and a background command's end would wake it only after the turn had ended and
// handed the task back (hooks/stop.ts), when the planner may have given it to another. It waits in the foreground.
export function memberEnvironment(
  team: Team,
  role: string,
  { home, run, version, engine }: { home: string; run: string; version: string; engine?: docker.Pin | null }
): Record<string, string> {
  // A6G_HOME too: a member's hooks guard the factory's folder wherever the operator keeps it.
  return {
    ...teamVars(team, { home, run }),
    ...(engine ? { DOCKER_HOST: engine.host } : {}),
    ...(role === "planner"
      ? {}
      : {
          CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
          BASH_DEFAULT_TIMEOUT_MS: String(MEMBER_COMMAND_MIN.usual * 60_000),
          BASH_MAX_TIMEOUT_MS: String(MEMBER_COMMAND_MIN.most * 60_000),
        }),
    A6G_TEAM: team.name,
    A6G_ROLE: role,
    ...(team.roles[role]?.base ? { A6G_BASE: team.roles[role].base } : {}),
    A6G_HOME: A6G_HOME,
    A6G_HOME_DIR: home,
    A6G_RUN: run,
    A6G_VERSION: version,
  };
}

export async function register(argv: string[]): Promise<number> {
  operatorOnly("register");
  const { positional, options } = parseArgs(argv, { booleans: ["force", "worker"] });
  const home = homeFrom(positional[0]);
  const team = loadTeam(home);
  const before = readRegistry(team.name);
  const run = before?.run ?? defaultRunDir(team.name);
  const held = await leaseInTheWay(team, run);
  if (held) die(`${team.name} isn't registered here with .a6g/team.json as it is now, which names nobody to stand by: ${held}`);
  await learnWhoLeads(team, run);
  const gone = await clearTheWay(team, run, { worker: Boolean(options["worker"]), force: Boolean(options["force"]) });
  await bringForward(team, run, (text) => console.info(`  ${text}`));
  if (!options["worker"] && isLead(team) && (!before || before.worker)) await bringSubscriptions(team, run, gone);
  const code = registerTeam(home, { force: Boolean(options["force"]), worker: Boolean(options["worker"]), engine: engineOption(options["docker"]) });
  if (code === 0 && !readRegistry(loadTeam(home).name)?.worker) await fileAtRegister(home);
  if (code === 0) {
    stopLeaving(run);
    await dropLease(team, run);
    await goOnRecord(team, run);
    await publishTeam(home);
  }
  return code;
}
// Another machine of the team that has this one's name, or leads it already (lib/on-team.ts): said with what to do about
// it, before anything changes here. With --force the operator says that machine is gone, and its record goes. Resolves to
// that machine's name, or null.
async function clearTheWay(team: Team, run: string, { worker, force }: { worker: boolean; force: boolean }): Promise<string | null> {
  // One that asks to be a worker of a team that names no lead yet: the steps are the same.
  const found = await inTheWay(team, run, worker && team.tasks.lead !== null ? "worker" : "lead");
  if (!found) return null;
  if (!force) die(`${team.name} isn't registered here: ${inTheWayWords(found)}`);
  await takeOffRecord(team, run, found.machine);
  console.warn(
    `  note: ${found.why}. As you said --force, ${found.machine.name} is taken off ${team.name}'s list of machines. If it still runs, it puts itself back within five minutes: a6g unregister ${team.name} there`
  );
  return found.machine.name;
}
// Which subscriptions the team runs on here, where another machine led it (lib/takeover.ts).
async function bringSubscriptions(team: Team, run: string, from: string | null): Promise<void> {
  try {
    const said = await subscriptionsAtRegister(team, run, from);
    if (said) console.info(`  ${said}`);
  } catch (error) {
    console.warn(
      `  note: couldn't read which subscriptions the team ran on before (${(error as Error).message.split("\n")[0]}): a6g subscriptions says which it runs on here`
    );
  }
}
async function goOnRecord(team: Team, run: string): Promise<void> {
  if (team.board.type !== "tasks") return;
  try {
    const store = await openStore(team, run);
    try {
      await noteLead(store, team, run, await keepRecord(store, team.name, run, readRegistry(team.name)?.worker ? "worker" : "lead"));
    } finally {
      await store.close();
    }
  } catch (error) {
    console.warn(
      `  note: couldn't say in the team's store that this machine runs it (${(error as Error).message.split("\n")[0]}); its watchdog tries again within five minutes`
    );
  }
}
// A team that names nobody to stand by any more has no use for its lease. One that can't be let go now stays in force,
// and this machine goes on holding it, until a6g register is run again.
async function dropLease(team: Team, run: string): Promise<void> {
  try {
    const said = await letLeaseGo(team, run);
    if (said) console.info(`  ${said}`);
  } catch (error) {
    console.warn(
      `  couldn't let go of the team's lease (${(error as Error).message.split("\n")[0]}): ${machineName()} goes on holding it; a6g register again lets it go`
    );
  }
}

// Registers the team in `home` to run `version` (else the one its team.json pins). Dies before changing anything
// when it can't.
// A team whose task graph is in Mongo shows in the web app: the lead publishes its settings there (the app reads no
// team.json), and puts it back on the app when it was taken off (unregistered, or from the app). A failure is said, and
// changes nothing else: register again once Mongo answers.
async function publishTeam(home: string): Promise<void> {
  const team = loadTeam(home);
  if (team.board.type !== "tasks" || team.tasks.store !== "mongo" || !isLead(team)) return;
  try {
    const run = readRegistry(team.name)?.run ?? defaultRunDir(team.name);
    // Where others may lead, the store says who does: this machine may have been away.
    const lead = await holdLead(team, () => openStore(team, run));
    if (typeof lead === "string") return console.warn(`  ${team.name}'s settings weren't published for the web app: ${lead}`);
    const store = await openStore(team, run);
    try {
      await store.publish(settingsOf(team, PACKAGE.version, remoteAddress(team.home, remoteOf(team))));
      console.info(`  published ${team.name}'s settings for the web app`);
      if (await putBackOnApp(store, team.name)) console.info(`  ${team.name} was off the web app; it's back on it`);
    } finally {
      await store.close();
    }
  } catch (error) {
    console.warn(`  couldn't publish ${team.name}'s settings for the web app: ${(error as Error).message.split("\n")[0]}`);
  }
}

// The address of a remote of the team's checkout, as git has it, or null when there's no such remote.
function remoteAddress(home: string, remote: string): string | null {
  try {
    return git(home, "remote", "get-url", remote) || null;
  } catch {
    return null;
  }
}

// The repository a registered team works on, as the operator's terminal says it: owner/name on GitHub, or the
// remote's host and path, from the remote it pushes to (team.json push.remote, else origin); with no remote, the
// operator's own repository on this machine (the team's checkout is a worktree of it), under ~/.
function repoLine(home: string): string {
  const remote = readJson<RawTeam | null>(join(home, ".a6g", "team.json"), null)?.push;
  const named = repoOfRemote(remoteAddress(home, (remote && remote.remote) || "origin"));
  if (named) return named.name;
  try {
    return underHome(dirname(git(home, "rev-parse", "--path-format=absolute", "--git-common-dir")));
  } catch {
    return "no repository";
  }
}

// What register files on the team's board without running anything, for the planner: the design check-in, where the
// operator asked to agree the foundation (lib/tasks/design.ts), and the harness's gaps the factory can see: a team with
// a scaffolder and no manifest yet (lib/verify.ts fileGaps; the merge queue files the rest after merges).
async function fileAtRegister(home: string): Promise<void> {
  const team = loadTeam(home);
  const run = readRegistry(team.name)?.run;
  const gaps = Boolean(team.roles["scaffolder"]);
  if (team.board.type !== "tasks" || !run) return;
  try {
    const store = await openTeamStore(team, run, home);
    try {
      const changed = await inStep(store, team);
      if (changed.length) console.info(`  in step with the team's settings for whole journeys: ${changed.map((id) => `#${id}`).join(", ")}`);
      if (!gaps && !team.operator.designCheckIn) return;
      const design = await fileDesignCheckIn(store, team);
      if (design) console.info(`  the design check-in is #${design}: the team builds the foundation, then asks you; features wait until you've agreed it`);
      // The setting turned off doesn't end a check-in already filed: the task holds the features, not the setting.
      const open = team.operator.designCheckIn ? null : designOpen(await store.tasks.all());
      if (open)
        console.warn(
          `  note: the design check-in #${open.id} is still open (${open.status}) and holds features, though operator.designCheckIn is off now: a6g task status ${open.id} done ends it`
        );
      const filed = gaps ? await fileGaps(store, team, home, null) : [];
      if (filed.length) console.info(`  the harness's gaps, for the planner to triage: ${filed.map((id) => `#${id}`).join(", ")}`);
    } finally {
      await store.close();
    }
  } catch (error) {
    console.warn(`  note: couldn't file the design check-in or the harness's gaps (${(error as Error).message.split("\n")[0]})`);
  }
}

function registerTeam(
  home: string,
  { force, version: target, worker = false, engine: requested }: { force: boolean; version?: string; worker?: boolean; engine?: string | undefined }
): number {
  const team = loadTeam(home);
  for (const warning of team.warnings) console.warn(`  note: ${warning}`);
  // Register doesn't write team.json (a change there would hold up every merge until it's committed).
  if (!team.factory && !target)
    console.warn(`  note: team.json pins no factory version, so the team runs whichever version registers it (a6g upgrade ${team.name} pins one)`);
  const problems = t3.contract();
  if (problems.length && !force) die(`T3 Code isn't ready:\n  - ${problems.join("\n  - ")}\n(a6g doctor explains; --force registers anyway)`);
  if (!existsSync(join(home, ".a6g", ".gitignore")))
    console.warn("  note: .a6g/.gitignore is missing; add one with run/ so the team's runtime stays out of git");

  // One that may lead and doesn't now stands by (lib/takeover.ts): it's a worker until it leads, with every role ready
  // for when it does. With --worker it builds meanwhile.
  const may = mayLead(team.tasks).some((m) => isThisMachine(m, team.name));
  const standsBy = !isLead(team) && may ? (worker ? "builds" : "waits") : null;
  if (standsBy) worker = true;
  // A worker machine of a team on several machines runs builders only: the lead runs the rest, the team's environment
  // with it, which testers test against.
  if (worker && !(multiMachine(team) && !isLead(team)))
    die(
      `--worker is for a machine other than the lead of a team whose tasks are in Mongo (team.json tasks.lead${team.tasks.lead ? ` is ${leadName(team)}, and this is ${machineName()}` : " isn't set"})`
    );
  if (!worker && !isLead(team))
    die(`this team's lead is ${leadName(team)} and this is ${machineName()}: register it here with --worker, or make this machine the lead`);

  const version = target ?? versionFor(team);
  const previous = readRegistry(team.name);
  if (previous && previous.home !== home)
    die(`a team named ${team.name} is already registered at ${previous.home}; pick another name or a6g unregister ${team.name}`);
  // One team per checkout: a renamed team would otherwise run beside the old one on the same files.
  const other = teamNames().find((name) => name !== team.name && readRegistry(name)?.home === home);
  if (other) die(`${home} is already registered as the team ${other}; a6g unregister ${other} first, or keep the name ${other}`);
  // The Docker engine its containers run on (lib/docker.ts), for a team that needs one or whose operator names one.
  // It stays the one it has until --docker names another.
  let engine: docker.Pin | null = previous?.docker ?? null;
  let why = "as it was registered";
  const needsDocker = team.environment.needsDocker || team.sandbox !== null;
  if (requested || (needsDocker && !engine)) {
    const engines = docker.contexts();
    const chosen = docker.choose({ requested, engines, up: requested ? [] : docker.running(engines), host: process.env.DOCKER_HOST });
    if ("problem" in chosen) die(chosen.problem);
    ({ pin: engine, why } = chosen);
  }
  // What the lead does while another leads, as it was last registered to.
  const meanwhile = standsBy ?? (may ? previous?.standsBy : undefined);
  const run = previous?.run ?? defaultRunDir(team.name);
  mkdirSync(run, { recursive: true });
  const boxes = team.sandbox ? prepareSandbox(team, team.sandbox, { run, version, engine }) : null;
  const project = previous?.project ?? team.raw.t3ProjectId ?? t3.projectAdd(team.title, home);
  if (!project) die(`couldn't add ${home} as a T3 Code project; add it in T3 Code and put its id in team.json t3ProjectId`);

  const instances: Record<string, t3.ProviderInstance> = {};
  const roles = Object.keys(team.roles).filter((role) => !worker || standsBy || role === "builder");
  // Each role stays on the subscription its instance runs on (the watchdog moves it, lib/steer.ts); a new role starts
  // on the first open one the operator listed for it (a6g subscriptions use), else this Mac's own login.
  const logins = accounts();
  const before = t3.teamInstances(team.name) ?? {};
  const fresh = chooseFor(
    roles.filter((role) => !before[role]),
    {},
    {
      use: teamUses()[team.name],
      accounts: logins,
      state: subscriptionState(),
      limits: subscriptionLimits(),
      barred: barredOn(team.name, modelsOf(team), logins),
    }
  );
  const homeOf = (role: string): string | null => {
    const had = before[role];
    if (had) return had.homePath;
    const chosen = fresh.roles[role];
    return chosen ? (logins.find((a) => a.name === chosen)?.configDir ?? null) : null;
  };
  // The roles that read the operator's taste start with Ditto's server beside T3 Code's tools (lib/ditto.ts). The
  // file names the factory's launcher and holds no secret; the launcher reads the team's token when it starts.
  const withDitto = roles.filter((role) => team.ditto?.roles.includes(role));
  const dittoConfig = withDitto.length ? writeMcpConfig(run, team.name, version) : null;
  if (dittoConfig && !(dittoServer() && hasToken(team.name)))
    console.warn(
      `  note: team.json gives the ${withDitto.join(" and the ")} Ditto, which isn't connected here yet: a6g ditto ${team.name} --grant --server <ditto-mcp.js>`
    );
  // A role on another route than a subscription starts through that route's launcher (lib/routes.ts).
  const byRoute = roles.some((role) => routeFolders(logins).includes(homeOf(role) ?? "")) ? writeRouteLauncher(run, versionDir(version)) : null;
  for (const role of roles) {
    const prompt = writePrompt(team, role, run);
    const flags = [
      `--agent ${agentOf(role, team.roles[role], isBlind(team, role))}`,
      `--plugin-dir ${quote(pluginDir(version))}`,
      `--append-system-prompt-file ${quote(prompt)}`,
      `--setting-sources ${team.isolation === "strict" ? "project" : "user,project"}`,
      // The planner keeps the account's connectors for its email; everyone else gets only T3 Code's tools, and
      // Ditto's where the team's rules give the role them.
      team.isolation === "strict" && role !== "planner" ? "--strict-mcp-config" : null,
      // A blind walker knows only its brief: the repository's own notes stay out of its session (the guard keeps the rest).
      isBlind(team, role) ? `--settings ${quote(blindSettings(run))}` : null,
      dittoConfig && withDitto.includes(role) ? `--mcp-config ${quote(dittoConfig)}` : null,
    ].filter((flag) => flag !== null);
    instances[instanceId(team, role)] = t3.instance({
      displayName: `${team.title} · ${role}`,
      launchArgs: flags.join(" "),
      environment: memberEnvironment(team, role, { home, run, version, engine }),
      compactAt: role === "planner" ? plannerWindow(team) : null,
      homePath: homeOf(role),
      // The planner merges, starts members and talks to the operator: it stays outside.
      binaryPath: (role === "planner" ? null : boxes?.member) ?? (routeFolders(logins).includes(homeOf(role) ?? "") ? byRoute : null),
    });
  }
  t3.writeTeam({
    team: team.name,
    instances,
    project,
    setup: team.worktreeSetup && boxes ? boxes.setup : team.worktreeSetup,
    branchPrefix: team.branchPrefix,
  });

  mkdirSync(teamsDir, { recursive: true });
  // The roles this machine runs, each with its model; `model` is the one its watchdog starts first.
  const models = Object.fromEntries(Object.entries(modelsOf(team)).filter(([role]) => roles.includes(role)));
  const first = worker && !standsBy ? "builder" : "planner";
  const entry: RegistryEntry = {
    name: team.name,
    title: team.title,
    home,
    run,
    project,
    version,
    plannerInstance: instanceId(team, "planner"),
    model: models[first] ?? defaultModel(first),
    models,
    health: team.environment.health,
    needsDocker,
    ...(engine ? { docker: engine } : {}),
    worktreesDir: runner.worktrees(home),
    watchdog: team.watchdog,
    ...(team.backup ? { backup: team.backup } : {}),
    contact: team.contact,
    operator: team.operator,
    ...(team.board.type === "tasks" ? { tasks: team.tasks } : {}),
    mode: team.mode,
    ...(worker ? { worker: true } : {}),
    ...(meanwhile ? { standsBy: meanwhile } : {}),
    ...(worker || meanwhile ? { limits: Object.fromEntries((meanwhile ? ["builder"] : roles).map((role) => [role, team.roles[role]?.limit ?? 0])) } : {}),
    branch: team.branch,
    startPrompt:
      team.startPrompt ??
      'Start the team, or pick it up where your log leaves off: read the documents your rules list, then work through "Each time you wake".',
    registeredAt: new Date().toISOString(),
  };
  writeJson(registryFile(team.name), entry);
  console.info(`a6g: registered ${team.name} (Anything Factory ${version}; T3 project ${project}; run folder ${run})`);
  console.info(
    `  roles${standsBy ? ` (${leadName(team)} leads; this machine stands by${standsBy === "builds" ? ", and its builders work meanwhile" : ""})` : worker ? " (a worker: builders only; testers test on the lead, where the environment runs)" : ""}: ${roles.map((role) => `${role} (${instanceId(team, role)})`).join(", ")}`
  );
  console.info(`  models: ${describeModels(models)}`);
  if (engine)
    console.info(
      `  Docker engine: ${docker.label(engine)}${engine.context ? ` (${engine.host})` : ""}, ${why}: its members and the factory's commands for it use that one (--docker <name> names another)`
    );
  // The subscriptions each role runs on, chosen now rather than at the watchdog's next run (else at that run).
  let steered: ReturnType<typeof steer> = null;
  try {
    steered = steer({ name: team.name, run, worker, model: entry.model, models });
  } catch (error) {
    console.warn(`  note: couldn't choose the subscriptions now (${(error as Error).message.split("\n")[0]}); the watchdog does at its next run`);
  }
  for (const line of steered?.said ?? []) console.info(`  ${line}`);
  const on = steered?.steering.roles ?? {};
  if (Object.values(on).some((name) => name !== null) || Object.keys(steered?.steering.waiting ?? {}).length)
    console.info(`  subscriptions: ${describeSteering(steered?.steering ?? null)}`);
  if (existsSync(join(run, "planner-thread")))
    console.info(`  a planner is running; it keeps the flags it started with until a6g rotate ${team.name} (members started from now get the new ones)`);
  else console.info(`  start it: a6g start ${team.name}`);
  return 0;
}

// Each model and the roles on it, in a line: "claude-fable-5-2 for the planner and scaffolder; claude-opus-5-6 for …".
export function describeModels(models: Record<string, string>): string {
  const on = new Map<string, string[]>();
  for (const [role, model] of Object.entries(models)) on.set(model, [...(on.get(model) ?? []), role]);
  return [...on].map(([model, roles]) => `${model} for the ${roles.join(", ")}`).join("; ");
}

// Each role's subscription on this machine (and the model it runs on, while that isn't its own), and those that wait,
// in a line (lib/steer.ts).
export function describeSteering(steering: ReturnType<typeof readSteering>): string {
  if (!steering) return "not chosen yet";
  const models = heldFallbacks(steering);
  const on = Object.entries(steering.roles).map(([role, name]) => {
    const moving = Object.hasOwn(steering.moving, role) ? `, moving to ${steering.moving[role] ?? `${platform.here}'s own login`} once it's free` : "";
    const fallback = models[role];
    return `${role} on ${name ?? `${platform.here}'s own login`}${moving}${fallback ? `, ${describeFallback(fallback)}` : ""}`;
  });
  const waiting = Object.entries(steering.waiting).map(([role, wait]) => `${role} waits: ${describeWait(wait)}`);
  return [...on, ...waiting].join("; ");
}

// The team off the web app, as the operator, unless it's off already; and back on it, unless it's on. Each resolves to
// whether it changed anything.
export async function takeOffApp(store: Store, team: string, why: string): Promise<boolean> {
  if (retiredOf(await store.controls.all())) return false;
  await store.controls.create(retireControl(team, OPERATOR, why));
  return true;
}
export async function putBackOnApp(store: Store, team: string): Promise<boolean> {
  if (!retiredOf(await store.controls.all())) return false;
  await store.controls.create(restoreControl(team, OPERATOR));
  return true;
}

// a6g unregister <team> --machine <name>: another machine of the team that's gone for good goes off its list, as from the
// web app (lib/tasks/on-team.ts noForget). Nothing happens on that machine.
async function forgetMachine(entry: RegistryEntry, called: string): Promise<number> {
  if (!called) die("usage: a6g unregister <team> --machine <name> (one that's gone for good; on a machine that still runs, a6g unregister <team>)");
  if (called === machineName()) die(`${called} is this machine: a6g unregister ${entry.name} takes it off the team`);
  if (entry.tasks?.store !== "mongo") die(`${entry.name} runs on this machine alone`);
  const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
  try {
    const now = Date.now();
    const all = (await store.machines?.all()) ?? [];
    const named = all.filter((m) => m.name === called);
    // Another may have its name since, once nobody had heard from it for long enough.
    const found =
      named.find((m) => isQuiet(m, now)) ??
      named[0] ??
      die(`no machine of ${entry.name} is called ${called} (${all.map((m) => m.name).join(", ") || "none on record"})`);
    const lead = whoLeads(entry.tasks, all, (await store.lead?.read()) ?? null, now);
    const refused = noForget(entry.name, found, lead?.machine === found.machine, now);
    if (refused) die(refused);
    await store.machines?.remove(found.machine);
    console.info(`a6g: ${called} is off ${entry.name}. If it's on again after all, it puts itself back within a few minutes`);
    return 0;
  } finally {
    await store.close();
  }
}

export async function unregister(argv: string[]): Promise<number> {
  operatorOnly("unregister");
  const { positional, options } = parseArgs(argv, { booleans: ["force"] });
  const name = positional[0] ?? die("usage: a6g unregister <team> [--force | --machine <name>]");
  const entry = readRegistry(name) ?? die(`no team named ${name}`);
  const gone = options["machine"];
  if (gone !== undefined) return forgetMachine(entry, typeof gone === "string" ? gone.trim() : "");
  // What nobody would take down once the team is off this machine.
  const left = stillUp(entry);
  const list = left.map((line) => `  - ${line}`).join("\n");
  if (left.length && !options["force"])
    die(`${name} still has what only this machine takes down:\n${list}\nSee to it first; a6g unregister ${name} --force leaves it as it is`);
  const removed = t3.removeInstances(name);
  rmSync(registryFile(name), { force: true });
  console.info(`a6g: unregistered ${name} (${removed} T3 instances removed; its run folder ${entry.run} and checkout are kept)`);
  if (left.length) console.warn(`  left as it is, for you to take down:\n${list}`);
  // Its connections aren't in its registry entry: kept, with their keys, until they're ended by name.
  const kept = Object.keys(connectionsOf(name)).filter(isKind);
  if (kept.length)
    console.info(
      [
        `  Its connections are kept on this machine, with their keys, for a6g register to go on with. To end ${kept.length === 1 ? "it" : "them"}:`,
        ...kept.map((kind) => `    a6g disconnect ${kind} --team ${name}   (${KINDS[kind].title})`),
      ].join("\n")
    );
  // This machine is no longer one of the team's (lib/on-team.ts). Its lead takes it off the web app too: its tasks and
  // history stay there, and a6g register puts it back.
  if (entry.tasks?.store === "mongo" && entry.worker)
    try {
      const store = await openStore({ name, tasks: entry.tasks }, entry.run);
      try {
        // One that had taken the lead and wasn't through with it: another can take it, which nobody does by itself.
        const led = holdsLead(entry);
        await releaseLead(entry, store);
        if (led) console.warn(`  this machine had the lead of ${name}, and nobody has it now: a6g start ${name} --take-over on the one that's to lead`);
        await store.machines?.remove(machineId());
      } finally {
        await store.close();
      }
    } catch (error) {
      console.warn(
        `  couldn't take this machine off ${name}'s list of machines (${(error as Error).message.split("\n")[0]}): the others there go on counting it as one`
      );
    }
  if (entry.tasks?.store === "mongo" && !entry.worker)
    try {
      const store = await openStore({ name, tasks: entry.tasks }, entry.run);
      try {
        await releaseLead(entry, store);
        await store.machines?.remove(machineId());
        await takeOffApp(store, name, `unregistered on ${machineName()}`);
        console.info(`  ${name} is off the web app (a6g register puts it back)`);
        const others = ((await store.machines?.all()) ?? []).map((m) => m.name).sort();
        if (others.length)
          console.info(
            `  ${others.join(", ")} ${others.length === 1 ? "is" : "are"} still on it, and ${others.length === 1 ? "starts" : "start"} nobody more for it. To take it off there too: a6g unregister ${name} on ${others.length === 1 ? "it" : "each"}`
          );
      } finally {
        await store.close();
      }
    } catch (error) {
      console.warn(`  couldn't take ${name} off the web app: ${(error as Error).message.split("\n")[0]}. An admin can, from its Settings there.`);
    }
  return 0;
}

export const entryFor = (name: string): RegistryEntry =>
  readRegistry(name) ?? die(`no team named ${name} (registered: ${teamNames().join(", ") || "none"})`);
export const teamNames = (): string[] =>
  existsSync(teamsDir)
    ? readdirSync(teamsDir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => f.replace(/\.json$/, ""))
        .filter((name) => !process.env.A6G_BOX || name === process.env.A6G_TEAM)
    : [];

export async function start(argv: string[]): Promise<number> {
  operatorOnly("start");
  const { positional, options } = parseArgs(argv, { booleans: ["take-over"] });
  let entry = entryFor(positional[0] ?? die("usage: a6g start <team> [--take-over]"));
  const other = entry.tasks && (await inTheWay({ name: entry.name, tasks: entry.tasks }, entry.run, entry.worker ? "worker" : "lead"));
  if (other) die(`${entry.name} isn't started here: ${inTheWayWords(other)}`);
  if (options["take-over"]) {
    ensureWatchdog();
    const release = await acquireSlot([join(entry.run, ".watch.lock")], { waitMin: 1, holder: "a6g" });
    if (!release) die(`the watchdog is busy with ${entry.name}; try again in a minute`);
    try {
      const { said, ok } = await takeOver(entry);
      (ok ? console.info : console.error)(`a6g: ${said}`);
      if (!ok) return 1;
    } finally {
      release();
    }
    entry = entryFor(entry.name);
  }
  // A pause the operator or the budget recorded stays until a6g resume, which is the operator's alone: start only starts
  // the watch (the setup agent runs it too). A paused file with no pause recorded (an earlier version's) it lifts.
  if (entry.tasks && !entry.worker) {
    let hold: ReturnType<typeof holdOf> = null;
    let when: string | null = null;
    try {
      const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
      try {
        const controls = await store.controls.all();
        // Or one kept from the lead this machine took over from, which nothing signed proves (lib/takeover.ts).
        const kept = readHold(entry.run);
        hold = holdOf(controls) ?? (kept?.carried ? kept : null);
        when = pausedUntil(controls, limitsOf(controls));
      } finally {
        await store.close();
      }
    } catch (error) {
      console.error(`a6g: couldn't read the team's controls (${(error as Error).message.split("\n")[0]}); a pause recorded there still holds`);
    }
    if (hold) {
      const reset = resetWords(readHold(entry.run), (iso) => localTime(new Date(iso)));
      console.info(
        `a6g: ${entry.name} is paused (${hold.by === "budget" ? "by its budget" : hold.by === "loops" ? "by the watchdog, for spending that went nowhere" : "by the operator"}, ${describeHold(hold)}): ${when ? `auto-resume starts it again ${when} at the earliest, or a6g resume ${entry.name} now` : reset ? `${reset}, or a6g resume ${entry.name} now` : `a6g resume ${entry.name} starts it again`}`
      );
      return status([entry.name]);
    }
  }
  rmSync(join(entry.run, "paused"), { force: true });
  ensureWatchdog();
  const why = await watchOnce(entry.name);
  if (why) {
    console.error(`a6g: ${entry.name} wasn't started: ${why}. When T3 Code doesn't answer, \`t3 service restart\`, then a6g start ${entry.name} again.`);
    await status([entry.name]);
    return 1;
  }
  return status([entry.name]);
}

const PAUSE_USAGE = 'usage: a6g pause <team> [--after tasks | --after journeys [--journeys 3,7]] [--until-reset] [--interrupt] [--note "…"]';

// The operator's control, recorded in the team's store and applied in its run folder at once (the web app's wait for
// the watchdog's next minute). On a worker machine it's recorded only: the lead applies it.
export async function recordControl(entry: RegistryEntry, make: (store: Store) => Promise<Omit<Control, "id" | "version">>): Promise<Control> {
  const tasks = entry.tasks ?? die(`${entry.name} keeps its tickets on a GitHub board, which has no controls`);
  const store = await openStore({ name: entry.name, tasks }, entry.run);
  let control: Control;
  try {
    control = await store.controls.create(await make(store));
  } catch (error) {
    if (error instanceof Refused) die(error.message);
    throw error;
  } finally {
    await store.close();
  }
  mkdirSync(entry.run, { recursive: true });
  // Under the watchdog's lock, so a run applying the same control at the same moment doesn't tell the planner twice;
  // then the web app's view of the team, at once. Busy for a minute, it's left to the watchdog's next minute.
  const release = await acquireSlot([join(entry.run, ".watch.lock")], { waitMin: 1, holder: "a6g" });
  if (!release) {
    console.info("a6g: the watchdog is busy with the team; it applies this within a minute");
    return control;
  }
  try {
    await applyTeamControls(
      entry,
      (text) => appendFileSync(join(entry.run, "watchdog.log"), `${new Date().toISOString().replace(/\.\d+Z$/, "Z")} ${text}\n`),
      (text) => console.error(`a6g: ${text}`)
    );
    await reportTeamState(entry);
  } finally {
    release();
  }
  return control;
}

// What the team's Mac said of an action, once it has (null: nothing yet).
async function actedOn(entry: RegistryEntry, id: string): Promise<string | null> {
  if (!entry.tasks) return null;
  const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
  try {
    return (await store.controls.all()).findLast((c) => c.kind === "acted" && c.acted?.of === id)?.acted?.said ?? null;
  } finally {
    await store.close();
  }
}

// This machine alone: a worker's own pause (its builders), or the operator's when the task graph can't be reached.
function pauseHere(entry: RegistryEntry, paused: boolean): void {
  mkdirSync(entry.run, { recursive: true });
  if (paused) writeFileSync(join(entry.run, "paused"), new Date().toISOString());
  else rmSync(join(entry.run, "paused"), { force: true });
}

// a6g pause <team>: nothing starts or merges from now; running members finish their turn. --after tasks: the work under
// way finishes, reviewed and merged, then the team pauses; --after journeys: the journeys under way (or --journeys)
// finish, verification and polish included, then it pauses. Either way the operator gets a report when it does, and
// work stays stopped until a6g resume. --until-reset: or until the usage limit the team waits on resets, when its
// lead's watchdog resumes it (for a team stopped because its subscription was used up); on a team paused already, it
// only says when the pause ends, and a6g pause without it takes that back. A team whose tickets are on a GitHub board
// can only pause now. --interrupt: a pause now that doesn't wait for anyone, for an emergency: every member at work and
// the planner's current turn are interrupted at once (lib/actions.ts interruptTeam), and none starts again until the
// team is resumed, when the planner starts the interrupted work again from its last commit. On a worker machine, it
// interrupts that machine's builders.
export async function pause(argv: string[]): Promise<number> {
  operatorOnly("pause");
  const { positional, options } = parseArgs(argv, { booleans: ["until-reset", "interrupt"] });
  const entry = entryFor(positional[0] ?? die(PAUSE_USAGE));
  const after = typeof options["after"] === "string" ? options["after"].replace(/s$/, "") : undefined;
  if (after !== undefined && after !== "task" && after !== "journey") die(PAUSE_USAGE);
  const scope: HoldScope = after === "task" ? "tasks" : after === "journey" ? "journeys" : "now";
  const journeys =
    typeof options["journeys"] === "string"
      ? options["journeys"]
          .split(",")
          .map((id) => id.trim().replace(/^#/, ""))
          .filter(Boolean)
      : undefined;
  if (journeys && scope !== "journeys") die("--journeys goes with --after journeys");
  const note = typeof options["note"] === "string" ? options["note"] : "";
  const until = options["until-reset"] ? ("reset" as const) : null;
  const interrupt = options["interrupt"] === true;
  if (interrupt && scope !== "now") die(`--interrupt stops the team now, so it doesn't go with --after\n${PAUSE_USAGE}`);
  // Interrupted here and now, when there's no task graph to ask it through (or it can't be reached).
  const interruptHere = async (): Promise<void> => {
    const result = await interruptAndKeep(entry, async () => []);
    console.info(`a6g: ${result.said}`);
  };
  let recorded: Control | null = null;
  if (!entry.tasks || entry.worker) {
    if (scope !== "now" || until)
      die(
        entry.worker
          ? `pause the team after its work, or until its usage limit resets, from its lead; here, a6g pause ${entry.name} stops this machine's members`
          : `${entry.name} keeps its tickets on a GitHub board, so it can only pause now, until you resume it (a6g pause ${entry.name})`
      );
    pauseHere(entry, true);
    if (entry.worker) {
      console.info(`a6g: this machine's members of ${entry.name} are paused; the rest of the team isn't (a6g pause on its lead pauses it all)`);
      if (interrupt) await interruptHere();
      return 0;
    }
    if (interrupt) await interruptHere();
  } else
    try {
      recorded = await recordControl(entry, async (store) =>
        pauseControl(await store.tasks.all(), entry.name, { scope, journeys, by: OPERATOR, note, until })
      );
    } catch (error) {
      // Stopping must work whatever else doesn't: now is a file on this machine, recorded once the graph is reachable.
      if (scope !== "now") throw error;
      pauseHere(entry, true);
      console.error(
        `a6g: couldn't record the pause in the task graph (${(error as Error).message.split("\n")[0]}): paused on this machine; run a6g pause ${entry.name} again once it's reachable, so the web app and other machines know`
      );
    }
  const hold = readHold(entry.run);
  const goesOn = stillGoesOn(entry);
  console.info(
    scope === "now"
      ? `a6g: ${entry.name} paused: the watchdog sends no ticks and starts nothing, and the planner can't start members or merge.${interrupt ? "" : " Running members finish what they're doing."}${goesOn && ` ${goesOn}`}`
      : `a6g: ${entry.name} is pausing after ${hold ? describeHold(hold) : scope}: that work finishes and merges, nothing else is claimed, and once nothing in it can move the team pauses and you get a report. a6g status ${entry.name} shows what's left.`
  );
  // Asked through the task graph like the web app's, so it's on the record there and the team's Mac says how it went;
  // this command applies it at once (recordControl) and says what it stopped.
  if (interrupt && entry.tasks && !entry.worker) {
    if (!recorded) await interruptHere();
    else {
      const asked = await recordControl(entry, async () => actionControl(entry.name, OPERATOR, "interrupt", note));
      const word = await actedOn(entry, asked.id);
      console.info(word ? `a6g: ${word}` : `a6g: the watchdog interrupts the team's work within a minute; a6g status ${entry.name} shows it.`);
    }
  }
  // As the run folder has it. Asked for and not there: the budget paused the team too, or the watchdog was busy with
  // the team and applies the pause within a minute.
  const reset = resetWords(hold, (iso) => localTime(new Date(iso)));
  if (reset) console.info(`a6g: ${reset}; a6g resume ${entry.name} starts it sooner, and a6g pause ${entry.name} keeps it paused until you do.`);
  else if (until && recorded)
    console.info(
      applied(entry.run)(recorded.id)
        ? `a6g: it stays paused until a6g resume ${entry.name}: its budget paused it too, and a team the budget paused waits for the budget, or for you.`
        : `a6g: a6g status ${entry.name} says when it starts again, once the watchdog has applied the pause.`
    );
  return 0;
}

const BUDGET_USAGE =
  "usage: a6g budget <team> [--account <subscription> | --machine <name>] [--daily <$|%>] [--weekly <$|%>] [--total <$|%>] [--auto-resume | --no-auto-resume] [--restart] [--clear] [--loop-task <$|off>] [--loop-team <$|off>]";

// a6g budget <team>: the team's spending limits, in API-equivalent dollars (lib/budget.ts enforces them: a warning at
// four fifths, a pause after the work under way at the limit, a pause now a tenth past it). With no limit given, what
// they are and what's spent. A limit left out keeps its value and 0 removes it; --restart counts the total from now;
// --auto-resume starts a team the budget paused for a day or week again when the next one starts; --clear removes all.
// --loop-task and --loop-team: after how many dollars with nothing moving forward the watchdog stops a task, and pauses
// the team (lib/loops.ts); "off" turns one off and "default" gives it back to the factory.
// With --account, the limits are on what the team spends on that subscription: reaching one moves the team to its next
// subscription (lib/steer.ts) rather than pausing it, and --clear removes only those. With --machine, a day's and a week's
// are on what it spends on that machine: once there, that one starts nobody more until the next, and the others go on.
export async function budget(argv: string[]): Promise<number> {
  operatorOnly("budget");
  const { positional, options } = parseArgs(argv, { booleans: ["auto-resume", "no-auto-resume", "restart", "clear"] });
  const entry = entryFor(positional[0] ?? die(BUDGET_USAGE));
  if (!entry.tasks) die(`${entry.name} keeps its tickets on a GitHub board, which has no budget`);
  const account = options["account"] === undefined ? null : typeof options["account"] === "string" ? options["account"].trim() : "";
  if (account !== null && !SUBSCRIPTION_NAME.test(account)) die(`${BUDGET_USAGE}\n(--account: a subscription's name, as a6g subscriptions lists it)`);
  if (account && !accounts().some((a) => a.name === account))
    console.warn(`a6g: note: ${account} isn't a subscription on ${platform.here} (a6g subscriptions add); the limits apply wherever it's one`);
  const named = options["machine"];
  if (named !== undefined && (typeof named !== "string" || !MACHINE_NAME.test(named.trim())))
    die(`${BUDGET_USAGE}\n(--machine: a machine's name, as a6g connect mongo --machine sets it)`);
  if (named !== undefined && account !== null) die("--account and --machine are limits of their own: give one at a time");
  if (named !== undefined && options["total"] !== undefined) die("--total: a machine has a limit a day and a week (--daily, --weekly)");
  let machine = typeof named === "string" ? named.trim() : null;
  // The limits in force are the store's (the web app may have changed them a moment ago, and a worker never applies
  // them); the run folder's copy only when the store can't be reached.
  let current = readLimits(entry.run);
  let held = false;
  try {
    const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
    try {
      const controls = await store.controls.all();
      current = limitsOf(controls);
      held = holdOf(controls)?.by === "budget";
      const machines = machine ? ((await store.machines?.all()) ?? []) : [];
      // One that was renamed goes by the name it has now, and so do its limits.
      const [now] = Object.keys(byNameNow({ [machine ?? ""]: null }, machines));
      if (machine && now) machine = now;
      if (machine && current?.machines) current = { ...current, machines: byNameNow(current.machines, machines) };
      if (machine && machines.length && !machines.some(({ name }) => name === machine))
        console.warn(
          `a6g: note: no machine of ${entry.name} is called ${machine} (${machines.map((m) => m.name).join(", ")}); the limits hold once one is`
        );
    } finally {
      await store.close();
    }
  } catch (error) {
    console.error(`a6g: couldn't read the budget from the task graph (${(error as Error).message.split("\n")[0]}); showing this machine's copy`);
  }
  // Each limit in dollars ("40") or as a share of one subscription's week ("60%", over 100% for more than one
  // subscription's worth). One unit for the whole budget: limits given in the other one drop those not given, and a
  // subscription's own are in the budget's unit.
  const keys = ["daily", "weekly", "total"] as const;
  const units = new Set(
    keys.flatMap((key) => (typeof options[key] === "string" ? [String(options[key]).trim().endsWith("%") ? "subscription" : "usd"] : []))
  );
  if (units.size > 1) die("give every limit in dollars, or every limit as a percentage of a subscription, not some of each");
  const unit: "usd" | "subscription" = units.size ? ([...units][0] as "usd" | "subscription") : (current?.unit ?? "usd");
  const switched = unit !== (current?.unit ?? "usd");
  const inForce =
    current !== null && (keys.some((key) => current?.[key] !== null) || Object.keys({ ...current.accounts, ...current.machines }).length > 0);
  // Limits on one subscription, or on one machine, beside the budget's own.
  const one = account ?? machine;
  if (one && switched && inForce)
    die(
      `${entry.name}'s budget is in ${current?.unit === "subscription" ? "percent of a subscription's week" : "dollars"}: give the limits on ${one} the same way (or change the budget's own first)`
    );
  if (account && unit === "subscription" && accounts().find((a) => a.name === account)?.route)
    die(`${account} is paid by use and has no week to take a share of: give ${entry.name}'s budget in dollars`);
  if (units.has("subscription") && paidByUse(entry.name))
    die(`everything ${entry.name} runs on is paid by use, and has no week to take a share of: give its budget in dollars`);
  const base: Partial<Record<(typeof keys)[number], number | null>> | null = account
    ? (current?.accounts?.[account] ?? null)
    : machine
      ? (current?.machines?.[machine] ?? null)
      : current;
  const amount = (key: (typeof keys)[number]): number | null => {
    const given = options[key];
    if (typeof given !== "string") return switched ? null : (base?.[key] ?? null);
    const n = Number(given.trim().replace(/^\$/, "").replace(/%$/, ""));
    const max = unit === "subscription" ? 10_000 : 1_000_000;
    if (!Number.isFinite(n) || n < 0 || n > max)
      die(
        `--${key}: ${unit === "subscription" ? "a percentage of a subscription's week, from 0 (none) to 10,000" : "dollars, from 0 (none) to 1,000,000"}`
      );
    return n === 0 ? null : Math.round(n * 100) / 100;
  };
  const words = describeLimits;
  // When spending that goes nowhere is stopped: dollars, "off", or "default" (the factory's).
  const loops: NonNullable<Limits["loops"]> = { ...(current?.loops ?? {}) };
  for (const [flag, key] of [
    ["loop-task", "task"],
    ["loop-team", "team"],
  ] as const) {
    const given = options[flag];
    if (given === undefined) continue;
    const said = typeof given === "string" ? given.trim().replace(/^\$/, "") : "";
    if (said === "default") Reflect.deleteProperty(loops, key);
    else if (said === "off" || said === "0") loops[key] = null;
    else {
      const n = Number(said);
      if (!said || !Number.isFinite(n) || n < 1 || n > 100_000) die(`--${flag}: dollars from 1 to 100,000, "off", or "default" (the factory's)`);
      loops[key] = Math.round(n * 100) / 100;
    }
  }
  const asked = ["daily", "weekly", "total", "auto-resume", "no-auto-resume", "restart", "clear", "loop-task", "loop-team"].some(
    (key) => options[key] !== undefined
  );
  if (!asked) {
    const spend = readJson<Spend | null>(join(entry.run, "spend.json"), null);
    console.info(
      current
        ? `${entry.name}'s budget: ${words(current)}${current.autoResume ? "; a new day or week resumes a team it paused" : ""}`
        : `${entry.name} has no budget (${BUDGET_USAGE.replace("usage: ", "")})`
    );
    if (!current?.loops || !Object.keys(current.loops).length)
      console.info(`${describeLoops(loopLimitsOf(current)).replace(/^./, (c) => c.toUpperCase())} (the factory's).`);
    if (spend) console.info(describeSpend(spend, current));
    const organisation = keptOrganisation(entry.name, entry.run);
    for (const cap of [...capsFor(organisation, spend ?? { today: 0, week: 0 }), ...groupCaps(organisation, entry.name, [], new Date())])
      console.info(
        `${cap.whose.replace(/^./, (c) => c.toUpperCase())} at most ${[cap.daily && `$${cap.daily} a day`, cap.weekly && `$${cap.weekly} a week`].filter(Boolean).join(" and ")}: that holds whatever its own budget is.`
      );
    return 0;
  }
  const own = (limits: { daily: number | null; weekly: number | null; total: number | null }): boolean =>
    limits.daily !== null || limits.weekly !== null || limits.total !== null;
  let limits: Limits | null = null;
  if (one || !options["clear"]) {
    // The subscriptions' own limits: kept in the same unit, dropped with a switch of the budget's, this one's as asked.
    const each = { ...(switched ? {} : (current?.accounts ?? {})) };
    if (account) {
      const mine = { daily: amount("daily"), weekly: amount("weekly"), total: amount("total") };
      if (options["clear"] || !own(mine)) delete each[account];
      else each[account] = mine;
    }
    const machines = { ...(switched ? {} : (current?.machines ?? {})) };
    if (machine) {
      const its = { daily: amount("daily"), weekly: amount("weekly") };
      if (options["clear"] || !own({ ...its, total: null })) delete machines[machine];
      else machines[machine] = its;
    }
    limits = {
      daily: one ? (current?.daily ?? null) : amount("daily"),
      weekly: one ? (current?.weekly ?? null) : amount("weekly"),
      total: one ? (current?.total ?? null) : amount("total"),
      since: options["restart"] || !current ? nowIso() : current.since,
      autoResume: options["auto-resume"] ? true : options["no-auto-resume"] ? false : (current?.autoResume ?? false),
      unit,
      ...(Object.keys(each).length ? { accounts: each } : {}),
      ...(Object.keys(machines).length ? { machines } : {}),
      ...(Object.keys(loops).length ? { loops } : {}),
    };
    if (!own(limits) && !limits.accounts && !limits.machines && !limits.loops) limits = null;
  }
  const past = limits && budgetRefusal(keptOrganisation(entry.name, entry.run), limits);
  if (past) die(past);
  await recordControl(entry, async () => budgetControl(entry.name, OPERATOR, limits));
  const week = subscriptionWeek();
  console.info(
    limits
      ? `a6g: ${entry.name}'s budget is ${words(limits)}; the watchdog holds the team to it from its next run${switched && current ? ` (the limits that were in ${current.unit === "subscription" ? "percent" : "dollars"} and weren't given again are dropped)` : ""}`
      : `a6g: ${entry.name} has no budget now`
  );
  if (account && limits?.accounts?.[account])
    console.info(
      `a6g: once the team reaches a limit on ${account}, it moves to its next subscription (a6g subscriptions use), and roles with none left wait`
    );
  if (machine && limits?.machines?.[machine])
    console.info(`a6g: once the team reaches a limit on ${machine}, that machine starts nobody more until the next day or week, and its others go on`);
  // A change doesn't lift a pause the budget made, but with auto-resume the watchdog does once nothing is over.
  if (held)
    console.info(
      limits?.autoResume
        ? `a6g: the budget paused ${entry.name}; with auto-resume, the watchdog starts it again at its next run if nothing is over now, else when the next day or week does`
        : `a6g: the budget paused ${entry.name}, and it stays paused: a6g resume ${entry.name} starts it`
    );
  if (limits?.unit === "subscription")
    console.info(
      week
        ? `a6g: one subscription's week is about $${Math.round(week).toLocaleString("en-US")} API-equivalent, as last measured (a6g subscriptions)`
        : "a6g: the subscription hasn't been measured yet, so the budget isn't checked until it is (the watchdog reads it every quarter hour; a6g subscriptions check reads it now)"
    );
  return 0;
}

// a6g resume <team> [--note "…"]: work starts again; the note goes to the planner, as the operator's feedback.
export async function resume(argv: string[]): Promise<number> {
  operatorOnly("resume");
  const { positional, options } = parseArgs(argv);
  const entry = entryFor(positional[0] ?? die('usage: a6g resume <team> [--note "…"]'));
  const note = typeof options["note"] === "string" ? options["note"] : "";
  if (!entry.tasks || entry.worker) pauseHere(entry, false);
  else
    try {
      await recordControl(entry, async () => resumeControl(entry.name, OPERATOR, note));
    } catch (error) {
      pauseHere(entry, false);
      rmSync(join(entry.run, "hold.json"), { force: true });
      console.error(
        `a6g: couldn't record the resume in the task graph (${(error as Error).message.split("\n")[0]}): this machine carries on, but claims still see the pause there until a6g resume ${entry.name} reaches it`
      );
      return 1;
    }
  console.info(`a6g: ${entry.name} resumed${note && entry.tasks ? "; the planner has your note" : ""}`);
  return 0;
}

// A fresh planner thread: after register changed the instances (a running thread keeps its old flags), or to
// clear a long context. Refused while the planner has members running (they report to it), while it's in the
// middle of a turn, and whenever T3 Code can't say which. The old one is retired inside the watchdog's lock for the
// team, so a watchdog run can't start or adopt a planner halfway through.
export async function rotate(argv: string[]): Promise<number> {
  operatorOnly("rotate");
  const entry = entryFor(argv[0] ?? die("usage: a6g rotate <team>"));
  const { refused, old, now } = await rotateTeam(entry);
  if (refused) die(`rotate: ${refused}`);
  console.info(`a6g: ${entry.name}'s planner was ${old || "none"}, now ${now}`);
  return 0;
}

// The rotation itself, for a6g rotate and the web app's restart of the planner (a6g act): why it didn't happen, or the
// planner's thread before and after.
export async function rotateTeam(entry: RegistryEntry): Promise<{ refused: string | null; old: string; now: string }> {
  const file = join(entry.run, "planner-thread");
  let old = "";
  const refused = await watchOnce(entry.name, () => {
    old = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
    if (!old) return null;
    const busy = plannerBusy(entry.run, "rotate");
    if (busy) return busy;
    retirePlanner(entry.run);
    return null;
  });
  const now = existsSync(file) ? readFileSync(file, "utf8").trim() : "not started (see the watchdog log)";
  return { refused, old, now };
}

// Where each team stands: paused or active, its planner and the members running, whether its environment answers
// (team.json's health URLs) and what's drained, the worktrees kept for their work, and the watchdog's last lines.
export async function status(argv: string[]): Promise<number> {
  // For a program: what's wrong, by name (lib/health.ts), and 1 when something is.
  if (argv.includes("--json")) {
    const asked = argv.filter((arg) => arg !== "--json");
    const health = await (await import("../health.ts")).healthOf((asked.length ? asked : teamNames()).map(entryFor));
    console.info(JSON.stringify(health, null, 2));
    return health.status === "ok" ? 0 : 1;
  }
  const names = argv.length ? argv : teamNames();
  if (!names.length) console.info("no teams registered yet: a6g init sets one up");
  for (const name of names) {
    const entry = entryFor(name);
    const planner = existsSync(join(entry.run, "planner-thread")) ? readFileSync(join(entry.run, "planner-thread"), "utf8").trim() : null;
    const thread = planner ? runner.show(planner) : null;
    const hold = readHold(entry.run);
    const pausing = hold !== null && !hold.settledAt && hold.scope !== "now";
    const flags = [
      existsSync(join(entry.run, "paused")) ? "paused" : pausing ? "pausing" : null,
      existsSync(join(entry.run, "complete")) ? "complete" : null,
    ].filter((flag) => flag !== null);
    console.info(
      `== ${name} (${entry.title}) ${flags.length ? flags.join(", ") : "active"} · factory ${entry.version} · ${repoLine(entry.home)} · ${entry.home}`
    );
    const leads = await describeLead(entry);
    if (leads) console.info(`   ${leads}`);
    const unanswered = leadTrouble(entry.run);
    if (unanswered) console.info(`   ${unanswered}`);
    console.info(
      `   planner ${planner ?? "none"}${thread ? ` (${[thread.status, thread.model ? `on ${thread.model}` : null].filter(Boolean).join(", ")})` : ""}`
    );
    const counts = planner ? countsNow(entry.run, planner) : [];
    console.info(
      `   members running: ${counts.length ? counts.map((row) => `${row.instance.replace(`a6g-${name}-`, "")} ${row.n}`).join(", ") : planner ? "none" : "-"}`
    );
    const steering = readSteering(entry.run);
    if (steering && (Object.values(steering.roles).some((on) => on !== null) || Object.keys(steering.waiting).length))
      console.info(`   subscriptions: ${describeSteering(steering)}`);
    for (const line of outageWords(entry.run)) console.info(`   ${line}`);
    // Why its ready work starts nobody, where that's so (lib/stuck.ts).
    const stuck = await stuckNow(entry).catch(() => null);
    if (stuck)
      console.info(
        `   stuck: nothing has started since ${localTime(new Date(stuck.since))}, though work is ready. ${[stuck.why, stuckAdvice(stuck, name)].filter(Boolean).join(" ")}`
      );
    const health = entry.health ?? [];
    if (health.length) {
      const up = await Promise.all(health.map((target) => answers(target)));
      const state = up.every(Boolean) ? "up" : up.some(Boolean) ? "partly up" : "down";
      console.info(
        `   environment: ${state} (${health.map((target, i) => `${target.replace(/^any:/, "")} ${up[i] ? "answers" : "doesn't answer"}`).join(", ")})`
      );
    } else console.info("   environment: no health URLs in team.json, so not checked");
    if (entry.docker) console.info(`   Docker engine: ${docker.label(entry.docker)}${docker.answers(entry.docker) ? "" : ", which isn't running"}`);
    if (hold && pausing)
      console.info(
        `   pausing after ${describeHold(hold)} (asked ${hold.since.slice(0, 16)}): left ${hold.left.join("; ") || "nothing, so it pauses at the watchdog's next run"}${hold.stuck.length ? `; stopped: ${hold.stuck.join("; ")}` : ""}`
      );
    else if (hold?.settledAt && hold.scope !== "now")
      console.info(`   paused after ${describeHold(hold)} at ${hold.settledAt.slice(0, 16)}: a6g resume ${name} carries on`);
    const reset = resetWords(hold, (iso) => localTime(new Date(iso)));
    if (reset) console.info(`   ${reset}`);
    for (const line of await yourWord(entry)) console.info(`   waiting on you: ${line}`);
    const spend = readJson<Spend | null>(join(entry.run, "spend.json"), null);
    if (spend) console.info(`   ${describeSpend(spend, readLimits(entry.run))}`);
    for (const line of machineLimitWords(entry.run)) console.info(`   ${line}`);
    const saved = describeBackup(entry.run) ?? (entry.backup && !entry.worker ? "not backed up yet, though team.json asks for it" : null);
    if (saved) console.info(`   ${saved}`);
    for (const { says, since } of await releaseTroubles(entry))
      console.info(`   live app: ${says}${since ? ` (since ${localTime(new Date(since))})` : ""}`);
    const drain = join(entry.home, ".a6g", "run", "state", "drain");
    if (existsSync(drain)) console.info(`   draining: ${readFileSync(drain, "utf8").trim()} (a6g drain off, from the team's checkout)`);
    // The merge queue's last check of the integration branch: its pages and its end-to-end suite.
    const checked = readVerifyLog(entry.home).at(-1);
    if (checked) console.info(`   checked after merges: ${checked}`);
    const due = checkDue(entry.home);
    if (due)
      console.info(
        `   a check after merges is due${due.at ? ` since ${localTime(new Date(due.at))}` : ""}${due.after ? ` (after ${due.after})` : ""}: the next merge runs it`
      );
    const kept = keptWorktrees(entry.run);
    if (kept.length)
      console.info(
        `   kept ${kept.length} finished worktrees that may hold work (nothing deletes them; a6g clean ${entry.name} says what each holds): ${kept.join("; ")}`
      );
    const merged = mergedWorktrees(entry);
    if (merged) console.info(`   ${merged}`);
    const log = join(entry.run, "watchdog.log");
    if (existsSync(log)) for (const line of readFileSync(log, "utf8").trim().split("\n").slice(-3)) console.info(`   ${line}`);
  }
  return 0;
}

// Every registered team on a line: its version, whether it runs, the repository it works on and its checkout (a6g
// status says more).
export function teams(): number {
  for (const name of teamNames()) {
    const entry = readRegistry(name);
    if (!entry) continue;
    const hold = readHold(entry.run);
    const state = existsSync(join(entry.run, "paused"))
      ? "paused"
      : hold && !hold.settledAt && hold.scope !== "now"
        ? "pausing"
        : existsSync(join(entry.run, "complete"))
          ? "complete"
          : "active";
    console.info(`${name.padEnd(20)} ${String(entry.version).padEnd(8)} ${state.padEnd(9)} ${repoLine(entry.home).padEnd(32)} ${underHome(entry.home)}`);
  }
  return 0;
}

// a6g prompt <team|checkout> <role>: the text the role works under, compiled now.
export function prompt(argv: string[]): number {
  const [target, role] = argv;
  const home = (target ? readRegistry(target)?.home : undefined) ?? homeFrom(target);
  const team = loadTeam(home);
  if (!role || !team.roles[role]) die(`usage: a6g prompt <team> <role> (${Object.keys(team.roles).join(", ")})`);
  process.stdout.write(compile(team, role));
  const entry = readRegistry(team.name);
  if (entry) console.error(`\n(the registered copy is ${promptFile(entry.run, role)})`);
  return 0;
}

// team.json with its pin set to version, changing only that line (or adding one after "name"), so the commit is one
// line and the operator's formatting stays; a file that doesn't allow that is written out whole.
export function pinned(text: string, version: string): string {
  const pin = `"factory": ${JSON.stringify(version)}`;
  const edited = /"factory"\s*:\s*"[^"\n]*"/.test(text)
    ? text.replace(/"factory"\s*:\s*"[^"\n]*"/, pin)
    : text.replace(/^([ \t]*)"name"\s*:\s*"[^"\n]*",[ \t]*\n/m, (line, indent: string) => `${line}${indent}${pin},\n`);
  const wanted = { ...(JSON.parse(text) as RawTeam), factory: version };
  // Only when the edit changed nothing else (a "factory" inside vars, before the top-level one, mustn't be it).
  try {
    if (isDeepStrictEqual(JSON.parse(edited), wanted)) return edited;
  } catch {}
  return `${JSON.stringify(wanted, null, 2)}\n`;
}

// a6g upgrade <team> --back: the release its last upgrade moved it from, whose own code registers it again.
async function goBack(entry: RegistryEntry, flags: { force: boolean; engine: string | undefined }): Promise<number> {
  const last = upgradeRecord(entry.run);
  if (!last) die(`${entry.name} has no upgrade to go back from; a6g upgrade ${entry.name} <version> moves it to any that's installed (a6g versions)`);
  if (last.backAt || (last.doneAt && entry.version === last.from)) die(`${entry.name} is back on ${last.from} already`);
  if (![last.from, last.to].includes(entry.version))
    die(`${entry.name} runs ${entry.version}, which isn't where its last upgrade left it (${last.to}): a6g upgrade ${entry.name} <version> names one`);
  if (!existsSync(versionDir(last.from))) die(`Anything Factory ${last.from} isn't installed any more (a6g versions): install it again first`);
  const code = await moveTo(entry, last.from, { ...flags, does: "factory.went-back" });
  if (code !== 0) {
    console.error(`a6g: ${entry.name} didn't go back to ${last.from}; what ${last.from} said is above`);
    return code;
  }
  wentBack(entry.run, last);
  console.info(
    `a6g: ${entry.name} is back on ${last.from}, with the work it did on ${last.to}.${last.backup && existsSync(last.backup) ? ` Its data from before the upgrade is in ${underHome(last.backup)}.` : ""} This Mac's watchdog still runs ${currentVersion() ?? "the current release"}: a6g versions use ${last.from} moves it too.`
  );
  return 0;
}

// Another installed release's own code moves the team to it, once the team's data is known to fit there.
async function moveTo(
  entry: RegistryEntry,
  version: string,
  { force, engine, does = "factory.upgraded" }: { force: boolean; engine: string | undefined; does?: string }
): Promise<number> {
  const team = loadTeam(entry.home, { strict: false });
  const unfit = await dataUnfitFor(team, entry.run, version);
  if (unfit) die(`${entry.name} stays on ${entry.version}: ${unfit}`);
  const lost = settingsLostIn(team, version);
  if (lost.length && !force)
    die(
      `${entry.name} stays on ${entry.version}: ${version} doesn't know ${lost.join(", ")} in .a6g/team.json, and would run the team without ${lost.length === 1 ? "it" : "them"}. Take ${lost.length === 1 ? "it" : "them"} out first, or --force moves it there without`
    );
  const flags = [...(force ? ["--force"] : []), ...(engine ? ["--docker", engine] : [])];
  const result = spawnSync(process.execPath, [entryOf(versionDir(version)), "upgrade", entry.name, version, ...flags], {
    stdio: "inherit",
    env: { ...process.env, A6G_HANDED_OVER: "1", A6G_UPGRADING: version },
  });
  if (result.status === 0) noteMove(team, entry, version, does);
  return result.status ?? 1;
}
// In the audit trail of a team that keeps one: by the release the operator asked, since one it went back to may not know
// of any.
const noteMove = (team: Team, { run, version: from }: RegistryEntry, to: string, does: string): void => {
  if (from !== to) noteTrail(team, run, { does, target: `team ${team.name}`, detail: `${from} → ${to}` });
};

// a6g upgrade <team> [version] [--force] [--docker <name>]: register the team again on an installed version (this one
// by default), then move its pin there. It runs in the version it moves to, whose code compiles the prompts and
// writes the instances; the pin moves only once that worked. --docker names the team's Docker engine, as register's.
export async function upgrade(argv: string[]): Promise<number> {
  operatorOnly("upgrade");
  const { positional, options } = parseArgs(argv, { booleans: ["force", "back"] });
  const entry = entryFor(positional[0] ?? die("usage: a6g upgrade <team> [version] [--force] [--docker <name>], or a6g upgrade <team> --back"));
  if (options["back"]) {
    if (positional[1]) die("--back goes to the release the team came from: name none");
    return goBack(entry, { force: Boolean(options["force"]), engine: engineOption(options["docker"]) });
  }
  const version = positional[1] ?? PACKAGE.version;
  const engine = engineOption(options["docker"]);
  if (!existsSync(versionDir(version))) die(`Anything Factory ${version} isn't installed (a6g versions lists them)`);
  const force = Boolean(options["force"]);
  if (realpathSync(versionDir(version)) !== realpathSync(FACTORY_ROOT)) {
    if (process.env.A6G_UPGRADING === version)
      die(`Anything Factory ${version} at ${versionDir(version)} handed the upgrade back; run it from that version`);
    return moveTo(entry, version, { force, engine });
  }
  const held = await leaseInTheWay(loadTeam(entry.home), entry.run);
  if (held) die(`${entry.name} stays on ${entry.version}: its team.json names nobody to stand by any more, and ${held}`);
  noteUpgrade(entry, version);
  await bringForward(loadTeam(entry.home), entry.run, (text) => console.info(`a6g: ${text}`));
  registerTeam(entry.home, { force, version, worker: Boolean(entry.worker) && entry.standsBy !== "waits", engine });
  await dropLease(loadTeam(entry.home), entry.run);
  await publishTeam(entry.home);
  const file = teamFile(entry.home);
  writeFileSync(file, pinned(readFileSync(file, "utf8"), version));
  // The prompts' sources include team.json, so compile them again with the pin in it.
  const team = loadTeam(entry.home);
  for (const role of Object.keys(team.roles)) writePrompt(team, role, entry.run);
  upgradeDone(entry.run);
  if (!process.env.A6G_UPGRADING) noteMove(team, entry, version, "factory.upgraded");
  console.info(`a6g: ${entry.name} now pins Anything Factory ${version}. Commit .a6g/team.json on the integration branch.`);
  // A planner already running keeps the version it started on, and its guard with it, until a fresh one starts: so a
  // new rule (Opus while Fable is used up) can be refused by the old guard. Ask the lead for the restart the web app's
  // "Restart the planner" asks for: the members under way finish, nothing new starts, and the next planner runs this
  // version.
  if (!entry.worker && existsSync(join(entry.run, "planner-thread"))) {
    try {
      // Closed once it's asked: a Mongo store left open keeps this process alive, and the team's merge lock with it
      // when the upgrade runs under one (a6g lock merge -- a6g upgrade …).
      const store = await openStore(team, entry.run);
      try {
        await store.controls.create(actionControl(entry.name, OPERATOR, "rotate", `upgraded to ${version}`));
      } finally {
        await store.close();
      }
      console.info(`a6g: asked for the planner to restart on ${version} once the members under way have finished; a6g status shows it`);
    } catch (error) {
      console.warn(
        `a6g: couldn't ask for the planner's restart (${(error as Error).message.split("\n")[0]}): a6g rotate ${entry.name} once its members are idle`
      );
    }
  }
  return 0;
}
