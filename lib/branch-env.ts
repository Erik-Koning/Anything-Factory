// An environment of a branch's own (team.json environment.perBranch): the team's compose file or script brought up on a
// fresh checkout of the branch, under a project of its own, on ports leased from a range, with a copy of the database
// made from the operator's snapshot and the branch's migrations run on the copy. Some at once and no more, each for a
// time; it goes when its branch merges, when its branch is gone, or when its time is up.
//
// The compose file and the script are the integration branch's, never the branch's own: a compose file can give a
// container any folder of this machine. The branch's own files are what it builds and runs. Its migrations run where
// its gate does: in a container with the sandbox on (lib/sandbox/gate.ts), else here.
//
//   <run>/envs/<id>/env.json   what's up
//   <run>/envs/<id>/tree       the branch's checkout
//   ~/.a6g/ports/<port>        who has a port, for every team here
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  constants,
  copyFileSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { isAbsolute, join, posix } from "node:path";
import { constants as zlib, createGunzip, gunzipSync } from "node:zlib";
import { attested, genuine } from "./attest.ts";
import { loadTeam, type PerBranch, type Team } from "./config.ts";
import { forBranch } from "./branch-compose.ts";
import { messageOperator } from "./dispatcher.ts";
import { type Pin, pinOf, useEngine } from "./docker.ts";
import { reallyInside } from "./inside.ts";
import { acquire } from "./lock.ts";
import { A6G_HOME, stateDir } from "./paths.ts";
import { checkoutOf } from "./sandbox/box.ts";
import { openGate } from "./sandbox/gate.ts";
import { repositoryProblem } from "./sandbox/git.ts";
import { branchRef } from "./tasks/machines.ts";
import { git, gitOk, hash, QUIET, readJson, writeJson } from "./util.ts";

export interface BranchEnv {
  branch: string;
  sha: string;
  // The compose project, and what the script is told it's called.
  project: string;
  ports: Record<string, number>;
  at: string;
  until: string;
  // False while it's being brought up, and when that failed half-way.
  up: boolean;
  // When it last wouldn't come down.
  stuck?: string;
  // How it was brought up, so it's taken down the same way whatever team.json says by then: with compose on an engine,
  // or by a script, as it was and with what it was told. Neither where there was only a file to copy.
  by?: { compose?: { engine: Pin | null }; script?: { command: string; vars: Record<string, string> } };
}
export interface Place {
  home: string;
  team: Team;
  run: string;
}
export class EnvProblem extends Error {}
// A command of it ran out of time: whoever wrote the command hears, since nobody else can mend it.
class Late extends EnvProblem {}

const envsDir = (run: string): string => join(run, "envs");
export const envId = (branch: string): string => hash(branch).slice(0, 10);
const dirOf = (run: string, branch: string): string => join(envsDir(run), envId(branch));

export function branchEnvs(run: string): BranchEnv[] {
  if (!existsSync(envsDir(run))) return [];
  return readdirSync(envsDir(run)).flatMap((id) => {
    try {
      const env = readJson<BranchEnv | null>(join(envsDir(run), id, "env.json"), null);
      return env ? [env] : [];
    } catch {
      return [];
    }
  });
}
// The ports a team's branch environments have, which its members may reach.
export const branchPorts = (run: string): number[] => branchEnvs(run).flatMap((env) => Object.values(env.ports));

// --- Ports -------------------------------------------------------------------------------------------------------------

const leasesDir = join(A6G_HOME, "ports");
interface Lease {
  run: string;
  branch: string;
}
const held = (file: string): Lease | null => {
  try {
    return readJson<Lease | null>(file, null);
  } catch {
    return null;
  }
};
const listens = (port: number, host?: string): Promise<boolean> =>
  new Promise((done) => {
    const server = createServer();
    // An address this machine hasn't (no IPv6) has nothing listening on it.
    server.once("error", (error: NodeJS.ErrnoException) => done(error.code !== "EADDRNOTAVAIL" && error.code !== "EAFNOSUPPORT"));
    server.listen({ port, exclusive: true, ...(host ? { host } : {}) }, () => server.close(() => done(false)));
  });
// Asked of each address by itself: this system lets one program listen on every address and another on 127.0.0.1 alone,
// as most local databases do, and "localhost" is then the database.
async function free(port: number): Promise<boolean> {
  for (const host of [undefined, "0.0.0.0", "127.0.0.1", "::1"]) if (await listens(port, host)) return false;
  return true;
}
// Where the team's own app answers. It's down for a moment as it's built again after a merge, and an environment that
// came up on its port then would be what the check after merges looks at.
export const appPorts = (team: Pick<Team, "environment" | "pages">): number[] =>
  [team.pages?.appUrl ?? "", ...team.environment.health].flatMap((address) => {
    const at = address.replace(/^any:/, "");
    return URL.canParse(at) ? [Number(new URL(at).port) || (at.startsWith("https:") ? 443 : 80)] : [];
  });
// One port for each name, that no team here has and nothing listens on, and none of `kept`. A lease is a file only one
// can make.
export async function leasePorts(names: string[], [from, to]: [number, number], lease: Lease, kept: number[] = []): Promise<Record<string, number>> {
  mkdirSync(leasesDir, { recursive: true });
  const ports: Record<string, number> = {};
  let port = from;
  for (const name of names) {
    for (; ; port++) {
      if (port > to) {
        releasePorts(lease);
        throw new EnvProblem(`no port is free from ${from} to ${to} (environment.perBranch.range)`);
      }
      if (kept.includes(port)) continue;
      const file = join(leasesDir, String(port));
      const by = held(file);
      if (by && !existsSync(join(dirOf(by.run, by.branch), "env.json"))) rmSync(file, { force: true });
      try {
        writeFileSync(file, JSON.stringify(lease), { flag: "wx" });
      } catch {
        continue;
      }
      if (await free(port)) break;
      rmSync(file, { force: true });
    }
    ports[name] = port++;
  }
  return ports;
}
function releasePorts(lease: Lease): void {
  if (!existsSync(leasesDir)) return;
  for (const port of readdirSync(leasesDir)) {
    const by = held(join(leasesDir, port));
    if (by?.run === lease.run && by.branch === lease.branch) rmSync(join(leasesDir, port), { force: true });
  }
}

// --- What runs ---------------------------------------------------------------------------------------------------------

// What the programs below start with: what any program needs to run and to find Docker and its packages, and nothing
// else this process has. Whoever brings an environment up may have DATABASE_URL set, for a real one; a branch's
// migrations and containers get what environment.perBranch.vars names.
const PASSED =
  /^(PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|TMP|TEMP|LANG|LANGUAGE|LC_\w+|TZ|TERM|DOCKER_\w+|XDG_\w+|SSL_CERT_(FILE|DIR)|NODE_EXTRA_CA_CERTS|HTTPS?_PROXY|NO_PROXY|https?_proxy|no_proxy|NVM_DIR|PNPM_HOME|VOLTA_HOME|A6G_HOME)$/;
const only = (vars: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => PASSED.test(name))),
  ...vars,
});
const inWords = (ms: number): string => (ms < 60_000 ? `${Math.round(ms / 1000)} seconds` : `${Math.round(ms / 60_000)} minutes`);
const lastLines = (text: string, most = 12): string => text.trim().split("\n").slice(-most).join("\n");
interface Failed {
  said: string;
  late: boolean;
}
const problemOf = (what: string, { said, late }: Failed): EnvProblem => new (late ? Late : EnvProblem)(`${what}: ${said}`);
const GRACE_MS = 5000;
// A command, waited for, `mostMs` at most, with what it's fed; what it said if it failed, or null. In a process group of
// its own, so its limit ends all it started too.
function ran(
  command: string[],
  { cwd, env, from, mostMs }: { cwd: string; env: NodeJS.ProcessEnv; from?: NodeJS.ReadableStream; mostMs: number }
): Promise<Failed | null> {
  return new Promise((resolve) => {
    const [program = "", ...args] = command;
    const child = spawn(program, args, { cwd, env, stdio: [from ? "pipe" : "ignore", "pipe", "pipe"], detached: true });
    const group = (signal: NodeJS.Signals): void => {
      try {
        if (child.pid) process.kill(-child.pid, signal);
      } catch {}
    };
    // It doesn't hear the terminal's Ctrl-C, or a signal to this process: they're passed on, and what's half up comes down.
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    for (const signal of signals) process.on(signal, group);
    let late = false;
    const timers: NodeJS.Timeout[] = [];
    const done = (failed: string | null): void => {
      for (const timer of timers) clearTimeout(timer);
      for (const signal of signals) process.off(signal, group);
      if (late) {
        group("SIGKILL");
        // What left the group may hold these open for ever.
        child.stdout?.destroy();
        child.stderr?.destroy();
      }
      resolve(
        failed === null && !late
          ? null
          : { said: late ? `it ran past its ${inWords(mostMs)} and was stopped${said.trim() ? `: ${lastLines(said, 4)}` : ""}` : (failed ?? ""), late }
      );
    };
    timers.push(
      setTimeout(() => {
        late = true;
        group("SIGTERM");
        timers.push(
          setTimeout(() => group("SIGKILL"), GRACE_MS),
          setTimeout(() => done(null), GRACE_MS * 1.5)
        );
      }, mostMs)
    );
    let said = "";
    const hear = (chunk: Buffer): void => void (said = `${said}${String(chunk)}`.slice(-20_000));
    child.stdout?.on("data", hear);
    child.stderr?.on("data", hear);
    if (from && child.stdin) {
      child.stdin.on("error", () => {});
      from.on("error", (error) => {
        said += `\n${error.message}`;
        child.kill();
      });
      from.pipe(child.stdin);
    }
    child.on("error", (error) => done(error.message));
    child.on("close", (code) => done(code === 0 ? null : lastLines(said) || `it ended with ${code ?? "a signal"}`));
  });
}

// What a variable of the team's own says, with its ports filled in.
export const filled = (text: string, ports: Record<string, number>): string =>
  text.replace(/\$\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(ports, name) ? String(ports[name]) : whole));
export const envVars = (spec: PerBranch, env: Pick<BranchEnv, "project" | "ports">): Record<string, string> => ({
  A6G_ENV: env.project,
  ...Object.fromEntries(Object.entries(env.ports).map(([name, port]) => [name, String(port)])),
  ...Object.fromEntries(Object.entries(spec.vars).map(([name, text]) => [name, filled(text, env.ports)])),
});

// How each engine takes a snapshot, in its own container: with the names and passwords the official images are given
// there. Asked over TCP whether it's ready, since the images first run one that only answers inside, to set up.
const LOADS: Record<"postgres" | "mysql" | "mongodb", { ready: string; load(first: Buffer, zipped: boolean): string }> = {
  postgres: {
    ready: 'pg_isready -q -h 127.0.0.1 -U "${POSTGRES_USER:-postgres}"',
    load: (first) => {
      const into = '-U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-${POSTGRES_USER:-postgres}}"';
      return first.subarray(0, 5).toString("latin1") === "PGDMP"
        ? `pg_restore --exit-on-error --no-owner ${into}`
        : `psql --quiet --no-psqlrc -v ON_ERROR_STOP=1 ${into} >/dev/null`;
    },
  },
  mysql: {
    ready:
      'MYSQL_PWD="${MYSQL_ROOT_PASSWORD:-$MARIADB_ROOT_PASSWORD}" $(command -v mysqladmin mariadb-admin | head -1) ping --silent -h 127.0.0.1 -u root',
    load: () =>
      'MYSQL_PWD="${MYSQL_ROOT_PASSWORD:-$MARIADB_ROOT_PASSWORD}" $(command -v mysql mariadb | head -1) -h 127.0.0.1 -u root "${MYSQL_DATABASE:-$MARIADB_DATABASE}"',
  },
  mongodb: {
    ready: "mongosh --quiet --eval 'quit(db.hello().isWritablePrimary ? 0 : 1)'",
    load: () =>
      'if [ -n "$MONGO_INITDB_ROOT_USERNAME" ]; then set -- --username "$MONGO_INITDB_ROOT_USERNAME" --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin; else set --; fi; mongorestore --quiet --archive "$@"',
  },
};
const READY_MS = 120_000;
const ASK_MS = 30_000;

// The file, opened as what's in it: a name ending .gz is unzipped on the way.
function opened(file: string): { first: Buffer; from: NodeJS.ReadableStream } {
  const start = Buffer.alloc(Math.min(65_536, statSync(file).size));
  const at = openSync(file, "r");
  readSync(at, start, 0, start.length, 0);
  closeSync(at);
  if (!file.endsWith(".gz")) return { first: start, from: createReadStream(file) };
  return { first: gunzipSync(start, { finishFlush: zlib.Z_SYNC_FLUSH }), from: createReadStream(file).pipe(createGunzip()) };
}

async function loadInto(
  service: string,
  engine: "postgres" | "mysql" | "mongodb",
  file: string,
  { compose, cwd, env, mostMs }: { compose: string[]; cwd: string; env: NodeJS.ProcessEnv; mostMs: number }
): Promise<void> {
  const exec = (script: string): string[] => [...compose, "exec", "--no-TTY", service, "sh", "-c", script];
  const until = Date.now() + READY_MS;
  const ready = (): Promise<Failed | null> => ran(exec(LOADS[engine].ready), { cwd, env, mostMs: ASK_MS });
  for (let why = await ready(); why; why = await ready()) {
    if (Date.now() > until) throw problemOf(`${service} didn't answer in ${READY_MS / 1000} seconds`, { ...why, late: true });
    await new Promise((done) => setTimeout(done, 1000));
  }
  const { first, from } = opened(file);
  const failed = await ran(exec(LOADS[engine].load(first, file.endsWith(".gz"))), { cwd, env, from, mostMs });
  if (failed) throw problemOf(`the snapshot didn't load into ${service}`, failed);
}

// The links in a branch that lead out of it, followed the way a disk does it: through the other links on the way, and
// (as on a Mac) whatever the capitals. By its text alone a link through another can seem to stay.
export function linksOut(home: string, sha: string): string[] {
  const listed = spawnSync("git", ["ls-tree", "-r", "-z", sha], { cwd: home, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (listed.status !== 0) throw new EnvProblem(`git ls-tree ${sha} failed`);
  const nameOf = (parts: string[]): string => parts.join("/").normalize("NFC").toLowerCase();
  const links = new Map<string, { path: string; to: string }>();
  for (const line of listed.stdout.split("\0")) {
    const [, blob = "", path = ""] = /^120000 blob (\S+)\t([^]*)$/.exec(line) ?? [];
    if (blob) links.set(nameOf(path.split("/")), { path, to: spawnSync("git", ["cat-file", "blob", blob], { cwd: home, encoding: "utf8" }).stdout });
  }
  const leaves = ({ path, to }: { path: string; to: string }): boolean => {
    let at = path.split("/").slice(0, -1);
    const next = to.split("/");
    if (isAbsolute(to)) return true;
    for (let followed = 0; next.length;) {
      const part = next.shift() as string;
      if (part === "" || part === ".") continue;
      if (part === "..") {
        if (!at.pop()) return true;
        continue;
      }
      const link = links.get(nameOf([...at, part]));
      if (!link) at = [...at, part];
      else if (isAbsolute(link.to) || ++followed > 40) return true;
      else next.unshift(...link.to.split("/"));
    }
    return false;
  };
  return [...links.values()].filter(leaves).map(({ path }) => path);
}

// The copy of an SQLite snapshot, in the branch's checkout as it is on disk: every folder on the way there a real one,
// and a new file at the end of it, never one a link of the branch's leads to.
function copySqlite(snapshot: string, tree: string, name: string): void {
  let at = tree;
  const parts = posix.normalize(name).split("/");
  for (const [i, part] of parts.entries()) {
    at = join(at, part);
    const is = lstatSync(at, { throwIfNoEntry: false });
    const last = i === parts.length - 1;
    if (is && (last ? !is.isFile() : !is.isDirectory()))
      throw new EnvProblem(
        `${parts.slice(0, i + 1).join("/")} is a link in the branch (or isn't a ${last ? "file" : "folder"}), so the copy of the database can't go to ${name}`
      );
    if (is && last) rmSync(at);
    if (!is && !last) mkdirSync(at);
  }
  copyFileSync(snapshot, at, constants.COPYFILE_EXCL);
}

// The team's compose file as compose reads it in the team's own checkout, then pointed at the branch's: a file it
// extends or includes is the team's too, or a branch could change one to give a container a folder of this machine.
// What in it is the team's own (branch-compose.ts) is made the branch's, or refused.
function resolved(
  file: string,
  {
    home,
    tree,
    dir,
    project,
    vars,
    confined,
    say,
  }: { home: string; tree: string; dir: string; project: string; vars: NodeJS.ProcessEnv; confined: boolean; say: (text: string) => void }
): { file: string; check(): void } {
  const args = ["compose", "--project-name", project, "--project-directory", home, "--env-file", join(dir, "vars"), "--file", join(home, file)];
  const read = spawnSync("docker", [...args, "config", "--format", "json", "--no-env-resolution"], {
    cwd: home,
    env: vars,
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  if (read.status !== 0) throw new EnvProblem(`${file} couldn't be read: ${lastLines(read.stderr ?? "")}`);
  const unset = [...new Set([...(read.stderr ?? "").matchAll(/The \W*(\w+)\W* variable is not set/g)].map(([, name]) => name))];
  if (unset.length) say(`${file} asks for ${unset.join(", ")}, which nothing here sets: name what it needs in environment.perBranch.vars`);
  const text = JSON.stringify(JSON.parse(read.stdout), (_key, value) =>
    typeof value === "string" && (value === home || value.startsWith(`${home}/`)) ? `${tree}${value.slice(home.length)}` : value
  );
  const { model, paths, problems } = forBranch(JSON.parse(text), { tree, confined });
  if (problems.length) throw new EnvProblem(`${file} reaches past a branch's own environment: ${problems.slice(0, 5).join("; ")}`);
  writeFileSync(join(dir, "compose.json"), JSON.stringify(model), { mode: 0o600 });
  return {
    file: join(dir, "compose.json"),
    // Asked each time, just before compose reads them: the branch's migrations may have changed its files.
    check: () => {
      const out = paths.find((path) => !reallyInside(tree, path));
      if (out)
        throw new EnvProblem(
          `${out.slice(tree.length + 1) || "the checkout"} is a link that leads out of the branch's checkout now, which ${file} gives to a container`
        );
    },
  };
}

// --- Up and down -------------------------------------------------------------------------------------------------------

const specOf = (team: Team): PerBranch =>
  team.environment.perBranch ??
  (() => {
    throw new EnvProblem("this team gives branches no environment of their own (team.json environment.perBranch)");
  })();
const composeOf = (project: string): string[] => ["docker", "compose", "--project-name", project];
const treeOf = (run: string, branch: string): string => join(dirOf(run, branch), "tree");
// The engine a plain `docker` here reaches: the team's, else the one this shell names.
const engineNow = (team: Team, home: string): Pin | null =>
  pinOf(team.name, home) ?? (process.env.DOCKER_HOST ? { host: process.env.DOCKER_HOST, context: null } : null);
const scriptWords = (command: string, ...words: string[]): string[] => ["sh", "-c", `${command} "$@"`, "sh", ...words];
// One at a time goes up or down, in the team's checkout: the count of those up, and a branch's folder, are its own
// meanwhile. Null when another still does after `waitMin`.
const LOCK = "branch-env";
export async function alone<T>(home: string, holder: string, waitMin: number, work: () => Promise<T>): Promise<T | null> {
  const release = await acquire(home, LOCK, { waitMin, holder });
  if (!release) return null;
  try {
    return await work();
  } finally {
    release();
  }
}

// `here`: the branch is this machine's alone, whatever machines the team has (the test bench's, lib/bench-app.ts).
export async function bringUp(place: Place, branch: string, say: (text: string) => void = () => {}, { here = false } = {}): Promise<BranchEnv> {
  const { home, team, run } = place;
  const spec = specOf(team);
  useEngine(pinOf(team.name, home));
  await sweepEnvs(place);
  const from = here ? ({ ok: true, ref: `refs/heads/${branch}` } as const) : branchRef(home, team, branch);
  if (!from.ok) throw new EnvProblem(from.said);
  if (!gitOk(home, "rev-parse", "--verify", "--quiet", `${from.ref}^{commit}`)) throw new EnvProblem(`no branch ${branch}`);
  const sha = git(home, "rev-parse", `${from.ref}^{commit}`);
  if (git(home, "rev-list", "--count", `${team.branch}..${sha}`) === "0") throw new EnvProblem(`${branch} has nothing that ${team.branch} doesn't`);
  const out = linksOut(home, sha);
  if (out.length) throw new EnvProblem(`${branch} has a link that leads out of the checkout (${out[0]}), which a container would be given`);
  const database = spec.database;
  const snapshot = database ? (isAbsolute(database.snapshot) ? database.snapshot : join(home, database.snapshot)) : null;
  if (snapshot && !existsSync(snapshot)) throw new EnvProblem(`the snapshot isn't there: ${snapshot} (environment.perBranch.database.snapshot)`);

  // With members in containers, git here starts nothing a branch brings, not even as it checks it out.
  const problem = team.sandbox ? repositoryProblem(checkoutOf(home, home), sha) : null;
  if (problem) throw new EnvProblem(problem);

  if (spec.compose && spawnSync("docker", ["compose", "version"], { stdio: "ignore", env: only() }).status !== 0)
    throw new EnvProblem("docker compose isn't here (environment.perBranch.compose needs it)");

  // Again, at the branch's commit now: the copy is made again too.
  await bringDown(place, branch);
  const others = branchEnvs(run);
  if (others.length >= spec.most)
    throw new EnvProblem(
      `${others.length} of ${spec.most} environments are up (${others.map((env) => env.branch).join(", ")}): bring one down first (a6g env down --branch <b>)`
    );
  const dir = dirOf(run, branch);
  const tree = treeOf(run, branch);
  const now = new Date();
  const env: BranchEnv = {
    branch,
    sha,
    project: `a6g-${team.name}-${envId(branch)}`,
    ports: {},
    at: now.toISOString(),
    until: new Date(now.getTime() + spec.hours * 3_600_000).toISOString(),
    up: false,
    by: {},
  };
  const mostMs = spec.timeLimitMin * 60_000;
  const kept = (): void => writeJson(join(dir, "env.json"), env);
  mkdirSync(dir, { recursive: true });
  kept();
  try {
    env.ports = await leasePorts(spec.ports, spec.range, { run, branch }, appPorts(team));
    kept();
    git(home, ...QUIET, "worktree", "add", "--quiet", "--force", "--detach", tree, sha);
    const told = { ...envVars(spec, env), A6G_ENV_TREE: tree };
    const vars = only(told);
    env.by = {
      ...(spec.compose ? { compose: { engine: engineNow(team, home) } } : {}),
      ...(spec.script ? { script: { command: spec.script, vars: told } } : {}),
    };
    kept();
    // Compose reads the ports and the team's variables from here, and never a .env the branch brings.
    writeFileSync(
      join(dir, "vars"),
      Object.entries(envVars(spec, env))
        .map(([name, value]) => `${name}='${value.replaceAll("'", "\\'")}'\n`)
        .join("")
    );
    const own = spec.compose ? resolved(spec.compose, { home, tree, dir, project: env.project, vars, confined: Boolean(team.sandbox), say }) : null;
    const compose = own ? [...composeOf(env.project), "--project-directory", tree, "--env-file", join(dir, "vars"), "--file", own.file] : null;
    const must = async (what: string, command: string[], cwd: string): Promise<void> => {
      say(`${what}…`);
      const failed = await ran(command, { cwd, env: vars, mostMs });
      if (failed) throw problemOf(`${what} failed`, failed);
    };
    const script = (...words: string[]): string[] => scriptWords(spec.script ?? "", ...words);
    // Before anything of the branch's runs, which could put a link where the copy goes.
    if (database?.engine === "sqlite" && snapshot) {
      say(`a copy of the database from ${database.snapshot}…`);
      copySqlite(snapshot, tree, database.file as string);
    }
    if (spec.script) await must("the script's up", script("up"), home);
    if (database && snapshot && database.engine !== "sqlite") {
      say(`a copy of the database from ${database.snapshot}…`);
      if (compose && database.service) {
        own?.check();
        await must(`starting ${database.service}`, [...compose, "up", "--detach", "--wait", database.service], tree);
        await loadInto(database.service, database.engine, snapshot, { compose, cwd: tree, env: vars, mostMs });
      } else await must("the script's load", script("load", snapshot), home);
    }
    if (spec.migrate) await migrate(place, spec.migrate, env, envVars(spec, env), tree, say);
    own?.check();
    if (compose) await must("bringing it up", [...compose, "up", "--detach", "--build", "--wait", "--wait-timeout", "600"], tree);
    env.up = true;
    kept();
    return env;
  } catch (error) {
    if (error instanceof Late)
      messageOperator(
        run,
        `env:${branch}:${sha}`,
        `# An environment of a branch's own didn't come up in time\n\n${branch}: ${error.message}\n\nWhat was up of it is taken down again. If its commands need longer, it's environment.perBranch.timeLimitMin in team.json (${spec.timeLimitMin} minutes each now).\n`
      );
    // What went wrong first is what's said; a sweep takes down what's left if this can't.
    try {
      await bringDown(place, branch);
    } catch (after) {
      say((after as Error).message);
    }
    throw error;
  }
}

const DOWN_MS = 5 * 60_000;
// What of one is on this machine besides what's up: its checkout, its ports and its record.
function forget({ home, run }: Place, branch: string): void {
  if (existsSync(treeOf(run, branch))) spawnSync("git", [...QUIET, "worktree", "remove", "--force", treeOf(run, branch)], { cwd: home, stdio: "ignore" });
  releasePorts({ run, branch });
  rmSync(dirOf(run, branch), { recursive: true, force: true });
  spawnSync("git", [...QUIET, "worktree", "prune"], { cwd: home, stdio: "ignore" });
}
// The operator took it down themselves: nothing is run for it.
export function strikeOff(place: Place, branch: string): boolean {
  if (!existsSync(join(dirOf(place.run, branch), "env.json"))) return false;
  forget(place, branch);
  return true;
}
// Its caller holds the lock (`alone`). The operator hears once of one that won't come down.
export async function bringDown(place: Place, branch: string): Promise<boolean> {
  try {
    return await takeDown(place, branch);
  } catch (error) {
    const file = join(dirOf(place.run, branch), "env.json");
    const env = readJson<BranchEnv | null>(file, null);
    if (!env) throw error;
    writeJson(file, { ...env, stuck: new Date().toISOString() });
    if (!env.stuck)
      messageOperator(
        place.run,
        `env:${branch}:down`,
        `# An environment of a branch's own won't come down\n\n${(error as Error).message}\n\nIt still counts as one that's up, and has its ports. It's tried again each hour. Once you've taken it down yourself: a6g env down --branch ${branch} --gone.\n`
      );
    throw error;
  }
}
async function takeDown(place: Place, branch: string): Promise<boolean> {
  const { home, team, run } = place;
  const dir = dirOf(run, branch);
  const env = readJson<BranchEnv | null>(join(dir, "env.json"), null);
  if (!env) return false;
  // As it came up; one that doesn't say (made before that was written down) goes as team.json has it now.
  const spec = team.environment.perBranch;
  const by =
    env.by ??
    (spec?.script
      ? { script: { command: spec.script, vars: { ...envVars(spec, env), A6G_ENV_TREE: treeOf(run, branch) } } }
      : { compose: { engine: engineNow(team, home) } });
  const must = async (command: string[], cwd: string, vars: NodeJS.ProcessEnv): Promise<void> => {
    const down = await ran(command, { cwd, env: vars, mostMs: DOWN_MS });
    if (down) throw problemOf(`${branch}'s environment didn't come down`, down);
  };
  if (by.compose) {
    const { DOCKER_HOST: host, DOCKER_CONTEXT: context } = process.env;
    useEngine(by.compose.engine);
    try {
      // By the project's name: its files may be gone.
      await must([...composeOf(env.project), "down", "--volumes", "--remove-orphans", "--timeout", "10"], dir, only());
      // What compose built for it, by the names compose gives.
      const built = spawnSync("docker", ["image", "ls", "--quiet", "--filter", `label=com.docker.compose.project=${env.project}`], { encoding: "utf8" });
      const images = [...new Set((built.stdout ?? "").split("\n").filter(Boolean))];
      if (images.length) spawnSync("docker", ["image", "rm", ...images], { stdio: "ignore" });
    } finally {
      // It may have come up on an engine the team has left since. What this process does next is the team's own: the
      // app's rebuild and the check after a merge, or the environment that comes up in this one's place.
      for (const [name, was] of Object.entries({ DOCKER_HOST: host, DOCKER_CONTEXT: context }))
        if (was === undefined) delete process.env[name];
        else process.env[name] = was;
    }
  }
  if (by.script) await must(scriptWords(by.script.command, "down"), home, only(by.script.vars));
  forget(place, branch);
  return true;
}

// The ones whose time is up, or whose branch merged or is gone. What went wrong with one doesn't keep the others, and one
// that wouldn't come down is left for an hour, since each try may take minutes of a watchdog's run.
const TRY_AGAIN_MS = 3_600_000;
export async function sweepEnvs(place: Place, now = new Date()): Promise<string[]> {
  const { home, team, run } = place;
  const said: string[] = [];
  for (const env of branchEnvs(run)) {
    const gone = !git(home, "for-each-ref", "--count=1", "--format=there", `refs/heads/${env.branch}`, `refs/remotes/*/${env.branch}`);
    const merged = !gone && gitOk(home, "merge-base", "--is-ancestor", env.sha, team.branch);
    const over = Date.parse(env.until) < now.getTime();
    if ((!gone && !merged && !over) || (env.stuck && now.getTime() - Date.parse(env.stuck) < TRY_AGAIN_MS)) continue;
    try {
      await bringDown(place, env.branch);
      said.push(`${env.branch}'s environment is down: ${over ? "its time was up" : merged ? "the branch merged" : "the branch is gone"}`);
    } catch (error) {
      said.push((error as Error).message);
    }
  }
  return said;
}

// The watchdog's look, for a team that has any, whatever else the machine does for the team: one that's paused, or that
// another machine leads by now, still has its environments' time run out. While one goes up or down, the next look does.
export async function sweepTeamEnvs(entry: { home: string; run: string }): Promise<string[]> {
  if (!branchEnvs(entry.run).length) return [];
  const place = { home: entry.home, run: entry.run, team: loadTeam(entry.home, { strict: false }) };
  return (await alone(entry.home, "the watchdog", 0, () => sweepEnvs(place))) ?? [];
}

// --- Migrations --------------------------------------------------------------------------------------------------------

export interface MigrationRecord {
  branch: string;
  sha: string;
  ok: boolean;
  // The copy they ran on: which snapshot, as it was.
  snapshot: string;
  said: string;
  at: string;
}
const recordFile = (home: string, branch: string): string => join(stateDir(home), "migrations", `${branch.replaceAll("/", "_")}.json`);
export const forgetMigrations = (home: string, branch: string): void => rmSync(recordFile(home, branch), { force: true });

async function migrate(place: Place, command: string, env: BranchEnv, vars: Record<string, string>, tree: string, say: (text: string) => void) {
  const { home, team, run } = place;
  say(`running ${env.branch}'s migrations on the copy…`);
  const box = await openGate(team, run, tree);
  const mostMs = (team.environment.perBranch as PerBranch).timeLimitMin * 60_000;
  let failed: Failed | null;
  try {
    const words = ["sh", "-c", command];
    failed = box
      ? await ran(box.command(["env", ...Object.entries(vars).map(([name, value]) => `${name}=${value}`), ...words]), { cwd: tree, env: only(), mostMs })
      : await ran(words, { cwd: tree, env: only(vars), mostMs });
  } finally {
    box?.close();
  }
  const record: MigrationRecord = {
    branch: env.branch,
    sha: env.sha,
    ok: failed === null,
    snapshot: team.environment.perBranch?.database?.snapshot ?? "",
    said: failed?.said ?? "",
    at: new Date().toISOString(),
  };
  writeJson(recordFile(home, env.branch), attested(team, "migration", env.branch, record));
  if (failed) throw problemOf(`${env.branch}'s migrations failed on the copy`, failed);
}

// Why a branch that changes migrations can't merge yet, or null: they haven't run on a copy at this commit. `holds`:
// whether a commit stands for the one that would merge.
export function migrationProblem(home: string, team: Team, branch: string, changed: string[], holds: (sha: string) => boolean): string | null {
  const rules = (team.environment.perBranch?.migrations ?? []).map((rule) => new RegExp(rule));
  const theirs = changed.filter((path) => rules.some((rule) => rule.test(path)));
  if (!theirs.length) return null;
  const again = `a6g env up --branch ${branch} runs them on a copy of the database`;
  let record: MigrationRecord | null = null;
  try {
    record = readJson<MigrationRecord | null>(recordFile(home, branch), null);
  } catch {}
  const what = `${branch} changes migrations (${theirs.slice(0, 3).join(", ")}${theirs.length > 3 ? ` and ${theirs.length - 3} more` : ""})`;
  if (!record || !genuine(team, "migration", branch, record) || !holds(record.sha)) return `${what} that haven't run on a copy at this commit; ${again}`;
  return record.ok ? null : `${what} that failed on a copy: ${record.said.split("\n").pop() ?? ""}; send it back with changes, then ${again}`;
}
