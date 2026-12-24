// A member's container ("box"): where its files are on this machine, what of the machine it sees, and the docker
// command that makes it. Everything here is worked out from the team's rules and the member's folder; launch.ts runs
// it. What a box is worth is said in docs/sandbox.md.
//
// A path in the box is the path on this machine, so what a member says of a file, its transcripts and T3 Code's own
// view of its worktree all agree:
//
//   <checkout>              its worktree, to write; for a member that works in the team's checkout, a copy of its own
//   <checkout>/.git         read-only, so it can't point git anywhere else
//   <the shared .git>       a git folder of its own (git.ts): its commits, its index, everyone's branches to read
//   <team>/.a6g             the team's rules and records, read-only, but for run/scratch
//   the factory             read-only
//   /home/member            nothing of the operator's; .claude is the member's own
//
// It has no network. The one way out is a channel to launch.ts (broker.ts), which opens connections to the hosts the
// team lists and runs the factory's commands for it.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import type { Sandbox, Team } from "../config.ts";
import { A6G_HOME, FACTORY_ROOT, versionDir, workDir } from "../paths.ts";
import { hash, quietGit } from "../util.ts";

// Labels on what the factory makes in Docker, so it only ever removes its own.
export const BOX_LABEL = "ca.a6g.box";
export const OWNER_LABEL = "ca.a6g.box.owner";

export const NODE = "/opt/a6g/bin/node";
export const CLAUDE = "/opt/a6g/bin/claude";
export const INSIDE = "/a6g/inside.mjs";
export const OBJECTS = "/a6g/objects";
export const MEMBER_HOME = "/home/member";
export const CLAUDE_HOME = `${MEMBER_HOME}/.claude`;
// The proxy in the box, which every program there is told of; nothing listens on this machine.
export const PROXY_PORT = 3128;

export interface Checkout {
  // The folder the member works in, and whether it's the team's own checkout (then the box has a copy of its own).
  path: string;
  shared: boolean;
  // Its git folder and the one every worktree shares, as this machine has them.
  gitDir: string;
  common: string;
}

const inside = (path: string, dir: string): boolean => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

// The checkout a member was started in: a worktree T3 Code made of the team's checkout, or the checkout itself.
// Anything else isn't the team's, so nothing of it is shown to a member.
export function checkoutOf(cwd: string, home: string): Checkout {
  const path = realpathSync(quietGit(cwd, "rev-parse", "--show-toplevel"));
  const [gitDir = "", common = ""] = quietGit(path, "rev-parse", "--path-format=absolute", "--absolute-git-dir", "--git-common-dir").split("\n");
  const teams = realpathSync(resolve(home, quietGit(home, "rev-parse", "--path-format=absolute", "--git-common-dir")));
  if (realpathSync(common) !== teams) throw new Error(`${path} isn't a checkout of the team's repository`);
  return { path, shared: path === realpathSync(home), gitDir: realpathSync(gitDir), common: teams };
}

// One member's folders on this machine: ~/.a6g/boxes/<team>/<id>/.
export interface BoxDirs {
  dir: string;
  git: string;
  claude: string;
  // The copy of the checkout, for a member that works in the team's.
  copy: string;
  hooks: string;
  passwd: string;
}
export const boxesDir = (team: string): string => join(A6G_HOME, "boxes", team);
// A worktree has one member, so its box is found again when T3 Code starts that member's next turn; in the team's
// checkout several work at once, each known by its session.
export const boxId = (checkout: Checkout, session: string): string => hash(checkout.path, checkout.shared ? session : "").slice(0, 16);
export function boxDirs(team: string, id: string): BoxDirs {
  const dir = join(boxesDir(team), id);
  const at = (name: string): string => join(dir, name);
  return { dir, git: at("git"), claude: at("claude"), copy: at("copy"), hooks: at("hooks.json"), passwd: at("passwd") };
}
// Boxes whose checkout is gone (its worktree was cleared) go with it, and those of members in the team's checkout, one
// a session, once nobody has come back to them in a week.
const KEEP_MS = 7 * 86_400_000;
export function sweepBoxes(team: string): void {
  if (!existsSync(boxesDir(team))) return;
  for (const id of readdirSync(boxesDir(team))) {
    const { dir } = boxDirs(team, id);
    try {
      const { path, shared, common } = JSON.parse(readFileSync(join(dir, "of"), "utf8")) as { path: string; shared: boolean; common: string };
      if (existsSync(path) && !(shared && Date.now() - statSync(join(dir, "of")).mtimeMs > KEEP_MS)) continue;
      rmSync(dir, { recursive: true, force: true });
      // The ref that kept its commits here (git.ts).
      if (existsSync(common)) quietGit(common, "update-ref", "-d", `refs/a6g/boxes/${id}`);
    } catch {}
  }
}
export function makeDirs(dirs: BoxDirs, checkout: Checkout): void {
  for (const dir of [dirs.git, dirs.claude, ...(checkout.shared ? [dirs.copy] : [])]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dirs.dir, "of"), JSON.stringify({ path: checkout.path, shared: checkout.shared, common: checkout.common }));
}

// The plugin's hooks as the box runs them: each hands its input to launch.ts, which runs the real hook on this
// machine, where a member can't change what it reads or what it records.
export function boxHooks(hooks: string): string {
  return hooks.replace(/"command": "[^\n]*?\/hooks\/(\w+)\.ts\\""/g, (_, name: string) => `"command": "${NODE} ${INSIDE} hook ${name}"`);
}

export interface Mount {
  from: string;
  to: string;
  write?: boolean;
}

// What of the factory a box needs: the plugin Claude Code loads, and what its few commands there run on.
const SHOWN = ["bin", "lib", "plugin", "schema", "package.json", "node_modules", "CONSTITUTION.md"];
// What a box sees of this machine.
export function mountsOf({
  team,
  checkout,
  dirs,
  run,
  version,
}: {
  team: Team;
  checkout: Checkout;
  dirs: BoxDirs;
  run: string;
  version?: string | undefined;
}): Mount[] {
  const home = realpathSync(team.home);
  const factory = realpathSync(FACTORY_ROOT);
  const work = workDir(home);
  // The factory under the name the member was started with, too (a linked checkout has two).
  const named = version ? versionDir(version) : factory;
  const roots = [...new Set([factory, existsSync(named) && realpathSync(named) === factory ? named : factory])];
  const mounts: Mount[] = [
    { from: join(factory, "lib", "sandbox", "inside.mjs"), to: INSIDE },
    ...roots.flatMap((root) => [
      // By name: a linked checkout holds more than the factory (its git folder, the web app's settings).
      ...SHOWN.filter((name) => existsSync(join(factory, name))).map((name) => ({ from: realpathSync(join(factory, name)), to: join(root, name) })),
      { from: dirs.hooks, to: join(root, "plugin", "hooks", "hooks.json") },
    ]),
    { from: dirs.passwd, to: "/etc/passwd" },
    { from: checkout.shared ? dirs.copy : checkout.path, to: checkout.path, write: true },
    { from: dirs.git, to: checkout.common, write: true },
    { from: join(checkout.common, "objects"), to: OBJECTS },
    { from: join(home, ".a6g"), to: join(home, ".a6g") },
    { from: dirs.claude, to: CLAUDE_HOME, write: true },
  ];
  // A worktree's .git is a file naming its git folder; the team's checkout may be a worktree itself.
  if (checkout.gitDir !== checkout.common) mounts.push({ from: join(checkout.path, ".git"), to: join(checkout.path, ".git") });
  // Where members leave files for each other. Nothing of the factory's reads or writes there: a link a member leaves
  // leads nowhere on this machine.
  mkdirSync(join(work, "scratch"), { recursive: true });
  mounts.push({ from: join(work, "scratch"), to: join(home, ".a6g", "run", "scratch"), write: true });
  // The rules as compiled now, which a session is told to read when they changed after it started.
  if (existsSync(join(run, "prompts"))) mounts.push({ from: join(run, "prompts"), to: join(run, "prompts") });
  // Outer folders before what's mounted in them.
  return mounts.sort((a, b) => a.to.split("/").length - b.to.split("/").length);
}

// docker run's arguments for a box that waits to be entered. No network, no capability, no way to gain one, a root it
// can't write, and a limit on everything it could use up.
export function runArgs(options: {
  name: string;
  image: string;
  sandbox: Sandbox;
  mounts: Mount[];
  empty: string[];
  labels: Record<string, string>;
  env: Record<string, string>;
  cwd: string;
  user: { uid: number; gid: number };
}): string[] {
  const { sandbox, user } = options;
  const own = `uid=${user.uid},gid=${user.gid}`;
  return [
    "run",
    "--detach",
    "--rm",
    "--init",
    ...["--name", options.name],
    ...Object.entries(options.labels).flatMap(([name, value]) => ["--label", `${name}=${value}`]),
    ...["--network", "none"],
    ...["--user", `${user.uid}:${user.gid}`],
    ...["--cap-drop", "ALL"],
    ...["--security-opt", "no-new-privileges"],
    "--read-only",
    ...["--memory", sandbox.memory, "--memory-swap", sandbox.memory],
    ...["--cpus", String(sandbox.cpus)],
    ...["--pids-limit", String(sandbox.pids)],
    ...["--ipc", "private", "--shm-size", "512m"],
    // On the engine's disk, gone with the container: a reviewer builds the branch there, which memory hasn't room for.
    ...["--mount", "type=volume,target=/tmp"],
    ...["--tmpfs", `/run/a6g:mode=700,${own}`],
    ...["--tmpfs", `${MEMBER_HOME}:exec,mode=700,${own}`],
    ...options.mounts.flatMap(({ from, to, write }) => ["--mount", `type=bind,source=${from},target=${to}${write ? "" : ",readonly"}`]),
    ...options.empty.flatMap((folder) => ["--tmpfs", `${folder}:size=1m,mode=755,${own}`]),
    ...Object.entries(options.env).flatMap(([name, value]) => ["--env", `${name}=${value}`]),
    ...["--workdir", options.cwd],
    ...["--entrypoint", "sleep"],
    options.image,
    "infinity",
  ];
}

// The ports of this machine a member may reach: the ones listed, and the team's own app's.
export function portsOf(team: Team, sandbox: Sandbox): number[] {
  const app = [...team.environment.health, team.pages?.appUrl ?? ""].flatMap((address) => {
    try {
      const url = new URL(address.replace(/^any:/, ""));
      return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ? [Number(url.port || (url.protocol === "https:" ? 443 : 80))] : [];
    } catch {
      return [];
    }
  });
  // Below 1024 only root listens, and nobody in a container is.
  return [...new Set([...sandbox.ports, ...app])].filter((port) => port >= 1024);
}

// A path with a comma can't be written in --mount, and one that reaches out of its folder isn't mounted at all.
export function mountProblem(mounts: Mount[]): string | null {
  const odd = mounts.find(({ from, to }) => /[,\n"]/.test(from + to));
  if (odd) return `${/[,\n"]/.test(odd.from) ? odd.from : odd.to} has a comma or a quote in it, which Docker can't mount: move the checkout`;
  const missing = mounts.find(({ from }) => !existsSync(from));
  return missing ? `${missing.from} isn't there` : null;
}

// The environment a member's programs get: what the factory and T3 Code set for it (`from`, this process's), never
// the rest of the operator's shell. `own` is what the team's rules name.
const PASSED =
  /^(?:CLAUDE_CODE_|CLAUDE_AGENT_|BASH_|MAX_|DISABLE_|ENABLE_|API_|T3_)\w+$|^(?:LANG|LC_\w+|TERM|TZ|CLAUDECODE|A6G_(?:TEAM|ROLE|HOME_DIR|RUN|VERSION))$/;
const NEVER = /TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL|BEDROCK|VERTEX|FOUNDRY/;
export function memberEnv(from: NodeJS.ProcessEnv, own: string[]): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(from)) {
    if (value === undefined) continue;
    if (
      own.includes(name) ||
      (PASSED.test(name) && (!NEVER.test(name) || name === "CLAUDE_CODE_MAX_OUTPUT_TOKENS" || /_MAX_\w*TOKENS$|^MAX_\w+TOKENS$/.test(name)))
    )
      env[name] = value;
  }
  const proxy = `http://127.0.0.1:${PROXY_PORT}`;
  return {
    ...env,
    HOME: MEMBER_HOME,
    CLAUDE_CONFIG_DIR: CLAUDE_HOME,
    ...Object.fromEntries(["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"].map((name) => [name, proxy])),
    ...Object.fromEntries(["NO_PROXY", "no_proxy"].map((name) => [name, "localhost,127.0.0.1,::1"])),
    // Node's own fetch reads the proxy only when told to.
    NODE_USE_ENV_PROXY: "1",
    A6G_BOXED: "1",
    A6G_HANDED_OVER: "1",
    // Nothing but the model's API is called, and the image's version stays. (CLAUDE_CODE_SUBPROCESS_ENV_SCRUB isn't set:
    // it starts each command in a process namespace of its own, which a container without capabilities can't make.)
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ENABLE_CLAUDEAI_MCP_SERVERS: "false",
    DISABLE_AUTOUPDATER: "1",
    PLAYWRIGHT_BROWSERS_PATH: "/ms-playwright",
    // Caches go where there's room, not in the home folder, which is memory.
    XDG_CACHE_HOME: "/tmp/.cache",
    npm_config_cache: "/tmp/.cache/npm",
  };
}

// Whether a path the member names is in its checkout, following symlinks as far as they exist.
export function withinCheckout(path: string, checkout: Checkout): string | null {
  let at = resolve(path);
  for (;;) {
    try {
      const real = realpathSync(at);
      return inside(real, checkout.path) ? real : null;
    } catch {
      if (dirname(at) === at) return null;
      at = dirname(at);
    }
  }
}
