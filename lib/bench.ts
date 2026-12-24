// The test bench: does a change of prompt or model find more of what's wrong, and at what price? A set of cases (the
// operator's, .a6g/bench.json): the commit before a fix, what was wrong there and how to tell that a finding is it, or
// a task and the command that shows it was done. A role is run on a scratch copy of each, and what it said is kept
// (.a6g/run/state/bench/r<n>.json); the score is worked out from that whenever it's read, so a case whose words are put
// right scores every run again, the old ones too. The command is lib/commands/bench.ts, which also makes cases from a
// team's finished bugs.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isTest } from "./blast.ts";
import { type Device, DEVICES } from "./walks.ts";
import { stateDir } from "./paths.ts";
import type { Task } from "./tasks/model.ts";
import { writeJson } from "./util.ts";

// What was wrong, and how to tell a finding is it: it names one of the files (or a folder over them) and enough of the
// words.
export interface Defect {
  id: string;
  what: string;
  files: string[];
  words: string[];
}
export interface Case {
  id: string;
  // The commit before the fix.
  commit: string;
  // Where to look, for a case of defects; what to do, for a case of work.
  scope?: string;
  ask?: string;
  defects?: Defect[];
  // Run in the copy once the role is done: 0 says it did it.
  done?: string;
  // What a walker is told, for a case of defects: who they are, and what they want of the app.
  walk?: { persona: string; goal: string; device?: Device };
}
export interface Finding {
  what: string;
  file?: string;
  // A walker knows the page, never the file.
  page?: string;
}
export interface CaseRun {
  case: string;
  findings: Finding[];
  done?: boolean;
  cost: number;
  seconds: number;
  // Why it says nothing about the role: it didn't start, or ran out before it answered.
  problem?: string;
}
export interface BenchRun {
  id: string;
  at: string;
  role: string;
  model: string;
  // The instructions it ran on: whose, and their hash, since the file moves on.
  prompt: { from: string; hash: string };
  cap: number;
  spent: number;
  cases: CaseRun[];
  // Why it ended before its last case.
  stopped?: string;
}

// --- Cases -----------------------------------------------------------------------------------------------------------

export const benchFile = (home: string): string => join(home, ".a6g", "bench.json");
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const oddKeys = (value: Record<string, unknown>, known: string[]): string[] => Object.keys(value).filter((key) => !known.includes(key));

// The cases a file holds, or an Error naming everything wrong with it.
export function parseCases(value: unknown): Case[] {
  const problems: string[] = [];
  const cases = isObject(value) && Array.isArray(value["cases"]) ? value["cases"] : null;
  if (!cases || !isObject(value) || oddKeys(value, ["app", "cases"]).length)
    throw new Error('it holds { "cases": [ … ] }, and "app" where walkers are to be tried');
  if (value["app"] !== undefined && !(isText(value["app"]) && URL.canParse(value["app"].replace(/\$\{\w+\}/g, "1"))))
    problems.push('"app" is where the app answers in an environment of its own, such as "http://localhost:${APP_PORT}"');
  const ids = new Set<string>();
  const defects = new Set<string>();
  for (const [i, entry] of cases.entries()) {
    const where = isObject(entry) && isText(entry["id"]) ? entry["id"] : `case ${i + 1}`;
    const bad = (why: string): number => problems.push(`${where}: ${why}`);
    if (!isObject(entry)) {
      bad("isn't a case");
      continue;
    }
    for (const key of oddKeys(entry, ["id", "commit", "scope", "ask", "defects", "done", "walk"])) bad(`"${key}" isn't part of a case`);
    if (!isText(entry["id"]) || !/^[\w.-]+$/.test(entry["id"])) bad('"id" is a short name, without spaces');
    else if (ids.has(entry["id"])) bad("there are two of it");
    else ids.add(entry["id"]);
    if (!isText(entry["commit"]) || !/^[0-9a-f]{7,64}$/i.test(entry["commit"])) bad('"commit" is the id of the commit before the fix');
    const finds = entry["defects"] !== undefined;
    if (finds === (entry["done"] !== undefined)) {
      bad('it has either "defects" (what a run should find) or "done" (the command that shows it did the work)');
      continue;
    }
    if (!finds) {
      if (!isText(entry["done"])) bad('"done" is a command');
      if (!isText(entry["ask"])) bad('"ask" says what to do');
      if (entry["scope"] !== undefined) bad('"scope" goes with "defects"');
      if (entry["walk"] !== undefined) bad('"walk" goes with "defects"');
      continue;
    }
    if (entry["ask"] !== undefined) bad('"ask" goes with "done": a case of defects says where to look ("scope"), never what for');
    if (entry["scope"] !== undefined && !isText(entry["scope"])) bad('"scope" says where to look');
    const walk = entry["walk"];
    if (walk !== undefined) {
      if (!isObject(walk) || !isText(walk["persona"]) || !isText(walk["goal"])) bad('"walk" has a "persona" (who they are) and a "goal" (what they want)');
      else {
        for (const key of oddKeys(walk, ["persona", "goal", "device"])) bad(`walk: "${key}" isn't part of one`);
        if (walk["device"] !== undefined && !Object.hasOwn(DEVICES, String(walk["device"]))) bad(`walk: "device" is ${Object.keys(DEVICES).join(" or ")}`);
      }
    }
    if (!Array.isArray(entry["defects"]) || !entry["defects"].length) bad('"defects" lists at least one');
    else
      for (const defect of entry["defects"] as unknown[]) {
        if (!isObject(defect) || !isText(defect["id"]) || !isText(defect["what"])) bad('a defect has an "id" and "what" was wrong');
        else if (defects.has(defect["id"])) bad(`defect ${defect["id"]} is in the file twice`);
        else {
          defects.add(defect["id"]);
          for (const key of oddKeys(defect, ["id", "what", "files", "words"])) bad(`defect ${defect["id"]}: "${key}" isn't part of one`);
          if (!isTexts(defect["files"])) bad(`defect ${defect["id"]}: "files" lists where it was ([] for anywhere)`);
          if (!isTexts(defect["words"]) || !defect["words"].length) bad(`defect ${defect["id"]}: "words" lists the words a finding of it would use`);
        }
      }
  }
  if (problems.length) throw new Error(problems.join("\n"));
  return cases as Case[];
}
export const loadCases = (home: string): Case[] => loadBench(home).cases;
// `app`: where a case's app answers when it runs in an environment of its own, its ports as ${NAME}.
export function loadBench(home: string): { app?: string; cases: Case[] } {
  const file = benchFile(home);
  if (!existsSync(file)) return { cases: [] };
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file} isn't JSON: ${(error as Error).message}`);
  }
  try {
    const cases = parseCases(value);
    const { app } = value as { app?: string };
    return { ...(app ? { app } : {}), cases };
  } catch (error) {
    throw new Error(`${file} doesn't hold up:\n${(error as Error).message}`);
  }
}

const PLAIN = new Set(
  "about after again also although another because been before being between both cannot could does doesn done down each either even ever every from have here into isn just like make makes more most much must need never only onto other over same should shouldn shows since some still such than that their them then there these they this those through under until very want wasn were what when where which while will with within without won would wrong your".split(
    " "
  )
);
// The words of a defect's own account that a finding of it would likely use too.
export function wordsOf(title: string, body = ""): string[] {
  const pick = (text: string): string[] => (text.toLowerCase().match(/[a-z][a-z0-9]{3,}/g) ?? []).filter((word) => !PLAIN.has(word));
  const words = [...new Set(pick(title))];
  return (words.length >= 3 ? words : [...new Set([...words, ...pick(body.split(/\n\s*\n/)[0] ?? "")])]).slice(0, 6);
}

const FILES_MOST = 8;
const folders = (files: string[]): string => {
  const dirs = [...new Set(files.map((file) => (file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "")))];
  const top = dirs.filter((dir) => !dirs.some((other) => other !== dir && (other === "" || dir.startsWith(`${other}/`))));
  return top.includes("") || !top.length ? "the whole repository" : top.slice(0, 5).join(", ");
};

// Cases from a team's finished bugs, those merged together as one. `before(sha)`: the commit a merge was made on, whole;
// `changed(sha)`: the files it changed. Null and []: git can't say. Bugs `had` already are left out.
export function casesFrom(
  tasks: Task[],
  { before, changed }: { before: (sha: string) => string | null; changed: (sha: string) => string[] },
  had: Case[] = []
): { cases: Case[]; skipped: { id: string; why: string }[] } {
  const known = new Set(had.flatMap((c) => (c.defects ?? []).map((defect) => defect.id)));
  const ids = new Set(had.map((c) => c.id));
  const cases = new Map<string, Case>();
  const skipped: { id: string; why: string }[] = [];
  for (const t of tasks.filter((t) => t.kind === "bug" && t.status === "done" && !known.has(t.id))) {
    const skip = (why: string): number => skipped.push({ id: t.id, why });
    const commit = t.sha ? before(t.sha) : null;
    if (!t.sha || !commit) {
      skip(t.sha ? `its merge (${t.sha.slice(0, 9)}) isn't in this checkout` : "no merge closed it");
      continue;
    }
    const files = changed(t.sha).filter((file) => !isTest(file) && !file.startsWith(".a6g/"));
    const words = wordsOf(t.title, t.body);
    if (!files.length) skip("its fix changed nothing but tests");
    else if (files.length > FILES_MOST) skip(`its fix changed ${files.length} files: too many to say where it was`);
    else if (words.length < 2) skip("its title and first lines say too little to know a finding of it by");
    else {
      const defect: Defect = { id: t.id, what: t.title, files, words };
      const same = cases.get(t.sha);
      if (same) same.defects?.push(defect);
      else if (ids.has(`t${t.id}`)) skip(`there's a case t${t.id} already`);
      else {
        const journey = t.parent ? tasks.find((other) => other.id === t.parent && other.kind === "journey") : undefined;
        const walk = journey ? { walk: { persona: "someone using it for the first time", goal: journey.title } } : {};
        cases.set(t.sha, { id: `t${t.id}`, commit, scope: folders(files), defects: [defect], ...walk });
      }
    }
  }
  return { cases: [...cases.values()], skipped };
}

// --- Scoring ---------------------------------------------------------------------------------------------------------

const samePlace = (said: string, file: string): boolean => {
  const [a, b] = [said, file].map((path) =>
    path
      .replace(/^\.?\//, "")
      .replace(/(:\d+)+$/, "")
      .replace(/\/$/, "")
  ) as [string, string];
  return a === b || a.startsWith(`${b}/`) || a.endsWith(`/${b}`) || (a !== "" && b.endsWith(`/${a}`) && a.includes("."));
};
// Whether a finding is this defect: in one of its files and with two of its words; with three where either doesn't say
// where. Words match by how they start, so "rounded" is "rounding".
export function isDefect(finding: Finding, defect: Defect): boolean {
  const placed = Boolean(finding.file) && defect.files.length > 0;
  if (placed && !defect.files.some((file) => samePlace(finding.file ?? "", file))) return false;
  const said = finding.what.toLowerCase().match(/[a-z][a-z0-9]*/g) ?? [];
  const has = (word: string): boolean => {
    const start = word.toLowerCase().slice(0, 5);
    return said.some((other) => other.startsWith(start));
  };
  return defect.words.filter(has).length >= Math.min(placed ? 2 : 3, defect.words.length);
}

export interface CaseScore {
  case: string;
  found: string[];
  missed: string[];
  // Findings that are another case's defect, there too at this commit; and those nobody knows of.
  elsewhere: Finding[];
  unknown: Finding[];
}
export function scoreCase(c: Case, ran: CaseRun, cases: Case[]): CaseScore {
  const mine = c.defects ?? [];
  const others = cases.filter((other) => other.id !== c.id).flatMap((other) => other.defects ?? []);
  const found = new Set<string>();
  const elsewhere: Finding[] = [];
  const unknown: Finding[] = [];
  for (const finding of ran.findings) {
    const fits = mine.filter((defect) => isDefect(finding, defect));
    // Said twice, it counts once, and isn't held against the run.
    const fresh = fits.find((defect) => !found.has(defect.id));
    if (fresh) found.add(fresh.id);
    else if (!fits.length) (others.some((defect) => isDefect(finding, defect)) ? elsewhere : unknown).push(finding);
  }
  return { case: c.id, found: [...found], missed: mine.filter((defect) => !found.has(defect.id)).map((defect) => defect.id), elsewhere, unknown };
}

export interface Score {
  // The cases that count, those that say nothing, and those no longer in the file.
  ran: number;
  failed: CaseRun[];
  gone: string[];
  defects: number;
  found: string[];
  unknown: number;
  work: number;
  done: string[];
  cost: number;
  cases: CaseScore[];
}
export function score(run: Pick<BenchRun, "cases">, cases: Case[], only?: Set<string>): Score {
  const total: Score = { ran: 0, failed: [], gone: [], defects: 0, found: [], unknown: 0, work: 0, done: [], cost: 0, cases: [] };
  for (const ran of run.cases) {
    if (only && !only.has(ran.case)) continue;
    const c = cases.find((other) => other.id === ran.case);
    total.cost += ran.cost;
    if (!c) total.gone.push(ran.case);
    else if (ran.problem) total.failed.push(ran);
    else {
      total.ran++;
      if (c.done) {
        total.work++;
        if (ran.done) total.done.push(c.id);
        continue;
      }
      const scored = scoreCase(c, ran, cases);
      total.cases.push(scored);
      total.defects += c.defects?.length ?? 0;
      total.found.push(...scored.found);
      total.unknown += scored.unknown.length;
    }
  }
  return total;
}

// How often chance alone would split what only one of two runs got at least this unevenly (an exact test on the pairs
// that differ, both ways): 1 when they got the same.
export function byChance(onlyA: number, onlyB: number): number {
  const n = onlyA + onlyB;
  let ways = 1;
  let sum = 0;
  for (let k = 0; k <= Math.min(onlyA, onlyB); k++) {
    sum += ways;
    ways = (ways * (n - k)) / (k + 1);
  }
  return Math.min(1, (2 * sum) / 2 ** n);
}

export interface Comparison {
  shared: string[];
  a: Score;
  b: Score;
  // What one got and the other didn't: defects by their id, work by its case's.
  onlyA: string[];
  onlyB: string[];
  chance: number;
}
// Two runs over the cases both answered: a case one of them never got to says nothing about either.
export function compareRuns(a: BenchRun, b: BenchRun, cases: Case[]): Comparison {
  const answered = (run: BenchRun): Set<string> =>
    new Set(run.cases.filter((ran) => !ran.problem && cases.some((c) => c.id === ran.case)).map((ran) => ran.case));
  const both = answered(b);
  const shared = [...answered(a)].filter((id) => both.has(id));
  const [first, second] = [a, b].map((run) => score(run, cases, new Set(shared))) as [Score, Score];
  const got = (s: Score): string[] => [...s.found.map((id) => `#${id}`), ...s.done];
  const onlyA = got(first).filter((id) => !got(second).includes(id));
  const onlyB = got(second).filter((id) => !got(first).includes(id));
  return { shared, a: first, b: second, onlyA, onlyB, chance: byChance(onlyA.length, onlyB.length) };
}

// --- Running ---------------------------------------------------------------------------------------------------------

export interface Job {
  role: string;
  model: string;
  instructions: string;
  ask: string;
  // Whether it changes files or only reads them.
  works: boolean;
  dir: string;
  cap: number;
  // For a walker: the app as it was, running, and what they hold.
  app?: string;
  device?: Device;
}
// Runs one role once, on one copy. `cost` null: it can't be told, so the job's whole cap is counted.
export type Runner = (job: Job) => Promise<{ findings: Finding[]; cost: number | null; problem?: string }>;

const LEFT_OUT = "Leave out taste, and what you aren't sure of: an entry that isn't a real defect counts against you.";
const walkFor = ({ persona, goal, device = "phone" }: NonNullable<Case["walk"]>, app: string): string =>
  `The app is at ${app}, and this is your brief.\n\nWho you are: ${persona}.\nWhat you want: ${goal}.\nWhat you hold: a ${device}, ${DEVICES[device].width} by ${DEVICES[device].height}.\n\nNothing here says what is known to be wrong, or whether anything is. When you're done, report each thing that got in your way: what you tried, what you saw and what you expected, in a sentence or two, and the page it was on. One entry for each. ${LEFT_OUT}`;
export const askFor = (c: Case, app?: string): string =>
  app && c.walk
    ? walkFor(c.walk, app)
    : c.done
      ? `${c.ask}\n\nDo it in the files of this folder, and stop when it's done.`
      : `Find what's wrong in this code. Where to look: ${c.scope ?? "the whole repository"}. You read it as it is: nothing here says what is known to be wrong, or whether anything is.\n\nReport each thing that would go wrong for someone using it: what goes wrong and for whom, in a sentence or two, and the file it's in. One entry for each. ${LEFT_OUT}`;
export const WALK_NOTE =
  "You're being tried on your own, on an app as it once was: there's no team here, no task graph, no a6g command and no shell. Use the app with the browser tools you have (their names start with mcp__app__browser_), and open a picture with Read. Don't start or record a walk, and file nothing: what you return is all that's kept.";
export const BENCH_NOTE =
  "You're being tried on a copy of some code, on your own: there's no team here, no task graph, no a6g command, no browser and no shell. Where your instructions call for one of them, go on without it. What you return is all that's kept.";

// A case may take three times its even share of what's left, less a tenth: a session can pass its own limit a little.
const HEADROOM = 0.9;
const SHARES = 3;
export const LEAST = 0.05;
export const caseCap = (cap: number, spent: number, cases: number): number => Math.min((cap - spent) * HEADROOM, (cap / cases) * SHARES);

// A case's code to try a role on, and the app it makes, where it's running.
export interface Copy {
  dir: string;
  app?: string;
  remove(): void | Promise<void>;
}
// Runs a role over the cases, one after the other, until they're done or the cap is reached. `saved` is called after
// each, so a run that's cut off keeps what it has.
export async function runCases(
  cases: Case[],
  job: Pick<Job, "role" | "model" | "instructions">,
  {
    cap,
    runner,
    copy,
    check,
    saved = () => {},
    trouble = () => {},
    now = Date.now,
  }: {
    cap: number;
    runner: Runner;
    copy: (c: Case) => Copy | Promise<Copy>;
    check: (command: string, dir: string) => boolean;
    saved?: (so: { cases: CaseRun[]; spent: number }) => void;
    // A copy that wouldn't go away: what it found stands.
    trouble?: (said: string) => void;
    now?: () => number;
  }
): Promise<Pick<BenchRun, "cases" | "spent" | "stopped">> {
  const ran: CaseRun[] = [];
  let spent = 0;
  for (const c of cases) {
    const most = caseCap(cap, spent, cases.length);
    if (most < LEAST) return { cases: ran, spent, stopped: `the $${cap} was spent after ${ran.length} of ${cases.length} cases` };
    const started = now();
    const one: CaseRun = { case: c.id, findings: [], cost: 0, seconds: 0 };
    let at: Copy | null = null;
    // Whether it got as far as asking the role: a copy that can't be made is that case's trouble alone.
    let asked = false;
    try {
      at = await copy(c);
      asked = true;
      const running = at.app ? { app: at.app, device: c.walk?.device ?? "phone" } : {};
      const { findings, cost, problem } = await runner({ ...job, ask: askFor(c, at.app), works: Boolean(c.done), dir: at.dir, cap: most, ...running });
      one.findings = findings;
      one.cost = cost ?? most;
      if (problem) one.problem = problem;
      else if (c.done) one.done = check(c.done, at.dir);
    } catch (error) {
      one.problem = (error as Error).message;
      if (asked) one.cost = most;
    }
    try {
      await at?.remove();
    } catch (error) {
      trouble((error as Error).message);
    }
    one.seconds = Math.round((now() - started) / 1000);
    spent += one.cost;
    ran.push(one);
    saved({ cases: ran, spent });
    // It didn't start at all (no sign-in, a limit reached): the next one wouldn't either.
    if (asked && one.problem && one.cost === 0) return { cases: ran, spent, stopped: one.problem };
  }
  return { cases: ran, spent };
}

// --- What's kept -----------------------------------------------------------------------------------------------------

const runsDir = (home: string): string => join(stateDir(home), "bench");
export function readRuns(home: string): BenchRun[] {
  const dir = runsDir(home);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .flatMap((name) => {
      if (!/^r\d+\.json$/.test(name)) return [];
      try {
        return [JSON.parse(readFileSync(join(dir, name), "utf8")) as BenchRun];
      } catch {
        return [];
      }
    })
    .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
}
// Starts a run's record under the next free number, so two at once get one each.
export function createRun(home: string, fields: Omit<BenchRun, "id">): BenchRun {
  mkdirSync(runsDir(home), { recursive: true });
  for (let n = Number(readRuns(home).at(-1)?.id.slice(1) ?? 0) + 1; ; n++) {
    const run: BenchRun = { id: `r${n}`, ...fields };
    try {
      writeFileSync(join(runsDir(home), `${run.id}.json`), `${JSON.stringify(run, null, 2)}\n`, { flag: "wx" });
      return run;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}
export const saveRun = (home: string, run: BenchRun): void => writeJson(join(runsDir(home), `${run.id}.json`), run);
