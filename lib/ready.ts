// What "finished" means for a team's app, line by line, and how much of it is shown. templates/app.json is the checklist
// every app starts from; a team's own .a6g/app.json says what kind of app it is, the level it aims for, and what
// differs: a line left out (with the reason), one of its own, a check of its own for one, a person's sign-off. It's the
// operator's file: the guard lets no agent write it (Article 12). A team without one has no checklist, and nothing
// about it changes.
//
// A line is never marked done. It's worked out each time from what the factory recorded itself (PROOFS): the suite's
// runs, the page checks, the task graph, the security sweep, the package audit, a registered check, or the evidence
// files its own commands write (lib/evidence.ts). Evidence can go stale: made for a commit whose code has changed since,
// or older than the line allows.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TeamError } from "./config.ts";
import type { Evidence } from "./evidence.ts";
import { textIn } from "./inside.ts";
import { FACTORY_ROOT, stateDir, teamDir } from "./paths.ts";
import type { Kind, Severity, Task } from "./tasks/model.ts";
import { WALK_SHARE } from "./walks.ts";

export const appFile = (home: string): string => join(teamDir(home), "app.json");
export const DEFAULT_APP = join(FACTORY_ROOT, "templates", "app.json");
// The security reviewer's last sweep of the whole app (a6g verdict sweep app).
export const sweepFile = (home: string): string => join(stateDir(home), "sweeps", "app.json");
export const APP_SCHEMA = "https://raw.githubusercontent.com/Erik-Koning/Anything-Factory/main/schema/app.schema.json";

// How far the app is meant to go, each holding the ones before it.
export const LEVELS = ["preview", "launch", "enterprise"] as const;
export type AppLevel = (typeof LEVELS)[number];
export const LEVEL_WORDS: Record<AppLevel, string> = {
  preview: "safe to show",
  launch: "safe for the public",
  enterprise: "a buyer's review would pass",
};
export const GROUPS = {
  works: "Works",
  safe: "Safe",
  fast: "Fast",
  usable: "Usable",
  runs: "Runs",
  lawful: "Lawful",
  operable: "Operable",
  learning: "Learning",
} as const;
export type Group = keyof typeof GROUPS;
// What kind of app it is, which says which lines it starts with: one people sign in to, pages anyone reads, or an API.
export const APP_KINDS = { "web-app": "an app people sign in to", site: "pages anyone can read", api: "an API with no pages" } as const;
export type AppKind = keyof typeof APP_KINDS;

// Where a line's evidence comes from. `own`: a line of the operator's may use it.
export const PROOFS = {
  journeys: { says: "the end-to-end suite's runs" },
  walks: { says: "the walkers' records" },
  states: { says: "the walkers' records" },
  criteria: { says: "the tests tagged for each criterion" },
  asserts: { says: "a read of the suite's files at the head" },
  "phone-safari": { says: "the end-to-end suite's runs" },
  weight: { says: "the page checks" },
  findings: { says: "the task graph" },
  access: { says: "the end-to-end suite's runs" },
  secrets: { says: "a read of the code at the head" },
  sweep: { says: "the security reviewer's sweep" },
  packages: { says: "the package audit after merges" },
  licences: { says: "the lockfiles" },
  pages: { says: "the page checks" },
  ux: { says: "the UX specialist's verdicts" },
  task: { says: "the line's own task, reviewed and merged", own: true },
  person: { says: "a person's word, in .a6g/app.json", own: true },
  evidence: { says: "a record the factory's own commands write", own: true },
  check: { says: "a command the operator registered", own: true },
} as const satisfies Record<string, { says: string; own?: boolean }>;
export type ProofName = keyof typeof PROOFS;

export interface Signed {
  by: string;
  on: string;
  what?: string;
}
export interface Line {
  group: Group;
  level: AppLevel;
  title: string;
  proof: ProofName;
  // What it takes, for whoever does it.
  needs: string;
  // Older evidence than this many days is stale.
  days?: number;
  kinds?: AppKind[];
  // The kind of task it's filed as (FILE_AS otherwise).
  file?: { kind: Kind; severity?: Severity };
  check?: string;
  timeoutMin?: number;
  signed?: Signed;
  leftOut?: string;
}
export interface Budgets {
  weightKb?: number;
  responseMs?: number;
}
export interface App {
  kind: AppKind;
  level: AppLevel;
  // The level the finish line holds, or null: the finish line is as it was.
  finish: AppLevel | null;
  licences: { allow: string[] };
  // Whether the team's journeys are whole (forTeam): their records and panels then stand for the lines on walks.
  whole?: boolean;
  // Whether a journey needs clean walks as well as specs (lib/walks.ts), and the share of the team's spend they may
  // take, in percent. Null: it closes on its specs, as ever.
  walks: { share: number } | null;
  // The commands a walker may read the app's own data with, by name, to compare a page with it.
  data: Record<string, { run: string; says: string }>;
  // Whether the suite runs on Safari on a phone too.
  phoneSafari: boolean;
  // What a page may download, and how long the server may take to answer; null holds none.
  budgets: Budgets | null;
  lines: Record<string, Line>;
}

// A person's sign-off holds a year unless the line says otherwise: laws and terms change.
const SIGNED_DAYS = 365;
// How long a registered check may run, unless the line says.
export const CHECK_MIN = 15;
const NAME = /^[a-z][a-z0-9-]{0,39}$/;

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const oneOf = (names: readonly string[]): string => names.map((name) => `"${name}"`).join(", ");

// The default lines, as the template has them.
const defaults = (): Record<string, Line> => (JSON.parse(readFileSync(DEFAULT_APP, "utf8")) as { lines: Record<string, Line> }).lines;

const TOP = ["$schema", "kind", "level", "finish", "licences", "walks", "data", "phoneSafari", "budgets", "lines"];
// What a line the checklist already has may change, and what one of the operator's own says.
const CHANGES = ["level", "days", "check", "timeoutMin", "signed", "leftOut"];
const OWN = [...CHANGES, "group", "title", "needs", "proof"];

// The checklist `raw` makes, with every problem in it.
export function resolveApp(raw: unknown): { app: App; problems: string[] } {
  const problems: string[] = [];
  const base = defaults();
  const app: App = {
    kind: "web-app",
    level: "launch",
    finish: null,
    licences: { allow: [] },
    walks: null,
    data: {},
    phoneSafari: false,
    budgets: null,
    lines: {},
  };
  if (!isObject(raw)) return { app: { ...app, lines: base }, problems: ["an object with kind, level and lines"] };
  const unknown = (value: Fields, known: string[], at: string): void => {
    for (const key of Object.keys(value))
      if (!known.includes(key)) problems.push(`${at}${key}: not a setting (${known.filter((k) => k !== "$schema").join(", ")})`);
  };
  const choice = <T extends string>(value: unknown, names: readonly T[], at: string): T | null => {
    if (typeof value === "string" && (names as readonly string[]).includes(value)) return value as T;
    problems.push(`${at}: ${oneOf(names)}`);
    return null;
  };
  const words = (value: unknown, at: string, what: string): string | null => {
    if (typeof value === "string" && value.trim()) return value.trim();
    problems.push(`${at}: ${what}`);
    return null;
  };
  const count = (value: unknown, at: string): number | null => {
    if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
    problems.push(`${at}: a whole number above 0`);
    return null;
  };
  unknown(raw, TOP, "");
  const kinds = Object.keys(APP_KINDS) as AppKind[];
  app.kind = choice(raw["kind"], kinds, "kind") ?? app.kind;
  app.level = choice(raw["level"], LEVELS, "level") ?? app.level;
  if (raw["finish"] !== undefined && raw["finish"] !== null) app.finish = choice(raw["finish"], LEVELS, "finish");
  if (raw["licences"] !== undefined) {
    const licences = isObject(raw["licences"]) ? raw["licences"] : {};
    unknown(licences, ["allow"], "licences.");
    const allow = licences["allow"];
    if (Array.isArray(allow) && allow.every((name) => typeof name === "string" && name)) app.licences.allow = allow as string[];
    else problems.push("licences.allow: a list of package names whose licence someone has read");
  }
  if (raw["walks"] !== undefined) {
    if (!isObject(raw["walks"])) problems.push('walks: an object ({} turns them on, {"share": 15} sets what they may cost); leave it out to have none');
    else {
      unknown(raw["walks"], ["share"], "walks.");
      const share = raw["walks"]["share"] ?? WALK_SHARE;
      if (typeof share === "number" && share > 0 && share <= 100) app.walks = { share };
      else problems.push("walks.share: the percent of the team's spend walks may take, above 0 and up to 100");
      if (app.kind === "api") problems.push("walks: an API has no pages to walk");
    }
  }
  if (raw["data"] !== undefined) {
    if (!isObject(raw["data"])) problems.push("data: an object, by name, of commands that read the app's data");
    for (const [name, value] of Object.entries(isObject(raw["data"]) ? raw["data"] : {})) {
      const at = `data.${name}`;
      if (!NAME.test(name)) problems.push(`${at}: a name in lower case, with dashes`);
      const entry = isObject(value) ? value : {};
      unknown(entry, ["run", "says"], `${at}.`);
      const run = words(entry["run"], `${at}.run`, "a command that prints the data, and changes nothing");
      const says = words(entry["says"], `${at}.says`, "what it prints, in a line");
      if (run && says) app.data[name] = { run, says };
    }
    if (raw["walks"] === undefined) problems.push('data: only walkers read it, and walks are off: turn them on with "walks": {}');
  }
  if (raw["phoneSafari"] !== undefined) {
    if (typeof raw["phoneSafari"] !== "boolean") problems.push("phoneSafari: true or false");
    else app.phoneSafari = raw["phoneSafari"];
    if (app.phoneSafari && app.kind === "api") problems.push("phoneSafari: an API has no pages to open");
  }
  if (raw["budgets"] !== undefined) {
    const budgets = isObject(raw["budgets"]) ? raw["budgets"] : {};
    unknown(budgets, ["weightKb", "responseMs"], "budgets.");
    const weightKb = budgets["weightKb"] === undefined ? null : count(budgets["weightKb"], "budgets.weightKb");
    const responseMs = budgets["responseMs"] === undefined ? null : count(budgets["responseMs"], "budgets.responseMs");
    if (budgets["weightKb"] === undefined && budgets["responseMs"] === undefined)
      problems.push("budgets: weightKb (what a page may download) or responseMs (how long its answer may take), or both");
    else app.budgets = { ...(weightKb ? { weightKb } : {}), ...(responseMs ? { responseMs } : {}) };
    if (app.kind === "api") problems.push("budgets: they're a page's, and an API has none");
  }
  const given = raw["lines"] ?? {};
  if (!isObject(given)) problems.push("lines: an object, by line");
  const lines = isObject(given) ? given : {};
  for (const [id, line] of Object.entries(base)) if (!line.kinds || line.kinds.includes(app.kind)) app.lines[id] = line;

  for (const [id, change] of Object.entries(lines)) {
    const at = `lines.${id}`;
    if (!isObject(change)) {
      problems.push(`${at}: an object (to leave a line out, {"leftOut": "why"})`);
      continue;
    }
    const known = base[id];
    if (known && !app.lines[id]) {
      problems.push(`${at}: not a line for ${app.kind === "api" ? "an" : "a"} ${app.kind}, so there's nothing to change`);
      continue;
    }
    if (!known && !NAME.test(id)) {
      problems.push(`${at}: a name in lower case, with dashes`);
      continue;
    }
    unknown(change, known ? CHANGES : OWN, `${at}.`);
    const line: Line = known ? { ...known } : { group: "works", level: "launch", title: "", proof: "task", needs: "" };
    if (!known) {
      line.group = choice(change["group"], Object.keys(GROUPS) as Group[], `${at}.group`) ?? line.group;
      line.title = words(change["title"], `${at}.title`, "what should be true, in a few words") ?? "";
      line.needs = change["needs"] === undefined ? line.title : (words(change["needs"], `${at}.needs`, "what it takes") ?? "");
      const own = (Object.keys(PROOFS) as ProofName[]).filter((name) => "own" in PROOFS[name] && name !== "check");
      if (change["proof"] !== undefined) line.proof = choice(change["proof"], own, `${at}.proof`) ?? line.proof;
    }
    if (change["level"] !== undefined) line.level = choice(change["level"], LEVELS, `${at}.level`) ?? line.level;
    if (change["days"] !== undefined) {
      const days = count(change["days"], `${at}.days`);
      if (days) line.days = days;
    }
    if (change["check"] !== undefined) {
      const check = words(change["check"], `${at}.check`, "a command that exits 0 when the line holds");
      if (change["proof"] !== undefined) problems.push(`${at}: check or proof, not both: the check is the proof`);
      if (check) {
        line.check = check;
        line.proof = "check";
      }
    }
    if (change["timeoutMin"] !== undefined) {
      const timeout = count(change["timeoutMin"], `${at}.timeoutMin`);
      if (change["check"] === undefined) problems.push(`${at}.timeoutMin: for a line with a check`);
      else if (timeout) line.timeoutMin = timeout;
    }
    if (change["signed"] !== undefined) {
      const signed = isObject(change["signed"]) ? change["signed"] : {};
      unknown(signed, ["by", "on", "what"], `${at}.signed.`);
      const by = words(signed["by"], `${at}.signed.by`, "who read it");
      const on =
        typeof signed["on"] === "string" && /^\d{4}-\d\d-\d\d$/.test(signed["on"]) && !Number.isNaN(Date.parse(signed["on"])) ? signed["on"] : null;
      if (!on) problems.push(`${at}.signed.on: the day they did, as 2026-12-01`);
      if (line.proof !== "person") problems.push(`${at}.signed: this line is shown by ${PROOFS[line.proof].says}, not by a person's word`);
      else if (by && on) line.signed = { by, on, ...(typeof signed["what"] === "string" && signed["what"] ? { what: signed["what"] } : {}) };
    }
    if (change["leftOut"] !== undefined) {
      const why = words(change["leftOut"], `${at}.leftOut`, "the reason it doesn't apply, in a line");
      if (why) line.leftOut = why;
    }
    app.lines[id] = line;
  }
  return { app, problems };
}

// A team's checklist, or null for a team without one. Throws a TeamError naming every problem.
export function loadApp(home: string): App | null {
  const file = appFile(home);
  if (!existsSync(file)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(textIn(home, file));
  } catch (error) {
    throw new TeamError(file, [`not valid JSON: ${(error as Error).message}`]);
  }
  const { app, problems } = resolveApp(raw);
  if (problems.length) throw new TeamError(file, problems);
  return app;
}

// What a line on walks asks for where journeys are whole (team.json journeys.whole).
const WHOLE: Partial<Record<ProofName, Pick<Line, "title" | "needs">>> = {
  walks: {
    title: "Every journey's panel has used it and passed it",
    needs: "a record of each journey, and its panel, walkers first, once its work is merged (a6g journey status says who sits next)",
  },
  states: {
    title: "Every state in every journey's record has a test that passes",
    needs: "a test that puts the product in each state, tagged @journey-<id> and @state-<state> (a6g journey show <id> has them)",
  },
};
// A checklist as the team's own way of working has it.
export const forTeam = (app: App, team: { journeys: { whole: boolean } }): App =>
  team.journeys.whole
    ? { ...app, whole: true, lines: Object.fromEntries(Object.entries(app.lines).map(([id, line]) => [id, { ...line, ...WHOLE[line.proof] }])) }
    : app;

// The same, for what only adds to a check when the operator asks: null too when the file doesn't hold up, which
// a6g ready and a6g check say.
export function appIfAny(home: string): App | null {
  try {
    return loadApp(home);
  } catch {
    return null;
  }
}

// --- Where each line stands -----------------------------------------------------------------------------------------

export const STATES = ["proven", "open", "stale", "person", "left out"] as const;
export type State = (typeof STATES)[number];
// What a source found: `tasks`, the open ones that already stand for what's missing.
export interface Found {
  state: "proven" | "open" | "person";
  what: string;
  at?: string;
  commit?: string | null;
  tasks?: string[];
}
export interface Standing {
  id: string;
  group: Group;
  level: AppLevel;
  title: string;
  state: State;
  // The evidence, or what's missing, in a line.
  what: string;
  at: string | null;
  commit: string | null;
  // What it takes, for a line that isn't shown.
  needs: string | null;
  tasks: string[];
}

// What the sources read, each gathered once by whoever asks (lib/commands/ready.ts). A list is what's wrong, empty
// when nothing is; null is "never looked".
export interface Facts {
  now: number;
  head: string;
  // Whether nothing but the team's notes changed between this commit and the head.
  current(commit: string): boolean;
  // The commit a done task's work is in the integration branch at, or null (model.ts landedAt).
  landed(task: Task): string | null;
  // Null on a team that keeps its work on GitHub issues.
  tasks: Task[] | null;
  journeys: { problems: string[]; commit: string; at: string } | null;
  access: { tests: number; failing: string[]; commit: string; at: string } | null;
  // Null when walks are off. `shown`: what stands for them where journeys are whole (team.json journeys.whole).
  walks: { problems: string[]; at: string | null; shown?: string } | null;
  states: { problems: string[]; at: string | null; shown?: string } | null;
  // How many criteria there are, on how many tasks, and what no test shows.
  criteria: { count: number; tasks: number; problems: string[]; commit: string | null; at: string | null };
  // The suite's tests with no assertion; null without a suite.
  hollow: { tests: number; problems: string[] } | null;
  // Null when app.json doesn't ask.
  phoneSafari: { problems: string[]; commit: string | null; at: string | null } | null;
  weight: { problems: string[]; at: string | null } | null;
  secrets: string[];
  sweep: { verdict: string; commit: string; at: string; note: string; changedSince: string[] } | null;
  packages: { problems: string[]; at: string | null };
  licences: { problems: string[]; packages: number };
  pages: { problems: string[]; pages: number; at: string | null };
  ux: { problems: string[]; pages: number; at: string | null };
  evidence(line: string): Evidence | null | { problem: string };
}

const ids = (tasks: { id: string }[]): string => tasks.map((t) => `#${t.id}`).join(", ");
const some = (items: string[], most = 3): string => `${items.slice(0, most).join("; ")}${items.length > most ? `; and ${items.length - most} more` : ""}`;
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const NO_GRAPH: Found = {
  state: "open",
  what: "the team keeps its work on GitHub issues, which a6g ready doesn't read: register a check for this line",
};
const openTask = (t: Task): boolean => t.status !== "done" && t.status !== "rejected";
const marked = (tasks: Task[] | null, marker: string): string[] => (tasks ?? []).filter((t) => openTask(t) && t.body.includes(marker)).map((t) => t.id);
// The journeys a team's app is made of.
export const journeysIn = (tasks: Task[]): Task[] => tasks.filter((t) => t.kind === "journey" && t.status !== "rejected");

type Prover = (line: Line, id: string, facts: Facts) => Found;
const NO_JOURNEYS: Found = { state: "open", what: "the team has no journeys yet: what people do in the app is a task of kind journey each" };
const WALKS_OFF: Found = {
  state: "open",
  what: 'walks are off: "walks": {} in .a6g/app.json turns them on, and "walker": {} in the team\'s roles makes one',
};
const byWalks =
  (which: "walks" | "states", shown: string): Prover =>
  (_line, _id, facts) => {
    const found = facts[which];
    if (!facts.tasks) return NO_GRAPH;
    if (!found) return WALKS_OFF;
    if (!journeysIn(facts.tasks).length) return NO_JOURNEYS;
    const at = found.at ? { at: found.at } : {};
    return found.problems.length ? { state: "open", what: some(found.problems), ...at } : { state: "proven", what: found.shown ?? shown, ...at };
  };
const PROVERS: Record<ProofName, Prover> = {
  journeys: (_line, _id, { tasks, journeys }) => {
    if (!tasks) return NO_GRAPH;
    const count = journeysIn(tasks).length;
    if (!count) return NO_JOURNEYS;
    if (!journeys) return { state: "open", what: "the suite hasn't run" };
    const { problems, commit, at } = journeys;
    if (problems.length) return { state: "open", what: some(problems), at, commit };
    return { state: "proven", what: `the suite passed, with tests for ${count === 1 ? "the one journey" : `all ${count} journeys`}`, at, commit };
  },
  walks: byWalks("walks", "every journey's last two walks found nothing major"),
  states: byWalks("states", "every journey was seen empty, slow, offline and failing"),
  criteria: (_line, _id, { tasks, criteria: { count, tasks: on, problems, commit, at } }) => {
    if (!tasks) return NO_GRAPH;
    if (!count) return { state: "open", what: 'no task says what must be true for it to be done (a6g task add "…" --criterion "…")' };
    const when = { ...(at ? { at } : {}), ...(commit ? { commit } : {}) };
    if (problems.length) return { state: "open", what: `${problems.length} of ${count} aren't shown: ${some(problems)}`, ...when };
    return { state: "proven", what: `${plural(count, "criterion", "criteria")} of ${plural(on, "task")}, each with a test that passed`, ...when };
  },
  asserts: (_line, _id, { hollow, now, head }) => {
    if (!hollow) return { state: "open", what: "the harness manifest names no suite (e2e.config)" };
    if (!hollow.tests) return { state: "open", what: "no test was found in the suite the harness manifest names" };
    if (hollow.problems.length) return { state: "open", what: `${plural(hollow.problems.length, "asserts", "assert")} nothing: ${some(hollow.problems)}` };
    return {
      state: "proven",
      what: `each of the suite's ${plural(hollow.tests, "test")} asserts something`,
      at: new Date(now).toISOString(),
      commit: head,
    };
  },
  "phone-safari": (_line, _id, { tasks, phoneSafari }) => {
    if (!tasks) return NO_GRAPH;
    if (!phoneSafari) return { state: "open", what: 'the suite isn\'t asked to run on it: "phoneSafari": true in .a6g/app.json' };
    if (!journeysIn(tasks).length) return NO_JOURNEYS;
    const { problems, commit, at } = phoneSafari;
    const when = { ...(at ? { at } : {}), ...(commit ? { commit } : {}) };
    return problems.length ? { state: "open", what: some(problems), ...when } : { state: "proven", what: "each has a test that passed on it", ...when };
  },
  weight: (_line, _id, { weight, pages: { pages }, tasks }) => {
    if (!weight) return { state: "open", what: 'no budget is set: "budgets" in .a6g/app.json (weightKb, responseMs)' };
    if (!pages) return { state: "open", what: "no page is listed to check (the harness manifest, or team.json pages.list)" };
    const at = weight.at ? { at: weight.at } : {};
    if (weight.problems.length) return { state: "open", what: some(weight.problems), ...at, tasks: marked(tasks, "(a6g: verify:speed:") };
    return { state: "proven", what: `${plural(pages, "page")} within budget`, ...at };
  },
  findings: (_line, _id, { tasks, now, head }) => {
    if (!tasks) return NO_GRAPH;
    const open = tasks.filter((t) => openTask(t) && (t.severity === "blocker" || t.severity === "major"));
    if (open.length) return { state: "open", what: `${plural(open.length, "is", "are")} open: ${ids(open.slice(0, 8))}`, tasks: open.map((t) => t.id) };
    return { state: "proven", what: "none is open", at: new Date(now).toISOString(), commit: head };
  },
  access: (_line, _id, { access }) => {
    if (!access) return { state: "open", what: "the suite hasn't run" };
    const { tests, failing, commit, at } = access;
    if (!tests) return { state: "open", what: "no test in the suite is tagged @access", at, commit };
    if (failing.length) return { state: "open", what: `it doesn't pass: ${some(failing)}`, at, commit };
    return { state: "proven", what: `${plural(tests, "test")} tagged @access passed`, at, commit };
  },
  secrets: (_line, _id, { secrets, now, head }) =>
    secrets.length
      ? { state: "open", what: some(secrets) }
      : { state: "proven", what: "none found in the files at the head", at: new Date(now).toISOString(), commit: head },
  sweep: (_line, _id, { sweep }) => {
    if (!sweep) return { state: "open", what: "no sweep has been recorded" };
    const { verdict, commit, at, note, changedSince } = sweep;
    // A sweep is of who can reach what: a merge that changes none of that leaves it standing.
    if (verdict !== "pass") return { state: "open", what: `the last sweep found issues${note ? `: ${note}` : ""}`, at };
    if (changedSince.length) return { state: "open", what: `security paths changed since the sweep at ${commit.slice(0, 9)}: ${some(changedSince)}`, at };
    return { state: "proven", what: `passed at ${commit.slice(0, 9)}, and no security path changed since${note ? `: ${note}` : ""}`, at };
  },
  packages: (_line, _id, { packages: { problems, at }, tasks }) =>
    problems.length
      ? { state: "open", what: some(problems), ...(at ? { at } : {}), tasks: marked(tasks, "(a6g: audit:") }
      : { state: "proven", what: "the audit named none that's still open", ...(at ? { at } : {}) },
  licences: (_line, _id, { licences: { problems, packages }, now, head }) =>
    problems.length
      ? { state: "open", what: some(problems) }
      : { state: "proven", what: `read for ${plural(packages, "package")}`, at: new Date(now).toISOString(), commit: head },
  pages: (_line, _id, { pages: { problems, pages, at }, tasks }) => {
    if (!pages) return { state: "open", what: "no page is listed to check (the harness manifest, or team.json pages.list)" };
    if (problems.length) return { state: "open", what: some(problems), ...(at ? { at } : {}), tasks: marked(tasks, "(a6g: verify:page:") };
    return { state: "proven", what: `${plural(pages, "page")} passed`, ...(at ? { at } : {}) };
  },
  ux: (_line, _id, { ux: { problems, pages, at } }) => {
    if (!pages) return { state: "open", what: "no page is listed to look at (the harness manifest, or team.json pages.list)" };
    if (problems.length) return { state: "open", what: some(problems), ...(at ? { at } : {}) };
    return { state: "proven", what: `${plural(pages, "page")} passed`, ...(at ? { at } : {}) };
  },
  task: (_line, id, { tasks, landed }) => {
    if (!tasks) return NO_GRAPH;
    const own = tasks.filter((t) => t.line === id);
    // Merged, so reviewed: a task closed any other way (folded into another) shows nothing by itself.
    const merged = own.filter((t) => landed(t)).at(-1);
    const open = own.filter(openTask);
    if (open.length) return { state: "open", what: `${ids(open)} is for it (${open.map((t) => t.status).join(", ")})`, tasks: open.map((t) => t.id) };
    if (!merged) return { state: "open", what: "nothing built for it has merged" };
    const at = merged.history.findLast((e) => e.to === "done")?.at ?? merged.updatedAt;
    return { state: "proven", what: `#${merged.id} was reviewed and merged at ${landed(merged)?.slice(0, 9)}: ${merged.title}`, at };
  },
  person: (line) =>
    line.signed
      ? {
          state: "proven",
          what: `${line.signed.by} read it on ${line.signed.on}${line.signed.what ? `: ${line.signed.what}` : ""}`,
          at: new Date(line.signed.on).toISOString(),
        }
      : { state: "person", what: "it needs a person's word, which you put in .a6g/app.json (signed) once you have it" },
  evidence: (_line, id, { evidence }) => {
    const record = evidence(id);
    // Left by a check that's registered no more: this line asks for something else now.
    return record && !("problem" in record) && record.check !== undefined ? recorded(null) : recorded(record);
  },
  check: (line, id, { evidence }) => {
    const record = evidence(id);
    if (record && !("problem" in record) && record.check !== line.check)
      return { state: "open", what: "its check hasn't run since it was registered (a6g ready --check)" };
    if (!record) return { state: "open", what: "its check hasn't run (a6g ready --check)" };
    return recorded(record);
  },
};
function recorded(record: Evidence | null | { problem: string }): Found {
  if (!record) return { state: "open", what: "nothing shows it yet" };
  if ("problem" in record) return { state: "open", what: `its record can't be read: ${record.problem}` };
  return { state: record.ok ? "proven" : "open", what: `${record.what} (${record.by})`, at: record.at, commit: record.commit };
}

const DAY = 24 * 60 * 60_000;
const rank = (level: AppLevel): number => LEVELS.indexOf(level);
export const within = (level: AppLevel, asked: AppLevel): boolean => rank(level) <= rank(asked);

// Where every line at a level stands.
export function standings(app: App, facts: Facts, level: AppLevel = app.level): Standing[] {
  return Object.entries(app.lines)
    .filter(([, line]) => within(line.level, level))
    .map(([id, line]) => {
      const said = { id, group: line.group, level: line.level, title: line.title };
      if (line.leftOut) return { ...said, state: "left out" as const, what: line.leftOut, at: null, commit: null, needs: null, tasks: [] };
      const found = PROVERS[line.proof](line, id, facts);
      let { state, what }: { state: State; what: string } = found;
      if (state === "proven") {
        const days = line.days ?? (line.proof === "person" ? SIGNED_DAYS : null);
        const age = found.at ? facts.now - Date.parse(found.at) : 0;
        // The commit matters where the evidence names one: a run of the suite, a check, a load test.
        if (found.commit && !facts.current(found.commit)) [state, what] = ["stale", `${what}, at ${found.commit.slice(0, 9)}: the code has changed since`];
        else if (days && age > days * DAY) [state, what] = ["stale", `${what}, ${Math.floor(age / DAY)} days ago; it holds for ${days}`];
      }
      return {
        ...said,
        state,
        what,
        at: found.at ?? null,
        commit: found.commit ?? null,
        needs: state === "proven" ? null : line.needs,
        tasks: found.tasks ?? [],
      };
    });
}

export const counted = (lines: Standing[]): Record<State, number> =>
  Object.fromEntries(STATES.map((state) => [state, lines.filter((line) => line.state === state).length])) as Record<State, number>;
// Whether a level is reached: every line shown, or left out with a reason.
export const isReady = (lines: Standing[]): boolean => lines.every((line) => line.state === "proven" || line.state === "left out");

// --- Its open lines, as work ----------------------------------------------------------------------------------------

// What a line is filed as when it doesn't say. The findings are tasks already, and a person's word is no one's task.
const FILE_AS: Partial<Record<ProofName, { kind: Kind; severity?: Severity }>> = {
  journeys: { kind: "test", severity: "major" },
  walks: { kind: "research" },
  states: { kind: "research" },
  criteria: { kind: "test", severity: "major" },
  asserts: { kind: "test", severity: "major" },
  "phone-safari": { kind: "test-infra", severity: "major" },
  weight: { kind: "chore" },
  access: { kind: "test", severity: "major" },
  secrets: { kind: "bug", severity: "blocker" },
  sweep: { kind: "research" },
  packages: { kind: "chore" },
  licences: { kind: "chore" },
  pages: { kind: "ux", severity: "major" },
  ux: { kind: "ux", severity: "major" },
  task: { kind: "feature" },
  evidence: { kind: "chore" },
  check: { kind: "chore" },
};
// The lines whose record the factory writes itself, by what shows them (lib/release/promote.ts, lib/release/jobs.ts). Any
// other line shown by evidence waits for a command the operator registers, and nothing a builder merges closes it.
export const RECORDED: Record<string, string> = {
  errors: 'an error of the live app that came back through "collect" in .a6g/release.json',
  monitoring: 'being told that the live app was down, through "collect" in .a6g/release.json',
  rollback: 'a rehearsal that went back a version ("rehearse": {"rollback": "week"} in .a6g/release.json), or a release taken back',
  backups: 'a rehearsal that restored one ("rehearse": {"restore": "week"} in .a6g/release.json)',
};
// What closes a line once the work for it is done, for whoever has its task.
function closesBy(id: string, line: Line): string {
  const again = `a6g ready --check --line ${id}`;
  if (line.proof === "check") return `${again} runs its check (${line.check}) and closes it when that passes.`;
  if (line.proof !== "evidence") return "";
  if (RECORDED[id])
    return `Building it doesn't close it. What does: ${RECORDED[id]}. Only the operator can set that, or give the line a check of its own in .a6g/app.json ("lines": {"${id}": {"check": "<the command>"}}), which ${again} runs.`;
  return `Building it doesn't close it: a command has to show it. Write one that exits 0 when it holds, and ask the operator to register it in .a6g/app.json ("lines": {"${id}": {"check": "<the command>"}}), which only they can. Then ${again} runs it and closes the line.`;
}
export interface ToFile {
  line: string;
  title: string;
  kind: Kind;
  severity: Severity | null;
  body: string;
}
// The lines to file now, and why each other open one isn't: a task stands for it already, someone turned it down, or
// its work is done and only the evidence is still to come.
export function linesToFile(app: App, lines: Standing[], tasks: Task[]): { file: ToFile[]; kept: { line: string; why: string }[] } {
  const file: ToFile[] = [];
  const kept: { line: string; why: string }[] = [];
  for (const standing of lines) {
    const line = app.lines[standing.id];
    if (!line || (standing.state !== "open" && standing.state !== "stale")) continue;
    const as = line.file ?? FILE_AS[line.proof];
    const own = tasks.filter((t) => t.line === standing.id);
    const open = own.filter(openTask);
    const refused = own.find((t) => t.status === "rejected");
    const done = own.filter((t) => t.status === "done").at(-1);
    const closed = done?.history.findLast((e) => e.to === "done")?.at ?? done?.updatedAt;
    if (app.whole && WHOLE[line.proof]) kept.push({ line: standing.id, why: "the journeys' records and panels bring that work up (a6g journey status)" });
    else if (!as || standing.tasks.length)
      kept.push({
        line: standing.id,
        why: standing.tasks.length ? `${standing.tasks.map((id) => `#${id}`).join(", ")} already` : "its findings are tasks already",
      });
    else if (open.length) kept.push({ line: standing.id, why: `${ids(open)} already` });
    else if (refused) kept.push({ line: standing.id, why: `#${refused.id} was turned down: the line stays open until you leave it out, or reopen that` });
    // Evidence that came since shows more to do. So does any that has gone stale, unless the task was for that very one.
    else if (done && line.proof !== "task" && !(standing.at && closed && standing.at > (standing.state === "stale" ? done.createdAt : closed)))
      kept.push({ line: standing.id, why: `#${done.id} is done, and nothing shows it since: ${standing.what}` });
    else {
      const closes = closesBy(standing.id, line);
      file.push({
        line: standing.id,
        title: line.title,
        kind: as.kind,
        severity: as.severity ?? null,
        body: `A line of the app's checklist (a6g ready), for ${LEVEL_WORDS[line.level]}: ${line.title}.\n\nWhat it takes: ${line.needs}.\n\nWhere it stands: ${standing.what}. It's shown by ${PROOFS[line.proof].says}, never by anyone saying so.${closes ? `\n\n${closes}` : ""}\n\n(a6g: ready:${standing.id})`,
      });
    }
  }
  return { file, kept };
}
