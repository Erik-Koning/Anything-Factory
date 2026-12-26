// a6g doctor: is this machine ready to run teams? Checks the tools, T3 Code against the range this factory supports
// and against what its adapter reads, the launcher and the watchdog, disk space, and every registered team. Each run
// keeps its failures and warnings for the machine's next report to the web app (lib/machine-health.ts), and the
// watchdog runs it hourly for that, quietly (--quiet). Run by the watchdog's launchd job, it never reads a team's
// checkout (in ~/Documents that would ask macOS for access on node's behalf): what it says of each team is what the
// registry and the run folder hold.
//
//   a6g doctor [--quiet]
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { browserProblem } from "../browser.ts";
import { claudeCodeHere, tooOldFor, tooOldWords } from "../claude-code.ts";
import { loadTeam, TeamError } from "../config.ts";
import * as docker from "../docker.ts";
import { emailSettings, readKey } from "../email.ts";
import { heartbeatSettings, hostOf, lastPing } from "../heartbeat.ts";
import { fallbackModel, modelName } from "../models.ts";
import { A6G_HOME, entryOf, type FactoryPackage, PACKAGE, readRegistry, versionDir } from "../paths.ts";
import { leadTrouble } from "../on-team.ts";
import { pathWord } from "../orders.ts";
import { platform } from "../platform/index.ts";
import { promptFile, promptStale } from "../prompts.ts";
import { tightRoom } from "../room.ts";
import { builtFor, imageThere } from "../sandbox/image.ts";
import { missingLogins } from "../sandbox/login.ts";
import { hasRouteKey, ROUTE_NAMES, takesKey } from "../routes.ts";
import { readSteering } from "../steer.ts";
import { accounts, configDirOf, describeWait, loginOf, modelNotices, onOwn, sameLogins, teamUses } from "../subscriptions.ts";
import * as t3 from "../t3.ts";
import { type Finding, saveFindings } from "../machine-health.ts";
import { localTime, readJson, which } from "../util.ts";
import { readToken, whatsappSettings } from "../whatsapp.ts";
import { teamNames } from "./team.ts";
import { keptWorktrees, watchdogLoaded } from "./watchdog.ts";

const version = (command: string, args = ["--version"]): string | null =>
  /(\d+\.\d+\.\d+)/.exec(spawnSync(command, args, { encoding: "utf8" }).stdout ?? "")?.[1] ?? null;

const SOURCES = /sources ([0-9a-f]{16}) -->/;
// A team pinned to another version is judged by that version's own code: its a6g prompt loads the rules with its
// loader (which may read what this one refuses, or the other way round) and compiles each prompt now, to compare with
// the registered copy (a prompt's sources hash includes the version that compiled it). stale is null when that version
// writes no sources hash to compare; error is what its a6g prompt said when it failed.
function pinnedStale(pin: string, name: string, run: string, roles: string[]): { stale: string[] | null } | { error: string } {
  const root = versionDir(pin);
  const stale: string[] = [];
  for (const role of roles) {
    const compiled = spawnSync(process.execPath, [entryOf(root), "prompt", name, role], {
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, A6G_HANDED_OVER: "1", NODE_COMPILE_CACHE: join(root, ".cache"), A6G_NODE_CACHE: "1" },
    });
    if (compiled.status !== 0)
      return { error: `${compiled.stderr ?? ""}`.trim().split("\n").slice(0, 3).join(" ") || `a6g prompt ${name} ${role} exited ${compiled.status}` };
    const now = SOURCES.exec(compiled.stdout ?? "")?.[1];
    if (!now) return { stale: null };
    const file = promptFile(run, role);
    if (SOURCES.exec(existsSync(file) ? readFileSync(file, "utf8").slice(0, 400) : "")?.[1] !== now) stale.push(role);
  }
  return { stale };
}

// Runs doctor: prints what it found (unless --quiet), and keeps it for the machine's next report. Exits 1 on a failure.
export async function doctor(args: string[] = []): Promise<number> {
  const results = await findings({ checkouts: !process.env.A6G_LAUNCHD });
  try {
    saveFindings(results);
  } catch {}
  if (!args.includes("--quiet")) for (const [level, text] of results) console.info(`${level.padEnd(4)}  ${text}`);
  return results.some(([level]) => level === "FAIL") ? 1 : 0;
}

// What doctor finds, in order. Without `checkouts` (the watchdog's run), each team is judged by its registry entry and
// run folder only: its rules, its prompts and its pinned version are left to a run at the terminal.
export async function findings({ checkouts = true }: { checkouts?: boolean } = {}): Promise<Finding[]> {
  const results: Finding[] = [];
  const ok = (text: string) => results.push(["ok", text]);
  const warn = (text: string) => results.push(["warn", text]);
  const fail = (text: string) => results.push(["FAIL", text]);

  // The factory is TypeScript that Node runs as it is: 22.18, 23.6 or newer strips the types itself.
  ok(`node ${process.versions.node} runs the factory's TypeScript`);
  for (const tool of ["git", "sqlite3"]) (which(tool) ? ok : fail)(`${tool}${which(tool) ? "" : " is missing"}`);

  const claude = version("claude");
  if (!claude) fail("Claude Code (claude) isn't on PATH");
  else (t3.satisfies(claude, PACKAGE.a6g.claudeCode) ? ok : warn)(`Claude Code ${claude} (this factory is tested with ${PACKAGE.a6g.claudeCode})`);

  const t3Version = t3.installedVersion();
  const contract = t3.contract();
  if (!t3Version) fail("T3 Code (t3) isn't on PATH: https://github.com/pingdotgg/t3code");
  else if (contract.length) for (const problem of contract) fail(problem);
  else ok(`T3 Code ${t3Version}: in range ${t3.SUPPORTED}, and its database, CLI and settings are what this factory reads`);
  (await t3.serverUp())
    ? ok(`T3 Code's server answers at ${t3.serverUrl()}`)
    : fail(`T3 Code's server doesn't answer at ${t3.serverUrl()} (t3 service restart)`);
  // The factory no longer turns this on for you: it's a setting of the whole of T3 Code.
  let settings: t3.T3Settings | null = null;
  try {
    if (existsSync(t3.SETTINGS)) settings = t3.readSettings();
  } catch (error) {
    warn(
      `T3 Code's settings (${t3.SETTINGS}) can't be read: ${(error as Error).message}. a6g register can't write them until T3 Code or you fix the file`
    );
  }
  if (settings && settings.autoResumeLimitedThreads !== true)
    warn("T3 Code doesn't resume threads that hit a usage limit (autoResumeLimitedThreads), so a team stops at a limit until you resume it");

  // Agents run `a6g …`, so T3 Code's service must have the launcher's folder on its PATH.
  const service = platform.t3Service();
  const servicePath = service.path;
  const launcherDir = join(homedir(), ".local", "bin");
  const current = readJson<FactoryPackage>(join(A6G_HOME, "current", "package.json"));
  if (!current) fail("Anything Factory isn't installed: a6g self-install (from a clone of the factory)");
  else {
    ok(`Anything Factory ${current.version} is the current version in ${A6G_HOME}`);
    const browser = browserProblem(join(A6G_HOME, "current"));
    browser ? fail(`page checks (a6g pages) can't run: ${browser}`) : ok("the factory's Playwright starts its browser, to check pages (a6g pages)");
  }
  if (!existsSync(join(launcherDir, "a6g"))) fail(`the launcher isn't at ${launcherDir}/a6g: a6g self-install`);
  else if (!service.installed)
    warn(`T3 Code's service isn't a ${service.kind} here (${service.file}), so whether its agents can run a6g and the hooks' node can't be checked`);
  else if (!servicePath)
    warn(`T3 Code's service sets no PATH (${service.file}), so its agents may get ${service.without}, without ${launcherDir} (a6g) or node`);
  else if (!servicePath.split(":").includes(launcherDir)) fail(`T3 Code's service PATH doesn't include ${launcherDir}, so agents can't run a6g`);
  else ok("agents can run a6g (the launcher is on T3 Code's PATH)");
  // The hooks run the first node on that PATH, which may not be the one running this.
  if (servicePath) {
    const probe = spawnSync("node", ["-e", "process.stdout.write(String(process.features.typescript ?? false))"], {
      encoding: "utf8",
      env: { ...process.env, PATH: servicePath },
    });
    const hookNode = spawnSync("sh", ["-c", "command -v node"], { encoding: "utf8", env: { ...process.env, PATH: servicePath } }).stdout.trim();
    if (probe.status !== 0) fail(`T3 Code's service PATH has no node, so the factory's hooks can't run`);
    else if (probe.stdout === "false")
      fail(
        `the hooks would run ${hookNode} (${version(hookNode) ?? "unknown version"}), which can't run TypeScript: put Node 22.18 or newer first on T3 Code's PATH`
      );
    else ok(`the hooks run ${hookNode}, which runs TypeScript`);
  }
  watchdogLoaded() ? ok("the watchdog is loaded (ca.a6g.watchdog)") : warn("the watchdog isn't loaded: a6g watchdog install (a6g start does it too)");
  for (const caution of [platform.schedules.caution(), platform.secrets.caution()]) if (caution) warn(caution);
  const email = emailSettings();
  const whatsapp = whatsappSettings();
  if (!email && !whatsapp) warn(`nothing is connected, so the watchdog's alerts show only on ${platform.here}: a6g connect email (or whatsapp)`);
  if (email && !readKey()) fail(`email: its Resend key isn't in the ${platform.vault} any more: a6g connect email`);
  else if (email)
    ok(`email: the watchdog's alerts and the planner's outbox go to ${email.to}${email.replyDomain ? ", and replies come back" : " (no replies)"}`);
  if (whatsapp && !readToken()) fail(`WhatsApp: its access token isn't in the ${platform.vault} any more: a6g connect whatsapp`);
  else if (whatsapp) ok(`WhatsApp: the watchdog's alerts and the planner's outbox go to +${whatsapp.to}`);
  // The watchdog pings at the end of each run (every 5 minutes) in which T3 Code answers.
  const heartbeat = heartbeatSettings();
  const last = lastPing();
  if (heartbeat && last && Date.now() - last.getTime() <= 15 * 60_000)
    ok(`heartbeat: the watchdog pings ${hostOf(heartbeat.url)}, last at ${localTime(last)}, so it tells you if ${platform.here} stops`);
  else if (heartbeat)
    warn(
      `heartbeat: ${hostOf(heartbeat.url)} hasn't been pinged ${last ? `since ${localTime(last)}` : "by the watchdog yet"}, so it will alert you (a6g connect heartbeat --test)`
    );

  const gh = spawnSync("gh", ["auth", "status"], { encoding: "utf8" });
  gh.status === 0 ? ok("gh is signed in (for GitHub boards)") : warn("gh isn't signed in; teams with a GitHub board need it");
  const df = spawnSync("df", ["-k", homedir()], { encoding: "utf8" }).stdout.trim().split("\n").pop()?.split(/\s+/);
  const freeGb = df ? Math.round(Number(df[3]) / 1024 / 1024) : null;
  if (freeGb !== null) (freeGb >= 20 ? ok : warn)(`${freeGb} GB free (each member's worktree holds a copy of dependencies and build output)`);

  // The subscriptions (lib/subscriptions.ts): each one's folder signed in to its own account, no two on one account,
  // and every one a team is listed to run on known here.
  const logins = accounts();
  for (const account of logins) {
    if (account.route) {
      const missing = takesKey(account.route) && !hasRouteKey(account.name);
      (missing ? fail : ok)(
        `${account.name}: ${ROUTE_NAMES[account.route.kind]}, paid by use${missing ? `, but its key isn't in ${platform.vault} (a6g subscriptions token ${account.name})` : ""}`
      );
      continue;
    }
    const folder = configDirOf(account);
    if (!existsSync(folder)) fail(`subscription ${account.name}: ${folder} doesn't exist (CLAUDE_CONFIG_DIR=${folder} claude auth login)`);
    else {
      const login = loginOf(account);
      if (!login)
        warn(
          `subscription ${account.name}: no Claude login in ${folder}${account.configDir ? ` (CLAUDE_CONFIG_DIR=${folder} claude auth login)` : " (claude auth login)"}`
        );
      else if (!onOwn(account, login))
        fail(
          `subscription ${account.name}: signed in to ${login.email ?? "another Claude account"}, not ${account.email ?? "its own"}, so its teams don't run on it (a6g subscriptions signin ${account.name})`
        );
      else ok(`subscription ${account.name}: signed in${login.plan ? ` (${login.plan})` : ""}${login.email ? ` as ${login.email}` : ""}`);
    }
  }
  for (const same of sameLogins(logins)) warn(`subscriptions ${same.join(" and ")} are the same Claude account: its usage counts once per name`);
  const known = new Set(logins.map((a) => a.name));
  for (const [team, roles] of Object.entries(teamUses())) {
    const missing = [...new Set(Object.values(roles).flat())].filter((name) => !known.has(name));
    if (missing.length) fail(`${team} is listed to run on ${missing.join(", ")}, which isn't a subscription here (a6g subscriptions add, or use)`);
  }
  // Each role on its family's newest model: none newer in use here than this version knows, and no team behind it.
  for (const notice of modelNotices()) warn(notice.text);

  // The Docker engines that answer, and what's on each (lib/docker.ts). Each has its own containers and they share
  // this Mac's ports: the same container on two is a copy nothing reaches, and a port two publish only one gets.
  const engines = docker.running(docker.contexts());
  const onEach = engines.map((engine) => ({ ...engine, containers: docker.containersOn(engine.host) ?? [] }));
  if (onEach.length > 1) {
    const found = docker.clashes(onEach);
    const copies = new Map<string, string[]>();
    for (const { name, engines: on } of found.names) copies.set(on.join(" and "), [...(copies.get(on.join(" and ")) ?? []), name]);
    for (const [where, names] of copies)
      warn(
        `Docker: ${names.length} ${names.length === 1 ? "container is" : "containers are"} on both ${where} (${docker.some(names)}): one copy of each is a stray (docker --context <name> ps -a shows an engine's)`
      );
    if (found.ports.length)
      warn(
        `Docker: containers on different engines publish the same ${found.ports.length === 1 ? "port" : "ports"} of ${platform.here}, which only one of them gets: ${docker.some(
          found.ports.map(({ port, held }) => {
            const on = new Map<string, string[]>();
            for (const { engine, container } of held) on.set(container, [...(on.get(container) ?? []), engine]);
            return `${port} (${[...on].map(([container, where]) => `${container} on ${where.join(" and ")}`).join(", ")})`;
          }),
          2
        )}`
      );
  }

  const here = claudeCodeHere();
  for (const name of teamNames()) {
    try {
      const entry = readRegistry(name);
      if (!entry) continue;
      const unanswered = leadTrouble(entry.run);
      if (unanswered) warn(`${name}: ${unanswered}`);
      for (const [role, wait] of Object.entries(readSteering(entry.run)?.waiting ?? {}))
        warn(`${name}: the ${role === "planner" ? "planner waits" : `${role}s wait`} for a subscription: ${describeWait(wait)}`);
      // A member on a model this Claude Code is too old for runs on its fallback (lib/steer.ts) until it's updated.
      const tooOld = Object.entries(entry.models ?? {}).flatMap(([role, model]) => {
        const min = role === "planner" ? null : tooOldFor(model, here);
        return min ? [{ role, model, min }] : [];
      });
      for (const model of new Set(tooOld.map((t) => t.model))) {
        const these = tooOld.filter((t) => t.model === model);
        fail(
          `${name}: its ${these.map((t) => `${t.role}s`).join(", ")} run on ${modelName(fallbackModel(model) ?? model)} for now, not ${modelName(model)}: ${tooOldWords(model, these[0]?.min ?? "", here)}`
        );
      }
      // Its Docker engine (lib/docker.ts): running, and holding what the team's checkout started. `needs`: whether the
      // team needs one; `fix`: how one is chosen for a team registered before teams had one.
      const engineChecks = (needs: boolean, fix: string): void => {
        const engine = entry.docker;
        if (engine) {
          const id = engines.find((candidate) => candidate.host === engine.host)?.id ?? docker.engineId(engine.host);
          if (id === null && needs) warn(`${name}: its Docker engine (${docker.label(engine)}) isn't running`);
          const roots = [entry.home, entry.worktreesDir];
          for (const { engine: other, containers } of docker.strays(
            roots,
            onEach.filter((candidate) => candidate.id !== id)
          ))
            warn(
              `${name}: ${containers.length} ${containers.length === 1 ? "container of its checkout is" : "containers of its checkout are"} on ${other} (${docker.some(containers)}), though its Docker engine is ${docker.label(engine)}`
            );
        } else if (needs) {
          // Registered before teams had an engine, or by a version that has none.
          if (engines.length > 1)
            warn(
              `${name}: no Docker engine is chosen for it and ${engines.length} are running (${engines.map((candidate) => candidate.name).join(", ")}), so its containers go to whichever a command reaches (${fix})`
            );
          else if (!docker.answers()) warn(`${name}: needs Docker, which isn't running`);
        }
      };
      const installed = (): void => {
        if (!existsSync(versionDir(entry.version))) fail(`${name}: its agents run Anything Factory ${entry.version}, which isn't installed`);
      };
      const keptWork = (): void => {
        const kept = keptWorktrees(entry.run);
        if (kept.length) warn(`${name}: ${kept.length} finished worktrees are kept because they may hold work (a6g clean ${name} says what each holds)`);
      };
      // The watchdog's run: what the registry and the run folder say, and no more.
      if (!checkouts) {
        engineChecks(entry.needsDocker, `a6g register ${pathWord(entry.home)} --docker <name>`);
        installed();
        keptWork();
        continue;
      }
      // Whether the rules load is the pinned version's to say (below); this version's loader only reads the pin.
      const team = loadTeam(entry.home, { strict: false });
      // A planner whose rules and documents nearly fill the window its context is compacted in (lib/room.ts).
      const window = entry.worker ? null : (t3.teamInstances(name)?.["planner"]?.compactAt ?? null);
      const tight = window && !team.problems.length ? tightRoom(team, window, { set: team.roles["planner"]?.compactAt !== undefined, name }) : null;
      if (tight) fail(`${name}: ${tight}`);
      // Its agents run the registered version; a6g register would compile with the pinned one.
      const pin = team.factory ?? PACKAGE.version;
      if (pin === PACKAGE.version && team.problems.length) throw new TeamError(team.file, team.problems);
      engineChecks(
        team.environment.needsDocker,
        pin === PACKAGE.version ? `a6g register ${pathWord(entry.home)} --docker <name>` : `a6g upgrade ${name} --docker <name>`
      );
      installed();
      // Its members in containers (lib/sandbox/): the image register made, and a login for each subscription.
      if (team.sandbox) {
        const built = builtFor(entry.run);
        if (!built)
          fail(`${name}: team.json turns the sandbox on, but its members start without it until it's registered (a6g register ${pathWord(entry.home)})`);
        else if (engines.length && !imageThere(built.image, entry.docker?.host))
          fail(`${name}: the image its members run in isn't on its Docker engine (a6g register ${pathWord(entry.home)} makes it)`);
        for (const missing of missingLogins(name)) fail(`${name}: ${missing}`);
      }
      if (pin !== entry.version)
        warn(`${name}: pins Anything Factory ${pin} but is registered with ${entry.version} (a6g register ${pathWord(entry.home)})`);
      if (pin !== PACKAGE.version && !existsSync(versionDir(pin))) {
        fail(`${name}: pins Anything Factory ${pin}, which isn't installed`);
        continue;
      }
      let stale: string[] | null;
      if (pin === PACKAGE.version) stale = Object.keys(team.roles).filter((role) => promptStale(team, role, entry.run));
      else {
        // The roles it registered (the pinned version may have one this version doesn't), else the roles as written. A
        // role written but not registered is one the pinned loader leaves out (an approver under the operator's own
        // approval), whose prompt it refuses to compile.
        const registered = Object.keys(entry.models ?? {});
        const written: unknown = team.raw?.roles;
        const roles = registered.length
          ? registered
          : written && typeof written === "object" && !Array.isArray(written)
            ? Object.keys(written)
            : Object.keys(team.roles);
        const judged = pinnedStale(pin, name, entry.run, roles);
        if ("error" in judged) {
          fail(`${name}: Anything Factory ${pin}, which it pins, can't load its rules or compile its prompts: ${judged.error}`);
          continue;
        }
        stale = judged.stale;
      }
      if (stale === null) warn(`${name}: rules load; its prompts are ${pin}'s, which doctor couldn't compile to compare (a6g prompt ${name} <role>)`);
      else if (stale.length) {
        // A role's next session recompiles its stale prompt (the session-start hook), so new decisions, lessons or notes
        // need nothing; team.json changed since it was registered can also change what register sets up.
        const registered = Date.parse(entry.registeredAt);
        const known = !Number.isNaN(registered);
        if (known && statSync(team.file).mtimeMs <= registered)
          ok(`${name}: rules load; prompts for ${stale.join(", ")} recompile at their next session (the decisions, lessons or notes changed)`);
        else
          warn(
            `${name}: prompts out of date for ${stale.join(", ")}${known ? ", and team.json changed after it was registered" : ""} (a6g register ${pathWord(entry.home)})`
          );
      } else ok(`${name}: rules load, prompts current${pin === PACKAGE.version ? "" : ` (judged by ${pin})`}`);
      keptWork();
    } catch (error) {
      fail(
        `${name}: ${String((error as Error).message)
          .split("\n")
          .slice(0, 3)
          .join(" ")}`
      );
    }
  }

  return results;
}
