// What a branch needs before it merges, and whether a verdict on an earlier commit still holds: one set of rules, which
// the merge queue enforces (lib/commands/merge.ts) and the dispatcher works from (lib/dispatcher.ts), so what code
// starts is never something the queue would refuse for want of it.
import { spawnSync } from "node:child_process";
import type { Team } from "./config.ts";
import { namesTask } from "./tasks/group.ts";

const MAX_BUFFER = 256 * 1024 * 1024;

// Which tasks a merged branch's commits name, for a group built on it: every commit it brought in. `sha`: its merge.
export function namesOf(home: string, { sha, tip }: { sha: string; tip: string }): (id: string) => boolean {
  const said = spawnSync("git", ["log", "--format=%B", `${sha}^1..${tip}`], { cwd: home, encoding: "utf8", maxBuffer: MAX_BUFFER });
  const words = said.status === 0 ? said.stdout : "";
  return (id) => namesTask(words, id);
}

// The lines a unified diff removes, read hunk by hunk: a removed line that itself starts with "-" counts, and a
// file header ("--- a/x") doesn't.
export function removedLines(diff: string): string[] {
  const removed: string[] = [];
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of diff.split("\n")) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith("-")) {
        removed.push(line.slice(1));
        oldLeft--;
      } else if (line.startsWith("+")) newLeft--;
      else if (!line.startsWith("\\")) {
        oldLeft--;
        newLeft--;
      }
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      oldLeft = Number(hunk[1] ?? 1);
      newLeft = Number(hunk[2] ?? 1);
    }
  }
  return removed;
}

// Whether a branch needs a reviewer: its role's always do, every scaffolder's and every one by a role of the team's own,
// any that changes the harness's manifest, and one that removes a line the team watches (an assertion).
export function reviewRequired(
  review: Pick<Team["review"], "required" | "removedPattern">,
  { role, touchesHarness, diff }: { role: string; touchesHarness: boolean; diff: () => string }
): boolean {
  if (review.required.includes(role) || !["builder", "tester"].includes(role) || touchesHarness) return true;
  if (!review.removedPattern) return false;
  const pattern = new RegExp(review.removedPattern);
  return removedLines(diff()).some((line) => pattern.test(line));
}

// Why `tip` isn't just `judged` rebased onto `integration`, or null when it is: every commit of one paired with an
// unchanged one of the other (git range-diff), and no merge commit in either, which could carry new code range-diff
// doesn't show. `git` returns a command's trimmed output, and throws when it fails.
export type NotRebase = "gone" | "merges" | "changed";
export function notRebased(git: (...args: string[]) => string, judged: string, tip: string, integration: string): NotRebase | null {
  try {
    git("cat-file", "-e", `${judged}^{commit}`);
  } catch {
    return "gone";
  }
  const before = `${git("merge-base", judged, integration)}..${judged}`;
  const after = `${git("merge-base", tip, integration)}..${tip}`;
  if (git("rev-list", "--merges", before) || git("rev-list", "--merges", after)) return "merges";
  const commits = Number(git("rev-list", "--count", before));
  const lines = git("range-diff", "--no-color", before, after).split("\n").filter(Boolean);
  const same = lines.filter((line) => /^\s*\d+:\s+[0-9a-f]+\s+=\s+\d+:\s+[0-9a-f]+(\s|$)/.test(line)).length;
  return !commits || Number(git("rev-list", "--count", after)) !== commits || lines.length !== commits || same !== commits ? "changed" : null;
}

// git in a checkout, its output whole or an error: never part of a diff taken for all of it.
export function gitIn(cwd: string): (...args: string[]) => string {
  return (...args) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: MAX_BUFFER });
    if (result.error || result.status !== 0)
      throw new Error(`git ${args[0] ?? ""} failed: ${(result.error?.message ?? result.stderr ?? "").trim().split("\n")[0] ?? ""}`);
    return result.stdout.trim();
  };
}
