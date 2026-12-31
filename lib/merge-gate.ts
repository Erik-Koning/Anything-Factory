// The gate of a merge (lib/commands/merge.ts): the team's checks on the merged result, in the scratch worktree.
//
// Two settings make it more than one run of gate.full:
//
// gate.again  A second look at tests that failed. The gate names what failed, one test a line, in the file
//             $A6G_GATE_FAILED ("path/from/the/root.spec.ts › its title"), and only when tests are all that failed. This
//             command then runs those alone ($A6G_GATE_AGAIN lists them), names again what fails, and says by its exit
//             code whether all passed. One that passes there failed by chance. One that fails again runs on the
//             integration branch too: failing without the branch, it isn't the branch's doing either. Neither keeps the
//             branch from merging, and each is filed. A test in a file the branch itself changes gets no second look.
// gate.together  How many waiting branches one gate may check. The merge whose turn it is puts those that wait behind it
//             on top of its own and runs the gate once on the lot. It lands its own branch, and each of the others lands
//             at its own turn, with every check but the gate, for as long as the integration branch is what that gate
//             saw. A lot that fails is made smaller: without the branch at fault where a second look finds it, by half
//             where it can't.
//
// Half of one busy team's failed gates were tests that passed the next time with nothing changed, and each sent its branch
// to the back of a line of thirty.
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Listing } from "./commands/harness.ts";
import type { Team } from "./config.ts";
import { OVERRAN, withLock } from "./lock.ts";
import type { GateBox } from "./sandbox/gate.ts";
import { readJson, writeJson } from "./util.ts";

// A branch that could merge: its commit, and the files it changes.
export interface Ready {
  branch: string;
  tip: string;
  changed: string[];
}
// One merged in the scratch worktree, on those before it: the commit that made.
export interface Step extends Ready {
  commit: string;
}

export interface Place {
  home: string;
  team: Team;
  scratch: string;
  box: GateBox | null;
  // What the gate prints goes there, one run after the other.
  log: string;
  waitMin: number;
  // Asked after a run that failed: throws where the merge is cut off, not failed.
  cutOff: () => void;
}

interface Ran {
  // 0 passed; null: no gate slot came free, so it never ran.
  status: number | null;
  overran: boolean;
  failed: string[];
  out: string;
}

// More failing at once than this isn't chance, and running them again is most of a gate.
export const MOST_AGAIN = 20;
// How often a second look runs again what it hadn't seen fail before: tests that the first failure had kept from running.
const ROUNDS = 3;
const IN_TREE = [".a6g", "run", "gate"];
const lines = (file: string): string[] => {
  try {
    return [
      ...new Set(
        readFileSync(file, "utf8")
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
      ),
    ];
  } catch {
    return [];
  }
};
const fileOf = (test: string): string => (test.split(" › ")[0] ?? test).trim().replace(/^\.\//, "");

// One run of the team's `command` in the scratch worktree, under the gate semaphore. `again`: the tests it's to run.
async function run({ home, team, scratch, box, log, waitMin, cutOff }: Place, command: string, again: string[] | null): Promise<Ran> {
  const dir = join(scratch, ...IN_TREE);
  mkdirSync(dir, { recursive: true });
  const [failed, wanted] = [join(dir, "failed"), join(dir, "again")];
  for (const file of [failed, wanted]) rmSync(file, { force: true });
  if (again) writeFileSync(wanted, `${again.join("\n")}\n`);
  const from = statSync(log).size;
  const fd = openSync(log, "a");
  let [busy, overran] = [false, false];
  // Set in the command, not in this process's environment: a gate in a container has its own.
  const words = ["env", `A6G_GATE_FAILED=${failed}`, ...(again ? [`A6G_GATE_AGAIN=${wanted}`] : []), "sh", "-c", command];
  box?.follow();
  const status = await withLock(home, "gate", box ? box.command(words) : words, {
    slots: team.gate.concurrency,
    waitMin,
    // Every finished branch waits for this one, which holds the merge lock: before the members' own gates.
    first: true,
    cwd: scratch,
    stdio: ["ignore", fd, fd],
    onTimeout: () => (busy = true),
    limit: { min: team.gate.timeLimitMin },
    onLimit: () => (overran = true),
  });
  closeSync(fd);
  const out = readFileSync(log).subarray(from).toString("utf8");
  process.stdout.write(out);
  if (busy) return { status: null, overran: false, failed: [], out };
  if (status !== 0) cutOff();
  return { status: overran ? OVERRAN : status, overran, failed: status === 0 || overran ? [] : lines(failed), out };
}

// The scratch worktree at `commit`, with nothing in it that a gate left: what the packages, a build or a cache of another
// commit would say of this one is worth nothing.
function anew({ scratch }: Place, commit: string): boolean {
  const g = (...args: string[]): boolean => spawnSync("git", args, { cwd: scratch, stdio: "ignore" }).status === 0;
  return g("checkout", "--force", "--detach", "--quiet", commit) && g("clean", "-ffdxq");
}

// Whose the failures of a gate are. `step`: the first of the group it can be laid on, null when it can't be told.
interface Fault {
  step: number | null;
  tests: string[];
  // In a file that branch changes, or failing with the branch and passing without it.
  own: boolean;
}
interface Looked {
  chance: string[];
  before: string[];
  fault: Fault | null;
}

async function lookAgain(place: Place, group: Step[], failed: string[], { before, leaving }: Leave): Promise<Looked> {
  const command = place.team.gate.again;
  const untold: Looked = { chance: [], before: [], fault: { step: null, tests: [], own: false } };
  if (!command) return untold;
  const ownOf = (tests: string[]): Fault | null => {
    for (const [step, { changed }] of group.entries()) {
      const own = tests.filter((test) => changed.includes(fileOf(test)));
      if (own.length) return { step, tests: own, own: true };
    }
    return null;
  };
  const seen = new Set<string>();
  let still = failed;
  for (let round = 0; still.some((test) => !seen.has(test)); round++) {
    if (still.length > MOST_AGAIN || round === ROUNDS) return untold;
    const fault = ownOf(still);
    if (fault) return { chance: [], before: [], fault };
    for (const test of still) seen.add(test);
    const ran = await run(place, command, still);
    // Something else than a test fails there.
    if (ran.status !== 0 && !ran.failed.length) return untold;
    still = ran.failed;
  }
  const chance = [...seen].filter((test) => !still.includes(test));
  // Nothing was named at all.
  if (!seen.size) return untold;
  if (!still.length) return { chance, before: [], fault: null };

  // Without any of them. The worktree is another commit's from here on.
  await leaving(group);
  if (!anew(place, before)) return untold;
  const without = await run(place, command, still);
  if (without.status === null || without.overran) return untold;
  const known = without.status === 0 ? [] : still.filter((test) => without.failed.includes(test));
  still = still.filter((test) => !known.includes(test));
  if (!still.length) return { chance, before: known, fault: null };
  for (const [step, { commit }] of group.slice(0, -1).entries()) {
    if (!anew(place, commit)) return untold;
    const ran = await run(place, command, still);
    const here = still.filter((test) => ran.failed.includes(test));
    if (here.length) return { chance, before: known, fault: { step, tests: here, own: false } };
    if (ran.status !== 0) return untold;
  }
  return { chance, before: known, fault: { step: group.length - 1, tests: still, own: false } };
}

interface Leave {
  // The integration branch as it was.
  before: string;
  // Called before the worktree goes to another commit than the gate left it at.
  leaving: (group: Step[]) => Promise<void>;
}
export interface Gated {
  // The group as it passed, the merge whose turn it is first; null where that one doesn't merge, and why.
  passed: Step[] | null;
  refused: "busy" | "overran" | "failed" | null;
  // What the last run of the gate printed, and what was laid on the branch, where a second look could tell.
  out: string;
  fault: Fault | null;
  // Tests that failed and then passed with nothing changed, and tests that fail without any of these branches.
  chance: string[];
  before: string[];
  // Those of the others that a failure was laid on: they're checked alone from here on.
  alone: Ready[];
}

// Runs the gate on `group`, each merged on the one before it, with the worktree at the last. The first is the merge whose
// turn it is: what's said to have failed is laid on it, and the others are left out until the gate passes or it's alone.
export async function gated(place: Place, first: Step[], leave: Leave): Promise<Gated> {
  const found = { alone: [] as Ready[], chance: new Set<string>(), before: new Set<string>() };
  const ended = (end: Pick<Gated, "passed" | "refused" | "out" | "fault">): Gated => ({
    ...end,
    alone: found.alone,
    chance: [...found.chance].filter((test) => !found.before.has(test)),
    before: [...found.before],
  });
  const untold: Fault = { step: null, tests: [], own: false };
  writeFileSync(place.log, "");
  let group = first;
  for (let round = 0; ; round++) {
    const ran = await run(place, place.team.gate.full ?? "", null);
    const { out } = ran;
    if (ran.status === null) return ended({ passed: null, refused: "busy", out, fault: null });
    if (ran.status === 0) return ended({ passed: group, refused: null, out, fault: null });
    const looked: Looked = ran.overran ? { chance: [], before: [], fault: untold } : await lookAgain(place, group, ran.failed, leave);
    for (const test of looked.chance) found.chance.add(test);
    for (const test of looked.before) found.before.add(test);
    const { fault } = looked;
    if (!fault) return ended({ passed: group, refused: null, out, fault: null });
    const { step } = fault;
    const [own] = group;
    if (!own || group.length === 1 || step === 0)
      return ended({ passed: null, refused: ran.overran ? "overran" : "failed", out, fault: step === null ? null : fault });
    const at = step === null ? null : group[step];
    if (at) found.alone.push(at);
    // One smaller lot at most, then its own branch: whoever is behind waits for all of it.
    const rest = round ? [own] : at ? group.filter((one) => one !== at) : group.slice(0, Math.ceil(group.length / 2));
    console.error(
      `merge: the gate fails on ${group.map((one) => one.branch).join(", ")} together${at ? `, and ${at.branch} is what fails it` : ""}; again with ${rest.length > 1 ? rest.map((one) => one.branch).join(", ") : `${own.branch} alone`}`
    );
    if (!anew(place, own.commit)) return ended({ passed: null, refused: "failed", out, fault: null });
    group = stacked(place, [own], rest.slice(1));
  }
}

// The branches of `more` that merge on top of `group`, merged there in turn. One that conflicts is left out: it hears of it
// at its own turn.
export function stacked({ scratch }: Pick<Place, "scratch">, group: Step[], more: Ready[]): Step[] {
  const g = (...args: string[]) => spawnSync("git", args, { cwd: scratch, encoding: "utf8" });
  const all = [...group];
  for (const one of more) {
    if (g("merge", "--no-ff", "--no-edit", "--quiet", "-m", `Merge ${one.branch}`, one.tip).status !== 0) {
      g("merge", "--abort");
      continue;
    }
    all.push({ ...one, commit: g("rev-parse", "HEAD").stdout.trim() });
  }
  return all;
}

// What passed together (state/merges/together.json), for those whose turn is still to come: each with the files the
// integration branch has to hold when it lands and those it holds with it, as git trees, and the suite's listing before
// and after. Trees say it all: whatever else moved the branch meanwhile (another merge, one of these refused at its turn)
// makes another tree, and the gate runs again.
export interface Passed {
  branch: string;
  tip: string;
  from: string;
  tree: string;
  was: Listing | string | null;
  now: Listing | string | null;
}
interface Together {
  at: string;
  gate: string;
  passed: Passed[];
}
const togetherFile = (state: string): string => join(state, "merges", "together.json");
// A gate says less of a tree the longer ago it ran: the services and dates its tests meet move on.
const STANDS_MS = 6 * 60 * 60_000;
export function readTogether(state: string): Together | null {
  let read: Together | null = null;
  try {
    read = readJson<Together | null>(togetherFile(state), null);
  } catch {}
  return read && Array.isArray(read.passed) && Date.now() - Date.parse(read.at) < STANDS_MS ? read : null;
}
export function noteTogether(state: string, gate: string, passed: Passed[]): void {
  if (passed.length) writeJson(togetherFile(state), { at: new Date().toISOString(), gate, passed } satisfies Together);
  else rmSync(togetherFile(state), { force: true });
}

// Branches a group's failure was laid on, by the commit it was laid on (state/merges/alone.json): each goes to the gate by
// itself until it changes.
const aloneFile = (state: string): string => join(state, "merges", "alone.json");
export const goesAlone = (state: string, { branch, tip }: Pick<Ready, "branch" | "tip">): boolean =>
  readJson<Record<string, string>>(aloneFile(state), {})[branch] === tip;
export function noteAlone(state: string, more: Pick<Ready, "branch" | "tip">[], landed?: string): void {
  const known = readJson<Record<string, string>>(aloneFile(state), {});
  if (!more.length && !(landed && landed in known)) return;
  for (const { branch, tip } of more) known[branch] = tip;
  if (landed) delete known[landed];
  writeJson(aloneFile(state), known);
}
