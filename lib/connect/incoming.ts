// The team's own rules in what comes from outside this machine. On a team that merges through its repository's host,
// whoever may push to the integration branch there reaches the checkout every member's rules are read from: its gate
// command, who reviews, what's allowed (.a6g/team.json), and how Claude Code runs (.claude/, .mcp.json). What changes one of those
// waits for the operator, and is judged before the checkout moves.
import { spawnSync } from "node:child_process";
import { FACTORY_PATH } from "../config.ts";
import { QUIET } from "../util.ts";
import { HostProblem } from "./problem.ts";

// As the disk may read it, too: on a Mac .A6G/team.json is the same file. A folder or a link put in one's place counts.
const RULES = new RegExp(FACTORY_PATH.source, "i");
export const isRule = (path: string): boolean => RULES.test(path) || RULES.test(`${path}/`);

function changed(home: string, from: string, to: string): string[] {
  const diff = (range: string[]) =>
    spawnSync("git", [...QUIET, "diff", "--name-only", "--no-renames", "--no-ext-diff", "-z", ...range, "--"], {
      cwd: home,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    });
  const since = diff([`${from}...${to}`]);
  // Two histories with nothing in common: all that differs.
  const found = since.status === 0 ? since : diff([from, to]);
  if (found.status !== 0 || found.error)
    throw new HostProblem(`what ${to.slice(0, 9)} changes couldn't be read: ${(found.stderr || found.error?.message || "").trim()}`);
  return found.stdout.split("\0").filter(Boolean);
}

// The rules that `theirs` changes beside what's in `known` already. `allowed`: a commit the operator allowed, whose
// own changes don't count again once more has come after it.
export function rulesIn(home: string, theirs: string, known: string, allowed: string | null = null): string[] {
  const rules = changed(home, known, theirs).filter(isRule);
  if (!rules.length || !allowed) return rules;
  const holds = spawnSync("git", ["merge-base", "--is-ancestor", allowed, theirs], { cwd: home, stdio: "ignore" }).status === 0;
  if (!holds) return rules;
  const since = new Set(changed(home, allowed, theirs));
  return rules.filter((path) => since.has(path));
}
