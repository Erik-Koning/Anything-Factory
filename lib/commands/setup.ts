// a6g setup: makes this machine ready to run projects the web app asks for. It goes through what one needs
// (lib/readiness.ts) in order, says what's done already, asks for what's missing, and ends with the same list the web app
// shows for it. Run it again at any time: what's done stays done.
//
//   a6g setup [--url <address>] [--projects <dir>] [--machine <name>] [--check]
//
// Each part is the command that does only that (a6g connect mongo, a6g connect app, a6g watchdog install), so there's
// one way each is done. Whether this machine starts projects for the web app is asked here, at its own terminal: nothing
// on the web app can say it.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { appSettings } from "../app.ts";
import { commandFor, inTheWay, type MachineNeed, type NeedId } from "../fleet.ts";
import { MACHINE_NAME, machineName, savedMachineName } from "../machine.ts";
import { guardedFolder } from "../orders.ts";
import { platform } from "../platform/index.ts";
import { gitHere } from "../readiness.ts";
import { operatorOnly } from "../session.ts";
import { hasUri } from "../tasks/mongoUri.ts";
import { die, parseArgs, text } from "../util.ts";
import { ask, connect, nameMachine } from "./connect.ts";
import { machineNeeds, watchdog, watchdogLoaded } from "./watchdog.ts";

const needsHere = async (lastRun?: string | null): Promise<MachineNeed[]> =>
  (await machineNeeds(lastRun)) ?? die("couldn't tell how this machine stands: a6g doctor says more");

const MARK: Record<MachineNeed["level"], string> = { ready: "ok  ", look: "look", stop: "stop" };
// The list, as it's shown at the end and by --check: each need, and under one that isn't ready, what puts it right.
export function shown(needs: readonly MachineNeed[]): string {
  return needs
    .map((need) => {
      const command = commandFor(need);
      return `  ${MARK[need.level]}  ${need.says}${command ? `\n          ${command}` : ""}`;
    })
    .join("\n");
}

const FOLDER = "~/code";
export const wantsNone = (answer: string): boolean => /^(no?|none|-)$/i.test(answer);
// The folder as typed, made when it isn't there. Checked before it's made: a6g connect app refuses these too, but only
// once there's a folder.
function makeFolder(given: string): string {
  const path = resolve(given.replace(/^~(?=\/|$)/, homedir()));
  if (path === homedir() || path === "/") die("name a folder for projects (like ~/code), not the whole home folder or the disk");
  const guarded = guardedFolder(path);
  if (guarded) die(`the watchdog can't read ~/${guarded} (macOS asks first for a background job); name a folder outside it, like ${FOLDER}`);
  if (!existsSync(path)) {
    mkdirSync(path, { recursive: true });
    console.info(`a6g: made ${path}`);
  }
  return path;
}

export async function setup(argv: string[]): Promise<number> {
  operatorOnly("setup");
  const { options } = parseArgs(argv, { booleans: ["check"] });
  if (options["check"]) {
    const needs = await needsHere();
    console.info(shown(needs));
    return inTheWay(needs).length ? 1 : 0;
  }
  const machine = text(options["machine"]);
  if (machine !== undefined && !MACHINE_NAME.test(machine)) die("--machine: lowercase letters, digits and dashes, such as studio");
  const folder = text(options["projects"]);
  const url = text(options["url"]);
  const terminal = Boolean(process.stdin.isTTY);
  const first = await needsHere();
  const level = (id: NeedId): MachineNeed["level"] | undefined => first.find((need) => need.id === id)?.level;
  console.info(`Setting ${platform.here} up to run projects the web app asks for. What's done already is left as it is.\n`);
  if (level("factory") === "stop") die(`install the factory first, from your clone of it: node bin/a6g.ts self-install (or npx a6g self-install)`);

  // What only its operator can put in, one thing after another. Without a terminal, only what was given as an option.
  const missing: string[] = [];
  // Asked until it's linked, since a command before this one (a6g connect mongo) may have kept the host's.
  if (machine !== undefined || !savedMachineName() || !appSettings()) {
    const given =
      machine ??
      (terminal ? (await ask(`What should this machine be called? (team members see it) [${machineName()}]: `)) || machineName() : machineName());
    if (!MACHINE_NAME.test(given)) die("a machine's name: lowercase letters, digits and dashes, such as studio");
    if (!(await nameMachine(given))) return 1;
  }
  // The name goes with a first link, which asks for one otherwise; one that's linked already keeps its link as it is.
  const named = (): string[] => (appSettings() ? [] : ["--machine", machineName()]);
  if (!hasUri()) {
    if (terminal) {
      console.info("\nThe task database: where projects started from the web app keep their tasks. Whoever set the web app up has its address.");
      const code = await connect(["mongo"]);
      if (code) return code;
    } else missing.push("the task database (a6g connect mongo reads its address from a pipe)");
  }
  if (folder !== undefined || level("folder") === "stop") {
    const typed =
      folder ??
      (terminal
        ? (await ask(`\nThe one folder this machine may start projects in, when you ask on the web app ("no" for none) [${FOLDER}]: `)) || FOLDER
        : "");
    if (typed && !wantsNone(typed)) {
      const code = await connect(["app", ...named(), "--projects", makeFolder(typed), ...(url === undefined ? [] : ["--url", url])]);
      if (code) return code;
    } else if (!typed) missing.push("the folder it may start projects in (--projects <dir>)");
  }
  // Who its commits are by, when git is here and doesn't know.
  const git = gitHere();
  if (git.found && !git.some && !(git.name && git.email)) {
    if (terminal) {
      console.info("\ngit needs to know who commits here. The team's commits carry it, and so does what it pushes to GitHub.");
      for (const [key, words, has] of [
        ["user.name", "Your name", git.name],
        ["user.email", "Your email address", git.email],
      ] as const) {
        const given = has ? "" : await ask(`${words}: `);
        if (given) spawnSync("git", ["config", "--global", key, given], { stdio: "inherit", timeout: 10_000 });
      }
    } else missing.push('who git commits as (git config --global user.name "…", and user.email)');
  }
  // Linked without a folder: it reports its teams, and starts nothing.
  if (!appSettings() && terminal) {
    const code = await connect(["app", ...named(), ...(url === undefined ? [] : ["--url", url])]);
    if (code) return code;
  }
  // One installed this moment hasn't run yet, which isn't a fault.
  const fresh = !watchdogLoaded();
  if (fresh) await watchdog(["install"]);
  if (missing.length) console.error(`\na6g: left for you to give, at a terminal: ${missing.join("; ")}`);

  const needs = await needsHere(fresh ? null : undefined);
  if (appSettings()) await connect(["app", "--test"]);
  console.info(`\n${shown(needs)}\n`);
  const left = inTheWay(needs);
  console.info(
    left.length
      ? `${left.length === 1 ? "One thing is" : `${left.length} things are`} still in the way. Put ${left.length === 1 ? "it" : "them"} right, then a6g setup again.`
      : `${platform.here} is ready. Start a project on ${appSettings()?.url ?? "the web app"}/new.`
  );
  return left.length ? 1 : 0;
}
