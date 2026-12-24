// Small helpers shared by the CLI, the plugin's hooks and the engine.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function localTime(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// The parsed file, or the fallback when there is none. The caller names the type it expects.
export function readJson<T = unknown>(path: string): T | null;
export function readJson<T = unknown>(path: string, fallback: T): T;
export function readJson<T>(path: string, fallback: T | null = null): T | null {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : fallback;
}

// Write through a temporary file, so a reader never sees half a file.
export function writeFileAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}
export const writeJson = (path: string, value: unknown): void => writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`);

export const hash = (...parts: unknown[]): string =>
  createHash("sha256")
    .update(parts.map((part) => String(part ?? "")).join("\0"))
    .digest("hex")
    .slice(0, 16);

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
export function gitOk(cwd: string, ...args: string[]): boolean {
  return spawnSync("git", args, { cwd, stdio: "ignore" }).status === 0;
}

// Git over files someone else wrote: a member's worktree, a branch's checkout, the merge's scratch worktree. A
// repository may keep its hooks among its own files (core.hooksPath .husky) or name a program there that watches them
// (core.fsmonitor), and git here runs both as the operator. So there it runs neither: QUIET goes before git's own
// arguments, and quietly() makes the environment of a process whose every git keeps to it.
const NO_PROGRAMS = [
  ["core.hooksPath", "/dev/null"],
  ["core.fsmonitor", "false"],
] as const;
export const QUIET: string[] = NO_PROGRAMS.flatMap(([name, value]) => ["-c", `${name}=${value}`]);
export const quietGit = (cwd: string, ...args: string[]): string => git(cwd, ...QUIET, ...args);
export const quietGitOk = (cwd: string, ...args: string[]): boolean => gitOk(cwd, ...QUIET, ...args);
export function quietly(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const from = Number(env["GIT_CONFIG_COUNT"]) || 0;
  const next: NodeJS.ProcessEnv = { ...env, GIT_CONFIG_COUNT: String(from + NO_PROGRAMS.length) };
  for (const [i, [name, value]] of NO_PROGRAMS.entries()) {
    next[`GIT_CONFIG_KEY_${from + i}`] = name;
    next[`GIT_CONFIG_VALUE_${from + i}`] = value;
  }
  return next;
}

// The variables by which a program tells an AI agent started it (the ones @vercel/detect-agent reads). Claude Code
// sets CLAUDECODE and AI_AGENT, and everything a member or the factory starts inherits them. Next.js 16.4 reads them
// too: under an agent, `next dev` and `next build` stop once with exit 1 to show an upgrade notice meant for the agent.
export const AGENT_MARKERS = [
  "AI_AGENT",
  "CLAUDECODE",
  "CLAUDE_CODE",
  "CURSOR_TRACE_ID",
  "CURSOR_AGENT",
  "CURSOR_EXTENSION_HOST_ROLE",
  "GEMINI_CLI",
  "CODEX_SANDBOX",
  "CODEX_CI",
  "CODEX_THREAD_ID",
  "ANTIGRAVITY_AGENT",
  "AUGMENT_AGENT",
  "OPENCODE_CLIENT",
] as const;

// The environment for a team's own app and scripts (its env adapter, gate, finish, after-merge step, its Playwright
// suite and what a member runs against the app): this process's, with `extra` over it, without the agent markers,
// since the app isn't the agent. Never for what runs Claude itself (a member, the setup agent).
export function teamEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const name of AGENT_MARKERS) delete env[name];
  return env;
}

// Run a shell command, returning { code, out } with stdout and stderr together.
export function sh(
  command: string,
  { cwd, env, timeoutMs }: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}
): { code: number; out: string } {
  const result = spawnSync("sh", ["-c", command], {
    encoding: "utf8",
    env: { ...process.env, ...env },
    ...(cwd === undefined ? {} : { cwd }),
    ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
  });
  return { code: result.status ?? 1, out: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

export function which(command: string): string | null {
  const result = spawnSync("sh", ["-c", `command -v ${command}`], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

// "45m", "6h", "2d" or a number of minutes.
export function minutes(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "number") return value;
  const match = /^(\d+(?:\.\d+)?)\s*(m|min|h|d)?$/.exec(String(value).trim());
  if (!match) throw new Error(`not a duration: ${value} (use 45m, 6h or 2d)`);
  const unit = { m: 1, min: 1, h: 60, d: 1440 } as const;
  return Number(match[1]) * unit[(match[2] ?? "m") as keyof typeof unit];
}

// An error in one line. A settings file's own (lib/config.ts ConfigError) names the file on its first and what's wrong
// with it below, so its first line alone says nothing.
export function inShort(error: unknown): string {
  const [first = "", ...rest] = String((error as Error | null)?.message ?? error).split("\n");
  const more = first.endsWith(":") ? rest.map((line) => line.trim().replace(/^- /, "")).filter(Boolean) : [];
  return more.length ? `${first} ${more[0]}${more.length > 1 ? ` (and ${more.length - 1} more)` : ""}` : first;
}

export const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A command's options: --flag value, --flag=value, a bare --flag (true), a repeated one (a list), and what follows --.
export type Options = { [key: string]: string | true | string[] | undefined };

// Options after the positional arguments: --flag value, --flag=value, or a bare --flag (true).
export function parseArgs(
  argv: string[],
  { booleans = [], repeat = [] }: { booleans?: string[]; repeat?: string[] } = {}
): { positional: string[]; options: Options } {
  const positional: string[] = [];
  const options: Options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--") {
      options["--"] = argv.slice(i + 1);
      break;
    }
    // An argument with a space in it is text, never a flag (a title like "--skip-common leaves out common words").
    if (!arg.startsWith("--") || /\s/.test(arg.split("=")[0] ?? "")) {
      positional.push(arg);
      continue;
    }
    const [key = "", inline] = arg.slice(2).split(/=(.*)/s, 2);
    let value: string | true | undefined = inline;
    if (value === undefined) value = booleans.includes(key) || i + 1 >= argv.length || /^--\S*$/.test(argv[i + 1] ?? "") ? true : (argv[++i] as string);
    if (repeat.includes(key)) {
      const list = options[key];
      options[key] = [...(Array.isArray(list) ? list : []), String(value)];
    } else options[key] = value;
  }
  return { positional, options };
}

// An option's value as text (a bare --flag has none), and as a list.
export const text = (value: Options[string]): string | undefined => (typeof value === "string" ? value : undefined);
export const list = (value: Options[string]): string[] => (Array.isArray(value) ? value : typeof value === "string" ? [value] : []);

export function die(message: string, code = 2): never {
  console.error(`a6g: ${message}`);
  process.exit(code);
}

// Whether a health address answers: any:<url> takes any answer at all, a plain URL one below 400. Five seconds each,
// unless the caller waits longer.
export async function answers(target: string, waitMs = 5000): Promise<boolean> {
  const any = target.startsWith("any:");
  try {
    const response = await fetch(any ? target.slice(4) : target, { signal: AbortSignal.timeout(waitMs), redirect: "manual" });
    return any || response.status < 400;
  } catch {
    return false;
  }
}

// A path as a Mac's disk takes it, where .A6G/team.json is .a6g/team.json: one name whatever its case and however its
// letters are written. Git keeps the two apart, so a branch may hold both, and a checkout writes one over the other.
export const onDisk = (path: string): string =>
  path
    .replace(/[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g, "")
    .normalize("NFD")
    .toUpperCase()
    .toLowerCase()
    .normalize("NFC");
