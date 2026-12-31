// A counting semaphore shared by every worktree of a team: at most `slots` holders of a name at once, the rest wait
// (up to waitMin minutes). A slot whose holder died is taken over. Used for gates (parallel builds starve each
// other into flaky failures), merges (one at a time) and anything that drives the team's shared environment.
// Slots live in <checkout>/.a6g/run/locks/<name>/slot-<i>/: `pid` (the holder's pid, which earlier versions read)
// and `owner` (a token for this one holding, and the holder's start time, so a reused pid doesn't count).
//
// A slot directory appears whole: it's filled under another name and renamed into place, which fails while
// another holder's slot is there. A dead holder's slot is renamed to <slot>.stale-<its token>; only one taker can
// make that rename, and a slow taker that judged the same slot stale can't move the next holder's slot there.
//
// Whoever waits stands in line (<name>/line/), so the longest wait ends first. Without one the slot goes to whoever looks
// at the right moment: a branch waited five hours to merge while later ones went by. `first` goes to the front, for the
// work that everyone else's waits for. The line only says who tries next: the slot itself is what one holder has.
// `moving` is for a line that may be longer than any one wait: the limit starts again each time a slot changes hands, so
// only a holder that keeps it for all of waitMin ends the wait. Merges queued behind thirty others were each dropped after
// two hours, and went to the back of the line to wait again.
import { spawn, spawnSync, type StdioOptions } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { basename, dirname, join } from "node:path";
import { locksDir } from "./paths.ts";
import { boxed } from "./sandbox/boxed.ts";
import { teamEnv } from "./util.ts";

export const TIMED_OUT = 75;
// A command that was ended at its time limit, as timeout(1) says it.
export const OVERRAN = 124;

interface Owner {
  token: string;
  pid: number;
  started: string | null;
  holder: string;
  at: string;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: alive, but another user's.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

// When a process started, as ps prints it: in the C locale and in UTC, so every caller prints it the same way (a
// member's TZ, or a TZ in team.json's vars, must not make a live holder look like another process).
export function startOf(pid: number): string | null {
  const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: 5000,
    env: { ...process.env, LC_ALL: "C", TZ: "UTC0" },
  });
  return result.status === 0 ? result.stdout.trim() || null : null;
}
// Whether `pid` is still the process that started at `started` (a pid is reused): alive, and started then. With no
// start time to compare, alive is all there is to go on.
export function sameProcess(pid: number, started: string | null | undefined): boolean {
  if (!alive(pid)) return false;
  if (!started) return true;
  const now = startOf(pid);
  return now === null || now === started;
}
let ownStart: string | null | undefined;
const myStart = (): string | null => (ownStart === undefined ? (ownStart = startOf(process.pid)) : ownStart);

function readOwner(slot: string): Owner | null {
  try {
    return JSON.parse(readFileSync(join(slot, "owner"), "utf8")) as Owner;
  } catch {
    return null;
  }
}
function readPid(slot: string): number {
  try {
    return Number(readFileSync(join(slot, "pid"), "utf8")) || 0;
  } catch {
    return 0;
  }
}
const stat = (path: string): { ino: number; mtimeMs: number } | null => {
  try {
    return statSync(path);
  } catch {
    return null;
  }
};
const mtime = (path: string): number | null => stat(path)?.mtimeMs ?? null;

// Who holds a slot: an id for this holding, and whether its holder is gone. null when the slot is free.
function inspect(slot: string): { id: string; gone: boolean } | null {
  const before = stat(slot);
  if (!before) return null;
  const owner = readOwner(slot);
  const pid = owner?.pid ?? readPid(slot);
  const written = mtime(join(slot, owner ? "owner" : "pid")) ?? before.mtimeMs;
  // It changed hands while this looked: someone holds it now.
  if (stat(slot)?.ino !== before.ino) return { id: "", gone: false };
  const id = owner?.token ?? `ino-${before.ino}`;
  // Written before the machine last started: whatever pid it names now is another process.
  if (written < Date.now() - uptime() * 1000 - 2000) return { id, gone: true };
  // An earlier version's slot with no pid yet: someone is taking it right now, unless that was long ago.
  if (!pid) return { id, gone: Date.now() - before.mtimeMs > 10_000 };
  if (!alive(pid)) return { id, gone: true };
  if (owner?.started) {
    const now = startOf(pid);
    if (now !== null && now !== owner.started) return { id, gone: true };
  }
  return { id, gone: false };
}

// Leftovers of earlier takeovers and crashed takers, beside the slot, once nobody can still be acting on them.
function sweep(slot: string): void {
  const dir = dirname(slot);
  const prefix = `${basename(slot)}.`;
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((name) => name.startsWith(prefix));
  } catch {}
  for (const name of names) {
    const path = join(dir, name);
    const at = mtime(join(path, "taken")) ?? mtime(path) ?? Date.now();
    if (Date.now() - at > 10 * 60_000) rmSync(path, { recursive: true, force: true });
  }
}

// Takes the slot directory `slot`; returns this holding's token, or null when someone else holds it.
export function takeSlot(slot: string, holder = ""): string | null {
  const token = `${process.pid}-${Date.now().toString(36)}-${randomBytes(6).toString("hex")}`;
  const fresh = `${slot}.new-${token}`;
  mkdirSync(fresh, { recursive: true });
  try {
    writeFileSync(join(fresh, "pid"), String(process.pid));
    const owner: Owner = { token, pid: process.pid, started: myStart(), holder: holder.slice(0, 200), at: new Date().toISOString() };
    writeFileSync(join(fresh, "owner"), `${JSON.stringify(owner)}\n`);
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        renameSync(fresh, slot);
        // Belt and braces: the slot is ours only if it names us.
        return readOwner(slot)?.token === token ? token : null;
      } catch {}
      const held = inspect(slot);
      if (held === null) continue;
      if (!held.gone) return null;
      const grave = `${slot}.stale-${held.id}`;
      try {
        renameSync(slot, grave);
      } catch {
        return null;
      }
      try {
        writeFileSync(join(grave, "taken"), new Date().toISOString());
      } catch {}
      sweep(slot);
    }
    return null;
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }
}

// Gives back a slot, only if it's still this holding's.
export function releaseSlot(slot: string, token: string): void {
  if (readOwner(slot)?.token !== token) return;
  const gone = `${slot}.released-${token}`;
  try {
    renameSync(slot, gone);
  } catch {
    return;
  }
  rmSync(gone, { recursive: true, force: true });
}

// Does a short piece of work that only one process may do at a time, and waits for it here: for a file every process of
// the factory reads, changes and writes back.
export function alone<T>(slot: string, work: () => T, waitMs = 15_000): T {
  const until = Date.now() + waitMs;
  for (;;) {
    const token = takeSlot(slot);
    if (token)
      try {
        return work();
      } finally {
        releaseSlot(slot, token);
      }
    if (Date.now() > until) throw new Error(`another process has held ${slot} for ${Math.round(waitMs / 1000)} seconds`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
}

// A place in the line at `dir`: a file whose name sorts by who goes first, then by when they came. Its owner touches it
// at every look, so one that hasn't been for UNSEEN_MS (a process that died, was stopped, or gave its pid to another)
// holds nobody up. With no line to stand in (a folder it can't write), everyone tries at once, as before.
const UNSEEN_MS = 30_000;
let came = 0;
function standInLine(dir: string, holder: string, first: boolean, since: number): { ahead: () => number; leave: () => void } {
  const order = `${String(since).padStart(14, "0")}-${String(came++).padStart(6, "0")}`;
  const own = `${first ? 0 : 1}-${order}-${process.pid}-${randomBytes(4).toString("hex")}`;
  const mine = join(dir, own);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(mine, `${holder.slice(0, 200)}\n`);
  } catch {
    return { ahead: () => 0, leave: () => {} };
  }
  return {
    ahead: () => {
      const now = new Date();
      try {
        utimesSync(mine, now, now);
      } catch {}
      let names: string[] = [];
      try {
        names = readdirSync(dir).filter((name) => name < own);
      } catch {}
      return names.filter((name) => {
        const seen = mtime(join(dir, name));
        if (seen !== null && now.getTime() - seen > 10 * 60_000) rmSync(join(dir, name), { force: true });
        return seen !== null && now.getTime() - seen < UNSEEN_MS && alive(Number(name.split("-")[3]));
      }).length;
    },
    leave: () => rmSync(mine, { force: true }),
  };
}

// Who waits for a team's lock, in the order they go: what each said of itself (`holder`).
export function inLine(home: string, name: string): string[] {
  const dir = join(locksDir(home), name, "line");
  let names: string[] = [];
  try {
    names = readdirSync(dir).sort();
  } catch {}
  return names.flatMap((one) => {
    const seen = mtime(join(dir, one));
    if (seen === null || Date.now() - seen >= UNSEEN_MS || !alive(Number(one.split("-")[3]))) return [];
    try {
      return [readFileSync(join(dir, one), "utf8").trim()];
    } catch {
      return [];
    }
  });
}

// Waits for one of the slot directories in `paths`; resolves to a release function, or null when none came free in
// waitMin minutes (counted from when a slot last changed hands, with `moving`), or `stopWhen` said to stop waiting. With a
// `line`, those who wait go in the order they came, `first` ones before the rest; `since` is when one that stands in it
// again came, so it keeps that place.
export async function acquireSlot(
  paths: string[],
  {
    waitMin = 60,
    holder = "",
    onWait,
    pollMs = 2000,
    line,
    first = false,
    since,
    moving = false,
    stopWhen,
  }: {
    waitMin?: number;
    holder?: string;
    onWait?: (text: string) => void;
    pollMs?: number;
    line?: string;
    first?: boolean;
    since?: number | undefined;
    moving?: boolean;
    stopWhen?: (() => boolean) | undefined;
  } = {}
): Promise<(() => void) | null> {
  for (const path of paths) mkdirSync(dirname(path), { recursive: true });
  const holders = (): string => (moving ? paths.map((path) => readOwner(path)?.token ?? "").join(" ") : "");
  let from = Date.now();
  let held = holders();
  const place = line ? standInLine(line, holder, first, since ?? from) : null;
  let told = false;
  try {
    for (;;) {
      const ahead = place?.ahead() ?? 0;
      // The next in line tries every slot, one whose holder died too. Those behind take only what's left over.
      const free = ahead ? paths.filter((path) => !existsSync(path)) : paths;
      if (!ahead || ahead < free.length)
        for (const path of free) {
          const token = takeSlot(path, holder);
          if (token) return () => releaseSlot(path, token);
        }
      const now = holders();
      if (now !== held) [held, from] = [now, Date.now()];
      if (Date.now() - from > waitMin * 60_000 || stopWhen?.()) return null;
      if (!told) {
        onWait?.(`${paths.length} in use`);
        told = true;
      }
      await new Promise((done) => setTimeout(done, pollMs));
    }
  } finally {
    place?.leave();
  }
}

// Resolves to a release function, or null when no slot came free in time.
export async function acquire(
  home: string,
  name: string,
  {
    slots = 1,
    waitMin = 60,
    holder = "",
    onWait,
    first = false,
    since,
    moving = false,
    stopWhen,
  }: {
    slots?: number | undefined;
    waitMin?: number | undefined;
    holder?: string;
    onWait?: (text: string) => void;
    first?: boolean;
    since?: number | undefined;
    moving?: boolean;
    stopWhen?: () => boolean;
  } = {}
): Promise<(() => void) | null> {
  const dir = join(locksDir(home), name);
  const paths = Array.from({ length: Math.max(1, slots) }, (_, i) => join(dir, `slot-${i}`));
  return acquireSlot(paths, {
    waitMin,
    holder,
    first,
    since,
    moving,
    stopWhen,
    line: join(dir, "line"),
    onWait: () => onWait?.(`waiting for a ${name} slot (${slots} in use)`),
  });
}

// What a member in a container runs under a team's lock is its own code, and the whole team waits for it. It's stopped
// after as long as a member's command may take at all (lib/config.ts MEMBER_COMMAND_MIN), and the lock is given back a
// moment later, whether it heeded that or not.
export const MEMBER_HOLD = { mostMin: 120, endMs: 20_000 };

// How often a command with a time limit says that it's still at it, and how long it has to stop when it's asked to.
const STILL_MIN = 5;
const END_MS = 10_000;

// Runs a command while holding a slot; resolves to its exit code (TIMED_OUT when no slot came free, after calling
// onTimeout, so a caller can tell that from a command that exits 75). With stdio pipes, onOutput receives what the
// command prints. With a `limit`, it runs in a process group of its own: past `min` minutes the group is asked to stop,
// then ended, and the slot is given back whether it heeded that or not; that resolves to OVERRAN, after onLimit.
export async function withLock(
  home: string,
  name: string,
  command: string[],
  {
    slots,
    waitMin = 60,
    cwd,
    env,
    stdio = "inherit",
    onOutput,
    onTimeout,
    limit,
    onLimit,
    first = false,
  }: {
    slots?: number | undefined;
    waitMin?: number | undefined;
    cwd?: string | undefined;
    env?: NodeJS.ProcessEnv | undefined;
    stdio?: StdioOptions;
    onOutput?: (chunk: Buffer) => void;
    onTimeout?: () => void;
    limit?: { min: number; sayMin?: number } | undefined;
    onLimit?: () => void;
    first?: boolean;
  } = {}
): Promise<number> {
  const release = await acquire(home, name, { slots, waitMin, first, holder: command.join(" "), onWait: (text) => console.error(`lock: ${text}`) });
  if (!release) {
    console.error(`lock: no ${name} slot came free in ${waitMin} min`);
    onTimeout?.();
    return TIMED_OUT;
  }
  return new Promise<number>((done) => {
    // What runs under a team's lock is the team's own (its gate, its app, its after-merge step), never an agent.
    // For a member in a container it runs there, and the lock is held here.
    const [program = "", ...args] = boxed(command, cwd, env);
    const child = spawn(program, args, { stdio, env: teamEnv(env), detached: limit !== undefined, ...(cwd === undefined ? {} : { cwd }) });
    if (onOutput) for (const stream of [child.stdout, child.stderr]) stream?.on("data", onOutput);
    // A group of its own doesn't hear the terminal's Ctrl-C, or a signal sent to this process: it's passed on.
    const forward = (signal: NodeJS.Signals): void => {
      try {
        if (limit && child.pid) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch {
        // It has ended already.
      }
    };
    const { mostMin, endMs } = MEMBER_HOLD;
    const timers = process.env.A6G_BOX
      ? [
          setTimeout(() => {
            console.error(`lock: stopped after ${mostMin} minutes, the longest a member may hold the team's ${name}`);
            forward("SIGTERM");
          }, mostMin * 60_000),
          setTimeout(() => forward("SIGKILL"), mostMin * 60_000 + endMs),
        ]
      : [];
    let overran = false;
    if (limit) {
      const { min, sayMin = STILL_MIN } = limit;
      const from = Date.now();
      timers.push(
        setInterval(() => {
          const been = Number(((Date.now() - from) / 60_000).toFixed(sayMin < 1 ? 3 : 0));
          if (!overran) console.error(`${name}: still running after ${been} min; it's ended if it isn't done in ${min}`);
        }, sayMin * 60_000),
        setTimeout(() => {
          overran = true;
          forward("SIGTERM");
        }, min * 60_000),
        setTimeout(() => forward("SIGKILL"), min * 60_000 + END_MS),
        // One that not even that ends doesn't keep the slot.
        setTimeout(() => ended(OVERRAN), min * 60_000 + END_MS * 1.5)
      );
    }
    let over = false;
    const ended = (code: number): void => {
      if (over) return;
      over = true;
      timers.forEach(clearTimeout);
      // Past its limit, nothing that it started goes on once it has gone itself.
      if (overran) {
        forward("SIGKILL");
        onLimit?.();
      }
      release();
      done(overran ? OVERRAN : code);
    };
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, forward);
    child.on("exit", (code, signal) => ended(code ?? (signal ? 1 : 0)));
    child.on("error", (error) => {
      console.error(`lock: ${error.message}`);
      ended(127);
    });
  });
}
