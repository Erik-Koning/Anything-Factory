// a6g act <team> <control>: one action the operator asked for on the web app (lib/tasks/controls.ts TEAM_ACTIONS),
// run on the team's lead, and what came of it written to the team's store for the app to show. The lead's watchdog
// starts it as a job of its own (lib/actions.ts); a person can run it again by hand with the control's id. A secret
// the operator set there is stored the same way (lib/secret-set.ts). An ask to interrupt the team's work is the
// exception: the watchdog runs it in its own pass, and by hand it runs the same here.
import { nameLead } from "./name-lead.ts";
import { platform } from "../platform/index.ts";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { interruptAndKeep } from "../actions.ts";
import { loadTeam } from "../config.ts";
import { kick } from "../dispatcher.ts";
import { handoffsFile, loadHandoffs, modeWords, readHandoffsFile, resolveHandoffs } from "../handoffs.ts";
import { queueNote } from "../holds.ts";
import { machineName } from "../machine.ts";
import { mapBack, mapView, noteMapVersion, tryWords, withAsk } from "../maps.ts";
import { entryOf, FACTORY_ROOT, PACKAGE, type RegistryEntry, teamFile } from "../paths.ts";
import { releaseLayer } from "../release/layer.ts";
import { operatorOnly } from "../session.ts";
import { ACTION_EXPIRES_MIN } from "../actions.ts";
import { controlKey } from "../app.ts";
import { firstUse } from "../holds.ts";
import { actSecret } from "../secret-set.ts";
import { answer, waitsOnOperator } from "../tasks/answer.ts";
import { actedControl, type ActedOutcome, type Control, isTeamAction } from "../tasks/controls.ts";
import { mapAskOf, mapAskWords } from "../tasks/map.ts";
import { OPERATOR, Refused } from "../tasks/model.ts";
import { signatureMark, signedBy } from "../tasks/signed.ts";
import { openStore } from "../tasks/store.ts";
import { checkAskWords } from "../tasks/your-checks.ts";
import { die, writeJson } from "../util.ts";
import { stillUp } from "../release/standing.ts";
import { entryFor, putBackOnApp, rotateTeam, unregister } from "./team.ts";
import { watchOnce } from "./watchdog.ts";

const USAGE = "usage: a6g act <team> <control id>";
// How long a job may take: a restart waits up to half an hour for the app (a6g env), an upgrade's commit up to an hour
// for the merge lock.
const JOB_TIMEOUT_MS = 90 * 60_000;

// The last few lines a command printed, for the app: enough to say why, never a whole log.
const tail = (text: string, lines = 4): string =>
  text
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .slice(-lines)
    .join("\n")
    .slice(-600);

// An a6g command of this version, run in the team's checkout as the operator would.
export function a6g(entry: RegistryEntry, args: string[]): { status: number; out: string } {
  const result = spawnSync(process.execPath, [entryOf(FACTORY_ROOT), ...args], {
    cwd: entry.home,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout: JOB_TIMEOUT_MS,
    env: { ...process.env, A6G_HANDED_OVER: "1" },
  });
  return { status: result.status ?? 1, out: `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ? `\n${result.error.message}` : ""}` };
}

const pinOf = (entry: RegistryEntry): string | null => {
  try {
    return (JSON.parse(readFileSync(teamFile(entry.home), "utf8")) as { factory?: string }).factory ?? null;
  } catch {
    return null;
  }
};
const changed = (entry: RegistryEntry, path: string): boolean =>
  (spawnSync("git", ["status", "--porcelain", "--", path], { cwd: entry.home, encoding: "utf8" }).stdout ?? "").trim() !== "";

type Asked = Pick<Control, "id" | "team" | "kind" | "by" | "at" | "action" | "allow" | "check" | "map" | "secret" | "sig" | "approvals">;
type Result = { outcome: Exclude<ActedOutcome, "started" | "waiting">; said: string };

// Runs one action. Resolves to what came of it, in the words the app shows.
export async function runAction(entry: RegistryEntry, control: Asked): Promise<Result> {
  const action = control.action;
  if (action === "allow") return allowCommit(entry, control);
  if (action === "check") return giveCheck(entry, control);
  if (action === "map") return changeMap(entry, control);
  if (action === "interrupt") {
    const tasks = entry.tasks;
    const store = tasks ? await openStore({ name: entry.name, tasks }, entry.run) : null;
    try {
      const { outcome, said } = await interruptAndKeep(entry, async () => (store ? store.tasks.all() : []));
      return { outcome, said };
    } finally {
      await store?.close();
    }
  }
  if (action === "rotate") {
    const { refused, now } = await rotateTeam(entry);
    return refused
      ? { outcome: "failed", said: `The planner wasn't restarted: ${refused}.` }
      : { outcome: "done", said: `The planner restarted on a fresh thread (${now}).` };
  }
  if (action === "wake") {
    const why = await watchOnce(entry.name);
    if (why) return { outcome: "failed", said: `The watchdog didn't run: ${why}.` };
    const paused = existsSync(join(entry.run, "paused"));
    return {
      outcome: "done",
      said: paused ? "The watchdog ran for the team. It's paused, and stays paused until it's resumed." : "The watchdog ran for the team.",
    };
  }
  if (action === "env") {
    const { status, out } = a6g(entry, ["env", "restart"]);
    return status === 0
      ? { outcome: "done", said: `The environment restarted.${tail(out, 1) ? ` ${tail(out, 1)}` : ""}` }
      : { outcome: "failed", said: `The environment didn't restart:\n${tail(out) || `exit ${status}`}` };
  }
  if (action === "upgrade") {
    const from = pinOf(entry);
    if (from === PACKAGE.version) return { outcome: "done", said: `It's on ${PACKAGE.version} already, the newest version on its Mac.` };
    const upgraded = a6g(entry, ["upgrade", entry.name, PACKAGE.version]);
    if (upgraded.status !== 0) return { outcome: "failed", said: `It wasn't upgraded:\n${tail(upgraded.out) || `exit ${upgraded.status}`}` };
    const file = ".a6g/team.json";
    if (changed(entry, file)) {
      const message = `Team: factory ${PACKAGE.version}${from ? ` (was ${from})` : ""}, upgraded from the web app`;
      const commit = commitOwn(entry, file, message);
      if (commit.status !== 0)
        return {
          outcome: "failed",
          said: `It's on ${PACKAGE.version} now, but its pin isn't committed, which holds up the merge queue: commit .a6g/team.json on the integration branch.\n${tail(commit.out)}`,
        };
    }
    return { outcome: "done", said: `Upgraded from ${from ?? "its old version"} to ${PACKAGE.version}, its pin committed.` };
  }
  // unregister. What only this Mac takes down keeps it here, so it's put back on the web app, which has it off since the ask.
  const left = stillUp(entry);
  if (left.length) {
    if (entry.tasks) {
      const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
      try {
        await putBackOnApp(store, entry.name);
      } finally {
        await store.close();
      }
    }
    return {
      outcome: "failed",
      said: `It's still on its Mac, which has what nobody else takes down: ${left.join("; ")}. See to it there first, or run a6g unregister ${entry.name} --force there to leave it as it is.`,
    };
  }
  const status = await unregister([entry.name]);
  return status === 0
    ? { outcome: "done", said: "Taken off its Mac. Its checkout, run folder and history are kept; a6g register on its Mac brings it back." }
    : { outcome: "failed", said: `It wasn't taken off its Mac (exit ${status}).` };
}

// Why an ask only the operator may make isn't acted on, or null: the web app this Mac is linked to signed it
// (lib/tasks/signed.ts), no longer than an hour ago, and it's acted on once: a copy, or one kept back, isn't.
function notTheirs(entry: RegistryEntry, control: Asked, { not, again, here }: { not: string; again: string; here: string }): string | null {
  if (!signedBy(control, controlKey()))
    return controlKey()
      ? `It isn't signed by the web app ${platform.here} is linked to, so ${not}. ${again} there, or here with ${here}.`
      : `This Mac hasn't the web app's key for the operator's asks yet (its next report to the web app fetches it), so ${not}. ${again} in a few minutes, or here with ${here}.`;
  if (Date.now() - Date.parse(control.at) > ACTION_EXPIRES_MIN * 60_000)
    return `It was asked more than ${ACTION_EXPIRES_MIN} minutes ago, so ${not}. ${again}.`;
  if (control.sig && !firstUse(entry.run, signatureMark(control.sig))) return `That ask was acted on once already: a copy of it isn't, so ${not} again.`;
  return null;
}

// A file of the operator's, committed as a merge would be: under the merge lock, so the queue never sees it uncommitted.
// Ahead of the merges that wait: it takes a second, and the line can be longer than the hour it waits.
const commitOwn = (entry: RegistryEntry, file: string, message: string): { status: number; out: string } =>
  a6g(entry, ["lock", "merge", "--first", "--wait-min", "60", "--", "git", "commit", "-q", "-m", message, "--", file]);

// Changes the team's map of hand-offs as it was asked on the web app, or plays the team's history back against the
// change and says what would have gone differently.
async function changeMap(entry: RegistryEntry, control: Asked): Promise<Result> {
  const ask = control.map;
  if (!ask) return { outcome: "failed", said: "It didn't say what to change." };
  const trying = ask.only === "try";
  const not = "nothing was changed";
  const no = trying ? null : notTheirs(entry, control, { not, again: "Change it again", here: "a6g handoffs" });
  if (no) return { outcome: "failed", said: no };
  const team = loadTeam(entry.home, { strict: false });
  const file = relative(entry.home, handoffsFile(entry.home));
  const now = loadHandoffs(entry.home, team);
  if (now.hash !== ask.base)
    return { outcome: "failed", said: `The map has changed since this was asked, so ${not}: look at it as it is now, and ask again.` };
  // A check or a schedule is held here too to what this team has, as its Mac knows it (lib/tasks/map-own.ts).
  const own = ask.checks || ask.schedules ? mapAskOf(ask, mapView(entry.home, entry.run, team)) : ask;
  if (typeof own === "string") return { outcome: "failed", said: `${own[0]?.toUpperCase()}${own.slice(1)}, so ${not}.` };
  const raw = withAsk(readHandoffsFile(entry.home), own, now);
  const { map, problems } = resolveHandoffs(raw, team, { release: releaseLayer(entry.home, team) });
  if (!ask.back && problems.length) return { outcome: "failed", said: `The map wouldn't hold up, so ${not}: ${problems.slice(0, 3).join("; ")}.` };
  if (trying) {
    if (ask.back) return { outcome: "failed", said: "Going back is what was there before: there's nothing to try." };
    if (!entry.tasks) return { outcome: "failed", said: "This team keeps its work on a GitHub board, so there's no history to try it on." };
    const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
    try {
      return { outcome: "done", said: tryWords(map, now, await store.tasks.all(), team).join("\n") };
    } finally {
      await store.close();
    }
  }
  if (changed(entry, file))
    return { outcome: "failed", said: `${file} has changes on its Mac that aren't committed, so ${not}: commit them there, or undo them, first.` };
  const words = mapAskWords(ask, mapView(entry.home, entry.run, team)).join("; ");
  if (ask.back) {
    if (!mapBack(entry.home, entry.run, team)) return { outcome: "failed", said: `There's no earlier version to go back to, so ${not}.` };
  } else {
    noteMapVersion(entry.home, entry.run, team);
    writeJson(handoffsFile(entry.home), raw);
    noteMapVersion(entry.home, entry.run, team);
  }
  // A new file has to be known to git before it can be committed by name; a file taken away is committed as it is.
  spawnSync("git", ["add", "--", file], { cwd: entry.home });
  const commit = changed(entry, file) ? commitOwn(entry, file, `Hand-offs: ${words}, changed from the web app`) : { status: 0, out: "" };
  if (commit.status !== 0)
    return {
      outcome: "failed",
      said: `The map changed, but ${file} isn't committed, which holds up the merge queue: commit it on the integration branch.\n${tail(commit.out)}`,
    };
  kick(entry.name);
  const after = loadHandoffs(entry.home, team);
  return { outcome: "done", said: `${words}. ${modeWords(after.mode)} It's committed.` };
}

// Records the operator's verdict on one of the team's own checks, as they'd give it at the terminal (a6g verdict check),
// which refuses it for a commit, or for words, that aren't what's there now.
async function giveCheck(entry: RegistryEntry, control: Asked): Promise<Result> {
  const ask = control.check;
  if (!ask) return { outcome: "failed", said: "It didn't say which check." };
  const no = notTheirs(entry, control, { not: "nothing was recorded", again: "Give it again", here: "a6g verdict check" });
  if (no) return { outcome: "failed", said: no };
  const words = [ask.check, ask.subject, ask.verdict, "--sha", ask.sha, ...(ask.note ? [`--note=${ask.note}`] : [])];
  const recorded = a6g(entry, ["verdict", "check", ...words, "--control", control.id]);
  return recorded.status === 0
    ? { outcome: "done", said: `${checkAskWords(ask)}: ${ask.verdict === "pass" ? "it's recorded, and the work goes on" : "it goes back"}.` }
    : { outcome: "failed", said: `The check wasn't recorded:\n${tail(recorded.out) || `exit ${recorded.status}`}` };
}

// Allows the commit a question carried, as the operator would at the terminal (a6g harness allow), then answers the
// question with it, which the planner hears within a minute (lib/answers.ts) and queues the merge again. One that no
// longer waits on the operator (the planner moved it on) is told to the planner directly.
async function allowCommit(entry: RegistryEntry, control: Asked): Promise<Result> {
  const allow = control.allow;
  if (!allow) return { outcome: "failed", said: "It didn't say which commit to allow." };
  const no = notTheirs(entry, control, { not: "the commit wasn't allowed", again: "Allow it again", here: "a6g harness allow" });
  if (no) return { outcome: "failed", said: no };
  // And only as the question asks it: the same branch and commit, still waiting on the operator.
  if (entry.tasks) {
    const read = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
    let task: Awaited<ReturnType<typeof read.tasks.get>> = null;
    try {
      task = await read.tasks.get(allow.task);
    } finally {
      await read.close();
    }
    const asks = task?.ask?.allow;
    if (!task || !waitsOnOperator(task) || asks?.branch !== allow.branch || asks.sha !== allow.sha)
      return { outcome: "failed", said: `#${allow.task} doesn't wait on that commit any more, so it wasn't allowed.` };
  }
  const short = allow.sha.slice(0, 9);
  const allowed = a6g(entry, ["harness", "allow", allow.branch, "--sha", allow.sha, "--why", allow.why, "--control", control.id]);
  if (allowed.status !== 0) return { outcome: "failed", said: `The commit wasn't allowed:\n${tail(allowed.out) || `exit ${allowed.status}`}` };
  const why = allow.why.trim().replace(/([^.!?])$/, "$1.");
  // The integration branch of a team that merges through its repository's host: what came there of the team's rules.
  const may = allow.branch === entry.branch ? "come in with its changes to the team's rules" : "check less";
  const words = `Allowed this commit to ${may}: ${allow.branch} at ${short}, because: ${why} The allowance is recorded (a6g harness allow); queue its merge again.`;
  let told = "the planner hears it with the answer, and queues its merge again";
  if (entry.tasks) {
    const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
    try {
      await answer(store, allow.task, { who: OPERATOR, text: words, approvals: control.approvals, under: { right: "allow", at: control.at } });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      // Moved on since: the planner is told all the same, at its next chance.
      queueNote(entry.run, `The operator allowed a commit from the web app (#${allow.task}): ${words}`);
      told = `#${allow.task} had moved on, so the planner is told directly`;
    } finally {
      await store.close();
    }
  }
  return { outcome: "done", said: `Allowed ${allow.branch} at ${short} to ${may}; ${told}.` };
}

export async function act(argv: string[]): Promise<number> {
  operatorOnly("act");
  const [name, id] = argv;
  if (!name || !id) die(USAGE);
  const entry = entryFor(name);
  const tasks = entry.tasks ?? die(`${name} keeps its tickets on a GitHub board, which has no actions`);
  const read = await openStore({ name, tasks }, entry.run);
  let control: Control | undefined;
  try {
    control = (await read.controls.all()).find((c) => c.id === id);
  } finally {
    await read.close();
  }
  if (control?.kind === "secret") return actSecret(entry, control);
  if (control?.kind === "mac") return nameLead(entry, control);
  if (control?.kind !== "action" || !isTeamAction(control.action)) die(`act: ${id} isn't an action on ${name}`);
  const action = control.action as NonNullable<Control["action"]>;
  const stamp = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");
  console.info(`${stamp()} ${name}: ${action} (${id})`);
  let result: Awaited<ReturnType<typeof runAction>>;
  try {
    result = await runAction(entry, control);
  } catch (error) {
    result = { outcome: "failed", said: `It stopped: ${(error as Error).message.split("\n")[0]}` };
  }
  console.info(`${stamp()} ${name}: ${action} (${id}) ${result.outcome}: ${result.said}`);
  // The team's watchdog log has it too (the run folder stays, even once the team is off this Mac).
  appendFileSync(join(entry.run, "watchdog.log"), `${stamp()} the operator's ${action} (${id}): ${result.outcome}: ${result.said.split("\n")[0]}\n`);
  const store = await openStore({ name, tasks }, entry.run);
  try {
    await store.controls.create(actedControl(name, machineName(), { of: id, ...result }));
  } finally {
    await store.close();
  }
  return result.outcome === "done" ? 0 : 1;
}
