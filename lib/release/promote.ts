// Putting a release live, watching it, and taking it back: the operator's alone (Article 7). They're told exactly what
// will happen and to what, and type its name; nothing here can be started any other way.
//
// What follows is a job of its own that carries the release from there, so a closed terminal stops nothing: it runs the
// operator's deploy command in a fresh checkout of that commit, asks the health check for as long as the file says, and
// when that fails runs the way back, looks at what's there then, tells the operator and files the cause. The record is
// written before each step, never after one that's only hoped for. A job that dies is noticed by the watchdog
// (mindReleases): a watch goes on, and a deploy that was cut off is said to be cut off, never done over by itself.
//
// One job owns a release at any moment, by its record, and each change of that is made under one lock from the state it
// was read in (record.ts changeRelease). One that finds it isn't the owner any more stops there. It does what the
// operator said yes to (run.ts yesTo), whatever the repository says by then.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UNSIGNED } from "../attest.ts";
import type { LoadedTeam } from "../config.ts";
import { messageOperator, pausedNow, tell } from "../dispatcher.ts";
import { acquireSlot, sameProcess, startOf } from "../lock.ts";
import { writeEvidence } from "../evidence.ts";
import { entryOf, FACTORY_ROOT } from "../paths.ts";
import { addTask } from "../tasks/add.ts";
import type { Task } from "../tasks/model.ts";
import { openTeamStore } from "../tasks/ops.ts";
import { noteTrail } from "../trail.ts";
import { git, gitOk, quietGit } from "../util.ts";
import { isUrl, parseRelease, type ProductionRules, type ReleaseRules } from "./config.ts";
import { keysFirst } from "./keys.ts";
import { untilAnswers } from "./preview-jobs.ts";
import {
  changeRelease,
  type Changes,
  knownLive,
  knownRelease,
  type Live,
  readLive,
  readRelease,
  type Release,
  releases,
  type ReleaseState,
  setAside,
  UNDER_WAY,
  whatPeopleGet,
  writeLive,
} from "./record.ts";
import { agreedTo, answering, byItself, cleaned, look, openSecrets, yesTo } from "./run.ts";
import { changedIn, changedWords, runsOf } from "./scripts.ts";
import { type Looked, verdict } from "./watch.ts";

export interface At {
  home: string;
  run: string;
  team: LoadedTeam;
}
export interface Ground extends At {
  rules: ProductionRules;
}
const logFile = (run: string, id: string): string => join(run, "releases", `${id}.log`);
export const readLog = (run: string, id: string, from = 0): string => {
  const file = logFile(run, id);
  return existsSync(file) ? readFileSync(file).subarray(from).toString("utf8") : "";
};

// --- What the operator is asked ----------------------------------------------------------------------------------------

const minutes = (n: number): string => (n === 1 ? "a minute" : `${n} minutes`);
const wayBack = (rules: ProductionRules, from: string | null, back: string): string =>
  !from
    ? "No earlier release is known (--from <commit> says what's live now), so there's nothing to go back to: if it fails, you're told, and it's left as it is."
    : !rules.rollback
      ? "release.json gives no way back (production.rollback): if it fails, you're told, and it's left as it is."
      : back;

// Everything that will happen, before it does.
export function promoteWords({ home, run, team, rules }: Ground, r: Release, notes: string[], file: { text: string; rules: ReleaseRules }): string {
  const { watch } = rules;
  const last = agreedTo(run, team);
  const agreed = last?.commit ?? r.from;
  const [own, alone] = [[rules.deploy, rules.rollback, isUrl(rules.health) ? null : rules.health], byItself(file.rules)];
  return [
    `This puts release ${r.id} live at ${rules.name}, for everyone who uses it.`,
    "",
    `  From: ${r.from ? `${r.from.slice(0, 9)}, which is there now` : "nothing known"}`,
    `  To:   ${r.commit.slice(0, 9)}`,
    ...whatPeopleGet(r.tasks).map((group) => `  ${group.title}: ${group.tasks.map((t) => `#${t.id} ${t.title}`).join("; ")}`),
    "",
    r.migrations.length
      ? `It changes the database (${r.migrations.join(", ")}). Going back a version doesn't undo that unless your command does. ${r.undo ? `The team says: ${r.undo}` : "The team hasn't said what happens to people's data then."}`
      : r.from
        ? "It changes nothing in the database."
        : "The database is as new as the rest.",
    "",
    `It runs, in a fresh checkout of that commit: ${rules.deploy}`,
    `It's given: ${rules.secrets.join(", ") || "no secret of yours"}, and the environment of this terminal.`,
    `Then its health is asked every ${watch.everySec} seconds for ${minutes(watch.forMin)}: ${rules.health}`,
    wayBack(
      rules,
      r.from,
      `If the command fails, or the health check does ${watch.failures} times in a row or a third of the time, it's taken back to ${r.from?.slice(0, 9)} by itself: ${rules.rollback}`
    ),
    ...(alone.length ? [`Code goes on running these by itself, with their own keys, as they are at that commit: ${alone.join("; ")}`] : []),
    ...(last && last.file !== file.text ? ["release.json isn't what it was when you last agreed."] : []),
    ...changedWords(changedIn(home, agreed, r.commit, [...own, ...alone]), agreed, r.commit),
    ...(notes.length ? ["", "Before you decide:", ...notes.map((note) => `  - ${note}`)] : []),
  ].join("\n");
}
export function rollbackWords({ home, run, team, rules }: Ground, r: Release): string {
  // It was agreed to at that commit when it was put live, but for a record that says so and wasn't.
  const agreed = yesTo(run, team, r) ? r.commit : (agreedTo(run, team)?.commit ?? null);
  return [
    `This takes ${rules.name} back from release ${r.id} (${r.commit.slice(0, 9)}) to ${r.from?.slice(0, 9)}, for everyone who uses it.`,
    "",
    ...(r.migrations.length ? [`The release changed the database (${r.migrations.join(", ")}). ${r.undo ? `The team says: ${r.undo}` : ""}`] : []),
    `It runs, in a fresh checkout of ${r.commit.slice(0, 9)}: ${rules.rollback}`,
    `Then it asks whether it's well: ${rules.health}`,
    ...changedWords(changedIn(home, agreed, r.commit, [rules.rollback, isUrl(rules.health) ? null : rules.health]), agreed, r.commit),
  ].join("\n");
}

// Taking back what another machine put live, from the one that leads now. That machine has the record of it, so what can't
// be known from here is said before anything else.
export function takeBackWords(
  { home, team, rules }: Omit<Ground, "run">,
  r: Release,
  { machine, agreed, notes }: { machine: string; agreed: { commit: string; at: string }; notes: string[] }
): string {
  const health = isUrl(rules.health) ? null : rules.health;
  const { files, unsure } = runsOf(home, agreed.commit, [rules.rollback, health]);
  const [scripts, day] = [agreed.commit.slice(0, 9), agreed.at.slice(0, 10)];
  return [
    `This takes ${rules.name} back to ${r.from?.slice(0, 9)} from ${r.putBy?.id ? `release ${r.putBy.id}` : "what's live"} (${r.commit.slice(0, 9)}), which ${machine} put there, for everyone who uses it.`,
    "",
    `What that changed besides the code can't be known from here, since ${machine} has the record of it. Its data, its settings and whatever else the deploy did stay as they are.`,
    r.migrations.length
      ? `These files between the two change the database: ${r.migrations.join(", ")}. Going back a version doesn't undo that unless your command does.`
      : "No file between the two looks like one that changes the database.",
    ...(r.tasks.length ? ["What goes with it:"] : []),
    ...whatPeopleGet(r.tasks).map((group) => `  ${group.title}: ${group.tasks.map((t) => `#${t.id} ${t.title}`).join("; ")}`),
    "",
    `It runs, in a fresh checkout of ${scripts}, the commit you trusted on this machine on ${day}: ${rules.rollback}`,
    ...(files.length ? [`That uses ${files.join(", ")}, as at that commit (git show ${scripts}:${files[0]})`] : []),
    ...(unsure.length ? [`What else it runs can't be told from here: ${unsure.join("; ")}. Read it first.`] : []),
    ...changedIn(home, agreed.commit, git(home, "rev-parse", team.branch), [rules.rollback, health]).files.map(
      (path) => `${path} changed on ${team.branch} since, and the newer one isn't what runs`
    ),
    `It's given: ${rules.secrets.join(", ") || "no secret of yours"}${rules.secrets.length ? ", as kept on this machine" : ""}, and no key of this terminal.`,
    `Then it asks whether it's well: ${rules.health}`,
    ...(notes.length ? ["", "Before you decide:", ...notes.map((note) => `  - ${note}`)] : []),
  ].join("\n");
}

// --- Running the operator's commands ------------------------------------------------------------------------------------

const DEAD_MS = 5000;
// The group of the command that's running, for a job that's told to stop.
let running: number | null = null;
const endGroup = (pid: number | null | undefined): void => {
  try {
    if (pid) process.kill(-pid, "SIGKILL");
  } catch {}
};
// A command of the operator's own, as their shell would run it, but for a member's identity: the output, cleaned, goes to
// the log as it comes, and the whole group ends at the time limit.
export function runOwn(
  command: string,
  {
    cwd,
    env,
    values,
    limitMin,
    log,
  }: { cwd: string; env: Record<string, string>; values: Record<string, string>; limitMin: number; log: (text: string) => void }
): Promise<{ ok: boolean; said: string }> {
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("A6G_")));
  return new Promise((resolve) => {
    const child = spawn("sh", ["-c", command], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...base, ...values, ...env } });
    running = child.pid ?? null;
    let tail = "";
    let part = "";
    let over = false;
    // By whole lines, so a secret that arrives in two pieces is still seen.
    const take = (chunk: Buffer): void => {
      const lines = (part + chunk.toString()).split("\n");
      part = lines.pop() ?? "";
      if (lines.length) say(`${lines.join("\n")}\n`);
    };
    const say = (text: string): void => {
      const clean = cleaned(text, values);
      tail = (tail + clean).slice(-4000);
      log(clean);
    };
    const end = (ok: boolean, why?: string): void => {
      if (over) return;
      over = true;
      running = null;
      clearTimeout(timer);
      if (part) say(`${part}\n`);
      const last = tail.trim().split("\n").slice(-3).join(" · ").slice(-400);
      resolve({ ok, said: why ? `${why}${last ? `: ${last}` : ""}` : last });
    };
    const timer = setTimeout(() => {
      endGroup(child.pid);
      end(false, `it ran past its ${limitMin} minutes and was stopped`);
    }, limitMin * 60_000);
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", (error) => end(false, error.message));
    child.on("close", (code) => end(code === 0, code === 0 ? undefined : `exit ${code}`));
    // Something it left running may hold its output for good.
    child.on("exit", (code) => setTimeout(() => end(code === 0, code === 0 ? undefined : `exit ${code}`), DEAD_MS));
  });
}

// A checkout of a commit of its own, gone after.
export async function freshly<T>(home: string, commit: string, use: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "a6g-release-"));
  try {
    git(dir, "clone", "--quiet", "--shared", "--no-checkout", home, "app");
    const app = join(dir, "app");
    quietGit(app, "checkout", "--quiet", "--detach", commit);
    return await use(app);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- The job that carries a release -------------------------------------------------------------------------------------

type Values = Record<string, string>;
type Owner = NonNullable<Release["owner"]>;
// What the operator's terminal gives the job, through a pipe: the secrets release.json names, and whatever else of its
// environment looks like a key. They're in no file, and in no process's environment but the commands' own.
export interface Given {
  values: Values;
  shell: Values;
}
const LIKE_A_KEY = /KEY|TOKEN|SECRET|PASSW|CREDENTIAL|AUTH/i;
export const givenBy = (values: Values, env: NodeJS.ProcessEnv = process.env): Given => ({
  values,
  shell: Object.fromEntries(Object.entries(env).flatMap(([name, value]) => (LIKE_A_KEY.test(name) && value !== undefined ? [[name, value]] : []))),
});
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const BACK_TRIES = 2;
const BACK_ANSWER_MIN = 3;
// How much longer than its watch what people are shown may lag, and no longer than the watch itself.
const LAG_MIN = 1;
// How long a way back waits for a connection before it's tried without.
const DARK_MS = 24 * 60 * 60_000;

// Starts the job, and then `claim`s the release for it: the job does nothing before it's told to, which is once it's its
// own. Returns why it couldn't be, or null.
export function startCarrying(
  { run, team }: Pick<At, "run" | "team">,
  id: string,
  given: Given | null,
  claim: (owner: Owner) => string | null
): string | null {
  mkdirSync(join(run, "releases"), { recursive: true, mode: 0o700 });
  const log = openSync(logFile(run, id), "a");
  const mine = new Set(Object.keys(given?.values ?? {}));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !LIKE_A_KEY.test(name) && !mine.has(name)));
  const child = spawn(process.execPath, [entryOf(FACTORY_ROOT), "release", "watch", id, "--team", team.name], {
    cwd: run,
    detached: true,
    stdio: ["pipe", log, log],
    env: { ...env, A6G_RUN: run },
  });
  closeSync(log);
  child.stdin?.on("error", () => {});
  child.on("error", () => {});
  if (!child.pid) throw new Error("the job that carries it didn't start");
  const not = claim({ pid: child.pid, started: startOf(child.pid) });
  if (not === null) child.stdin?.end(JSON.stringify(given ?? {}));
  else child.kill("SIGKILL");
  child.unref();
  return not;
}
const isMe = (owner: Release["owner"]): boolean => owner?.pid === process.pid && sameProcess(process.pid, owner.started);

// Ends the job that had it, and the command it was running, so that the next one needn't wait for its turn.
export async function endJob(id: string, owner: Release["owner"]): Promise<void> {
  if (!owner || !sameProcess(owner.pid, owner.started)) return;
  const command = spawnSync("/bin/ps", ["-ww", "-o", "command=", "-p", String(owner.pid)], { encoding: "utf8" }).stdout ?? "";
  if (!new RegExp(`\\brelease watch ${id}\\b`).test(command)) return;
  const stop = (signal: NodeJS.Signals): void => {
    try {
      process.kill(owner.pid, signal);
    } catch {}
  };
  stop("SIGTERM");
  for (let tries = 0; tries < 50 && sameProcess(owner.pid, owner.started); tries++) await wait(100);
  if (sameProcess(owner.pid, owner.started)) stop("SIGKILL");
}

// The release is another job's now, or how it was left isn't how it is.
class Taken extends Error {}

// The job itself (a6g release watch). `given` is null when the watchdog started it again.
export async function carry(at: At, id: string, given: Given | null): Promise<void> {
  const { home, run, team } = at;
  const r = readRelease(home, id);
  mkdirSync(join(run, "releases"), { recursive: true, mode: 0o700 });
  const log = (text: string): void => appendFileSync(logFile(run, id), text);
  const line = (text: string): void => log(`${new Date().toISOString().slice(11, 19)} ${text}\n`);
  if (!r || !UNDER_WAY.includes(r.state) || !isMe(r.owner)) return line("nothing to do: this job isn't the one that carries it");
  process.once("SIGTERM", () => {
    endGroup(running);
    process.exit(143);
  });
  // Ends it here, with nothing run, and says so.
  const stopped = async (why: string): Promise<void> => {
    line(why);
    const left = changeRelease(home, team, id, { when: (now) => (isMe(now.owner) ? null : "taken"), to: { state: "failed", why }, what: why });
    if (!("not" in left)) urgent(run, left, "Nothing more is done by itself. Look at what's there now.");
  };
  const yes = knownRelease(team, r) ? yesTo(run, team, r) : null;
  const rules = yes ? parseRelease(yes.file, "what you said yes to").production : null;
  if (!rules || !gitOk(home, "merge-base", "--is-ancestor", r.commit, team.branch))
    return stopped("its record isn't what you said yes to, so nothing was run");
  // One job at a time does anything to production, whatever the records say.
  const free = await acquireSlot([join(run, ".production.lock")], { waitMin: 5, holder: `release ${id}`, pollMs: 500 });
  if (!free) return stopped("another job had production all the time this one could wait, so nothing was run");
  try {
    const work = (): Promise<void> => carryOn({ ...at, rules }, r, given, { log, line }, yes?.scripts ?? r.commit);
    // Where a command asks how it is, its keys are in use all the while it's watched (keys.ts).
    await (isUrl(rules.health) ? work() : keysFirst(work));
  } catch (error) {
    if (!(error instanceof Taken)) throw error;
    line(error.message);
  } finally {
    free();
  }
}
async function carryOn(
  ground: Ground,
  start: Release,
  given: Given | null,
  { log, line }: { log: (t: string) => void; line: (t: string) => void },
  scripts: string
): Promise<void> {
  const { home, run, team, rules } = ground;
  const { id } = start;
  const opened = given ? { values: given.values, missing: [] } : await openSecrets(run, team.name, rules.secrets);
  const { values, missing } = opened;
  let r = start;
  const save = (to: Changes & { state: ReleaseState }, what: string): Release => {
    const from = r.state;
    const next = changeRelease(home, team, id, { when: (now) => (isMe(now.owner) && now.state === from ? null : now.state), to, what });
    if ("not" in next) throw new Taken(`it's another's to carry now (${next.not}), so this job stops`);
    line(what);
    // Each turn it takes, into the audit trail of a team that keeps one (lib/trail.ts).
    noteTrail(team, run, { does: `release.${to.state}`, who: "code:release", target: `release ${id}`, commit: r.commit, detail: what });
    return (r = next);
  };
  // Stops at once when someone else takes it.
  const pause = async (ms: number): Promise<void> => {
    for (const end = Date.now() + ms; ;) {
      const now = readRelease(home, id);
      if (!isMe(now?.owner) || now?.state !== r.state) throw new Taken("it's another's to carry now, so this job stops");
      const left = end - Date.now();
      if (left <= 0) return;
      await wait(Math.min(left, 1000));
    }
  };
  const env = (sha: string, more: Values = {}): Values => ({
    A6G_PLACE: "production",
    A6G_RELEASE: id,
    A6G_SHA: sha,
    A6G_FROM_SHA: r.from ?? "",
    ...more,
  });
  // An app on this machine or its own network answers without a connection.
  const near = isUrl(rules.health) && NEAR.test(new URL(rules.health).hostname);
  const offline = async (): Promise<boolean> => !near && (await look(rules.watch.online, null, 5000)).silent;

  await freshly(home, scripts, async (dir) => {
    const own = (command: string, sha: string, more: Values, limitMin: number, says = log): Promise<{ ok: boolean; said: string }> =>
      keysFirst(() => runOwn(command, { cwd: dir, env: { ...given?.shell, ...env(sha, more) }, values, limitMin, log: says }));
    // `unknown`: this machine has no connection, so nobody can say from here.
    const asks = async (sha: string): Promise<{ wrong: string | null; unknown: boolean }> => {
      const said = isUrl(rules.health)
        ? await look(rules.health, null)
        : await own(rules.health, sha, {}, 1, () => {}).then((ran) => ({
            wrong: ran.ok ? null : `the health check says: ${ran.said || "nothing"}`,
            silent: !ran.ok,
          }));
      return { wrong: said.wrong, unknown: said.silent && (await offline()) };
    };
    const shows = async (sha: string): Promise<string | null> => (rules.shows ? answering(rules.shows, { url: rules.shows, sha }) : null);

    const back = async (why: string): Promise<void> => {
      const { from } = r;
      const none = !from || !rules.rollback;
      if (none || missing.length) {
        const live = r.state === "watching";
        const said = none
          ? "there's no way back to run"
          : `it can't be taken back by itself: ${missing.join(", ")} came from your terminal and isn't kept here`;
        save({ state: "failed", why }, `went wrong, and ${said}: ${why}`);
        const next = none
          ? wayBack(rules, from, "")
          : `${missing.join(", ")} came from your terminal and isn't kept here: a6g release rollback ${id}, from one that has it.`;
        return over(ground, r, `${live ? "It's still there" : "What's there now isn't known"}. ${next}`);
      }
      if (r.state !== "rolling-back") save({ state: "rolling-back", why }, `taking it back to ${from.slice(0, 9)}: ${why}`);
      // A command run with no connection fails, and leaves nobody the wiser.
      for (let told = false, dark = Date.now(); Date.now() - dark < DARK_MS && (await offline()); await pause(15_000)) {
        if (told) continue;
        told = true;
        line("this machine has no connection: it's taken back once there's one");
        messageOperator(
          run,
          `release:${id}:offline`,
          `# Urgent: release ${id} has to go back, and this machine has no connection\n\n${why}\n\nIt's taken back once there's one. If you can't wait, do it by hand.\n`
        );
      }
      let wrong = "";
      let though = "";
      for (let tried = 1; ; tried++) {
        const ran = await own(rules.rollback as string, r.commit, { A6G_TO_SHA: from }, rules.timeLimitMin);
        wrong = ran.ok ? "" : `the way back failed: ${ran.said}`;
        if (wrong) {
          line(wrong);
          // Done over only where the app says that nothing came of it. A command that failed late may have done its work,
          // and done twice it may take back one release too many.
          if (rules.shows && tried < BACK_TRIES && (await shows(r.commit)) === null) continue;
          if (!rules.shows || (await shows(from)) !== null) {
            wrong += rules.shows ? "" : ", and nothing says which version is there now";
            break;
          }
          though = `, though its command said it failed (${ran.said})`;
        }
        for (const end = Date.now() + Math.min(BACK_ANSWER_MIN, rules.watch.forMin) * 60_000; ;) {
          wrong = (await asks(from)).wrong ?? (await shows(from)) ?? "";
          if (!wrong || Date.now() > end) break;
          await wait(Math.min(rules.watch.everySec, 5) * 1000);
        }
        if (wrong) wrong = `it was taken back to ${from.slice(0, 9)}, and it isn't well there: ${wrong}`;
        break;
      }
      if (wrong) {
        save({ state: "failed", why: `${why}; ${wrong}` }, wrong);
        return over(ground, r, `${wrong}. Look at ${rules.name} now.`);
      }
      const now = new Date().toISOString();
      save({ state: "rolled-back", endedAt: now, why }, `taken back to ${from.slice(0, 9)}, and it's well there${though}`);
      const before = earlier(home, from);
      if (before) changeRelease(home, team, before.id, { when: () => null, to: { endedAt: undefined }, what: `live again: ${id} was taken back` });
      writeLive(home, team, { release: before?.id ?? null, commit: from, at: now });
      shown(home, "rollback", true, `${rules.name} was taken back from release ${id} to ${from.slice(0, 9)}, and answered well there`);
      shown(home, "releases", false, `release ${id} was taken back: ${why}`);
      return over(ground, r, `${rules.name} is back on ${from.slice(0, 9)}, and it answers well there${though}.`);
    };

    if (r.state === "rolling-back") return back(r.why ?? "you asked for it");
    if (r.state === "promoting") {
      line(`${rules.deploy}`);
      const ran = await own(rules.deploy, r.commit, {}, rules.timeLimitMin);
      if (!ran.ok) return back(`the deploy command failed: ${ran.said}`);
      const now = Date.now();
      save(
        { state: "watching", liveAt: new Date(now).toISOString(), until: new Date(now + rules.watch.forMin * 60_000).toISOString() },
        `the deploy command is done; watching its health for ${minutes(rules.watch.forMin)}`
      );
      // What was there before isn't any more, whatever became of it.
      for (const before of releases(home))
        if (before.id !== id && before.promotedAt && !before.endedAt)
          changeRelease(home, team, before.id, {
            when: (it) => (UNDER_WAY.includes(it.state) ? "under way" : null),
            to: { endedAt: new Date(now).toISOString() },
          });
    } else if (missing.length)
      messageOperator(
        run,
        `release:${id}:alone`,
        `# Release ${id} can't be taken back by itself\n\nThe job that watches it was started again, without your terminal, and ${missing.join(", ")} isn't kept here. Its health is still asked, and you hear if it isn't well; going back is then yours: a6g release rollback ${id}. To keep it for the next time: a6g release secret ${missing[0]} --team ${team.name}\n`
      );
    await watch(back, asks, shows);
  });

  // Asks how it is until it's known how it went (watch.ts).
  async function watch(
    back: (why: string) => Promise<void>,
    asks: (sha: string) => Promise<{ wrong: string | null; unknown: boolean }>,
    shows: (sha: string) => Promise<string | null>
  ): Promise<void> {
    const until = Date.parse(r.until ?? "");
    const looks: Looked[] = [];
    for (let dark = false; ; await pause(rules.watch.everySec * 1000)) {
      const at = Date.now();
      const said = await asks(r.commit);
      looks.push({ ...said, at, done: Date.now() });
      const so = verdict(looks, until, rules.watch);
      if (so.is === "unknown") {
        if (!dark) line("this machine has no connection, so nobody can say how it is: it's asked again until someone can");
        if (so.ends) {
          const why = "this machine had no connection for a day, so nobody knows whether it's well";
          save({ state: "failed", why }, why);
          return over(ground, r, `Look at ${rules.name}: nothing was taken back.`);
        }
      } else if (said.wrong) line(`${so.is === "asked again" ? so.row : rules.watch.failures} of ${rules.watch.failures}: ${said.wrong}`);
      dark = so.is === "unknown";
      if (so.is === "back") return back(so.why);
      if (so.is !== "held") continue;
      // What people are shown may lag behind a deploy, so it gets a little longer to say so.
      const old = await shows(r.commit);
      if (!old) return held(so.bad, so.asked);
      if (Date.now() > until + Math.min(LAG_MIN, rules.watch.forMin) * 60_000) {
        save({ state: "failed", why: `it's well, but it isn't this release: ${old}` }, `the deploy command said it was done, and ${old}`);
        return over(ground, r, `${rules.name} answers well, but not with this release, so nothing was taken back.`);
      }
    }
    function held(bad: number, asked: number): void {
      const well = `it stayed well for ${minutes(rules.watch.forMin)}${bad ? `, but for ${bad} of ${asked} looks` : ""}`;
      save({ state: "live" }, `live: ${well}`);
      writeLive(home, team, { release: id, commit: r.commit, at: r.liveAt ?? new Date().toISOString() });
      shown(home, "releases", true, `release ${id} (${r.commit.slice(0, 9)}) went live at ${rules.name}: ${well}`);
      if (!pausedNow(run)) tell(run, `Release ${id} is live at ${rules.name}: ${well}. a6g release show ${id} says what's in it.`);
    }
  }
}
const NEAR = /^(?:localhost|.+\.localhost|.+\.local|127\..+|10\..+|192\.168\..+|172\.(?:1[6-9]|2\d|3[01])\..+|\[::1\])$/i;
const earlier = (home: string, commit: string): Release | null => releases(home).findLast((r) => r.commit === commit && r.state === "live") ?? null;
// For the app checklist (lib/ready.ts): age is what counts for these, so the commit is said and not held to.
const shown = (home: string, line: string, ok: boolean, what: string): void =>
  writeEvidence(home, { line, ok, what, at: new Date().toISOString(), commit: null, by: "a6g release" });

const urgent = (run: string, r: Release, now: string): void =>
  messageOperator(
    run,
    `release:${r.id}:${r.state}`,
    `# Urgent: release ${r.id} ${r.state === "rolled-back" ? "was taken back" : "needs you"}\n\n${r.why ?? ""}\n\n${now}\n\na6g release show ${r.id}\n`
  );
// Whether a task is the cause of what went wrong with a release: one filed since it was last put live, whatever became
// of it, or an earlier one that's still open. A finished one was the cause of another time. By its commit too, since the
// machine that leads next numbers its own releases; one filed before the mark had it says it in its words.
const isCause = (r: Release, t: Task): boolean =>
  (t.body.includes(causeMark(r)) || (t.body.includes(`(a6g: release:${r.id})`) && t.body.includes(`(${r.commit.slice(0, 9)})`))) &&
  t.status !== "rejected" &&
  (t.status !== "done" || t.createdAt >= (r.promotedAt ?? ""));
const causeMark = (r: Release): string => `(a6g: release:${r.id}:${r.commit.slice(0, 12)})`;

// One that ended badly: the operator hears at once, and its cause is a task, once.
export async function over({ home, run, team, rules }: Ground, r: Release, now: string): Promise<void> {
  urgent(run, r, now);
  if (team.board.type !== "tasks") return;
  try {
    const store = await openTeamStore(team, run, home);
    try {
      if ((await store.tasks.all()).some((t) => isCause(r, t))) return;
      const body = [
        `Release ${r.id} (${r.commit.slice(0, 9)}) was put live at ${rules.name} and ${r.state === "rolled-back" ? "taken back" : "went wrong"}: ${r.why ?? ""}`,
        `Find what in it does that, with a test that fails on that commit and passes on the fix. No other release is made ready while this is open.`,
        `In it: ${r.tasks.map((t) => `#${t.id} ${t.title}`).join("; ") || "no task"}.${r.migrations.length ? ` It changed the database: ${r.migrations.join(", ")}.` : ""}`,
        causeMark(r),
      ].join("\n\n");
      const task = await addTask(
        store,
        team.name,
        { title: `Release ${r.id} was not well once it was live`, kind: "bug", severity: "blocker", body },
        "release"
      );
      changeRelease(home, team, r.id, { when: () => null, to: {}, what: `filed the cause as #${task.id}` });
    } finally {
      await store.close();
    }
  } catch (error) {
    messageOperator(
      run,
      `release:${r.id}:cause`,
      `# The cause of release ${r.id} isn't on the board\n\nIt couldn't be filed (${(error as Error).message.split("\n")[0]}), so nothing holds the next release until you add it: a6g task add.\n`
    );
  }
}

// --- What the watchdog minds ----------------------------------------------------------------------------------------------

const RESTARTS = 3;
// Called every minute for every team: a release whose job is gone.
export function mindReleases({ home, run, team }: At): string[] {
  return releases(home).flatMap((r) => {
    if (!UNDER_WAY.includes(r.state) || (r.owner && sameProcess(r.owner.pid, r.owner.started))) return [];
    const says = (what: string): string => {
      messageOperator(run, `release:${r.id}:cut-off`, `# Urgent: release ${r.id} needs you\n\n${what}\n\na6g release show ${r.id}\n`);
      return `release ${r.id}: ${what}`;
    };
    if (!knownRelease(team, r)) {
      setAside(home, r.id);
      return [says(`Its record ${UNSIGNED}. Nothing was done for it, and it's set aside in ${team.name}'s state folder: look at who wrote it.`)];
    }
    // As it was read: whoever has it by now goes on with it.
    const asRead = (now: Release): string | null => (now.state === r.state && now.owner?.pid === r.owner?.pid ? null : "it has changed");
    const ends = (state: ReleaseState, why: string, what: string, tell: string): string[] =>
      "not" in changeRelease(home, team, r.id, { when: asRead, to: { state, why }, what }) ? [] : [says(tell)];
    // What a deploy, or a way back, had done when it stopped can't be known from here, and doing either over isn't ours.
    if (r.state !== "watching") {
      const [doing, does] = r.state === "promoting" ? ["being put live", "putting it live"] : ["being taken back", "taking it back"];
      return ends(
        "cut-off",
        `stopped while it was ${doing}`,
        "its job died",
        `What was ${does} stopped half way (this machine restarted?), so what's there isn't known. Look, then a6g release promote ${r.id} or a6g release rollback ${r.id}.`
      );
    }
    if (!yesTo(run, team, r))
      return ends(
        "failed",
        "its record isn't what you said yes to",
        "nothing watches it",
        "It's said to be live and being watched, and it isn't what you last said yes to, so nothing was done for it."
      );
    if ((r.restarts ?? 0) >= RESTARTS)
      return ends(
        "failed",
        "nothing is watching it",
        "its watch kept dying",
        "It's live, and what watched its health kept stopping, so nothing is watching it now."
      );
    const again = startCarrying({ run, team }, r.id, null, (owner) => {
      const next = changeRelease(home, team, r.id, {
        when: asRead,
        to: { owner, restarts: (r.restarts ?? 0) + 1 },
        what: "its watch had stopped, and goes on",
      });
      return "not" in next ? next.not : null;
    });
    return again === null ? [`release ${r.id}: its watch had stopped, and goes on`] : [];
  });
}

// What's live that the factory knows of, and whether production agrees.
// `elsewhere` is the commit another machine put there since (lib/release-elsewhere.ts): it's asked for that one then, and
// null is one this checkout doesn't have, so there's nothing to ask.
export async function liveNow(
  { home, team, rules }: Pick<Ground, "home" | "team" | "rules">,
  elsewhere?: string | null
): Promise<{ live: Live | null; note: string | null }> {
  const live = knownLive(home, team);
  if (elsewhere !== undefined) {
    const wrong = elsewhere && rules.shows ? await untilAnswers(rules.shows, { url: rules.shows, sha: elsewhere }, 0) : null;
    return { live, note: wrong ? `what's live may not be what that machine last put there: ${wrong}` : null };
  }
  if (!live && readLive(home)) return { live, note: `what's said to be live is of no commit here, or ${UNSIGNED}: say what is with --from <commit>` };
  if (!live || !rules.shows) return { live, note: null };
  const wrong = await untilAnswers(rules.shows, { url: rules.shows, sha: live.commit }, 0);
  return { live, note: wrong ? `what's live may not be what the factory last put there: ${wrong}` : null };
}
export const known = (home: string, commit: string): string | null => {
  if (!gitOk(home, "cat-file", "-e", `${commit}^{commit}`)) return null;
  return git(home, "rev-parse", `${commit}^{commit}`);
};
