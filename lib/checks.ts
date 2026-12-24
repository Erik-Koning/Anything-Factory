// The team's own checks (.a6g/handoffs.json `checks`): something more that must hold on the exact commit before a
// branch merges, or on a proposal as it's written before the approver may approve it. They add to what the factory
// already asks for and never stand in for it. A verdict is recorded once, by whoever the map says gives it, in a file of
// the team's state the merge queue reads, and on the task for people.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { attested, genuine } from "./attest.ts";
import type { Team } from "./config.ts";
import { type Check, checksFor, type Handoffs, handoffsFile, loadHandoffs, startOf, stepOf } from "./handoffs.ts";
import { stateDir } from "./paths.ts";
import type { Control } from "./tasks/controls.ts";
import { type CheckResult, nowIso, OPERATOR, Refused, type Task, withEvent } from "./tasks/model.ts";
import { changesRequested } from "./tasks/ops.ts";
import { rightRefusal } from "./tasks/organisation.ts";
import { type Store, update } from "./tasks/store.ts";
import { type CheckAsk, given } from "./tasks/your-checks.ts";
import { readJson, writeJson } from "./util.ts";

export const checkFile = (home: string, check: string, subject: string): string =>
  join(stateDir(home), "checks", check, `${subject.replaceAll("/", "_")}.json`);
export interface CheckRecord extends CheckResult {
  check: string;
  subject: string;
  // The commit, for a branch's; the hash of the proposal's words, for a proposal's.
  sha: string;
}
export const readCheck = (home: string, check: string, subject: string): CheckRecord | null => {
  try {
    return readJson<CheckRecord | null>(checkFile(home, check, subject), null);
  } catch {
    return null;
  }
};

// The map as it stands, or nothing to add for a team without a file of its own. One that doesn't load throws: a check
// that can't be read isn't a check that passed.
export const mapOf = (home: string, team: Pick<Team, "roles" | "approval" | "policies" | "sandbox">): Handoffs | null =>
  existsSync(handoffsFile(home)) ? loadHandoffs(home, team) : null;

// Who gives a check its verdict.
export function giverOf(check: Check): string {
  const action = check.do[0] ?? "";
  return startOf(action) ?? (stepOf(action) ? "dispatcher" : OPERATOR);
}

// The checks a branch or a proposal still needs, in words.
export function missingChecks(
  home: string,
  team: Pick<Team, "name" | "sandbox">,
  map: Handoffs | null,
  before: Check["before"],
  subject: string,
  facts: Parameters<typeof checksFor>[2],
  holds: (sha: string) => boolean
): string[] {
  if (!map) return [];
  return checksFor(map, before, facts).flatMap(([id, check]) => {
    const read = readCheck(home, id, subject);
    const found = read && genuine(team, "check", `${id} ${subject}`, read) ? read : null;
    if (found && holds(found.sha)) return found.verdict === "pass" ? [] : [`"${check.title}" found issues: ${found.note}`];
    return [
      `"${check.title}" hasn't passed ${before === "merging" ? "this commit" : "it as it's written now"} (${giverOf(check) === OPERATOR ? "the operator" : `the ${stepOf(check.do[0] ?? "") ?? giverOf(check)}`} gives it)`,
    ];
  });
}

// Whether the operator's own check may be given here: where an organisation names who approves, that's them, on the web
// app, whose ask (`control`) carries their yes. Sending work back takes one of them.
async function checkRefusal(
  store: Store,
  { check, subject, verdict }: Pick<CheckAsk, "check" | "subject" | "verdict">,
  control: string | undefined
): Promise<string | null> {
  const same = (c: Control): boolean => c.id === control && c.check?.check === check && c.check.subject === subject && c.check.verdict === verdict;
  const ask = control ? (await store.controls.all()).find(same) : undefined;
  return rightRefusal(await store.organisation(), "proposals", ask?.approvals, ask?.at ?? nowIso(), { one: verdict === "issues" });
}

export async function recordCheck(
  { home, team, store }: { home: string; team: Team; store: Store },
  {
    check,
    subject,
    sha,
    verdict,
    note,
    by,
    control,
  }: {
    check: string;
    subject: string;
    sha: string;
    verdict: CheckResult["verdict"];
    note: string;
    by: string;
    // The ask on the web app it came from, when it came from one.
    control?: string | undefined;
  },
  taskId: string | undefined
): Promise<string> {
  const map = mapOf(home, team);
  const spec = map?.checks[check];
  if (!spec) throw new Refused(`this team has no check "${check}"${map ? ` (${Object.keys(map.checks).join(", ") || "it has none"})` : ""}`);
  const giver = giverOf(spec);
  if (by !== giver) throw new Refused(`"${spec.title}" is ${giver === OPERATOR ? "the operator's" : `the ${giver}'s`} to give; you're the ${by}`);
  const no = by === OPERATOR ? await checkRefusal(store, { check, subject, verdict }, control) : null;
  if (no) throw new Refused(no);
  if (verdict === "issues" && !note) throw new Refused('say what\'s wrong: --note "…"');
  const now = taskId ? await store.tasks.get(taskId) : null;
  // One that took so long that another commit was handed in, or the task went back, says nothing about what's there now.
  if (spec.before === "merging" && now && now.sha !== sha)
    return `${check} ${subject}: ${verdict} at ${sha.slice(0, 9)}, which isn't what's handed in now${now.sha ? ` (${now.sha.slice(0, 9)})` : ""}, so nothing was recorded`;
  const at = nowIso();
  const record: CheckRecord = { check, subject, sha, verdict, of: sha, note, by, at };
  writeJson(checkFile(home, check, subject), attested(team, "check", `${check} ${subject}`, record));
  if (!taskId || !now) return `${check} ${subject}: ${verdict} at ${sha.slice(0, 9)}`;
  await update(store.tasks, taskId, (t) =>
    withEvent(
      { ...given(t, check), checks: { ...t.checks, [check]: { verdict, of: sha, note, by, at } } },
      by,
      `check "${spec.title}" ${verdict === "pass" ? "passed" : "found issues"}`,
      { sha }
    )
  );
  if (verdict === "pass" || spec.before === "approved") return `${check} ${subject}: ${verdict}`;
  // Like a review's changes: back to be built again, a round more. Whoever gives the check asked for them, not the
  // reviewer, who may have approved it.
  const { task, skipped } = await changesRequested(store, taskId, {
    branch: subject,
    note: `the check "${spec.title}" found issues: ${note}`,
    maxRounds: team.review.maxRounds,
    by: "reviewer",
    from: by,
  });
  return `${check} ${subject}: issues${skipped ? ` (task ${taskId} left as it is: ${skipped})` : `; task ${taskId}: ${task?.status}`}`;
}
