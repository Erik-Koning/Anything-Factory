// The team's own steps (.a6g/handoffs.json `steps`): a command run by code for a check, a hand-off or a schedule. The
// command is the operator's, but what it runs on is a branch a member wrote, so it's held like one that isn't trusted: a
// throwaway copy of the commit, an environment with nothing of the team's or the operator's in it, no network but the
// hosts it lists, no writing outside the copy, and a time limit. What it gives is one of three things and no more: a
// verdict on a check, findings filed in triage, or a note. It can't merge, approve, or start anyone.
//
// A step tells the factory what it found on its standard output: a check by its exit code (0 passes), its last lines the
// note; findings as one JSON object a line, {"title": "…", "body": "…", "severity": "minor"}; a note as its text.
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  lstatSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { loadTeam, type Team } from "./config.ts";
import type { Due } from "./dispatch.ts";
import type { World } from "./dispatcher.ts";
import type { Step } from "./handoffs.ts";
import { reallyInside } from "./inside.ts";
import { sameProcess, startOf } from "./lock.ts";
import type { MemberNow } from "./members.ts";
import { defaultRunDir, entryOf, FACTORY_ROOT, readRegistry, teamFile, workDir } from "./paths.ts";
import { platform } from "./platform/index.ts";
import type { Ways } from "./sandbox/egress.ts";
import { openGate } from "./sandbox/gate.ts";
import { programsOf } from "./shell.ts";
import { type StepProxy, stepProxy } from "./step-proxy.ts";
import { escapeRegex, hash, QUIET, quietGit, readJson, teamEnv, writeJson } from "./util.ts";

export interface StepJob {
  key: string;
  step: string;
  task: string | null;
  branch: string | null;
  sha: string | null;
  check: string | null;
  // One of the factory's own jobs (lib/release/jobs.ts), and not a step of the team's.
  own?: string;
  preview?: string;
  cycle?: string;
  pid: number;
  started: string | null;
  at: string;
  ended?: string;
  result?: string;
}
const stepsDir = (run: string): string => join(run, "steps");
const jobFile = (run: string, id: string): string => join(stepsDir(run), `${id}.json`);
const KEEP_DAYS = 3;

export function stepJobs(run: string): StepJob[] {
  if (!existsSync(stepsDir(run))) return [];
  return readdirSync(stepsDir(run))
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      const job = readJson<StepJob | null>(join(stepsDir(run), name), null);
      if (job?.ended && Date.now() - Date.parse(job.ended) > KEEP_DAYS * 86_400_000) {
        rmSync(join(stepsDir(run), name), { force: true });
        rmSync(join(stepsDir(run), name.replace(/\.json$/, ".log")), { force: true });
        return [];
      }
      return job ? [job] : [];
    });
}
// How the result of one that gave no verdict starts: it couldn't be run, or never got to its end.
export const NOT_RUN = "didn't run: ";
// As the dispatcher counts what was started for a key: a step that ended without giving its verdict is tried again, as a
// member is.
export const stepsNow = (run: string): MemberNow[] =>
  stepJobs(run).map((job) => ({
    thread: `step-${job.pid}`,
    role: "step",
    instance: "",
    title: job.step,
    key: job.key,
    task: job.task,
    sha: job.sha,
    at: job.at,
    ...(job.ended ? { ended: job.ended } : {}),
    ...(job.result?.startsWith(NOT_RUN) ? { said: job.result.slice(NOT_RUN.length) } : {}),
    atWork: !job.ended && sameProcess(job.pid, job.started),
  }));

// Starts a step as a job of its own: it may take minutes, and the dispatcher doesn't wait.
export function startStep({ entry, run }: World, step: string, due: Due, own?: string): { done: true; said: string } | { done: false; why: string } {
  mkdirSync(stepsDir(run), { recursive: true });
  const at = new Date().toISOString();
  const id = hash(due.key, at).slice(0, 16);
  const log = openSync(join(stepsDir(run), `${id}.log`), "w");
  const child = spawn(process.execPath, [entryOf(FACTORY_ROOT), "dispatch", "step", entry.name, id], {
    cwd: run,
    detached: true,
    stdio: ["ignore", log, log],
    env: teamEnv({ A6G_TEAM: entry.name, A6G_ROLE: "dispatcher", A6G_HOME_DIR: entry.home, A6G_RUN: run }),
  });
  closeSync(log);
  if (!child.pid) return { done: false, why: `the step ${step} didn't start` };
  writeJson(jobFile(run, id), {
    key: due.key,
    step,
    task: due.task?.id ?? null,
    branch: due.branch,
    sha: due.sha,
    check: due.check ?? null,
    ...(own ? { own } : {}),
    ...(due.preview ? { preview: due.preview } : {}),
    ...(due.cycle ? { cycle: due.cycle } : {}),
    pid: child.pid,
    started: startOf(child.pid),
    at,
  } satisfies StepJob);
  child.unref();
  return { done: true, said: own ? `started: ${step}` : `running the step ${step}` };
}

// The tools a command may need that live in the person's home (nvm's Node, say): what PATH names there, with the folder a
// versioned tool's `bin` stands in, but never a folder that's directly in the home (~/.cargo holds a token beside its bin).
export function toolchains(home: string, path = process.env.PATH ?? ""): string[] {
  const inHome = (dir: string): boolean => dir.startsWith(`${home}/`);
  return [
    ...new Set(
      [...path.split(delimiter), dirname(process.execPath)].flatMap((dir) => {
        if (!inHome(dir) || !existsSync(dir)) return [];
        const real = realpathSync(dir);
        return [dir, real].filter(inHome).map((d) => (basename(d) === "bin" && dirname(dirname(d)) !== home ? dirname(d) : d));
      })
    ),
  ];
}

// The checkout's installed packages, linked into the copy where the commit has a package.json, so a step can run the
// project's own tools with no network. They're outside the copy, so nothing can write to them.
export function linkPackages(home: string, copy: string): string[] {
  const linked: string[] = [];
  const look = (at: string, depth: number): void => {
    const from = join(home, at, "node_modules");
    const to = join(copy, at, "node_modules");
    if (existsSync(join(copy, at, "package.json")) && existsSync(from)) {
      const real = realpathSync(from);
      // The commit may bring one of its own, a link to nowhere too.
      if (!lstatSync(to, { throwIfNoEntry: false })) symlinkSync(real, to);
      // Linked by an earlier command in the same copy, or now.
      if (existsSync(to) && realpathSync(to) === real) linked.push(real);
    }
    if (depth === 0) return;
    for (const entry of readdirSync(join(copy, at), { withFileTypes: true }))
      if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") look(join(at, entry.name), depth - 1);
  };
  look("", 2);
  return linked;
}

// The command as it's run, held; or why it can't be held on this machine, in which case it isn't run at all.
// `open`: any host, for the operator's own commands that put the app somewhere (lib/release/run.ts), held in every other way.
export function confined(
  command: string,
  {
    copy,
    step,
    reads = [],
    open = false,
    ports = [],
    proxyPort,
  }: { copy: string; step: Pick<Step, "network">; reads?: string[]; open?: boolean; ports?: number[]; proxyPort?: number }
): { argv: string[] } | { why: string } {
  if (step.network.length && !proxyPort && !open) return { why: "a step that lists hosts needs its proxy, and it has none" };
  const home = realpathSync(process.env.HOME ?? homedir());
  const allowed = [...toolchains(home), ...reads];
  return platform.hold(command, { copy, home, reads: allowed, open, ports, ...(proxyPort ? { proxyPort } : {}) });
}

export interface StepRun {
  code: number | null;
  out: string;
  timedOut: boolean;
  why?: string;
  // Its standard output alone, where a caller reads that; and how many bytes came before what's kept of it.
  stdout?: string;
  cut?: number;
}
const OUT_MOST = 256 * 1024;

// The scripts a step names, as the integration branch has them, which is where they're run from.
const scriptsOf = (home: string, branch: string, step: Pick<Step, "run">): { path: string; mode: string; blob: string }[] =>
  programsOf(step.run).map((path) => {
    const listed = spawnSync("git", [...QUIET, "ls-tree", branch, "--", path], { cwd: home, encoding: "utf8" });
    const [, mode = "", blob = ""] = /^(\d+) blob ([0-9a-f]+)\t/.exec(listed.stdout ?? "") ?? [];
    return { path, mode, blob };
  });
// Which version of a step this is: its settings and its scripts. A step put right, there or in the map, is another one.
export const stepNow = (home: string, branch: string, step: Step): string =>
  hash(JSON.stringify(step), ...scriptsOf(home, branch, step).map((s) => `${s.path} ${s.mode} ${s.blob}`)).slice(0, 8);
// What keeps a team's steps from running at all, in words: a script that isn't there, or that nothing may run. What a
// step installs or builds as it goes can't be known here, so only a file of the repository's own counts.
export function stepProblems(home: string, branch: string, steps: Record<string, Step>): string[] {
  return Object.entries(steps).flatMap(([id, step]) =>
    scriptsOf(home, branch, step).flatMap(({ path, mode }) => {
      if (mode)
        return mode === "100755" || !step.run.split(/&&|\|\||[;|&\n]/).some((part) => new RegExp(`^\\s*(\\./)?${escapeRegex(path)}(\\s|$)`).test(part))
          ? []
          : [`steps.${id}: ${path} isn't marked as a program, so it can't be run by its name: chmod +x ${path} and commit it, or run it with sh`];
      if (path.startsWith("node_modules/")) return [];
      return [
        existsSync(join(home, path))
          ? `steps.${id}: ${path} isn't on ${branch} yet, where a step's script is run from: commit it`
          : `steps.${id}: there's no ${path} on ${branch}, so it can't run`,
      ];
    })
  );
}

// The commit's files, all of them: not `git archive`, which leaves out what the branch's own .gitattributes says to. The
// scripts the step runs are the ones on `trusted` (the integration branch), so a branch can't rewrite its own check.
function copyOut(home: string, copy: string, sha: string, programs: string[], trusted: string | null): boolean {
  const index = `${copy}.index`;
  const git = (...args: string[]) =>
    spawnSync("git", [...QUIET, "-c", "core.sparseCheckout=false", ...args], {
      cwd: home,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, GIT_INDEX_FILE: index },
    });
  try {
    if (git("read-tree", sha).status !== 0) return false;
    for (const path of trusted ? programs : []) {
      const theirs = /^(100\d{3}) blob ([0-9a-f]+)\t/.exec(git("ls-tree", trusted as string, "--", path).stdout ?? "");
      if (theirs && git("update-index", "--add", "--replace", "--cacheinfo", `${theirs[1]},${theirs[2]},${path}`).status !== 0) return false;
    }
    return git("checkout-index", "--all", "--quiet", `--prefix=${copy}/`).status === 0 && readdirSync(copy).length > 0;
  } finally {
    rmSync(index, { force: true });
  }
}

// The processes that came of one: what a step starts may leave its group, and its parent may end before it does, so
// they're noted in `seen` while the step runs. A pid counts with the time it started, since it's reused.
export interface Proc {
  pid: number;
  parent: number;
  group: number;
  started: string;
}
export function processes(): Proc[] {
  const env = { ...process.env, LC_ALL: "C", TZ: "UTC0" };
  const listed = spawnSync("ps", ["-axo", "pid=,ppid=,pgid=,lstart="], { encoding: "utf8", timeout: 5000, env });
  return (listed.stdout ?? "").split("\n").flatMap((line): Proc[] => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    return m ? [{ pid: Number(m[1]), parent: Number(m[2]), group: Number(m[3]), started: m[4] ?? "" }] : [];
  });
}
export function offspringOf(root: number, seen: Map<number, string>): Proc[] {
  const all = processes();
  const ours = new Set([root, ...all.filter((p) => seen.get(p.pid) === p.started).map((p) => p.pid)]);
  for (let more = true; more;) {
    more = false;
    for (const p of all)
      if (!ours.has(p.pid) && (p.group === root || ours.has(p.parent))) {
        ours.add(p.pid);
        seen.set(p.pid, p.started);
        more = true;
      }
  }
  return all.filter((p) => p.pid !== root && ours.has(p.pid));
}
const WATCH_MS = 2000;
// How long a command that has ended has for its last words to arrive, when something it left holds its output open.
const LAST_WORDS_MS = 1000;

interface Place {
  run: string;
  team: Team;
}
interface On {
  sha: string;
  trusted?: string | null;
  env?: Record<string, string>;
  files?: Record<string, string>;
  ways?: Ways;
  // The team, when it's been read already.
  place?: Place | null;
}
// Read here when nobody says, so a caller that forgets doesn't run a member's code outside its container.
function placeOf(home: string): Place | null {
  if (!existsSync(teamFile(home))) return null;
  const team = loadTeam(home, { strict: false });
  return { team, run: process.env.A6G_RUN ?? readRegistry(team.name)?.run ?? defaultRunDir(team.name) };
}
// Runs a step on a commit of the team's checkout, in a copy that's removed after. `trusted`: where its own scripts are
// taken from. `files`: written into the copy first, for a test someone brings (lib/release/faults.ts).
export async function runStep(home: string, step: Step, on: On): Promise<StepRun> {
  const place = on.place ?? placeOf(home);
  if (place?.team.sandbox) return runBoxed(home, place, step, on);
  const { sha, trusted = null, env = {}, files = {}, ways } = on;
  return withCopy(home, { sha, trusted, programs: programsOf(step.run) }, (copy) => {
    if (typeof copy !== "string") return Promise.resolve(unrun(copy.why));
    const wrong = bring(copy, files);
    return wrong ? Promise.resolve(unrun(wrong)) : runIn(home, copy, step, { env, ...(ways ? { ways } : {}) });
  });
}
const unrun = (why: string): StepRun => ({ code: null, out: "", timedOut: false, why });
// Into a copy whose folders may be links the commit brought: one that leads out of it takes nothing.
function bring(copy: string, files: Record<string, string>): string | null {
  for (const [path, text] of Object.entries(files)) {
    const to = join(copy, path);
    if (!reallyInside(copy, to)) return `${path} leads out of the repository, by a link in it`;
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, text);
  }
  return null;
}

// The same for a team with its members in containers: in one of its own, as the gate runs (lib/sandbox/gate.ts), and
// not on this machine. Held here it couldn't touch the operator's files, and could still read what each of their
// programs was started with, keys among it; what it prints goes on the task, where a member reads it. A worktree, not
// an export: a container's git is made from one, in a folder no member may write in.
async function runBoxed(home: string, { run, team }: Place, step: Step, { sha, trusted = null, env = {}, files = {} }: On): Promise<StepRun> {
  const all = join(workDir(home), "steps");
  // What one that was cut off left.
  for (const name of existsSync(all) ? readdirSync(all) : [])
    if (!sameProcess(Number(name.split("-")[0]), null)) spawnSync("git", [...QUIET, "worktree", "remove", "--force", join(all, name)], { cwd: home });
  const at = join(all, `${process.pid}-${hash(sha, Date.now(), Math.random()).slice(0, 8)}`);
  mkdirSync(all, { recursive: true });
  let box: Awaited<ReturnType<typeof openGate>> = null;
  try {
    quietGit(home, "worktree", "add", "--quiet", "--force", "--detach", at, sha);
    const theirs = trusted ? programsOf(step.run).filter((path) => quietGit(home, "ls-tree", trusted, "--", path) !== "") : [];
    if (trusted && theirs.length) quietGit(at, "checkout", "--quiet", trusted, "--", ...theirs);
    const wrong = bring(at, files);
    if (wrong) return unrun(wrong);
    box = await openGate(team, run, at, { hosts: step.network, ports: [] });
    if (!box) return unrun("the team's members aren't in containers");
    const vars = Object.entries({ CI: "1", ...env }).map(([name, value]) => `${name}=${value}`);
    return await heard(box.command(["env", ...vars, "sh", "-c", step.run]), at, step.timeLimitMin);
  } catch (error) {
    return unrun(`its container didn't start (${(error as Error).message.split("\n")[0]})`);
  } finally {
    box?.close();
    spawnSync("git", [...QUIET, "worktree", "remove", "--force", at], { cwd: home });
    rmSync(at, { recursive: true, force: true });
  }
}
// What it says and how it ends. Closing its container, after, ends whatever it left.
const heard = ([program = "", ...args]: string[], cwd: string, limitMin: number): Promise<StepRun> =>
  new Promise((resolve) => {
    const child = spawn(program, args, { cwd, stdio: ["ignore", "pipe", "pipe"], env: teamEnv() });
    let out = "";
    let over = false;
    const end = (code: number | null, more: Partial<StepRun> = {}): void => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      resolve({ code, out, timedOut: false, ...more });
    };
    const take = (chunk: Buffer): void => void (out = (out + chunk.toString()).slice(-OUT_MOST));
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const timer = setTimeout(() => end(null, { timedOut: true }), limitMin * 60_000);
    child.on("error", (error) => end(null, { why: error.message }));
    child.on("close", (code) => end(code));
    child.on("exit", (code) => setTimeout(() => end(code), LAST_WORDS_MS));
  });

// A throwaway copy of a commit, gone once `use` is done with it.
export async function withCopy<T>(
  home: string,
  { sha, trusted, programs }: { sha: string; trusted: string | null; programs: string[] },
  use: (copy: string | { why: string }) => Promise<T>
): Promise<T> {
  const root = realpathSync(tmpdir());
  const copy = join(root, `a6g-step-${process.pid}-${hash(sha, Date.now(), Math.random()).slice(0, 8)}`);
  // An export, not a worktree: a worktree's .git points back into the team's repository.
  mkdirSync(copy, { recursive: true, mode: 0o700 });
  try {
    if (!copyOut(home, copy, sha, programs, trusted)) return await use({ why: `the commit ${sha.slice(0, 9)} couldn't be copied out` });
    // The commit may bring that name too, as a link to somewhere else.
    const own = join(copy, ".tmp");
    if (lstatSync(own, { throwIfNoEntry: false })?.isDirectory() !== true) rmSync(own, { force: true });
    mkdirSync(own, { recursive: true });
    return await use(copy);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

// Runs a command in such a copy, held, with a proxy to the hosts it lists while it runs. `path`: where its programs are
// found, this process's own PATH unless said. `ways`: how a host is reached, for a test.
export async function runIn(
  home: string,
  copy: string,
  step: Pick<Step, "run" | "network" | "timeLimitMin">,
  options: Pick<Holding, "env" | "open" | "ports" | "path" | "stop" | "began" | "most"> & { ways?: Ways } = {}
): Promise<StepRun> {
  const proxy = step.network.length && !options.open ? await stepProxy(step.network, options.ways) : null;
  try {
    const ran = await runHeld(home, copy, step, { ...options, proxy });
    return proxy?.refused.length ? { ...ran, out: `${ran.out}\n${proxy.refused.map((why) => `a6g: refused: ${why}`).join("\n")}` } : ran;
  } finally {
    proxy?.close();
  }
}

const STOPPED = "it was stopped before it was done";
interface Holding {
  env?: Record<string, string>;
  open?: boolean;
  // With `open`, the ports of this machine it may reach (lib/platform/types.ts).
  ports?: number[];
  path?: string;
  proxy: StepProxy | null;
  // Raised to end it at once, and told the pid of what was started (lib/release/keys.ts).
  stop?: AbortSignal;
  began?: (pid: number) => void;
  // As much of what it prints as is kept.
  most?: number;
}
async function runHeld(
  home: string,
  copy: string,
  step: Pick<Step, "run" | "network" | "timeLimitMin">,
  { env = {}, open = false, ports = [], path = process.env.PATH ?? "/usr/bin:/bin", proxy, stop: ending, began, most = OUT_MOST }: Holding
): Promise<StepRun> {
  const held = confined(step.run, { copy, step, reads: linkPackages(home, copy), open, ports, ...(proxy ? { proxyPort: proxy.port } : {}) });
  if ("why" in held) return unrun(held.why);
  if (ending?.aborted) return unrun(STOPPED);
  const [program = "", ...args] = held.argv;
  return await new Promise((resolve) => {
    const child = spawn(program, args, {
      cwd: copy,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: path, HOME: copy, TMPDIR: join(copy, ".tmp"), LANG: "en_US.UTF-8", CI: "1", ...env, ...proxy?.env },
    });
    if (child.pid) began?.(child.pid);
    let out = "";
    let stdout = "";
    let cut = 0;
    let timedOut = false;
    let over = false;
    const seen = new Map<number, string>();
    const take = (chunk: string): void => void (out = (out + chunk).slice(-most));
    // Whole characters, however the pipe cuts them.
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      take(chunk);
      stdout += chunk;
      if (stdout.length <= most) return;
      cut += Buffer.byteLength(stdout.slice(0, -most));
      stdout = stdout.slice(-most);
    });
    child.stderr.setEncoding("utf8").on("data", take);
    const watch = setInterval(() => child.pid && offspringOf(child.pid, seen), WATCH_MS);
    // The whole group and all that came of it: what a step leaves running goes with it.
    const stop = (): void => {
      const { pid } = child;
      if (!pid) return;
      for (let round = 0; round < 3; round++) {
        const left = new Set([...offspringOf(pid, seen).map((p) => p.pid), ...platform.workingIn(copy)]);
        left.delete(process.pid);
        try {
          process.kill(-pid, "SIGKILL");
        } catch {}
        for (const one of left)
          try {
            process.kill(one, "SIGKILL");
          } catch {}
        if (!left.size) return;
      }
    };
    // Once, however it ends: on its own, at its limit, or with something of its own still holding its output.
    const end = (code: number | null, why?: string): void => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      clearInterval(watch);
      ending?.removeEventListener("abort", ended);
      stop();
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code, out, stdout, cut, timedOut, ...(why ? { why } : {}) });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      end(null);
    }, step.timeLimitMin * 60_000);
    const ended = (): void => end(null, STOPPED);
    ending?.addEventListener("abort", ended);
    child.on("error", (error) => end(null, error.message));
    child.on("close", (code) => end(code));
    child.on("exit", (code) => setTimeout(() => end(code), LAST_WORDS_MS));
  });
}

export interface Finding {
  title: string;
  body: string;
  severity: "blocker" | "major" | "minor";
}
const FINDINGS_MOST = 10;
// The findings in a step's output: one JSON object a line, anything else ignored, ten at the most.
export const findingsIn = (out: string): Finding[] =>
  out
    .split("\n")
    .flatMap((line): Finding[] => {
      if (!line.trim().startsWith("{")) return [];
      try {
        const { title, body, severity } = JSON.parse(line) as Partial<Finding>;
        return typeof title === "string" && title.trim()
          ? [
              {
                title: title.trim().slice(0, 160),
                body: typeof body === "string" ? body.slice(0, 4000) : "",
                severity: severity === "blocker" || severity === "major" ? severity : "minor",
              },
            ]
          : [];
      } catch {
        return [];
      }
    })
    .slice(0, FINDINGS_MOST);
export const tailOf = (out: string, max = 600): string => out.trim().split("\n").slice(-12).join("\n").slice(-max);

export const readJob = (run: string, id: string): StepJob | null => (/^[0-9a-f]{16}$/.test(id) ? readJson<StepJob | null>(jobFile(run, id), null) : null);
export const endJob = (run: string, id: string, job: StepJob, result: string): void =>
  writeJson(jobFile(run, id), { ...job, ended: new Date().toISOString(), result });
export const stepLog = (run: string, id: string, text: string): void => writeFileSync(join(stepsDir(run), `${id}.log`), text);
