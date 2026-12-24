// On a Mac any program can read what the person's other programs were started with, their environment too, and no rule
// of a hold stops it (lib/platform/darwin.ts). So a preview's code, which is a branch nobody has approved yet with the
// network open, never runs while a process has production's keys: one waits for the other. A release doesn't wait: what
// a preview was doing is stopped, and tried again after.
//
// Each side says it's there before it looks for the other, so however close they come one of them sees the other, and
// it's always the preview that steps back.
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { sameProcess, startOf } from "../lock.ts";
import { A6G_HOME } from "../paths.ts";
import { hash, readJson, writeJson } from "../util.ts";

type Side = "keys" | "previews";
interface Mark {
  pid: number;
  started: string | null;
  // It doesn't wait: production is being changed.
  now?: boolean;
  // What it runs, which may outlive it.
  child?: { pid: number; started: string | null };
}
const dir = (side: Side): string => join(A6G_HOME, "locks", `release-${side}`);
const alive = (one: { pid: number; started: string | null } | undefined): boolean => one !== undefined && sameProcess(one.pid, one.started);

function put(side: Side, more: Pick<Mark, "now"> = {}): { set: (child: number) => void; gone: () => void } {
  const file = join(dir(side), `${process.pid}-${hash(Date.now(), Math.random()).slice(0, 8)}.json`);
  const mark: Mark = { pid: process.pid, started: startOf(process.pid), ...more };
  mkdirSync(dir(side), { recursive: true });
  writeJson(file, mark);
  return { set: (pid) => writeJson(file, { ...mark, child: { pid, started: startOf(pid) } }), gone: () => rmSync(file, { force: true }) };
}
// Who's there now. What a process that's gone left is cleared away.
function there(side: Side): Mark[] {
  let names: string[] = [];
  try {
    names = readdirSync(dir(side)).filter((name) => name.endsWith(".json"));
  } catch {}
  return names.flatMap((name) => {
    try {
      const mark = readJson<Mark | null>(join(dir(side), name), null);
      if (mark && (alive(mark) || alive(mark.child))) return [mark];
      rmSync(join(dir(side), name), { force: true });
    } catch {}
    return [];
  });
}
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

// Runs what may read production's keys, once none is about. `stop` is raised when a release needs its turn, and `began`
// takes the pid of what was started. Null when there was no turn in `waitMin` minutes.
export async function withoutKeys<T>(waitMin: number, use: (stop: AbortSignal, began: (pid: number) => void) => Promise<T>): Promise<T | null> {
  for (const end = Date.now() + waitMin * 60_000; ;) {
    const mark = put("previews");
    if (!there("keys").length) {
      const stop = new AbortController();
      const look = setInterval(() => there("keys").some((m) => m.now) && stop.abort(), 500);
      try {
        return await use(stop.signal, mark.set);
      } finally {
        clearInterval(look);
        mark.gone();
      }
    }
    mark.gone();
    if (Date.now() > end) return null;
    await wait(1000);
  }
}

const STOPPING_MS = 5000;
const end = (pid: number): void => {
  try {
    process.kill(pid, "SIGKILL");
  } catch {}
};
async function withKeys<T>(waitMin: number | null, use: () => Promise<T>): Promise<T | null> {
  const now = waitMin === null;
  const mark = put("keys", { now });
  try {
    const began = Date.now();
    for (let left = there("previews"); left.length; left = there("previews")) {
      const waited = Date.now() - began;
      if (!now && waited > waitMin * 60_000) return null;
      // One whose job doesn't answer any more is ended from here, and then that job; one that not even that ends runs
      // nothing any more.
      if (now && waited > STOPPING_MS) for (const { child } of left) if (child && alive(child)) end(-child.pid);
      if (now && waited > 3 * STOPPING_MS) for (const { pid } of left) if (pid !== process.pid) end(pid);
      if (now && waited > 6 * STOPPING_MS) break;
      await wait(250);
    }
    return await use();
  } finally {
    mark.gone();
  }
}
// Runs what's given production's keys once no preview's code is running. A release's own commands go first: a preview
// that's in the way is stopped. The others wait for it, and get null when there was no turn in `waitMin` minutes.
export const keysFirst = <T>(use: () => Promise<T>): Promise<T> => withKeys(null, use) as Promise<T>;
export const keysInTurn = <T>(waitMin: number, use: () => Promise<T>): Promise<T | null> => withKeys(waitMin, use);
