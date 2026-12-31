// Shared by the tests. Imported first, so A6G_HOME, T3CODE_HOME and HOME point at empty temporary folders before any of
// the factory's modules read them: no test touches ~/.a6g, ~/.t3, launchd or T3 Code's settings.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RawTeam } from "../lib/config.ts";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const tmp = (prefix = "a6g-test-") => realpathSync(mkdtempSync(join(tmpdir(), prefix)));

process.env.A6G_HOME = tmp("a6g-home-");
process.env.T3CODE_HOME = tmp("a6g-t3-");
// HOME too, for whatever resolves homedir(): ~/.local/bin, ~/Library/LaunchAgents, ~/.claude. Repositories made here
// set their own git identity, since a fresh HOME names nobody.
process.env.HOME = tmp("a6g-user-");
// A commit without one fails, as it does on a computer that has none to go by: git makes one up from a Mac's own name.
writeFileSync(join(process.env.HOME, ".gitconfig"), "[user]\n\tuseConfigOnly = true\n");
// No test downloads a browser: self-install skips the factory's Chromium (lib/browser.ts).
process.env.A6G_SKIP_BROWSER = "1";
// The one the page checks drive is in Playwright's own cache, in the home of whoever runs the tests, if it's there at all.
process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(
  userInfo().homedir,
  ...(process.platform === "darwin" ? ["Library", "Caches"] : [".cache"]),
  "ms-playwright"
);
// Nor does a watchdog run start a6g doctor in the background for the web app (lib/machine-health.ts), unless a test
// says so.
process.env.A6G_SKIP_DOCTOR = "1";
// The machine reads as idle, whatever else runs on it: the guard refuses to start members on a busy one (lib/load.ts).
process.env.A6G_MACHINE_LOAD = "0";
for (const key of ["A6G_TEAM", "A6G_HOME_DIR", "A6G_RUN", "A6G_ROLE", "A6G_BASE", "A6G_SETUP", "A6G_VERSION", "A6G_MERGE_QUEUED", "CLAUDE_PROJECT_DIR"])
  delete process.env[key];
// Nor does a test register a team on the Docker engine of whoever runs the tests (lib/docker.ts).
for (const key of ["DOCKER_HOST", "DOCKER_CONTEXT"]) delete process.env[key];
// Nor keeps a setting where the machine's own say to (a CI runner's XDG_CONFIG_HOME): HOME says where.
for (const key of Object.keys(process.env)) if (key.startsWith("XDG_")) delete process.env[key];
// Nor sees a key of whoever runs the tests: one changes what Claude Code is started with, and a test that fails prints
// the environment it looked at. direnv keeps a copy of what it set in variables of its own.
for (const key of Object.keys(process.env)) if (/_(API_KEY|AUTH_TOKEN)$|^DIRENV_/.test(key)) delete process.env[key];
// The tests' machine is a Mac, wherever they run: the stand-ins below are macOS's tools. test/platform.test.ts holds
// what differs on Linux.
process.env.A6G_PLATFORM = "darwin";
// Stand-ins for t3, claude, launchctl, docker, osascript, open and an empty Keychain's security first on PATH (test/fake-t3/),
// for the tests that run a6g without a machine of their own; and a T3 server address where nothing listens, since
// lib/t3.ts would otherwise try the real server's default port.
process.env.PATH = `${join(ROOT, "test", "fake-t3")}:${process.env.PATH ?? ""}`;
export const NO_SERVER = "http://127.0.0.1:1";
export const fakeT3Home = (dir: string): void => {
  mkdirSync(join(dir, "userdata"), { recursive: true });
  writeFileSync(join(dir, "userdata", "server-runtime.json"), JSON.stringify({ origin: NO_SERVER }));
};
fakeT3Home(process.env.T3CODE_HOME);

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

export function write(dir: string, files: Record<string, unknown>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), typeof text === "string" ? text : `${JSON.stringify(text, null, 2)}\n`);
  }
}

export const baseTeam = (overrides: RawTeam = {}): RawTeam => ({
  name: "fixture",
  title: "Fixture team",
  owner: "op@example.com",
  branch: "a6g/next",
  board: "files",
  roles: {
    planner: {},
    builder: { limit: 2, deny: ["^e2e/"] },
    reviewer: { limit: 1 },
    "ux-specialist": { limit: 1 },
    tester: { limit: 1, write: ["^e2e/"] },
  },
  gate: { full: "true", quick: "true" },
  ...overrides,
});

// A git repository on its integration branch with .a6g/team.json committed, like a team's checkout.
export function makeRepo(team: RawTeam = baseTeam(), files: Record<string, unknown> = {}): string {
  const dir = tmp("a6g-repo-");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "commit.gpgsign", "false");
  write(dir, { "README.md": "fixture\n", "src/app.ts": "export const a = 1;\n", ".a6g/.gitignore": "run/\n", ".a6g/team.json": team, ...files });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  git(dir, "checkout", "-q", "-b", team.branch ?? "a6g/next");
  return dir;
}

export function commit(dir: string, files: Record<string, unknown>, message = "change"): string {
  write(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", message);
  return git(dir, "rev-parse", "HEAD");
}

const GUARD = join(ROOT, "plugin", "hooks", "guard.ts");
// As plugin/hooks/hooks.json runs the hooks.
const HOOK_ENV = { NODE_COMPILE_CACHE: join(ROOT, ".cache"), A6G_NODE_CACHE: "1" };

export interface GuardOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  run?: string;
}
export type Outcome = { outcome: string; said: string };
// [home, role, tool, input, expected, options]: one call to the guard and what it must do.
export type GuardCase = [string, string, string, Record<string, unknown>, "allow" | "refuse", (GuardOptions | undefined)?];

const agentType = (role: string | null) => (role === null ? undefined : role.includes(":") || role === "Explore" ? role : `a6g:${role}`);

// Runs the guard the way Claude Code would, as one role of the team in `home`. Returns "allow", "refuse" or an error.
export function guard(
  home: string,
  role: string | null,
  tool: string,
  input: Record<string, unknown>,
  { env = {}, cwd = home, run = `${home}-run` }: GuardOptions = {}
): Outcome {
  const result = spawnSync(process.execPath, [GUARD], {
    input: JSON.stringify({
      tool_name: tool,
      tool_input: input,
      agent_type: agentType(role),
      cwd,
      session_id: "test",
    }),
    env: { ...process.env, ...HOOK_ENV, A6G_TEAM: "fixture", A6G_HOME_DIR: home, A6G_RUN: run, A6G_ROLE: role ?? "", CLAUDE_PROJECT_DIR: cwd, ...env },
    encoding: "utf8",
  });
  return { outcome: result.status === 2 ? "refuse" : result.status === 0 ? "allow" : `error ${result.status}: ${result.stderr}`, said: result.stderr };
}

// The same, without waiting: tests run many guard cases at once, since each is a fresh node process.
export function guardAsync(
  home: string,
  role: string,
  tool: string,
  input: Record<string, unknown>,
  { env = {}, cwd = home, run = `${home}-run` }: GuardOptions = {}
): Promise<Outcome> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [GUARD], {
      env: { ...process.env, ...HOOK_ENV, A6G_TEAM: "fixture", A6G_HOME_DIR: home, A6G_RUN: run, A6G_ROLE: role ?? "", CLAUDE_PROJECT_DIR: cwd, ...env },
    });
    let said = "";
    child.stderr.on("data", (chunk: Buffer) => (said += chunk));
    child.on("close", (code) => done({ outcome: code === 2 ? "refuse" : code === 0 ? "allow" : `error ${code}: ${said}`, said }));
    child.stdin.end(
      JSON.stringify({
        tool_name: tool,
        tool_input: input,
        agent_type: agentType(role),
        cwd,
        session_id: "test",
      })
    );
  });
}

// Runs [home, role, tool, input, expected, options] cases a few at a time; returns the ones that came out wrong.
export async function guardAll(cases: GuardCase[], width = 8): Promise<string[]> {
  const wrong: string[] = [];
  for (let i = 0; i < cases.length; i += width) {
    const batch = cases.slice(i, i + width);
    const results = await Promise.all(batch.map(([home, role, tool, input, , options]) => guardAsync(home, role, tool, input, options)));
    results.forEach(({ outcome, said }, j) => {
      const [, role, tool, input, expected] = batch[j] as GuardCase;
      if (outcome !== expected) wrong.push(`${role} ${tool} ${JSON.stringify(input)}: expected ${expected}, got ${outcome} ${said}`.trim());
    });
  }
  return wrong;
}

// Case builders for guardAll, and the assertion that every case comes out as expected.
export const bash = (home: string, role: string, command: string, expected: GuardCase[4], options?: GuardOptions): GuardCase => [
  home,
  role,
  "Bash",
  { command },
  expected,
  options,
];
export const tool = (
  home: string,
  role: string,
  name: string,
  input: Record<string, unknown>,
  expected: GuardCase[4],
  options?: GuardOptions
): GuardCase => [home, role, name, input, expected, options];
export const holds = async (cases: GuardCase[]): Promise<void> => assert.deepEqual(await guardAll(cases), []);

// A stand-in for macOS's security tool, first on PATH for this process and the a6g it starts: one generic password
// per service in a file, and every call's arguments in calls.
export function fakeKeychain(): string {
  const dir = tmp("a6g-security-");
  write(dir, {
    security: `#!/bin/sh
echo "$@" >> "${dir}/calls"
service() { while [ $# -gt 0 ]; do [ "$1" = "-s" ] && echo "$2" && return; shift; done; }
case "$1" in
  -i) line=$(cat); s=$(service $line); printf '%s' "$line" | sed -E 's/.* -w ([^ ]+)$/\\1/' | tr -d '\\n' > "${dir}/$s" ;;
  find-generic-password) s=$(service "$@"); [ -f "${dir}/shut" ] && cat "${dir}/shut" >&2 && exit 44; [ -f "${dir}/$s" ] || exit 44; cat "${dir}/$s"; echo ;;
  delete-generic-password) s=$(service "$@"); [ -f "${dir}/$s" ] || exit 44; rm "${dir}/$s" ;;
  *) exit 1 ;;
esac
`,
  });
  chmodSync(join(dir, "security"), 0o755);
  process.env.PATH = `${dir}:${process.env.PATH}`;
  return dir;
}

export const A6G = join(ROOT, "bin", "a6g.ts");
export function a6g(
  args: string[],
  { cwd, env = {}, input }: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string } = {}
): Promise<{ code: number | null; out: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [A6G, ...args], { env: { ...process.env, ...HOOK_ENV, ...env }, ...(cwd === undefined ? {} : { cwd }) });
    let out = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => (out += chunk));
    child.on("close", (code) => done({ code, out }));
    if (input !== undefined) child.stdin.end(input);
  });
}

// The same, as the operator runs it: in a terminal of its own, by nobody's child, so no member (nor whoever runs these
// tests) is among the processes it came from. `typed` is given once it asks; `piped` is what
// another command there gives it to read. `under`: what the process it comes from has in its environment, and it hasn't.
export function atTerminal(
  args: string[],
  {
    cwd,
    env = {},
    typed = "",
    piped,
    under,
  }: { cwd: string; env?: NodeJS.ProcessEnv; typed?: string | (() => Promise<string>); piped?: string; under?: NodeJS.ProcessEnv }
): Promise<{ code: number | null; out: string }> {
  // A Mac doesn't say what its own programs (sh, script) were started with, so the member's process is node, as claude is.
  const without = under
    ? [
        process.execPath,
        "-e",
        'process.exit(require("node:child_process").spawnSync("env", process.argv.slice(1), { stdio: "inherit" }).status)',
        "--",
      ].concat(Object.keys(under).flatMap((name) => ["-u", name]))
    : [];
  const words = [...without, ...(piped === undefined ? [] : ["sh", "-c", 'printf %s "$0" | "$@"', piped]), process.execPath, A6G, ...args];
  const quoted = words.map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(" ");
  const script = process.platform === "darwin" ? ["script", "-q", "/dev/null", ...words] : ["script", "-qec", quoted, "/dev/null"];
  return new Promise((done) => {
    // script needs a pipe to read from, and one that stays open: at its end it would type an end of its own.
    const child = spawn("sh", ["-c", 'exec 3<&0; ( ( cat <&3 | { "$@"; echo "exit:$?"; } ) & ) | cat', "sh", ...script], {
      cwd,
      env: { ...process.env, ...HOOK_ENV, ...env, ...under },
    });
    let out = "";
    let asked = false;
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk: Buffer) => {
        out += chunk;
        if (!asked && /Type .+ to go ahead|call this machine\?/.test(out)) {
          asked = true;
          void Promise.resolve(typeof typed === "string" ? typed : typed()).then((answer) => child.stdin.write(`${answer}\n`));
        }
        if (/exit:\d+\n$/.test(out)) child.stdin.end();
      });
    child.stdin.on("error", () => {});
    child.on("close", () => {
      const end = /exit:(\d+)\n$/.exec(out);
      done({ code: end ? Number(end[1]) : null, out: out.replace(/exit:\d+\n$/, "").replace(/\r|\^D\x08\x08/g, "") });
    });
  });
}

// A machine of its own, for anything that installs, runs the launcher or runs doctor: HOME, A6G_HOME and T3CODE_HOME
// in a temporary folder (T3's server address where nothing listens), and a PATH whose t3, launchctl, claude, gh and
// security (an empty Keychain) are stand-ins. node is there under a name of its own (like Homebrew's /opt/homebrew/bin/node).
export function machine({ a6gHome }: { a6gHome?: string } = {}) {
  const root = tmp("a6g-machine-");
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(home, { recursive: true });
  mkdirSync(bin);
  const stub = (name: string, script: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub("t3", 'case "$1 $2" in "--version "*) echo 0.1.5 ;; "thread --help") echo "start send show" ;; *) exit 1 ;; esac');
  stub("launchctl", "exit 1");
  stub("claude", 'echo "2.1.300 (Claude Code)"');
  stub("gh", "exit 1");
  symlinkSync(process.execPath, join(bin, "node"));
  symlinkSync(join(ROOT, "test", "fake-t3", "security"), join(bin, "security"));
  fakeT3Home(join(home, ".t3"));
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    A6G_HOME: a6gHome ?? join(home, ".a6g"),
    T3CODE_HOME: join(home, ".t3"),
    PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
  };
  return { root, home, bin, env, a6gHome: env.A6G_HOME as string, launcher: join(home, ".local", "bin", "a6g") };
}

// A repository with one commit on main, and an identity of its own (a test HOME has no ~/.gitconfig).
export function gitRepo(dir: string, files: Record<string, unknown> = {}): string {
  write(dir, files);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}

// A clone of this checkout (its files as they are now), optionally as another version, to install from.
export function sourceCopy(version?: string): string {
  const dir = join(tmp("a6g-source-"), "Anything-Factory");
  for (const file of git(ROOT, "ls-files", "-co", "--exclude-standard").split("\n").filter(Boolean)) {
    const from = join(ROOT, file);
    if (!existsSync(from) || !lstatSync(from).isFile()) continue;
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    cpSync(from, join(dir, file));
  }
  // As in a worktree whose dependencies are linked in: a symlink self-install must skip.
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  if (version)
    for (const file of ["package.json", "plugin/.claude-plugin/plugin.json"]) {
      const json = JSON.parse(readFileSync(join(dir, file), "utf8")) as { version: string };
      json.version = version;
      writeFileSync(join(dir, file), `${JSON.stringify(json, null, 2)}\n`);
    }
  gitRepo(dir);
  return dir;
}
