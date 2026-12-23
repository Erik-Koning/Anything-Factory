// A team's rules: .a6g/team.json in its checkout, read with defaults filled in and checked. Every part of the
// factory reads the team through loadTeam, so a default or a check lives in one place. schema/team.schema.json
// describes the same file for editors, and test/audit-setup.test.ts keeps the two in step.
import { existsSync, readFileSync } from "node:fs";
import { type Contact, DEFAULT_CONTACT } from "./contact.ts";
import { DITTO_ROLES, type DittoSettings, dittoTools } from "./ditto.ts";
import { teamFile, VERSION_NAME } from "./paths.ts";
import { POLICIES, type PolicyState } from "./policies.ts";
import { MACHINE_NAME } from "./machine.ts";
import { defaultModel, MODEL_ALIASES, MODEL_ID, modelId } from "./models.ts";
import { priced } from "./prices.ts";
import { type ApprovalRules, DEFAULT_WEIGHTS, DIMENSIONS, type Dimension, SIZES, type Size } from "./tasks/model.ts";
import { minutes, onDisk } from "./util.ts";

// A role's settings in team.json (schema/team.schema.json, $defs.role).
export interface RoleSettings {
  limit?: number;
  write?: string[];
  deny?: string[];
  branch?: string;
  mcp?: string[];
  readOnly?: boolean;
  compactAt?: number;
  // The model the role runs on: an id, or fable, opus, sonnet or haiku (lib/models.ts).
  model?: string;
  minQueue?: number;
}

// The ideas the planner keeps queued by starting the innovator (roles.innovator.minQueue), unless the team says.
export const DEFAULT_MIN_QUEUE = 5;
// How long a member's command runs in the foreground: unless it says, and at most (Claude Code's own are 2 and 10
// minutes). A run of the end-to-end suite, or the gate, takes longer than ten.
export const MEMBER_COMMAND_MIN = { usual: 30, most: 120 };

export interface PageSpec {
  id: string;
  path: string;
  title?: string;
  exclude?: string[];
  // The sign-in state (the harness's auth.states) the page is seen with, and selectors masked in its screenshots.
  as?: string;
  mask?: string[];
  // The operator's exemptions (team.json only, never the manifest): selectors every in-page check leaves out, and the
  // colour schemes this page is checked in, in place of pages.schemes.
  ignore?: string[];
  schemes?: string[];
}
export interface Viewport {
  id: string;
  width: number;
  height: number;
  isMobile?: boolean;
  deviceScaleFactor?: number;
}
// team.json "pages": the finish line for teams that build pages (lib/commands/pages.ts).
export interface PagesSettings {
  appUrl?: string;
  content?: string[];
  list?: PageSpec[];
  ignoreConsole?: string[];
  viewports?: Viewport[];
  schemes?: string[];
  settleMs?: number;
  base?: string;
  allowedChanges?: string[];
  // The smallest touch target on a phone, in CSS pixels (the rubric's, else WCAG 2.2 AA's 24).
  minTarget?: number;
}

export interface NeverRule {
  rule: string;
  reason: string;
  // A command the rule must refuse; a6g check proves it does.
  example?: string;
}
export interface CommandOwner {
  rule: string;
  roles: string[];
  reason?: string;
}
export interface ContextCommand {
  title: string;
  command: string;
}

// .a6g/team.json as written. normalize checks it and fills in the defaults.
export interface RawTeam {
  $schema?: string;
  name?: string;
  title?: string;
  owner?: string;
  factory?: string;
  branch?: string;
  base?: string;
  protectedBranches?: string[];
  push?: { remote?: string; branch?: string; every?: string | number; pullRequest?: string | boolean } | null | false;
  board?: "tasks" | "files" | { github?: { label?: string } };
  mode?: string;
  tasks?: { store?: string; database?: string; lead?: string | null };
  priorities?: { weights?: Record<string, number> };
  approval?: { mode?: string; maxSize?: string; findings?: string; stakeholders?: string };
  operator?: { technical?: boolean; designCheckIn?: boolean };
  ditto?: { roles?: string[]; notes?: boolean } | null;
  critical?: string[];
  hosts?: string[];
  branchPrefix?: string;
  model?: string;
  roles?: Record<string, RoleSettings>;
  review?: { required?: string[]; removedPattern?: string | null; maxRounds?: number };
  gate?: { full?: string | null; quick?: string | null; concurrency?: number };
  environment?: { script?: string | null; health?: string[]; needsDocker?: boolean };
  vars?: Record<string, string | number | boolean>;
  afterMerge?: string | null;
  finish?: string | null;
  progress?: string | null;
  pages?: PagesSettings;
  harness?: { journeys?: "required" | "optional"; lane?: string[] };
  journeys?: { whole?: boolean };
  release?: { maxTasks?: number };
  security?: { audit?: boolean; paths?: string[]; builtIn?: boolean };
  policies?: Record<string, string>;
  never?: (NeverRule | [string, string])[];
  commandOwners?: (CommandOwner | [string, string[], string?])[];
  context?: (ContextCommand | [string, string])[];
  docs?: string[];
  polishRounds?: number;
  worktreeSetup?: string | null;
  watchdog?: { tickEvery?: string | number; stuckAfter?: string | number; pruneAfter?: string | number; doneTickEvery?: string | number };
  contact?: { mode?: string; every?: string | number };
  protect?: string[];
  isolation?: string;
  startPrompt?: string | null;
  legacyInstances?: Record<string, string>;
  t3ProjectId?: string | null;
}

// What the factory knows about a role (ROLES), and a team's role with its settings and the defaults merged.
export interface RoleDefaults {
  summary: string;
  limit?: number;
  readOnly: boolean;
  write: string[];
  mcp?: string[];
  worktree?: boolean;
  // Kept from everything the team knows about what it built (lib/guard.ts checkBlind).
  blind?: boolean;
}
export interface Lane extends RoleDefaults {
  write: string[];
  deny: string[];
  mcp: string[];
  branch?: string;
  compactAt?: number;
  // The model its members start on: the role's own in team.json, else the team's, else the role's default.
  model: string;
  minQueue?: number;
}

export interface Team {
  raw: RawTeam;
  home: string;
  name: string;
  title: string;
  owner: string | null;
  factory: string | null;
  branch: string;
  base: string;
  protectedBranches: string[];
  // pullRequest: the branch the planner's pull request goes into (a6g pr), or null for none.
  push: { remote: string; branch: string; everyMin: number; pullRequest: string | null } | null;
  // "tasks": the factory's task graph (lib/tasks/); "files" in team.json means the same.
  board: { type: "github"; label: string } | { type: "tasks" };
  // "finish": work until the finish line holds, then stop. "cycles": keep building, cycle after cycle.
  mode: "finish" | "cycles";
  // Where the task graph lives, and (with Mongo) the always-on machine that merges.
  tasks: { store: "files" | "mongo"; database: string; lead: string | null };
  priorities: { weights: Record<Dimension, number> };
  // Who approves the planner's proposals: the operator, the approver up to maxSize, or the approver alone ("full").
  approval: ApprovalRules;
  // Who the team works for. `technical`: whether they weigh in on the platform, the stack and the architecture; one who
  // doesn't is never asked about them, and the team picks what's safest for them to own. `designCheckIn`: a project's
  // foundation (its skeleton and the choices under it) waits for their agreement before features are built on it
  // (lib/tasks/design.ts); only ever with a technical operator.
  operator: { technical: boolean; designCheckIn: boolean };
  // The operator's own record of their taste (lib/ditto.ts), or null for a team without it: the roles that read it,
  // which then have its tools in their lane, and whether they may record notes there, kept as coming from a secondary
  // source. Only roles that work in the team's checkout: the operator's grant is bound to that folder.
  ditto: DittoSettings | null;
  // Paths (regexes) whose changes get the full review whatever their size.
  critical: string[];
  // Hosts beyond this machine the team may reach (policies.ts network): api.example.com, or *.example.com.
  hosts: string[];
  branchPrefix: string;
  roles: Record<string, Lane>;
  review: { required: string[]; removedPattern: string | null; maxRounds: number };
  gate: { full: string | null; quick: string | null; concurrency: number };
  environment: { script: string | null; health: string[]; needsDocker: boolean };
  vars: Record<string, string>;
  afterMerge: string | null;
  finish: string | null;
  progress: string | null;
  pages: PagesSettings | null;
  // Whether a journey needs its specs passing to be done, and the finish line every journey's (a6g e2e done). Left out
  // ("auto"), that's exactly when the team's checkout has a suite to prove them with (journeysRequired, lib/harness.ts).
  // `lane`: paths (regular expressions) that count as test and harness files for a scaffolder's test work, beyond the
  // factory's own list (lib/commands/harness.ts).
  harness: { journeys: "required" | "optional" | "auto"; lane: string[] };
  // `whole`: a journey says who is in it and every state it can be in, each member reads that before it's built, and a
  // panel uses the finished thing before it's done (lib/tasks/journey.ts). Off unless the team says so.
  journeys: { whole: boolean };
  // `maxTasks`: how many merged tasks may wait for a promotion before no new idea is claimed, or null for no limit
  // (lib/release.ts).
  release: { maxTasks: number | null };
  // `audit`: whether the check after merges asks the package registry about the lockfile's packages (lib/packages.ts).
  // `paths`, `builtIn`: on a team with a security reviewer, the paths whose every change it passes before the merge:
  // the team's own (regular expressions), and whether the factory's list counts too (lib/blast.ts securityFiles).
  security: { audit: boolean; paths: string[]; builtIn: boolean };
  policies: Record<string, PolicyState>;
  never: NeverRule[];
  commandOwners: CommandOwner[];
  context: ContextCommand[];
  docs: string[];
  polishRounds: number;
  worktreeSetup: string | null;
  watchdog: { tickEveryMin: number; stuckAfterMin: number; pruneAfterMin: number; doneTickEveryMin: number };
  contact: Contact;
  protect: string[];
  isolation: string;
  startPrompt: string | null;
  legacyInstances: Record<string, string>;
}

// A team as loadTeam returns it: where it was read from, and what was wrong with it.
export interface LoadedTeam extends Team {
  file: string;
  warnings: string[];
  problems: string[];
}

export const GMAIL = [
  "mcp__claude_ai_Gmail__send_message",
  "mcp__claude_ai_Gmail__create_draft",
  "mcp__claude_ai_Gmail__search_threads",
  "mcp__claude_ai_Gmail__get_thread",
  "mcp__claude_ai_Gmail__get_message",
];

// The scaffolder's rule for the harness manifest (lib/harness.ts), the one factory path its lane names.
export const HARNESS_RULE = "^\\.a6g/harness\\.json$";

// What a worktree role's branches start with after the prefix: a6g/b12-…, a6g/t-12-…, a6g/s12-… (lib/tasks/model.ts
// branchFor names them the same way).
export const BRANCH_STEM: Record<string, string> = { builder: "b\\d+-", tester: "t-", scaffolder: "s\\d+-" };

// The roles the factory has prompts for (plugin/agents/<role>.md), and what each is by default.
export const ROLES: Record<string, RoleDefaults> = {
  planner: {
    summary: "runs the team: plans, briefs, checks, merges, reports",
    readOnly: false,
    write: ["^\\.a6g/lessons\\.md$", "^\\.a6g/decisions\\.md$"],
    mcp: GMAIL,
  },
  builder: { summary: "builds one ticket on its own branch", limit: 2, readOnly: false, write: ["*"], worktree: true },
  tester: { summary: "writes and fixes end-to-end tests on its own branch", limit: 1, readOnly: false, write: [], worktree: true },
  // The means of checking: the harness (browser runner, sign-ins, fixtures, stand-ins) and its manifest, and a
  // repository's structure (an app or package skeleton). Its lane is a builder's plus the manifest, which only it writes.
  scaffolder: {
    summary: "sets up and keeps the test harness and the repository's structure, on its own branch",
    limit: 1,
    readOnly: false,
    write: ["*", HARNESS_RULE],
    worktree: true,
  },
  reviewer: { summary: "reviews one finished branch before it merges", limit: 1, readOnly: true, write: [] },
  // Asked for by the merge queue only where a branch changes a security path, or the reviewer sent it on.
  "security-reviewer": {
    summary: "reviews a branch that changes who can do what, or what moves money, before it merges; sweeps the access model",
    limit: 1,
    readOnly: true,
    write: [],
  },
  "ux-specialist": { summary: "audits pages and journeys, desktop and phone, light and dark", limit: 1, readOnly: true, write: [] },
  innovator: {
    summary: "researches users, the market and the product; files ideas with a suggested score",
    limit: 1,
    readOnly: true,
    write: [],
  },
  // Optional: the business, marketing and growth voice the planner consults for ideas, planning and each feature. It
  // sets mostly what is built, never how, and nothing waits for it (plugin/agents/business-lead.md).
  "business-lead": {
    summary:
      "the business, marketing and growth lead: what to build and for whom (never how), how it's told, its measure; growth ideas; the plan's ranking",
    limit: 1,
    readOnly: true,
    write: [],
  },
  approver: { summary: "approves or sends back the planner's proposals, within the team's approval rules", limit: 1, readOnly: true, write: [] },
  // Optional, for a team whose journeys are whole (team.json journeys.whole). The walker uses the finished product as
  // one person would, told only who that person is and what they want: `blind`, the guard keeps it from the
  // repository, the task graph and the team's documents (plugin/agents/walker.md).
  walker: {
    summary: "walks a finished journey as one person in it, knowing only what they'd know, and says whether they could finish",
    limit: 2,
    readOnly: true,
    write: [],
    blind: true,
  },
  // The structure's owner once the foundation is built: what a feature should build on, what goes first, how a change to
  // the data is undone, and whether what merged fits (plugin/agents/architect.md). It writes no code.
  architect: {
    summary: "says what work that extends the product builds on, what is refactored first and how data changes are undone; judges whether the result fits",
    limit: 1,
    readOnly: true,
    write: [],
  },
  // Optional: the council's members. A question the working agreement would bring to the operator is weighed first by a
  // few of them, each from one seat (lib/tasks/council.ts, plugin/agents/councillor.md). The limit is a full council.
  councillor: {
    summary: "sits on the council from one seat: scores the options of a question before it reaches the operator, and says why",
    limit: 5,
    readOnly: true,
    write: [],
  },
};

const KNOWN_KEYS = new Set([
  "$schema",
  "name",
  "title",
  "factory",
  "owner",
  "branch",
  "base",
  "protectedBranches",
  "push",
  "board",
  "branchPrefix",
  "mode",
  "tasks",
  "priorities",
  "approval",
  "operator",
  "ditto",
  "critical",
  "hosts",
  "model",
  "roles",
  "review",
  "gate",
  "environment",
  "vars",
  "afterMerge",
  "finish",
  "progress",
  "pages",
  "harness",
  "journeys",
  "release",
  "security",
  "policies",
  "never",
  "commandOwners",
  "context",
  "docs",
  "polishRounds",
  "worktreeSetup",
  "watchdog",
  "contact",
  "protect",
  "isolation",
  "startPrompt",
  "legacyInstances",
  "t3ProjectId",
]);

export class TeamError extends Error {
  problems: string[];
  constructor(file: string, problems: string[]) {
    super(`${file}:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
    this.problems = problems;
  }
}

export function loadTeam(home: string, { strict = true }: { strict?: boolean } = {}): LoadedTeam {
  const file = teamFile(home);
  if (!existsSync(file)) throw new TeamError(file, ["missing: run a6g init to set up a team here"]);
  let raw: RawTeam;
  try {
    raw = JSON.parse(readFileSync(file, "utf8")) as RawTeam;
  } catch (error) {
    throw new TeamError(file, [`not valid JSON: ${(error as Error).message}`]);
  }
  const { team, problems, warnings } = normalize(raw, home);
  if (strict && problems.length) throw new TeamError(file, problems);
  return Object.assign(team, { file, warnings, problems });
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

// The shapes schema/team.schema.json gives these values; normalize checks the same ones.
export const TEAM_NAME = /^[a-z][a-z0-9-]{0,30}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// Spaces around it are allowed ("10m "), as minutes() reads it.
const DURATION = /^\s*\d+(\.\d+)?\s*(m|min|h|d)?\s*$/;
const HEALTH = /^(any:)?https?:\/\/\S+$/;
const URL_START = /^https?:\/\/\S+$/;
const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
// What a team's vars can't set: the factory's own (A6G_*), and the ones that tell Claude Code where a member's project,
// settings and plugin are. Claude Code's tuning vars (CLAUDE_CODE_MAX_OUTPUT_TOKENS) are the team's to set.
const RESERVED_VAR = /^(A6G_|CLAUDE_(PROJECT_DIR|CONFIG_DIR|PLUGIN_ROOT|ENV_FILE)$)/;
// Page and viewport ids name files (results, screenshots, verdicts).
const ID = /^[\w-]+$/;
const PAGES_DONE = /\ba6g\s+pages\s+done\b/;
const SCHEMES = ["light", "dark", "no-preference"];
// Matches nothing: what an invalid pattern becomes, so a team with problems never matches more than it said.
const NOTHING = "(?!)";

// review.removedPattern's default when the team has a tester: a removed line with an assertion in it, so a test branch
// that drops one needs a review. Real assertions only: not .toString(…), nor a helper such as assertMainBranch(…).
export const ASSERTION_PATTERN = [
  // expect(…), expect.soft(…)
  String.raw`\bexpect(\.\w+)*\s*\(`,
  // Node's and Chai's assert(…), assert.equal(…)
  String.raw`\bassert\s*[.(]`,
  // Python's assert statement
  String.raw`^\s*assert\s`,
  // Rust's assert!(…), assert_eq!(…), debug_assert!(…)
  String.raw`\b(debug_)?assert(_\w+)?!`,
  // xUnit's: self.assertEqual(…), assertTrue(…), assertThat(…)
  String.raw`\bassert(Not)?(\w*Equals?|True|False|Null|None|Same|That|Throws|DoesNotThrow|Raises\w*|In|Is(Not)?(None|Instance)?|Greater(Equal)?|Less(Equal)?|Regex|Warns\w*|Logs|All|InstanceOf)\s*\(`,
  // should.js and Chai's x.should.equal(…)
  String.raw`\bshould\.`,
  // Jest, Vitest and Playwright matchers: .toBe(…), .toEqual(…), .toHaveURL(…)
  String.raw`\.(toBe\w*|toEqual|toStrictEqual|toMatch\w*|toContain\w*|toHave\w*|toThrow\w*)\s*\(`,
].join("|");

export function normalize(raw: RawTeam, home: string): { team: Team; problems: string[]; warnings: string[] } {
  const problems: string[] = [];
  const warnings: string[] = [];

  // Checks for one value each: they record a problem and return undefined when the value doesn't fit.
  const bad = (where: string, what: string): undefined => {
    problems.push(`${where}: ${what}`);
    return undefined;
  };
  const regex = (value: unknown, where: string): string => {
    if (typeof value !== "string" || value === "") {
      bad(where, "a regular expression");
      return NOTHING;
    }
    try {
      new RegExp(value);
      return value;
    } catch (error) {
      bad(where, (error as Error).message);
      return NOTHING;
    }
  };
  const text = (value: unknown, where: string): string | undefined =>
    value === undefined || (typeof value === "string" && value !== "") ? value : bad(where, "text (a non-empty string)");
  // A command the team may leave out: null or "" means none, as 0.2.0 read it.
  const textOrNull = (value: unknown, where: string): string | null | undefined => (value === null || value === "" ? null : text(value, where));
  const whole = (value: unknown, where: string, min: number): number | undefined =>
    value === undefined || (Number.isInteger(value) && (value as number) >= min)
      ? (value as number | undefined)
      : bad(where, min ? `a whole number, at least ${min}` : "a whole number");
  const flag = (value: unknown, where: string): boolean | undefined =>
    value === undefined || typeof value === "boolean" ? value : bad(where, "true or false");
  const role = (value: unknown, where: string): string | undefined =>
    typeof value === "string" && Object.hasOwn(ROLES, value) ? value : bad(where, `a role (${Object.keys(ROLES).join(", ")})`);
  const need = <T>(value: unknown, where: string, check: (value: unknown, where: string) => T | undefined): T | undefined =>
    value === undefined ? bad(where, "required") : check(value, where);
  const list = <T>(value: unknown, where: string, item: (value: unknown, where: string) => T | undefined): T[] | undefined => {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) return bad(where, "a list");
    return value.map((entry, i) => item(entry, `${where}[${i}]`)).filter((entry): entry is T => entry !== undefined);
  };
  // An object with these keys (null: any keys). Any other key is ignored with a warning, as at the top level: a typo
  // or a note ($comment) mustn't stop a running team. Nothing below copies a key it doesn't name.
  const object = (value: unknown, where: string, keys: string[] | null): Record<string, unknown> | undefined => {
    if (value === undefined) return undefined;
    if (!isObject(value)) return bad(where, "an object");
    for (const key of Object.keys(value))
      if (keys && !keys.includes(key)) warnings.push(`unknown key "${where}.${key}" (ignored; ${where} takes ${keys.join(", ")})`);
    return value;
  };
  // An object, or the older array form that lists the same values in order ([rule, reason], [title, command]).
  const entry = (value: unknown, where: string, keys: string[], positional: string[], min = positional.length): Record<string, unknown> | undefined => {
    if (!Array.isArray(value)) return isObject(value) ? object(value, where, keys) : bad(where, "an object");
    if (value.length >= min && value.length <= positional.length) return Object.fromEntries(value.map((item: unknown, i) => [positional[i], item]));
    return bad(where, `[${positional.join(", ")}]`);
  };
  const duration = (value: unknown, where: string, fallback: number): number => {
    if (value === undefined) return fallback;
    if ((typeof value === "number" && Number.isFinite(value) && value >= 0) || (typeof value === "string" && DURATION.test(value)))
      return minutes(value, fallback);
    bad(where, "a duration (45m, 6h, 2d, or a number of minutes)");
    return fallback;
  };

  const input: Record<string, unknown> = isObject(raw) ? raw : {};
  if (!isObject(raw)) bad("team.json", "an object with the team's settings");
  for (const key of Object.keys(input)) if (!KNOWN_KEYS.has(key)) warnings.push(`unknown key "${key}" (ignored)`);
  text(input["$schema"], "$schema");
  const name = typeof input.name === "string" ? input.name : "";
  if (!TEAM_NAME.test(name)) problems.push('name: lowercase letters, digits and dashes, starting with a letter (e.g. "shop-redesign")');
  const branch = typeof input.branch === "string" ? input.branch : "";
  if (!branch) problems.push("branch: the team's integration branch is required");
  if (input.owner !== undefined && !(typeof input.owner === "string" && EMAIL.test(input.owner))) problems.push("owner: an email address");
  let factory: string | null = null;
  if (input.factory !== undefined) {
    if (typeof input.factory === "string" && VERSION_NAME.test(input.factory)) factory = input.factory;
    else problems.push('factory: an installed version, such as "0.3.0", or "dev" (a6g versions lists them)');
  }
  const protectedBranches = list(input.protectedBranches, "protectedBranches", text) ?? ["main", "master", "production", "prod"];
  if (branch && protectedBranches.includes(branch))
    problems.push(`branch: ${branch} is protected (protectedBranches), so the team could never merge into it; give it its own branch, such as a6g/next`);

  const prefix = text(input.branchPrefix, "branchPrefix") ?? "a6g";
  // A model, by its id or a family's short name. One that doesn't fit reads as left out, so the role keeps a model the
  // factory can start it on.
  const model = (value: unknown, where: string): string | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !MODEL_ID.test(value))
      return bad(where, `a model: ${Object.keys(MODEL_ALIASES).join(", ")}, or a model id such as ${defaultModel("builder")}`);
    return modelId(value);
  };
  // The team's model, for every role that names none of its own.
  const teamModel = model(input.model, "model");
  const roles: Record<string, Lane> = {};
  const given = input.roles === undefined ? { planner: {}, builder: {}, reviewer: {} } : (object(input.roles, "roles", null) ?? {});
  for (const [id, value] of Object.entries(given)) {
    const base = ROLES[id];
    if (!base || !Object.hasOwn(ROLES, id)) {
      problems.push(`roles.${id}: no such role (the factory has ${Object.keys(ROLES).join(", ")})`);
      continue;
    }
    const where = `roles.${id}`;
    // The lane is the factory's defaults plus only these settings, so any other key (such as "worktree") is ignored and
    // can't change what the factory gives the role.
    const settings = object(value, where, ["limit", "write", "deny", "branch", "mcp", "readOnly", "compactAt", "model", "minQueue"]) ?? {};
    const written = list(settings.write, `${where}.write`, (rule, at) => (rule === "*" ? rule : regex(rule, at)));
    const lane: Lane = {
      ...base,
      // The scaffolder keeps the manifest whatever its write says: it's the only lane that names it.
      write: written ? (id === "scaffolder" ? [...new Set([...written, HARNESS_RULE])] : written) : base.write,
      deny: list(settings.deny, `${where}.deny`, regex) ?? [],
      mcp: list(settings.mcp, `${where}.mcp`, text) ?? base.mcp ?? [],
      model: model(settings.model, `${where}.model`) ?? teamModel ?? defaultModel(id),
    };
    const limit = whole(settings.limit, `${where}.limit`, 0);
    if (limit !== undefined) lane.limit = limit;
    const readOnly = flag(settings.readOnly, `${where}.readOnly`);
    if (readOnly !== undefined) lane.readOnly = readOnly;
    const compactAt = whole(settings.compactAt, `${where}.compactAt`, 1);
    if (compactAt !== undefined) lane.compactAt = compactAt;
    const minQueue = whole(settings.minQueue, `${where}.minQueue`, 0);
    if (minQueue !== undefined && id !== "innovator") warnings.push(`${where}.minQueue: only the innovator's keeps ideas queued (ignored)`);
    else if (minQueue !== undefined) lane.minQueue = minQueue;
    const pattern = settings.branch === undefined ? undefined : regex(settings.branch, `${where}.branch`);
    if (base.worktree) lane.branch = pattern ?? regex(`^${prefix}/${BRANCH_STEM[id] ?? "b\\d+-"}`, `${where}.branch`);
    // Only roles that work on their own branch have one; a pattern here would let the merge queue take its branches.
    else if (pattern !== undefined) warnings.push(`${where}.branch: the ${id} works in the shared checkout and has no branch (ignored)`);
    roles[id] = lane;
  }
  if (!roles["planner"]) problems.push("roles.planner: every team has a planner");
  // Ditto (lib/ditto.ts): the roles that read the operator's taste get its tools in their lane, which is what the
  // guard passes and what their rules list. Left out, the planner and the innovator where the team has them.
  let ditto: DittoSettings | null = null;
  if (input.ditto !== undefined && input.ditto !== null) {
    const settings = object(input.ditto, "ditto", ["roles", "notes"]) ?? {};
    const named = list(settings.roles, "ditto.roles", role);
    for (const id of named ?? []) {
      if (!roles[id]) problems.push(`ditto.roles: the team has no ${id}`);
      // The operator's grant holds in the team's checkout only, and a worktree is another folder.
      else if (roles[id].worktree)
        problems.push(
          `ditto.roles: the ${id} works in a worktree of its own, where the team's grant doesn't hold; it gets the operator's taste through its task`
        );
    }
    ditto = {
      roles: (named ?? DITTO_ROLES).filter((id) => roles[id] && !roles[id].worktree),
      notes: flag(settings.notes, "ditto.notes") ?? false,
    };
    for (const id of ditto.roles) {
      const lane = roles[id];
      if (lane) lane.mcp = [...new Set([...lane.mcp, ...dittoTools(ditto, id)])];
    }
  }
  // A model this version has no price for still runs, but its tokens count for nothing in a6g usage or a budget.
  const unpriced = new Map<string, string[]>();
  for (const [id, lane] of Object.entries(roles)) if (!priced(lane.model)) unpriced.set(lane.model, [...(unpriced.get(lane.model) ?? []), id]);
  for (const [unknown, on] of unpriced)
    warnings.push(
      `model: this version has no price for ${unknown} (the ${on.join(", ")}), so a6g usage and a budget can't count what it spends; check the id, or upgrade the factory`
    );
  // Task branches are named for their task (a6g/b12-…, a6g/t-12-…), so the merge closes the task; a team's own pattern
  // has to accept those names when it keeps a task graph.
  const tasksBoard = input.board === undefined || input.board === "files" || input.board === "tasks";
  for (const [id, sample] of [
    ["builder", `${prefix}/b1-task`],
    ["tester", `${prefix}/t-1-task`],
    ["scaffolder", `${prefix}/s1-task`],
  ] as const) {
    const pattern = roles[id]?.branch;
    if (tasksBoard && pattern && pattern !== NOTHING && !new RegExp(pattern).test(sample))
      problems.push(`roles.${id}.branch: the task graph names ${id} branches like ${sample}; make the pattern accept them`);
  }
  if (roles["tester"] && !roles["tester"].write.length) problems.push('roles.tester.write: say where tests live (e.g. ["^e2e/"])');

  const policies: Record<string, PolicyState> = {};
  for (const [id, state] of Object.entries(object(input.policies, "policies", null) ?? {})) {
    if (!POLICIES.some((policy) => policy.id === id)) problems.push(`policies.${id}: no such policy (${POLICIES.map((p) => p.id).join(", ")})`);
    else if (state !== "allow" && state !== "deny") problems.push(`policies.${id}: "allow" or "deny"`);
    else policies[id] = state;
  }

  // [rule, reason] pairs are accepted too, the way older loop.json files wrote them.
  const never =
    list(input.never, "never", (value, where): NeverRule | undefined => {
      const rule = entry(value, where, ["rule", "reason", "example"], ["rule", "reason"]);
      if (!rule) return undefined;
      const reason = typeof rule.reason === "string" && rule.reason ? rule.reason : bad(`${where}.reason`, "say why, the agent reads it");
      // "" is no example, as 0.2.0 read it.
      const example = textOrNull(rule.example, `${where}.example`) ?? undefined;
      return { rule: regex(rule.rule, `${where}.rule`), reason: reason ?? "", ...(example === undefined ? {} : { example }) };
    }) ?? [];
  const commandOwners =
    list(input.commandOwners, "commandOwners", (value, where): CommandOwner | undefined => {
      const owner = entry(value, where, ["rule", "roles", "reason"], ["rule", "roles", "reason"], 2);
      if (!owner) return undefined;
      const reason = text(owner.reason, `${where}.reason`);
      return {
        rule: regex(owner.rule, `${where}.rule`),
        roles: need(owner.roles, `${where}.roles`, (owners, at) => list(owners, at, role)) ?? [],
        ...(reason === undefined ? {} : { reason }),
      };
    }) ?? [];
  const context =
    list(input.context, "context", (value, where): ContextCommand | undefined => {
      const command = entry(value, where, ["title", "command"], ["title", "command"]);
      if (!command) return undefined;
      const title = need(command.title, `${where}.title`, text);
      const run = need(command.command, `${where}.command`, text);
      return title === undefined || run === undefined ? undefined : { title, command: run };
    }) ?? [];

  // null or false: nothing leaves the machine. pullRequest: true goes into base, a name into that branch.
  const base = text(input.base, "base") ?? "main";
  let push: Team["push"] = null;
  if (input.push !== undefined && input.push !== null && input.push !== false) {
    const value = object(input.push, "push", ["remote", "branch", "every", "pullRequest"]);
    if (value) {
      const pullRequest =
        value.pullRequest === undefined || value.pullRequest === false
          ? null
          : value.pullRequest === true
            ? base
            : typeof value.pullRequest === "string" && value.pullRequest !== ""
              ? value.pullRequest
              : (bad("push.pullRequest", 'true (into base), or the branch it goes into, such as "main"') ?? null);
      push = {
        remote: text(value.remote, "push.remote") ?? "origin",
        branch: text(value.branch, "push.branch") ?? branch,
        everyMin: duration(value.every, "push.every", 0),
        pullRequest,
      };
    }
  }
  let board: Team["board"] = { type: "tasks" };
  if (input.board !== undefined && input.board !== "files" && input.board !== "tasks") {
    const value = isObject(input.board) ? object(input.board, "board", ["github"]) : undefined;
    const github = value && isObject(value.github) ? object(value.github, "board.github", ["label"]) : undefined;
    if (!github) problems.push('board: "tasks" (the factory\'s task graph; "files" is the same), or {"github": {"label": "a6g"}}');
    else board = { type: "github", label: text(github.label, "board.github.label") ?? "a6g" };
  }
  const mode = input.mode ?? "finish";
  if (mode !== "finish" && mode !== "cycles")
    problems.push('mode: "finish" (work until the finish line holds) or "cycles" (keep building, cycle after cycle)');
  if (mode === "cycles" && board.type === "github") problems.push('mode: "cycles" needs the task graph (board "tasks"); a GitHub board keeps no cycles');
  const tasksIn = object(input.tasks, "tasks", ["store", "database", "lead"]) ?? {};
  const store = tasksIn.store ?? "files";
  if (store !== "files" && store !== "mongo") problems.push('tasks.store: "files" (in the run folder) or "mongo" (a6g connect mongo)');
  if (store === "mongo" && board.type === "github")
    problems.push("tasks.store: a GitHub board keeps its tickets on GitHub; leave tasks out, or use the task graph");
  const lead = tasksIn.lead === null ? null : (text(tasksIn.lead, "tasks.lead") ?? null);
  if (lead && !MACHINE_NAME.test(lead))
    problems.push(`tasks.lead: a machine's name as a6g connect mongo --machine sets it: lowercase letters, digits and dashes (not "${lead}")`);
  if (store === "mongo" && !lead)
    warnings.push("tasks.lead: none, so every machine that registers this team merges on its own; name the always-on machine if it runs on several");
  if (lead && store !== "mongo")
    problems.push('tasks.lead: a team on several machines keeps its tasks in Mongo (tasks.store "mongo"); on one machine, leave lead out');
  const database = text(tasksIn.database, "tasks.database") ?? "a6g";
  if (!/^[\w-]{1,60}$/.test(database)) problems.push("tasks.database: letters, digits, _ and - (a Mongo database name)");
  const weights: Record<Dimension, number> = { ...DEFAULT_WEIGHTS };
  const prioritiesIn = object(input.priorities, "priorities", ["weights"]) ?? {};
  for (const [key, value] of Object.entries(object(prioritiesIn.weights, "priorities.weights", null) ?? {})) {
    if (!(DIMENSIONS as readonly string[]).includes(key)) problems.push(`priorities.weights.${key}: no such dimension (${DIMENSIONS.join(", ")})`);
    else if (typeof value !== "number" || !Number.isFinite(value) || value < 0) problems.push(`priorities.weights.${key}: a number, 0 or more`);
    else weights[key as Dimension] = value;
  }
  const approvalIn = object(input.approval, "approval", ["mode", "maxSize", "findings", "stakeholders"]) ?? {};
  const approvalMode = approvalIn.mode ?? "thresholds";
  if (approvalMode !== "operator" && approvalMode !== "thresholds" && approvalMode !== "full")
    problems.push(
      'approval.mode: "operator" (you approve every proposal), "thresholds" (the approver, up to approval.maxSize) or "full" (the approver alone)'
    );
  const maxSize = approvalIn.maxSize ?? "M";
  if (typeof maxSize !== "string" || !Object.hasOwn(SIZES, maxSize)) problems.push(`approval.maxSize: ${Object.keys(SIZES).join(", ")}`);
  const findings = approvalIn.findings ?? "planner";
  if (findings !== "planner" && findings !== "approver")
    problems.push('approval.findings: "planner" (it approves the findings other members file) or "approver" (they go with the proposals)');
  const stakeholders = approvalIn.stakeholders ?? "operator";
  if (stakeholders !== "operator" && stakeholders !== "screened")
    problems.push(
      'approval.stakeholders: "operator" (you approve work from a stakeholder\'s words) or "screened" (the approver too, when the planner screened it clear)'
    );
  // Under the operator's approval every proposal is theirs, and the approver may decide nothing (lib/tasks/model.ts): one
  // in roles would only be started to have each decision refused, so it isn't one of the team's roles.
  if (approvalMode === "operator" && roles["approver"]) {
    delete roles["approver"];
    warnings.push(
      'roles.approver: approval.mode "operator" leaves the approver nothing to decide, so it isn\'t started; drop it, or let it approve up to a size with "thresholds"'
    );
  }
  const operatorIn = object(input.operator, "operator", ["technical", "designCheckIn"]) ?? {};
  const technical = flag(operatorIn.technical, "operator.technical") ?? true;
  const designCheckIn = flag(operatorIn.designCheckIn, "operator.designCheckIn") ?? false;
  if (designCheckIn && !technical)
    warnings.push(
      "operator.designCheckIn: a check-in on the platform and the stack is for a technical operator; with operator.technical false the team makes those choices, records them and goes on, so none is held"
    );

  const review = object(input.review, "review", ["required", "removedPattern", "maxRounds"]) ?? {};
  // A tester's or scaffolder's branches get the assertion default; null turns it off.
  let removedPattern: string | null = roles["tester"] || roles["scaffolder"] ? ASSERTION_PATTERN : null;
  if (review.removedPattern !== undefined) removedPattern = review.removedPattern === null ? null : regex(review.removedPattern, "review.removedPattern");
  const gate = object(input.gate, "gate", ["full", "quick", "concurrency"]) ?? {};
  const full = textOrNull(gate.full, "gate.full") ?? null;
  // quick: null (or left out) is the full gate; "" is none, as 0.2.0 read it.
  const quick = gate.quick === "" ? null : (textOrNull(gate.quick, "gate.quick") ?? full);
  const environment = object(input.environment, "environment", ["script", "health", "needsDocker"]) ?? {};
  const vars: Record<string, string> = {};
  for (const [key, value] of Object.entries(object(input.vars, "vars", null) ?? {})) {
    if (!VAR_NAME.test(key)) problems.push(`vars.${key}: a variable name (letters, digits and _)`);
    else if (RESERVED_VAR.test(key))
      problems.push(
        `vars.${key}: a variable name of the team's own; the factory sets A6G_…, and CLAUDE_PROJECT_DIR, CLAUDE_CONFIG_DIR, CLAUDE_PLUGIN_ROOT and CLAUDE_ENV_FILE say where a member runs`
      );
    else if (typeof value === "string") vars[key] = value;
    // An environment variable is text either way, as 0.2.0 passed it.
    else if (typeof value === "number" || typeof value === "boolean") {
      vars[key] = String(value);
      warnings.push(`vars.${key}: ${value} is passed as the text "${value}" (put it in quotes to say so)`);
    } else problems.push(`vars.${key}: text, a number or true/false`);
  }
  const legacyInstances: Record<string, string> = {};
  for (const [id, value] of Object.entries(object(input.legacyInstances, "legacyInstances", null) ?? {})) {
    const owner = role(value, `legacyInstances.${id}`);
    if (owner) legacyInstances[id] = owner;
  }
  const finish = textOrNull(input.finish, "finish") ?? null;
  const watchdog = object(input.watchdog, "watchdog", ["tickEvery", "stuckAfter", "pruneAfter", "doneTickEvery"]) ?? {};
  const contact = object(input.contact, "contact", ["mode", "every"]) ?? {};
  const contactMode = contact.mode ?? DEFAULT_CONTACT.mode;
  if (contactMode !== "digest" && contactMode !== "priority")
    problems.push('contact.mode: "digest" (at most one message per contact.every, everything open together) or "priority" (each as soon as it\'s needed)');
  const isolation = input.isolation ?? "strict";
  if (isolation !== "strict" && isolation !== "user") problems.push('isolation: "strict" (no personal skills, plugins or connectors) or "user"');
  // null: none yet, which register assigns (it reads the value as written, so "" isn't none).
  if (input.t3ProjectId !== null) text(input.t3ProjectId, "t3ProjectId");

  // pages: the finish line for teams that build pages (lib/commands/pages.ts).
  let pages: PagesSettings | null = null;
  const pagesIn = object(input.pages, "pages", [
    "appUrl",
    "base",
    "content",
    "allowedChanges",
    "list",
    "viewports",
    "schemes",
    "ignoreConsole",
    "settleMs",
    "minTarget",
  ]);
  if (pagesIn) {
    const scheme = (value: unknown, at: string): string | undefined =>
      typeof value === "string" && SCHEMES.includes(value) ? value : bad(at, SCHEMES.join(", "));
    const page = (value: unknown, where: string): PageSpec | undefined => {
      const spec = object(value, where, ["id", "path", "title", "exclude", "as", "mask", "ignore", "schemes"]);
      if (!spec) return undefined;
      const id = need(spec.id, `${where}.id`, (id, at) =>
        typeof id === "string" && ID.test(id) ? id : bad(at, "letters, digits, _ and - (it names the page's files)")
      );
      const path = need(spec.path, `${where}.path`, (path, at) =>
        typeof path === "string" && path.startsWith("/") ? path : bad(at, "the page's path on the app, starting with /")
      );
      const title = text(spec.title, `${where}.title`);
      const exclude = list(spec.exclude, `${where}.exclude`, regex);
      const as = text(spec.as, `${where}.as`);
      const mask = list(spec.mask, `${where}.mask`, text);
      const ignore = list(spec.ignore, `${where}.ignore`, text);
      const schemes = nonEmpty(spec.schemes, `${where}.schemes`, scheme, "at least one colour scheme, or leave it out for the team's");
      if (id === undefined || path === undefined) return undefined;
      return {
        id,
        path,
        ...(title === undefined ? {} : { title }),
        ...(exclude === undefined ? {} : { exclude }),
        ...(as === undefined ? {} : { as }),
        ...(mask === undefined ? {} : { mask }),
        ...(ignore === undefined ? {} : { ignore }),
        ...(schemes === undefined ? {} : { schemes }),
      };
    };
    const viewport = (value: unknown, where: string): Viewport | undefined => {
      const spec = object(value, where, ["id", "width", "height", "isMobile", "deviceScaleFactor"]);
      if (!spec) return undefined;
      const id = need(spec.id, `${where}.id`, (id, at) => (typeof id === "string" && ID.test(id) ? id : bad(at, "letters, digits, _ and -")));
      const width = need(spec.width, `${where}.width`, (n, at) => whole(n, at, 1));
      const height = need(spec.height, `${where}.height`, (n, at) => whole(n, at, 1));
      const isMobile = flag(spec.isMobile, `${where}.isMobile`);
      const scale = spec.deviceScaleFactor;
      if (scale !== undefined && !(typeof scale === "number" && scale > 0)) bad(`${where}.deviceScaleFactor`, "a number above 0");
      if (id === undefined || width === undefined || height === undefined) return undefined;
      return {
        id,
        width,
        height,
        ...(isMobile === undefined ? {} : { isMobile }),
        ...(typeof scale === "number" && scale > 0 ? { deviceScaleFactor: scale } : {}),
      };
    };
    const nonEmpty = <T>(value: unknown, where: string, item: (value: unknown, where: string) => T | undefined, what: string): T[] | undefined =>
      Array.isArray(value) && !value.length ? bad(where, what) : list(value, where, item);
    pages = {};
    // The operator's pages; the team's harness manifest adds its own, so a team may list none here.
    if (pagesIn.list !== undefined && (!Array.isArray(pagesIn.list) || !pagesIn.list.length))
      bad("pages.list", 'the pages to check, at least one (e.g. [{"id": "landing", "path": "/"}]), or leave it out');
    else if (pagesIn.list !== undefined) pages.list = list(pagesIn.list, "pages.list", page) ?? [];
    const ids = (pages.list ?? []).map((spec) => spec.id);
    for (const id of new Set(ids.filter((id, i) => ids.indexOf(id) !== i))) problems.push(`pages.list: more than one page is named ${id}`);
    const appUrl =
      pagesIn.appUrl === undefined || (typeof pagesIn.appUrl === "string" && URL_START.test(pagesIn.appUrl))
        ? pagesIn.appUrl
        : bad("pages.appUrl", "a URL (http://…)");
    if (appUrl !== undefined) pages.appUrl = appUrl;
    const pagesBase = text(pagesIn.base, "pages.base");
    if (pagesBase !== undefined) pages.base = pagesBase;
    const content = list(pagesIn.content, "pages.content", text);
    if (content !== undefined) pages.content = content;
    const allowedChanges = list(pagesIn.allowedChanges, "pages.allowedChanges", regex);
    if (allowedChanges !== undefined) pages.allowedChanges = allowedChanges;
    const viewports = nonEmpty(pagesIn.viewports, "pages.viewports", viewport, "at least one viewport, or leave it out for the defaults");
    if (viewports !== undefined) pages.viewports = viewports;
    const schemes = nonEmpty(pagesIn.schemes, "pages.schemes", scheme, "at least one colour scheme, or leave it out for light and dark");
    if (schemes !== undefined) pages.schemes = schemes;
    const ignoreConsole = list(pagesIn.ignoreConsole, "pages.ignoreConsole", regex);
    if (ignoreConsole !== undefined) pages.ignoreConsole = ignoreConsole;
    const settleMs = whole(pagesIn.settleMs, "pages.settleMs", 0);
    if (settleMs !== undefined) pages.settleMs = settleMs;
    const minTarget = whole(pagesIn.minTarget, "pages.minTarget", 1);
    if (minTarget !== undefined) pages.minTarget = minTarget;
  }
  if (finish && PAGES_DONE.test(finish) && input.pages === undefined)
    problems.push('pages: the finish line is a6g pages done, so "pages" must list the pages it checks');
  const harnessIn = object(input.harness, "harness", ["journeys", "lane"]) ?? {};
  const harnessLane = list(harnessIn.lane, "harness.lane", regex) ?? [];
  let harnessJourneys: "required" | "optional" | "auto" = "auto";
  if (harnessIn.journeys !== undefined) {
    if (harnessIn.journeys === "required" || harnessIn.journeys === "optional") harnessJourneys = harnessIn.journeys;
    else
      problems.push('harness.journeys: "required" (a journey is done only while its specs pass) or "optional"; left out, required once there\'s a suite');
  }
  const journeysIn = object(input.journeys, "journeys", ["whole"]) ?? {};
  const wholeJourneys = flag(journeysIn.whole, "journeys.whole") ?? false;
  if (wholeJourneys && board.type !== "tasks")
    problems.push("journeys.whole: a journey's record is kept in the factory's task graph: set board to \"tasks\"");
  for (const [id, what] of [
    ["walker", "so nobody walks a finished journey as the person it's for"],
    ["tester", "so nobody writes the test each state of a journey needs"],
  ] as const)
    if (wholeJourneys && !roles[id]) warnings.push(`journeys.whole: the team has no ${id}, ${what} (add "${id}": {} to roles, then a6g register)`);
  if (wholeJourneys && harnessJourneys === "optional")
    warnings.push('journeys.whole: harness.journeys is "optional", so a journey closes without the test each of its states is meant to have');
  for (const id of ["walker", "architect"])
    if (!wholeJourneys && roles[id]) warnings.push(`roles.${id}: works only where journeys are whole: set "journeys": { "whole": true }`);
  const releaseIn = object(input.release, "release", ["maxTasks"]) ?? {};
  const maxTasks = whole(releaseIn.maxTasks, "release.maxTasks", 1) ?? null;
  const securityIn = object(input.security, "security", ["audit", "paths", "builtIn"]) ?? {};
  const securityAudit = flag(securityIn.audit, "security.audit") ?? true;
  const securityPaths = list(securityIn.paths, "security.paths", regex) ?? [];
  const securityBuiltIn = flag(securityIn.builtIn, "security.builtIn") ?? true;
  if ((securityIn.paths !== undefined || securityIn.builtIn !== undefined) && !roles["security-reviewer"])
    warnings.push(
      `security.${securityIn.paths !== undefined ? "paths" : "builtIn"}: the team has no security reviewer, so no merge waits for one (add "security-reviewer": { "limit": 1 } to roles, then a6g register)`
    );

  const team: Team = {
    raw,
    home,
    name,
    // "" is the name, like leaving it out.
    title: input.title === "" ? name : (text(input.title, "title") ?? name),
    owner: typeof input.owner === "string" ? input.owner : null,
    factory,
    branch,
    base,
    protectedBranches,
    push,
    board,
    mode: mode === "cycles" ? "cycles" : "finish",
    tasks: { store: store === "mongo" ? "mongo" : "files", database, lead },
    priorities: { weights },
    // Without an approver on the team, proposals wait for the operator whatever the mode says (warned below).
    approval: {
      mode: approvalMode === "operator" || approvalMode === "full" ? approvalMode : "thresholds",
      maxSize: typeof maxSize === "string" && Object.hasOwn(SIZES, maxSize) ? (maxSize as Size) : "M",
      findings: findings === "approver" ? "approver" : "planner",
      stakeholders: stakeholders === "screened" ? "screened" : "operator",
    },
    operator: { technical, designCheckIn: designCheckIn && technical },
    ditto,
    critical: list(input.critical, "critical", regex) ?? [],
    hosts:
      list(input.hosts, "hosts", (value, where) =>
        typeof value === "string" && /^(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(value)
          ? value.toLowerCase()
          : bad(where, "a host, such as api.example.com or *.example.com")
      ) ?? [],
    branchPrefix: prefix,
    roles,
    review: {
      // A scaffolder's harness decides what the team's checks can see, so its branches are reviewed like a builder's.
      required: list(review.required, "review.required", role) ?? (roles["scaffolder"] ? ["builder", "scaffolder"] : ["builder"]),
      removedPattern,
      maxRounds: whole(review.maxRounds, "review.maxRounds", 1) ?? 3,
    },
    gate: { full, quick, concurrency: whole(gate.concurrency, "gate.concurrency", 1) ?? 2 },
    environment: {
      script: textOrNull(environment.script, "environment.script") ?? null,
      health:
        list(environment.health, "environment.health", (url, where) =>
          typeof url === "string" && HEALTH.test(url) ? url : bad(where, "a URL (http://…), or any:<url> to accept any answer")
        ) ?? [],
      needsDocker: flag(environment.needsDocker, "environment.needsDocker") ?? false,
    },
    vars,
    afterMerge: textOrNull(input.afterMerge, "afterMerge") ?? null,
    finish,
    // Left out or null: the finish command with done→status. "": none, as 0.2.0 read it.
    progress: input.progress === "" ? null : (textOrNull(input.progress, "progress") ?? (finish ? finish.replace(/\bdone$/, "status") : null)),
    pages,
    harness: { journeys: harnessJourneys, lane: harnessLane },
    journeys: { whole: wholeJourneys },
    release: { maxTasks },
    security: { audit: securityAudit, paths: securityPaths, builtIn: securityBuiltIn },
    policies,
    never,
    commandOwners,
    context,
    docs: list(input.docs, "docs", text) ?? [".a6g/brief.md", ".a6g/notes.md"],
    polishRounds: whole(input.polishRounds, "polishRounds", 0) ?? 1,
    worktreeSetup: textOrNull(input.worktreeSetup, "worktreeSetup") ?? null,
    watchdog: {
      tickEveryMin: duration(watchdog.tickEvery, "watchdog.tickEvery", 10),
      stuckAfterMin: duration(watchdog.stuckAfter, "watchdog.stuckAfter", 45),
      pruneAfterMin: duration(watchdog.pruneAfter, "watchdog.pruneAfter", 60),
      doneTickEveryMin: duration(watchdog.doneTickEvery, "watchdog.doneTickEvery", 1440),
    },
    contact: {
      mode: contactMode === "priority" ? "priority" : "digest",
      everyMin: duration(contact.every, "contact.every", DEFAULT_CONTACT.everyMin),
    },
    protect: list(input.protect, "protect", regex) ?? [],
    isolation: isolation === "user" ? "user" : "strict",
    startPrompt: textOrNull(input.startPrompt, "startPrompt") ?? null,
    legacyInstances,
  };
  if (team.tasks.store === "mongo" && team.tasks.lead && !push)
    problems.push('push: a team on several machines (tasks.lead) shares its code through a remote; set push, such as {"remote": "origin"}');
  // The lead pushes the integration branch after every merge; another branch pushed beside it would hold nothing new.
  if (team.tasks.store === "mongo" && team.tasks.lead && push && push.branch !== branch)
    problems.push(`push.branch: a team on several machines pushes its integration branch, ${branch}, after every merge; leave push.branch out`);
  if (push && push.branch && protectedBranches.includes(push.branch))
    problems.push(`push.branch: ${push.branch} is protected (protectedBranches); the planner pushes only the team's branch`);
  if (push?.pullRequest && push.pullRequest === push.branch)
    problems.push(`push.pullRequest: ${push.pullRequest} is the branch the planner pushes; name the branch you promote into, such as main`);
  if (team.operator.designCheckIn && !roles["scaffolder"])
    warnings.push("operator.designCheckIn: the foundation is the scaffolder's to build, and this team has none; add a scaffolder to roles");
  if (team.operator.designCheckIn && board.type !== "tasks")
    warnings.push(
      'operator.designCheckIn: the check-in is a task in the factory\'s task graph (board "tasks"); on a GitHub board none is filed, so nothing is held'
    );
  // A team without an approver: its proposals wait for the operator, whatever the mode (said only when it was asked for).
  if (team.approval.mode !== "operator" && !roles["approver"]) team.approval.mode = "operator";
  if (approvalIn.mode !== undefined && approvalIn.mode !== "operator" && !roles["approver"])
    warnings.push(`approval.mode: ${String(approvalIn.mode)} needs an approver in roles; until there is one, proposals wait for you (a6g task approve)`);
  if (!team.finish && team.mode === "finish") warnings.push("finish: no finish command, so the team can't tell when it's done");
  if (!team.gate.full) warnings.push("gate.full: no gate, so merges aren't checked");
  if (!team.owner) warnings.push("owner: nobody to email when the team is done or needs a decision");
  return { team, problems, warnings };
}

// Each of the team's roles and the model it starts on.
export const modelsOf = (team: Pick<Team, "roles">): Record<string, string> =>
  Object.fromEntries(Object.entries(team.roles).map(([role, lane]) => [role, lane.model]));

// One T3 provider instance per role; its id carries the team and the role.
export const instanceId = (team: Pick<Team, "name">, role: string): string => `a6g-${team.name}-${role}`;
// Every instance a role's members may run on: its own, and those it had under older names (team.json legacyInstances).
export const instancesOf = (team: Pick<Team, "name" | "legacyInstances">, role: string): string[] => [
  instanceId(team, role),
  ...Object.entries(team.legacyInstances ?? {})
    .filter(([, r]) => r === role)
    .map(([id]) => id),
];
// Own properties only: an instance named "constructor" is no role.
export function roleForInstance(team: Team, id: string): string | null {
  for (const role of Object.keys(team.roles)) if (instanceId(team, role) === id) return role;
  const legacy = Object.hasOwn(team.legacyInstances, id) ? team.legacyInstances[id] : undefined;
  return typeof legacy === "string" && Object.hasOwn(team.roles, legacy) ? legacy : null;
}

// Claude Code reports a plugin agent as "a6g:<role>".
export const roleOfAgent = (agentType: string | undefined): string => (agentType ?? "").replace(/^a6g:/, "");

export function laneAllows(team: Team, role: string, rel: string): boolean {
  const lane = team.roles[role];
  if (!lane) return false;
  if (lane.deny.some((rule) => new RegExp(rule).test(rel))) return false;
  return lane.write.some((rule) => rule === "*" || new RegExp(rule).test(rel));
}

export function roleForBranch(team: Team, branch: string): string | null {
  for (const [role, lane] of Object.entries(team.roles)) if (lane.branch && new RegExp(lane.branch).test(branch)) return role;
  return null;
}

// The factory's own files: the team's sources (.a6g/), and Claude Code's project configuration (.claude/ and
// .mcp.json: settings, hooks, agents, skills, commands), which would change how the agents themselves run.
export const FACTORY_PATH = /^\.a6g\/|^\.claude(\/|$)|^\.mcp\.json$/;

// Whether a path is one of them, as the disk takes its name.
export const factoryPath = (path: string): boolean => FACTORY_PATH.test(onDisk(path));

// Only a lane rule that names a factory path itself opens it (the planner's "^\.a6g/lessons\.md$"); a broad rule
// that happens to match one ("\.json$") doesn't.
const NAMES_FACTORY_PATH = /^\^\\?\.(?:a6g\/|claude\/|mcp\\?\.json)/;
export function factoryWrite(team: Team, role: string, rel: string): boolean {
  if (!factoryPath(rel)) return false;
  return !(team.roles[role]?.write ?? []).some((rule) => NAMES_FACTORY_PATH.test(rule) && new RegExp(rule).test(rel));
}
