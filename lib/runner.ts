// What runs the members, behind one interface: start a thread, send it a message, stop some, list what's at work, and
// read what they used. T3 Code is the only one there is (lib/t3.ts does the work); a second would answer the same
// calls. What's particular to T3 Code (its settings, instances and database's shape) isn't here: register, doctor and
// the watchdog ask lib/t3.ts for that.
import * as t3 from "./t3.ts";

export type Thread = t3.T3Thread;
export type { Stopped, ThreadAtWork, Turn } from "./t3.ts";

export interface Runner {
  name: string;
  // Starts a thread with its first message: its id, or why not.
  start: typeof t3.threadStart;
  // Sends a thread a message: whether it went.
  message(thread: string, text: string): boolean;
  // Stops what's running in these threads, and says how each went.
  stop: typeof t3.stopThreads;
  // A thread as it stands, null when there's none, and whether it's in the middle of a turn.
  show(thread: string): Thread | null;
  midTurn(thread: Thread | null): boolean;
  // Whether one thread is at work, and all of a project's that are, by the instances they run on (null: unreadable).
  isAtWork(thread: string): boolean;
  atWork: typeof t3.threadsAtWork;
  // The turns a project's threads ran in a time, with their tokens.
  usage(project: string, since: string, until: string): t3.Turn[];
  // The folder it makes a checkout's worktrees in.
  worktrees(checkout: string): string;
}

export const runner: Runner = {
  name: "T3 Code",
  start: t3.threadStart,
  message: t3.threadSend,
  stop: t3.stopThreads,
  show: t3.threadShow,
  midTurn: t3.midTurn,
  isAtWork: t3.threadAtWork,
  atWork: t3.threadsAtWork,
  usage: t3.turns,
  worktrees: t3.worktreesDir,
};
