// Calling off a start that's under way (docs/plans/several-macs.md C1): its process and everything it started ended, the
// environment its check brought up taken down, and said on the web app with where what it made is. Nothing on the disk is
// removed, and its team is never registered: once it is, it isn't a start any more (lib/orders.ts settleOrder), and the
// team is stopped as any other.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { loadTeam } from "./config.ts";
import { type Pin, useEngine } from "./docker.ts";
import { sameProcess } from "./lock.ts";
import { machineName } from "./machine.ts";
import {
  mayStop,
  orderMade,
  orderOwner,
  orderPaths,
  orderRunning,
  type ProjectsSetting,
  settleOrder,
  START_MARK,
  startMark,
  underHome,
} from "./orders.ts";
import { platform } from "./platform/index.ts";
import { offspringOf, processes } from "./steps.ts";
import { startingControl, type StartState, startUnderWay } from "./tasks/controls.ts";
import { repoOf, type StartStep } from "./tasks/start.ts";
import type { Store } from "./tasks/store.ts";
import { teamEnv } from "./util.ts";

// How long what a start began has to stop when it's asked to, before it's ended.
const END_MS = 10_000;

const end = (pid: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(pid, signal);
  } catch {
    // It has ended already.
  }
};

// What a start left running that let go of it: its own parent has ended, and it says in its environment whose it is.
function strays(mark: string, since: number): { pid: number; started: string }[] {
  const carries = new RegExp(`(?:^|\\s)${START_MARK}=${mark}(?=\\s|$)`);
  return processes().filter(
    // A process whose parent has ended is the first one's, or on Linux the session's own.
    (p) =>
      (p.parent === 1 || process.platform === "linux") &&
      p.pid !== process.pid &&
      !(Date.parse(p.started) < since) &&
      carries.test(platform.startedWith(p.pid))
  );
}

// Ends the process carrying out the start of `team` that the ask `control` made, and all that came of it: its process
// group, its offspring, and what let go of them. Resolves to how many are still there after all that.
export async function endOrder(team: string, control: string, endMs = END_MS): Promise<number> {
  const owner = orderOwner(team);
  // The process itself, or its group where only that's left. A number that's another program's by now is neither.
  const root = owner && (sameProcess(owner.pid, owner.started) || !sameProcess(owner.pid, null)) ? owner.pid : 0;
  const since = owner?.started ? Date.parse(owner.started) : 0;
  const seen = new Map<number, string>();
  const left = (): number[] => {
    for (const { pid, started } of strays(startMark(team, control), since)) seen.set(pid, started);
    // (0 is no process of ours, so only what was seen counts then.)
    return offspringOf(root || -1, seen)
      .map((p) => p.pid)
      .filter((pid) => pid !== process.pid);
  };
  let theirs = left();
  // First, and at once, so it can't take what's ended under it for a fault, or go on to its next step.
  if (root && orderRunning(team)) end(root, "SIGKILL");
  for (const pid of theirs) end(pid, "SIGTERM");
  for (const until = Date.now() + endMs; theirs.length && Date.now() < until; theirs = left()) await wait(Math.min(250, endMs / 4));
  for (let round = 0; theirs.length && round < 5; round++) {
    for (const pid of theirs) end(pid, "SIGKILL");
    await wait(100);
    theirs = left();
  }
  return theirs.length;
}

// The environment a check brings up can be containers, which are nobody's offspring: its own script takes it down. Null
// when it did, or when there's none; otherwise what it said.
function environmentDown(checkout: string): string | null {
  let script: string | null = null;
  try {
    script = loadTeam(checkout, { strict: false }).environment.script;
  } catch {
    // Not drafted that far.
  }
  if (!script) return null;
  const down = spawnSync("sh", ["-c", `${script} down`], { cwd: checkout, encoding: "utf8", timeout: 120_000, env: teamEnv() });
  const out = `${down.stdout ?? ""}${down.stderr ?? ""}`;
  process.stdout.write(`$ ${script} down\n${out}`);
  // 126 and 127: there's no such script yet, so it brought nothing up.
  return down.status === 0 || down.status === 126 || down.status === 127 ? null : out.trim() || "it took more than two minutes";
}

// The copy of the branch a check runs the gate on (lib/commands/check.ts), which it removes itself when it's let finish.
function gateCopiesGone(checkout: string, team: string): void {
  const git = (...args: string[]) => spawnSync("git", args, { cwd: checkout, encoding: "utf8", timeout: 60_000 }).stdout ?? "";
  for (const [, path = ""] of git("worktree", "list", "--porcelain").matchAll(/^worktree (.+)$/gm))
    if (basename(path).startsWith(`a6g-gate-${team}-`)) git("worktree", "remove", "--force", path);
}

export interface CallOffDeps {
  store: Store;
  setting: ProjectsSetting;
  // The Docker engine the start's containers went on.
  engine: () => Pin | null;
  // A line of what a command said, for the web app.
  tail: (out: string) => string;
  endMs?: number;
}

// Calls off the start `state` of `team`. Resolves to whether it did: false when the team is being registered, or is.
export async function callOff(team: string, state: StartState, deps: CallOffDeps): Promise<boolean> {
  const of = state.control.id;
  if (!mayStop(team, state) || !settleOrder(team, of, "stop")) return false;
  const here = machineName();
  const { repo, checkout } = orderPaths(state.ask, deps.setting.dir);
  const running = await endOrder(team, of, deps.endMs);
  const at: StartStep = startUnderWay(state) ? (state.step as StartStep) : (state.stoppedAt ?? "picked-up");
  let still: string | null = null;
  // Its setup agent runs the check too, to prove what it wrote.
  if ((at === "setup" || at === "check") && existsSync(checkout)) {
    useEngine(deps.engine());
    still = environmentDown(checkout);
    gateCopiesGone(checkout, team);
  }
  const made = [
    ...(repoOf(state.ask).create && orderMade(team)?.repo === repo && existsSync(repo) ? [`the repository, ${underHome(repo)}`] : []),
    ...(existsSync(checkout) ? [`the team's checkout, ${underHome(checkout)}`] : []),
  ];
  const problem = [
    "Stopped, as asked, and nothing is registered.",
    made.length ? `What it had made is still on ${here}: ${made.join(", and ")}.` : `It had made nothing on ${here} yet.`,
    ...(still ? [`Its environment didn't come down, so some of it may still be up.`] : []),
    ...(running ? [`${running === 1 ? "One program" : `${running} programs`} it started wouldn't end.`] : []),
  ].join(" ");
  await deps.store.controls.create(
    startingControl(team, here, {
      of,
      step: "failed",
      stoppedAt: at,
      calledOff: true,
      problem,
      ...(still ? { said: deps.tail(still) } : {}),
      fix: `To carry on from where it stopped, on ${here}:`,
      command: `a6g projects start ${team}`,
    })
  );
  console.info(`a6g: ${team}: ${problem}`);
  return true;
}
