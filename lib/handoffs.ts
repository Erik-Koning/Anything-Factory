// A team's map of its hand-offs: every point where work passes from one hand to the next, and who acts there: the
// factory's code, by a rule, or someone's judgment (the planner, the approver, the operator). With it, a team's own
// checks, schedules and steps. The map is layered: a pack (templates/packs/, `classic` unless the file says another),
// what the operator's organisation sets, then the team's own .a6g/handoffs.json, each holding only what it changes.
// It's the operator's file: the guard lets no agent write it (Article 12).
//
// The file chooses from the events, actions and conditions named here, each of which is code with tests. A step brings
// a command of the team's own, but one that can only report (lib/steps.ts): it can't merge, approve or start anyone.
// And no map switches off a floor: what must hold before anything merges (FLOORS) is the merge queue's and the
// guard's, whoever asks. lib/dispatch.ts works out what the map makes due; lib/dispatcher.ts does it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TeamError, type Team } from "./config.ts";
import { textIn } from "./inside.ts";
import { inForce, type Layer as SettingLayer, stricterOf } from "./layers.ts";
import { FACTORY_ROOT, handoffsFile } from "./paths.ts";
import { releaseLayer } from "./release/layer.ts";
import { everyProblem, everyWords } from "./tasks/map-own.ts";
import { type Kind, KINDS, type Risk, RISKS, type Severity, SEVERITIES } from "./tasks/model.ts";
import { hash } from "./util.ts";

export { everyMinutes, everyWords } from "./tasks/map-own.ts";
export { handoffsFile };
export const PACKS_DIR = join(FACTORY_ROOT, "templates", "packs");
export const packNames = (): string[] =>
  readdirSync(PACKS_DIR)
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.replace(/\.json$/, ""));

// Where work stands. All are task statuses but "merging": approved by its reviewers, and in the merge queue. They're
// the same for every team: the stores, the metrics and the web app read them, and a check before one gives a team the
// control a stage of its own would.
export const STAGES = ["triage", "proposed", "approved", "building", "review", "merging", "done"] as const;
export type Stage = (typeof STAGES)[number];

export const DECIDERS = ["code", "planner", "approver", "operator"] as const;
export type Decider = (typeof DECIDERS)[number];

// off: the planner does every hand-off itself, whatever the map marks as code's. shadow: it still does, and code writes
// down what it would have done. half: code takes the odd-numbered tasks. on: code takes them all.
export const MODES = ["off", "shadow", "half", "on"] as const;
export type Mode = (typeof MODES)[number];
// Whether the watchdog wakes the planner on every tick, or only when something changed or waits for it.
export const TICKS = ["all", "quiet"] as const;
export type Ticks = (typeof TICKS)[number];

// What a condition can look at. A task's risk is the reviewer's word, so it isn't known before a review.
export interface Condition {
  kind?: Kind[];
  severity?: Severity[];
  area?: string[];
  path?: string[];
  risk?: Risk[];
  ui?: boolean;
}
const FACTS = ["kind", "severity", "area", "path", "risk", "ui"] as const;
type Fact = (typeof FACTS)[number];
const PLANNED: readonly Fact[] = ["kind", "severity", "area", "path"];
const BUILT: readonly Fact[] = [...PLANNED, "ui"];
const REVIEWED: readonly Fact[] = [...BUILT, "risk"];

interface EventSpec {
  // In the operator's words, after "when".
  says: string;
  // Who may act on it. One whose list leaves code out needs judgment, whatever a team's file says; one with code alone
  // is built into the factory, and stays code's.
  by: readonly Decider[];
  knows: readonly Fact[];
}
const JUDGED: readonly Decider[] = ["planner"];
const EITHER: readonly Decider[] = ["code", "planner"];
const FACTORY: readonly Decider[] = ["code"];
const PERSON: readonly Decider[] = ["operator"];

// What the factory can see happen, in the order a task lives (docs/plans/parity.md lists who did each before the map).
export const EVENTS: Record<string, EventSpec> = {
  "request.added": { says: "a stakeholder's request arrives", by: JUDGED, knows: [] },
  "task.suggested": { says: "a person suggests a task on the web app", by: JUDGED, knows: PLANNED },
  "task.added": { says: "a finding or an idea arrives", by: JUDGED, knows: PLANNED },
  "research.ready": { says: "approved research needs someone", by: JUDGED, knows: PLANNED },
  "ideas.low": { says: "fewer ideas wait than the team's minimum", by: EITHER, knows: [] },
  "work.arrived": { says: "work arrives while the team is idle or finished", by: FACTORY, knows: [] },
  "direction.due": { says: "a look at where the product goes next is due", by: JUDGED, knows: [] },
  "direction.answered": { says: "you accept a new direction", by: FACTORY, knows: [] },
  "feature.unread": { says: "a feature is proposed and the business lead hasn't read it", by: EITHER, knows: PLANNED },
  "proposals.waiting": { says: "proposals wait for the approver", by: EITHER, knows: [] },
  "task.proposed": { says: "work is proposed", by: ["approver", "operator"], knows: PLANNED },
  "task.researching": { says: "the approver sends a proposal back with a question", by: JUDGED, knows: PLANNED },
  "council.wanted": { says: "a question needs the council", by: JUDGED, knows: PLANNED },
  "council.opened": { says: "a council opens", by: EITHER, knows: PLANNED },
  "council.scored": { says: "every seat of a council has scored, or is late", by: JUDGED, knows: PLANNED },
  "question.raised": { says: "the team asks you something", by: PERSON, knows: PLANNED },
  "question.answered": { says: "you answer", by: FACTORY, knows: PLANNED },
  "decision.overturned": { says: "you overturn a decision the team took", by: JUDGED, knows: [] },
  "stream.wanted": { says: "approved work is marked for a thinking stream", by: EITHER, knows: PLANNED },
  "stream.concept": { says: "a thinking stream's concept is in", by: JUDGED, knows: PLANNED },
  "design.ready": { says: "a new project's foundation is ready to agree", by: PERSON, knows: [] },
  "task.ready": { says: "approved work is free to start and a place is open", by: EITHER, knows: PLANNED },
  "lease.expired": { says: "a member's claim runs out", by: FACTORY, knows: PLANNED },
  "member.stopped": { says: "a member stops without finishing what it was started for", by: JUDGED, knows: PLANNED },
  "member.waiting": { says: "a member waits on a person", by: FACTORY, knows: [] },
  "member.quiet": { says: "a member goes quiet", by: FACTORY, knows: [] },
  "task.submitted": { says: "a task is handed in", by: EITHER, knows: BUILT },
  "security.needed": { says: "a change needs the security reviewer", by: EITHER, knows: BUILT },
  "review.changes": { says: "a reviewer asks for changes", by: EITHER, knows: BUILT },
  "rounds.spent": { says: "a task reaches its limit of review rounds", by: JUDGED, knows: BUILT },
  "verdicts.passed": { says: "every approval it needs holds on the same commit", by: EITHER, knows: REVIEWED },
  "merge.conflict": { says: "a merge conflicts", by: EITHER, knows: REVIEWED },
  "task.rebased": { says: "a rebased branch comes back with its change untouched", by: EITHER, knows: REVIEWED },
  "merge.timedout": { says: "a merge times out behind others", by: EITHER, knows: REVIEWED },
  "merge.refused": { says: "the merge queue refuses a branch for any other reason", by: JUDGED, knows: REVIEWED },
  "merge.weaker": { says: "a branch checks less than before", by: PERSON, knows: REVIEWED },
  "merge.landed": { says: "a merge lands", by: EITHER, knows: REVIEWED },
  "checks.failed": { says: "the checks after a merge find something", by: FACTORY, knows: [] },
  "test.flaky": { says: "a test passes only on its retry", by: FACTORY, knows: [] },
  "wait.over": { says: "what a task waited on is done", by: FACTORY, knows: PLANNED },
  "journey.due": { says: "a journey's tasks are done", by: EITHER, knows: PLANNED },
  "journey.unwalked": { says: "a journey's specs pass, and it still needs a clean walk", by: EITHER, knows: PLANNED },
  "journey.proven": { says: "a journey's specs pass in a recorded run", by: FACTORY, knows: PLANNED },
  "cycle.due": { says: "a cycle's work is done", by: JUDGED, knows: [] },
  "finish.holds": { says: "the finish line holds", by: JUDGED, knows: [] },
};
// What only a team whose operator says how its app reaches people has (.a6g/release.json). Its hand-offs come from there
// (lib/release/layer.ts) and not from a pack, so every other team's map stays word for word what it was.
export const RELEASE_EVENTS: Record<string, EventSpec> = {
  "preview.wanted": { says: "a branch in review, or a cycle, has no preview yet", by: FACTORY, knows: BUILT },
  "preview.over": { says: "a preview's branch is merged or dropped", by: FACTORY, knows: [] },
  "fault.new": { says: "something goes wrong in the live app", by: EITHER, knows: [] },
};
export const eventOf = (on: string): EventSpec | undefined =>
  Object.hasOwn(EVENTS, on) ? EVENTS[on] : Object.hasOwn(RELEASE_EVENTS, on) ? RELEASE_EVENTS[on] : undefined;
// What an event is for: the action its work needs done, whatever else a team's map adds beside it.
export const MAIN: Record<string, string> = {
  "task.ready": "start claimant",
  "review.changes": "start claimant",
  "merge.conflict": "start claimant",
  "task.submitted": "start reviewer",
  "security.needed": "start security-reviewer",
  "verdicts.passed": "queue merge",
  "task.rebased": "queue merge",
  "merge.timedout": "queue merge",
  "merge.landed": "log",
  "merge.refused": "decide",
  "member.stopped": "decide",
  "proposals.waiting": "start approver",
  "feature.unread": "start business-lead",
  "ideas.low": "start innovator",
  "council.opened": "start councillor",
  "stream.wanted": "start innovator",
  "journey.due": "start ux-specialist",
  "journey.unwalked": "start walker",
  "preview.wanted": "make preview",
  "preview.over": "remove preview",
  "fault.new": "start responder",
};
// Whether a hand-off does what its event is for, which only one of them does (handoffProblems): one that only adds
// something, a message say, leaves nothing undone where it doesn't apply.
export const isMain = (h: Pick<Handoff, "on" | "do">): boolean => h.do.includes(MAIN[h.on] ?? "");
// Whether a hand-off is the factory's own and not a team's to change.
export const builtIn = (event: string): boolean => eventOf(event)?.by === FACTORY;
// Whether what a pack says follows an event is done from the map (lib/dispatch.ts owed). The rest is done without it:
// the factory's own by the command that sees them happen, and what takes judgment by whoever judges, as their own
// instructions say. A hand-off a team adds beside one of those is followed like any other.
const followed = (event: string): boolean =>
  Object.hasOwn(RELEASE_EVENTS, event) ||
  (eventOf(event)?.by === EITHER && Object.hasOwn(MAIN, event)) ||
  ["merge.refused", "member.stopped"].includes(event);
// What leaves no mark that code could act on, for a hand-off a team would add.
const UNSEEN: Record<string, string> = {
  "work.arrived": "a team at rest starts nothing until the watchdog has woken its planner, and nothing else is kept of it",
};

// What can be done about an event, but for the two that name something: "start <role>" and "run <step>". `on`: the
// events it answers (any the map may give to code, without one).
export const ACTIONS: Record<string, { says: string; on?: readonly string[] }> = {
  decide: { says: "judge it" },
  "start claimant": {
    says: "start the builder, tester or scaffolder whose work it is",
    on: ["task.ready", "review.changes", "merge.conflict"],
  },
  "queue merge": { says: "put it in the merge queue", on: ["verdicts.passed", "task.rebased", "merge.timedout"] },
  log: { says: "write it in the team's log" },
  notify: { says: "send you a message" },
  "tell planner": { says: "tell the planner" },
  // The factory's own, which no other event takes.
  "wake planner": { says: "wake the planner", on: ["work.arrived"] },
  "write it": { says: "write it into the direction", on: ["direction.answered"] },
  "move it": { says: "move the task on", on: ["question.answered", "wait.over"] },
  "free it": { says: "free the task for another member", on: ["lease.expired"] },
  "file it": { says: "file it as a task", on: ["checks.failed", "test.flaky"] },
  "close it": { says: "close it", on: ["journey.proven"] },
  "make preview": { says: "put it up as a preview", on: ["preview.wanted"] },
  "remove preview": { says: "take it down", on: ["preview.over"] },
  // On a schedule only.
  collect: { says: "read what came back from the live app", on: [] },
  "rehearse restore": { says: "restore a backup into a throwaway place, and look at it", on: [] },
  "rehearse rollback": { says: "take a preview forward a version and back", on: [] },
  "file flags": { says: "file the feature flags that are past their day", on: [] },
  "file updates": { says: "file the package updates that are due, with what they break", on: [] },
  "file dead code": { says: "file the source files that nothing uses", on: [] },
};
// Looking after what's built (lib/flags.ts, lib/updates.ts, lib/dead-code.ts): each files work, and does none.
const UPKEEP: readonly string[] = ["file flags", "file updates", "file dead code"];
// The factory's own jobs (lib/release/jobs.ts): each runs by itself, as a team's step does.
export const JOBS: readonly string[] = ["make preview", "remove preview", "collect", "rehearse restore", "rehearse rollback", ...UPKEEP];
const SCHEDULED: readonly string[] = ["notify", "tell planner", ...JOBS.filter((job) => !ACTIONS[job]?.on?.length)];
// What goes on for a team that's at rest, its app finished and in use: nothing here starts a member, or finds it work.
export const AT_REST: readonly string[] = JOBS.filter((job) => job !== "make preview" && !UPKEEP.includes(job));
// And what goes on for one its operator paused, whose app people still use: what somebody would miss. It costs no member,
// and puts nothing anywhere, not even a rehearsal's preview.
export const WHILE_PAUSED: readonly string[] = ["remove preview", "collect"];
// The roles that are started one way only, or never by a hand-off: the planner is the watchdog's to start, and the
// claimants go through their claim ("start claimant") so a start never outruns the graph.
const NEVER_STARTED = ["planner", "builder", "tester", "scaffolder"];
export const startOf = (action: string): string | null => /^start ([a-z][a-z0-9-]*)$/.exec(action)?.[1] ?? null;
export const stepOf = (action: string): string | null => /^run ([a-z][a-z0-9-]*)$/.exec(action)?.[1] ?? null;
export const askOf = (action: string): string | null => (action === "ask operator" ? "operator" : null);
export const actionWords = (action: string): string => {
  const [role, step, who] = [startOf(action), stepOf(action), askOf(action)];
  if (ACTIONS[action]) return ACTIONS[action].says;
  if (role) return `start the ${role.replaceAll("-", " ")}`;
  if (step) return `run the team's ${step} step`;
  return who ? "ask you" : action;
};

// What no map changes, as the diagram says it.
export const FLOORS = [
  "A reviewer approves the exact commit that merges",
  "Changes to security paths pass the security reviewer too",
  "The merge queue runs the full gate on the merged result",
  "Role limits, the budget's pace, holds and your pause always apply",
  "Code never approves a proposal or answers a question for you",
];

export interface Handoff {
  title: string;
  from: Stage;
  to: Stage;
  on: string;
  do: string[];
  by: Decider;
  // Only the work this describes (every condition holds; any value in a list will do).
  when?: Condition;
  // Work the planner takes instead, though the hand-off is code's: it's enough that one condition holds.
  unless?: Condition;
  // Code tries again each minute; the planner hears once it has tried this long, or this often.
  wakeAfterMin?: number;
  wakeAfterTries?: number;
  // Added to what a member started by it is told.
  brief?: string;
  note?: string;
}
// Something of the team's own that must hold on an exact commit before it merges, or on a proposal as it's written
// before it's approved.
export const CHECK_BEFORE = ["approved", "merging"] as const;
export interface Check {
  title: string;
  before: (typeof CHECK_BEFORE)[number];
  // One thing: "run <step>", "start <role>" (which records its verdict) or "ask operator".
  do: string[];
  when?: Condition;
  brief?: string;
  note?: string;
}
// A hand-off set off by time.
export interface Schedule {
  title: string;
  // 30m, 6h, day, week, cycle, or "10 merges".
  every: string;
  do: string[];
  by: "code" | "planner";
  brief?: string;
  note?: string;
}
// A command of the team's own (lib/steps.ts): what it runs, in a throwaway checkout, and what it may give.
export const STEP_GIVES = ["check", "findings", "note"] as const;
export interface Step {
  run: string;
  gives: (typeof STEP_GIVES)[number];
  timeLimitMin: number;
  // The hosts it may reach; none without them.
  network: string[];
  note?: string;
}

export interface Handoffs {
  mode: Mode;
  ticks: Ticks;
  handoffs: Record<string, Handoff>;
  checks: Record<string, Check>;
  schedules: Record<string, Schedule>;
  steps: Record<string, Step>;
  // The pack it starts from, and that pack's own hash, which a team's file may pin.
  pack: { name: string; version: number; hash: string };
  // Which entries the team's own file changed or added ("merge", "checks.finance").
  changed: string[];
  // The hand-offs that neither its pack nor its release.json has: the team's own, or its organisation's.
  own: string[];
  // Which layer last set each value: "handoffs.merge.by" → "flow", "organisation" or "team".
  from: Record<string, string>;
  // This map's own hash: what everything done under it is recorded with.
  hash: string;
}

const SECTIONS = ["handoffs", "checks", "schedules", "steps"] as const;
type Section = (typeof SECTIONS)[number];
type Loose = Record<string, unknown>;
const isObject = (value: unknown): value is Loose => typeof value === "object" && value !== null && !Array.isArray(value);
const oneOf = (values: readonly string[]): string => values.map((value) => `"${value}"`).join(", ");
const ID = /^[a-z][a-z0-9-]{0,39}$/;
const KEYS: Record<Section, readonly string[]> = {
  handoffs: ["title", "from", "to", "on", "do", "by", "when", "unless", "wakeAfterMin", "wakeAfterTries", "brief", "note"],
  checks: ["title", "before", "do", "when", "brief", "note"],
  schedules: ["title", "every", "do", "by", "brief", "note"],
  steps: ["run", "gives", "timeLimitMin", "network", "note"],
};
const TOP = ["$schema", "extends", "pin", "mode", "ticks", ...SECTIONS];
const PACK_TOP = [...TOP, "title", "for", "version"];
const HOST = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

function conditionProblems(at: string, value: unknown, knows: readonly Fact[], when: string): string[] {
  if (!isObject(value)) return [`${at}: an object, such as {"risk": ["high"]}`];
  const known: Partial<Record<Fact, readonly string[]>> = { kind: KINDS, severity: SEVERITIES, risk: RISKS };
  if (!Object.keys(value).length) return [`${at}: at least one of ${FACTS.join(", ")}`];
  return Object.entries(value).flatMap(([key, given]) => {
    const fact = key as Fact;
    if (!FACTS.includes(fact)) return [`${at}.${key}: not a condition (${FACTS.join(", ")})`];
    if (!knows.includes(fact)) return [`${at}.${key}: not known when ${when}`];
    if (fact === "ui") return typeof given === "boolean" ? [] : [`${at}.ui: true or false`];
    if (!Array.isArray(given) || !given.length || given.some((item) => typeof item !== "string" || !item)) return [`${at}.${key}: a list of names`];
    const wrong = (given as string[]).filter((item) => known[fact] && !known[fact].includes(item));
    return wrong.length ? [`${at}.${key}: ${oneOf(wrong)}, where it takes ${oneOf(known[fact] ?? [])}`] : [];
  });
}

type Known = { roles: Team["roles"] | null; steps: Record<string, Loose> };
// Whether "start <role>" or "run <step>" names something the team has, and something that may be used so.
function namedProblem(action: string, { roles, steps }: Known, gives: readonly string[]): string | null {
  const role = startOf(action);
  if (role) {
    if (role === "claimant") return null;
    if (NEVER_STARTED.includes(role))
      return role === "planner" ? `the watchdog starts the planner` : `a ${role} takes its work from the graph: "start claimant" starts it`;
    if (roles && !roles[role]) return `this team has no ${role} (team.json roles)`;
    return roles?.[role]?.base === "writes"
      ? `the ${role} takes the tasks meant for it from the graph: "start claimant" starts it (a6g task edit <id> --role ${role})`
      : null;
  }
  const step = stepOf(action);
  if (!step) return `${JSON.stringify(action)} isn't an action (${oneOf([...Object.keys(ACTIONS), "start <role>", "run <step>"])})`;
  const found = steps[step];
  if (!found) return `there's no step "${step}" (steps.${step})`;
  return gives.includes(String(found["gives"])) ? null : `the step "${step}" gives ${String(found["gives"])}, and this needs ${gives.join(" or ")}`;
}

// What a check or a schedule of this team's may do, as the web app offers it: its steps and roles, and what's the factory's.
export function mayDo({ steps }: Pick<Handoffs, "steps">, roles: Team["roles"]): Record<Check["before"] | "schedule", string[]> {
  const known: Known = { roles, steps: steps as unknown as Record<string, Loose> };
  const named = (does: string[], gives: readonly string[]): string[] => does.filter((action) => !namedProblem(action, known, gives));
  const starts = named(
    Object.keys(roles).map((role) => `start ${role}`),
    []
  );
  const runs = Object.keys(steps).map((step) => `run ${step}`);
  return {
    approved: ["ask operator", ...starts],
    merging: ["ask operator", ...named(runs, ["check"]), ...starts],
    schedule: ["notify", "tell planner", ...named(runs, ["findings", "note"]), ...starts, ...UPKEEP],
  };
}

function shared(section: Section, at: string, entry: Loose): string[] {
  const problems = Object.keys(entry)
    .filter((key) => !KEYS[section].includes(key))
    .map((key) => `${at}.${key}: not a setting (${KEYS[section].join(", ")})`);
  if (section !== "steps" && (typeof entry["title"] !== "string" || !entry["title"].trim())) problems.push(`${at}.title: a few words for the diagram`);
  for (const key of ["note", "brief"])
    if (entry[key] !== undefined && (typeof entry[key] !== "string" || !entry[key].trim() || entry[key].length > 2000))
      problems.push(`${at}.${key}: text, 2,000 characters at most`);
  if (section !== "steps" && (!Array.isArray(entry["do"]) || !entry["do"].length || entry["do"].some((item) => typeof item !== "string")))
    problems.push(`${at}.do: a list of actions (${oneOf([...Object.keys(ACTIONS), "start <role>", "run <step>"])})`);
  return problems;
}

// What only code can do: a step's copy, its limits and what it may give are the factory's.
export const codeRuns = (action: string): boolean => stepOf(action) !== null || JOBS.includes(action);
const CODE_RUNS = (action: string): string => `only code can ${JSON.stringify(action)}: "by": "code"`;

function handoffProblems(id: string, h: Loose, known: Known): string[] {
  const at = `handoffs.${id}`;
  const problems = shared("handoffs", at, h);
  for (const key of ["from", "to"]) if (!STAGES.includes(h[key] as Stage)) problems.push(`${at}.${key}: ${oneOf(STAGES)}`);
  for (const key of ["wakeAfterMin", "wakeAfterTries"])
    if (h[key] !== undefined && !(Number.isInteger(h[key]) && (h[key] as number) > 0)) problems.push(`${at}.${key}: a whole number above 0`);
  const event = typeof h["on"] === "string" ? eventOf(h["on"]) : undefined;
  if (!event) return [...problems, `${at}.on: ${oneOf(Object.keys(EVENTS))}`];
  const on = h["on"] as string;
  const by = h["by"] as Decider;
  if (!DECIDERS.includes(by)) problems.push(`${at}.by: ${oneOf(event.by)}`);
  else if (!event.by.includes(by))
    problems.push(
      builtIn(on)
        ? `${at}.by: when ${event.says}, the factory acts by itself, and no map changes that`
        : `${at}.by: when ${event.says}, it takes ${by === "code" ? "judgment, so it can't be code's" : "someone else"} (${oneOf(event.by)})`
    );
  if (Array.isArray(h["do"]))
    for (const item of h["do"] as string[]) {
      const action = Object.hasOwn(ACTIONS, item) ? ACTIONS[item] : undefined;
      const named = action ? null : namedProblem(item, known, ["findings", "note"]);
      if (named) problems.push(`${at}.do: ${named}`);
      else if (action?.on && !action.on.includes(on))
        problems.push(`${at}.do: "${item}" doesn't follow when ${event.says} (it answers ${oneOf(action.on)})`);
      else if (item === "decide" && by === "code") problems.push(`${at}.do: code doesn't judge; name what it does, or give it to the planner`);
      else if (by === "planner" && codeRuns(item)) problems.push(`${at}.do: ${CODE_RUNS(item)}`);
      else if (codeRuns(item) && h["unless"] !== undefined && !Object.hasOwn(MAIN, on))
        problems.push(`${at}.unless: it gives the work to the planner, who can't run a step: say what it's only for with "when"`);
    }
  if (h["when"] !== undefined) problems.push(...conditionProblems(`${at}.when`, h["when"], event.knows, event.says));
  if (h["unless"] !== undefined) problems.push(...conditionProblems(`${at}.unless`, h["unless"], event.knows, event.says));
  return problems;
}

function checkProblems(id: string, c: Loose, known: Known): string[] {
  const at = `checks.${id}`;
  const problems = shared("checks", at, c);
  const before = c["before"] as Check["before"];
  if (!CHECK_BEFORE.includes(before)) problems.push(`${at}.before: ${oneOf(CHECK_BEFORE)}`);
  if (Array.isArray(c["do"])) {
    const list = c["do"] as string[];
    if (list.length !== 1) problems.push(`${at}.do: one thing: "run <step>", "start <role>" or "ask operator"`);
    for (const item of list) {
      if (askOf(item)) continue;
      const named =
        startOf(item) || stepOf(item)
          ? namedProblem(item, known, ["check"])
          : `"${item}" gives no verdict: "run <step>", "start <role>" or "ask operator" does`;
      if (named) problems.push(`${at}.do: ${named}`);
      else if (stepOf(item) && before === "approved") problems.push(`${at}.do: a step runs on a commit, and a proposal has none: start a role, or ask`);
      else if (startOf(item) === "claimant") problems.push(`${at}.do: a member that builds gives no verdict on it`);
    }
  }
  if (c["when"] !== undefined)
    problems.push(
      ...conditionProblems(
        `${at}.when`,
        c["when"],
        before === "approved" ? PLANNED : REVIEWED,
        before === "approved" ? "work is proposed" : "a branch is approved"
      )
    );
  return problems;
}

function scheduleProblems(id: string, s: Loose, known: Known): string[] {
  const at = `schedules.${id}`;
  const problems = shared("schedules", at, s);
  const often = everyProblem(s["every"]);
  if (often) problems.push(`${at}.every: ${often}`);
  if (s["by"] !== "code" && s["by"] !== "planner") problems.push(`${at}.by: "code", "planner"`);
  if (Array.isArray(s["do"]))
    for (const item of s["do"] as string[]) {
      if (item === "decide") {
        if (s["by"] === "code") problems.push(`${at}.do: code doesn't judge; name what it does, or give it to the planner`);
      } else if (s["by"] === "planner" && codeRuns(item)) problems.push(`${at}.do: ${CODE_RUNS(item)}`);
      else if (!SCHEDULED.includes(item)) {
        const named =
          startOf(item) === "claimant"
            ? "a schedule starts no claimant: file the work, and it's claimed in its turn"
            : namedProblem(item, known, ["findings", "note"]);
        if (named) problems.push(`${at}.do: ${named}`);
      }
    }
  return problems;
}

function stepProblems(id: string, s: Loose): string[] {
  const at = `steps.${id}`;
  const problems = shared("steps", at, s);
  if (typeof s["run"] !== "string" || !s["run"].trim()) problems.push(`${at}.run: the command`);
  if (!STEP_GIVES.includes(s["gives"] as Step["gives"])) problems.push(`${at}.gives: ${oneOf(STEP_GIVES)}`);
  const limit = s["timeLimitMin"];
  if (limit !== undefined && !(Number.isInteger(limit) && (limit as number) > 0 && (limit as number) <= 120))
    problems.push(`${at}.timeLimitMin: whole minutes, 120 at most`);
  const network = s["network"];
  if (network !== undefined && (!Array.isArray(network) || network.some((host) => typeof host !== "string" || !HOST.test(host))))
    problems.push(`${at}.network: a list of hosts, like "api.example.com" (none: no network)`);
  return problems;
}

// What a team's file asks for that would never happen. `given`: the hand-offs of its pack and its release.json, before
// the file.
function idleProblems(given: Record<string, Loose>, merged: Record<string, Loose>): string[] {
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  const events = Object.values(merged).map((h) => ({ on: String(h["on"]), do: Array.isArray(h["do"]) ? (h["do"] as string[]) : [], by: h["by"] }));
  return Object.entries(merged).flatMap(([id, h]): string[] => {
    const at = `handoffs.${id}`;
    const was = given[id];
    const on = String(was?.["on"] ?? h["on"]);
    const event = eventOf(on);
    if (!event) return [];
    if (!was) {
      if (!event.by.includes("code") && !event.by.includes("planner"))
        return [
          `${at}.on: when ${event.says}, it's ${event.by.includes("approver") ? "the approver's or yours" : "yours"} alone, and nothing of a map follows it${
            on === "task.proposed" ? ': what a proposal has to pass first is a check ("before": "approved")' : ""
          }`,
        ];
      return UNSEEN[on] ? [`${at}.on: nothing can follow when ${event.says}: ${UNSEEN[on]}`] : [];
    }
    if (!followed(on)) {
      const theirs = ["on", "do", "when", "unless", "wakeAfterMin", "wakeAfterTries", "brief"].filter((key) => !same(h[key], was[key]));
      const who = builtIn(on)
        ? "the factory does this itself"
        : `${event.by.includes("planner") ? "the planner judges this" : "this is judged"} by its own instructions`;
      return theirs.map(
        (key) => `${at}.${key}: when ${event.says}, ${who}, and this would change nothing: add a hand-off of your own for what else should happen`
      );
    }
    const main = MAIN[on] as string;
    if (!(was["do"] as string[]).includes(main) || events.some((e) => e.on === on && e.do.includes(main))) return [];
    if (h["on"] === on && h["by"] !== "code") return [];
    return [
      `${at}.do: when ${event.says}, "${main}" is what has to happen, and nothing here would: keep it ("do": ${JSON.stringify([main, ...(Array.isArray(h["do"]) ? (h["do"] as string[]).filter((item) => h["on"] === on && item !== main) : [])])}), or give it to the planner ("by": "planner")`,
    ];
  });
}

// --- Layers ----------------------------------------------------------------------------------------------------------

interface Layer {
  name: string;
  raw: Loose;
}
export interface PackFile extends Loose {
  title: string;
  for: string;
  version: number;
  extends?: string;
}
export const readPack = (name: string): PackFile => JSON.parse(readFileSync(join(PACKS_DIR, `${name}.json`), "utf8")) as PackFile;
// A pack and the packs under it, the lowest first, and a hash of them all.
export function packLayers(name: string): { layers: Layer[]; version: number; hash: string } {
  const layers: Layer[] = [];
  let version = 1;
  for (let at: string | undefined = name; at;) {
    const pack = readPack(at);
    if (at === name) version = pack.version;
    layers.unshift({ name: at, raw: pack });
    at = pack.extends;
    if (layers.length > 5) throw new Error(`the pack ${name} extends itself`);
  }
  return { layers, version, hash: hash(...layers.map((layer) => JSON.stringify(layer.raw))).slice(0, 12) };
}

// What the map needs of a team. `layers`: what the layers above its file say (lib/config.ts LoadedTeam), whose locks hold
// the map too.
export type OfTeam = Pick<Team, "roles" | "approval"> & { layers?: SettingLayer[] };

// The map a team's file makes of its pack: an entry it names keeps what the file doesn't set, and `null` takes a value
// away. `organisation`: what the operator's organisation sets, between the pack and the team. `release`: what its
// release.json brings (lib/release/layer.ts), over the pack. Every problem is listed; the map is only good with none.
export function resolveHandoffs(
  raw: unknown,
  team: OfTeam | null,
  { organisation = null, release = null }: { organisation?: Loose | null; release?: Loose | null } = {}
): { map: Handoffs; problems: string[] } {
  const problems: string[] = [];
  const file = isObject(raw) ? raw : {};
  if (!isObject(raw)) problems.push("handoffs.json: an object with extends, mode and what differs");
  for (const key of Object.keys(file)) if (!TOP.includes(key)) problems.push(`${key}: not a setting (${TOP.slice(1).join(", ")})`);
  const names = packNames();
  let packName = "classic";
  const wanted = file["extends"] ?? organisation?.["extends"];
  if (wanted !== undefined) {
    if (typeof wanted === "string" && names.includes(wanted)) packName = wanted;
    else problems.push(`extends: ${oneOf(names)}`);
  }
  const pack = packLayers(packName);
  const pin = file["pin"];
  if (pin !== undefined && pin !== pack.hash)
    problems.push(
      `pin: the ${packName} pack has changed since this file pinned it (it's ${pack.hash} now): a6g handoffs try ${packName} plays the team's history against it, and a6g handoffs use ${packName} pins it as it is now`
    );
  const layers: Layer[] = [
    ...pack.layers,
    ...(release ? [{ name: "release.json", raw: release }] : []),
    ...(organisation ? [{ name: "organisation", raw: organisation }] : []),
    { name: "team", raw: file },
  ];

  const from: Record<string, string> = {};
  const merged: Record<Section, Record<string, Loose>> = { handoffs: {}, checks: {}, schedules: {}, steps: {} };
  let mode: unknown = "off";
  let ticks: unknown = "all";
  const changed: string[] = [];
  // The hand-offs as they are before anyone's own file.
  let given: Record<string, Loose> = {};
  for (const { name, raw: layer } of layers) {
    if (layer["mode"] !== undefined) [mode, from["mode"]] = [layer["mode"], name];
    if (layer["ticks"] !== undefined) [ticks, from["ticks"]] = [layer["ticks"], name];
    for (const section of SECTIONS) {
      const entries = layer[section] ?? {};
      if (!isObject(entries)) {
        problems.push(`${section}: an object, by name`);
        continue;
      }
      for (const [id, entry] of Object.entries(entries)) {
        const was = merged[section][id];
        if (!ID.test(id)) problems.push(`${section}.${id}: a name in lower case, digits and hyphens`);
        // Taken away whole: a check, a schedule or a step, but never a hand-off, which someone still has to do.
        else if (entry === null && section !== "handoffs") delete merged[section][id];
        else if (!isObject(entry))
          problems.push(`${section}.${id}: an object${was && section === "handoffs" ? ' (to keep a hand-off from code, {"by": "planner"})' : ""}`);
        else {
          const next: Loose = { ...was };
          for (const [key, value] of Object.entries(entry)) {
            if (value === null) delete next[key];
            else next[key] = value;
            from[`${section}.${id}.${key}`] = name;
          }
          merged[section][id] = next;
        }
        if (name === "team") changed.push(section === "handoffs" ? id : `${section}.${id}`);
      }
    }
    if (name !== "organisation" && name !== "team") given = { ...merged.handoffs };
  }
  if (!MODES.includes(mode as Mode)) problems.push(`mode: ${oneOf(MODES)}`);
  if (!TICKS.includes(ticks as Ticks)) problems.push(`ticks: ${oneOf(TICKS)}`);

  const known: Known = { roles: team ? team.roles : null, steps: merged.steps };
  const theirs = (section: Section, id: string): boolean =>
    Object.keys(from).some((key) => key.startsWith(`${section}.${id}.`) && ["team", "organisation"].includes(from[key] ?? ""));
  const judge: Record<Section, (id: string, entry: Loose) => string[]> = {
    steps: stepProblems,
    handoffs: (id, h) => handoffProblems(id, h, known),
    checks: (id, c) => checkProblems(id, c, known),
    schedules: (id, s) => scheduleProblems(id, s, known),
  };
  for (const section of ["steps", "handoffs", "checks", "schedules"] as const)
    for (const [id, entry] of Object.entries(merged[section])) {
      // A pack's entries for a role this team doesn't have aren't the team's; its own for one is a mistake.
      const roles = Array.isArray(entry["do"]) ? (entry["do"] as unknown[]).map((item) => startOf(String(item))) : [];
      const missing = roles.some((role) => role && role !== "claimant" && known.roles && !known.roles[role]);
      if (missing && !theirs(section, id)) {
        delete merged[section][id];
        continue;
      }
      problems.push(...judge[section](id, entry));
    }

  // Two hand-offs that do the same thing about the same event would do it twice.
  const seen = new Map<string, string>();
  for (const [id, h] of Object.entries(merged.handoffs))
    for (const item of Array.isArray(h["do"]) ? (h["do"] as unknown[]) : []) {
      if (["decide", "log", "notify", "tell planner"].includes(String(item))) continue;
      const key = `${String(h["on"])} ${String(item)}`;
      const other = seen.get(key);
      if (other) problems.push(`handoffs.${id}: "${other}" already does "${String(item)}" then; change that one, so it isn't done twice`);
      else seen.set(key, id);
    }
  problems.push(...idleProblems(given, merged.handoffs));
  // Where the team's rules leave every proposal to the operator, that's who the approval waits for.
  const approve = merged.handoffs["approve"];
  if (approve && team) {
    const who = team.approval.mode === "operator" || !team.roles["approver"] ? "operator" : "approver";
    if (["team", "organisation"].includes(from["handoffs.approve.by"] ?? "") && approve["by"] !== who)
      problems.push(`handoffs.approve.by: who approves is team.json's to say ("approval": {"mode": …}), and there it's the ${who}`);
    approve["by"] = who;
  }
  if (!problems.length) {
    holdHandoffs(merged.handoffs, team?.layers ?? [], from);
    holdSteps(merged.steps, team?.layers ?? [], from);
  }
  for (const step of Object.values(merged.steps)) {
    step["timeLimitMin"] ??= 10;
    step["network"] ??= [];
  }
  const map = {
    mode: mode as Mode,
    ticks: ticks as Ticks,
    ...(merged as unknown as Pick<Handoffs, Section>),
    pack: { name: packName, version: pack.version, hash: pack.hash },
    changed,
    own: Object.keys(merged.handoffs).filter((id) => !given[id]),
    from,
  };
  return { map: { ...map, hash: hash(JSON.stringify([map.mode, map.ticks, ...SECTIONS.map((section) => map[section])])).slice(0, 12) }, problems };
}

// Held to what the layers above the team lock (lib/layers.ts): a lock names one of the classic pack's hand-offs, and
// holds every one in the map that does the same about the same event, whatever the team's file calls it.
function holdHandoffs(handoffs: Record<string, Loose>, layers: readonly SettingLayer[], from: Record<string, string>): void {
  for (const [setting, { lock }] of Object.entries(inForce(layers))) {
    const [group, id = "", part = ""] = setting.split(".");
    if (!lock || group !== "handoffs" || (part !== "by" && part !== "unless")) continue;
    const named = (readPack("classic")["handoffs"] as Record<string, Handoff>)[id];
    if (!named) continue;
    for (const [own, h] of Object.entries(handoffs)) {
      if (own !== id && !(h["on"] === named.on && Array.isArray(h["do"]) && h["do"].some((action) => named.do.includes(String(action))))) continue;
      const held = stricterOf(setting, lock.value, h[part]);
      if (JSON.stringify(held) !== JSON.stringify(h[part])) from[`handoffs.${own}.${part}`] = "organisation";
      h[part] = held;
    }
  }
}

// What a step reaches is what the team may reach at most: a lock on its hosts holds each of its steps too.
function holdSteps(steps: Record<string, Loose>, layers: readonly SettingLayer[], from: Record<string, string>): void {
  const lock = inForce(layers)["hosts"]?.lock;
  if (!lock) return;
  for (const [id, step] of Object.entries(steps)) {
    if (step["network"] === undefined) continue;
    const held = stricterOf("hosts", lock.value, step["network"]);
    if (JSON.stringify(held) !== JSON.stringify(step["network"])) from[`steps.${id}.network`] = "organisation";
    step["network"] = held;
  }
}

export function readHandoffsFile(home: string): unknown {
  const file = handoffsFile(home);
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(textIn(home, file));
  } catch (error) {
    throw new TeamError(file, [`not valid JSON: ${(error as Error).message}`]);
  }
}

export function loadHandoffs(home: string, team: OfTeam & Pick<Team, "policies" | "sandbox">, layers: { organisation?: Loose | null } = {}): Handoffs {
  const { map, problems } = resolveHandoffs(readHandoffsFile(home), team, { ...layers, release: releaseLayer(home, team) });
  if (problems.length) throw new TeamError(handoffsFile(home), problems);
  return map;
}

// Whether code has anything to do on a team with this map: hand-offs of the planner's it may take, or the team's own.
export const codeActs = (map: Handoffs): boolean =>
  map.mode !== "off" ||
  Object.keys(map.checks).length > 0 ||
  Object.values(map.schedules).some((s) => s.by === "code") ||
  Object.values(map.handoffs).some((h) => Object.hasOwn(RELEASE_EVENTS, h.on));
// Whether the planner is ticked only for what waits for it. A pack's own quiet ticks go with the work it gives code, so
// they start when code does (half, on); asked for in the team's file, or its organisation's, they hold whatever the mode.
export const quietTicks = (map: Handoffs): boolean =>
  map.ticks === "quiet" && (map.mode === "half" || map.mode === "on" || ["team", "organisation"].includes(map.from["ticks"] ?? ""));
// Whether anything is worked out from it: what code does, or only what waits for the planner, whose ticks go by that.
export const workedOut = (map: Handoffs): boolean => codeActs(map) || quietTicks(map);

// --- Who takes a piece of work ---------------------------------------------------------------------------------------

export type Facts = { kind?: Kind; severity?: Severity | null; area?: string | null; files?: string[]; risk?: Risk | null; ui?: boolean };
const under = (path: string, prefix: string): boolean => path.startsWith(prefix);
function tests(condition: Condition, facts: Facts): boolean[] {
  const has = <T>(list: T[] | undefined, value: T | null | undefined): boolean[] =>
    list ? [value !== null && value !== undefined && list.includes(value)] : [];
  return [
    ...has(condition.kind, facts.kind),
    ...has(condition.severity, facts.severity),
    ...has(condition.area, facts.area),
    ...has(condition.risk, facts.risk),
    ...(condition.path ? [(facts.files ?? []).some((file) => condition.path?.some((prefix) => under(file, prefix)))] : []),
    ...(condition.ui === undefined ? [] : [Boolean(facts.ui) === condition.ui]),
  ];
}
// A review that gave no risk counts as high, so an exception or a check for risky work never misses one for want of a
// word.
const reviewed = (facts: Facts): Facts => (facts.risk ? facts : { ...facts, risk: "high" });

export interface Route {
  id: string;
  by: Decider;
  do: string[];
  handoff: Handoff;
}
// The hand-offs an event sets off for a piece of work, each with who takes it: the map's word, before its mode. Work that
// a hand-off's `when` leaves out is the planner's, as `unless` makes it: it still needs doing, and would be nobody's.
export function routeOf(map: Handoffs, event: string, given: Facts): Route[] {
  const facts = eventOf(event)?.knows.includes("risk") ? reviewed(given) : given;
  const all = Object.entries(map.handoffs).filter(([, h]) => h.on === event);
  const [taken, left] = [all.filter(([, h]) => fits(h, facts)), all.filter(([, h]) => !fits(h, facts))];
  return [
    ...taken.map(([id, h]): Route => ({
      id,
      by: h.by === "code" && h.unless && tests(h.unless, facts).some(Boolean) ? "planner" : h.by,
      do: h.do,
      handoff: h,
    })),
    ...left.filter(([, h]) => isMain(h)).map(([id, h]): Route => ({ id, by: "planner", do: h.do, handoff: h })),
  ];
}
const fits = (h: Handoff, facts: Facts): boolean => !h.when || tests(h.when, facts).every(Boolean);

// A proposal as it's written: changed, it's checked again.
export const wordsOf = (t: { title: string; body: string; kind: string }): string => hash(t.title, t.body, t.kind).slice(0, 16);

// The team's own checks a piece of work must pass before `before`.
export const checksFor = (map: Pick<Handoffs, "checks">, before: Check["before"], given: Facts): [string, Check][] => {
  const facts = before === "merging" ? reviewed(given) : given;
  return Object.entries(map.checks).filter(([, check]) => check.before === before && (!check.when || tests(check.when, facts).every(Boolean)));
};

// --- In words, and as a diagram --------------------------------------------------------------------------------------

export const WHO: Record<Decider, string> = { code: "Code", planner: "Planner", approver: "Approver", operator: "You" };
export const STAGE_WORDS: Record<Stage, string> = {
  triage: "Came in",
  proposed: "Proposed",
  approved: "Approved",
  building: "Building",
  review: "In review",
  merging: "Merging",
  done: "Done",
};

export function conditionWords(c: Condition): string {
  return [
    c.risk && `${c.risk.join(" or ")} risk`,
    c.severity && `${c.severity.join(" or ")} severity`,
    c.kind && `${c.kind.join(" or ")} work`,
    c.area && `the area ${c.area.join(" or ")}`,
    c.path && `files under ${c.path.join(" or ")}`,
    c.ui !== undefined && (c.ui ? "changes to pages" : "changes to no page"),
  ]
    .filter(Boolean)
    .join(", ");
}
export const exceptionWords = (h: Handoff): string[] => [
  ...(h.when ? [`Only for ${conditionWords(h.when)}${h.by === "code" && isMain(h) ? "; the planner has the rest" : ""}`] : []),
  ...(h.by === "code" && h.unless ? [`Planner takes ${conditionWords(h.unless)}`] : []),
  ...(h.by === "code" && h.wakeAfterMin ? [`Planner told after ${h.wakeAfterMin} min`] : []),
  ...(h.by === "code" && h.wakeAfterTries ? [`Planner told after ${h.wakeAfterTries} tries`] : []),
];
export const checkWords = (c: Check): string =>
  [
    `Before it's ${c.before === "merging" ? "merged" : "approved"}: ${c.do.map(actionWords).join(", ")}`,
    ...(c.when ? [`only for ${conditionWords(c.when)}`] : []),
  ].join(", ");
export const modeWords = (mode: Mode): string =>
  ({
    off: "Off: the planner does all of these today. The map shows what code would take once it's on.",
    shadow: "Shadow: the planner does all of these, and code writes down what it would have done.",
    half: "Half: code takes its hand-offs on odd-numbered tasks, the planner on even ones.",
    on: "On: code takes its hand-offs on every task.",
  })[mode];

// Cards wrap their text and grow to fit it (BetterDiagrams' `wrap`), so rows leave room for four lines.
const CARD = { w: 236, h: 92 };
const COL = CARD.w + 28;
const ROW = CARD.h + 16;
const PAD = 24;
const HEAD = 48;
const LANES: { id: string; label: string; icon: string; by: Decider[]; color: string }[] = [
  { id: "lane-code", label: "Code, by a rule", icon: "code", by: ["code"], color: "#ea580c" },
  { id: "lane-planner", label: "The planner decides", icon: "robot", by: ["planner"], color: "#2563eb" },
  { id: "lane-you", label: "The approver or you decide", icon: "user", by: ["approver", "operator"], color: "#7c3aed" },
];
const CLOCK = { id: "lane-schedules", label: "On a schedule", icon: "clock", color: "#0d9488" };

// The map as a BetterDiagrams document, generated and never edited: a column per stage of a task's life, a lane per who
// acts, and a card per hand-off, with its rule in the card's `data`. Work the planner takes instead of code has a card
// of its own in the planner's lane, joined to the hand-off it comes from. The team's own checks sit with who gives their
// verdict, in the column of the work they hold; its schedules have a lane of their own.
export function handoffsDiagram(map: Handoffs, title: string): Record<string, unknown> {
  const nodes: Record<string, unknown>[] = [];
  const edges: Record<string, unknown>[] = [];
  const x = (stage: Stage): number => PAD + STAGES.indexOf(stage) * COL;
  const width = PAD * 2 + STAGES.length * COL - (COL - CARD.w);
  for (const [i, stage] of STAGES.entries()) {
    nodes.push({ id: `stage-${stage}`, label: STAGE_WORDS[stage], kind: "service", color: "#64748b", x: 40 + x(stage), y: 40, w: CARD.w, h: 48 });
    if (i) edges.push({ id: `flow-${i}`, source: `stage-${STAGES[i - 1]}`, target: `stage-${stage}`, label: "", style: "solid", color: "slate" });
  }
  let y = 128;
  for (const lane of LANES) {
    const used = new Map<Stage, number>();
    const cards: Record<string, unknown>[] = [];
    const place = (id: string, h: Pick<Handoff, "from">, card: Record<string, unknown>): void => {
      const row = used.get(h.from) ?? 0;
      used.set(h.from, row + 1);
      cards.push({
        id,
        kind: "service",
        color: lane.color,
        wrap: true,
        x: x(h.from),
        y: HEAD + row * ROW,
        w: CARD.w,
        h: CARD.h,
        parentId: lane.id,
        ...card,
      });
    };
    // A hand-off with an exception goes last in code's lane and its exception first in the planner's, so the line
    // between them crosses no other card.
    const excepted = ([, h]: [string, Handoff]): number => (h.by === "code" && h.unless ? 1 : 0);
    const order = Object.entries(map.handoffs).sort((a, b) => (lane.id === "lane-code" ? excepted(a) - excepted(b) : excepted(b) - excepted(a)));
    for (const [id, h] of order) {
      const goes = h.to === h.from ? "" : ` → ${STAGE_WORDS[h.to]}`;
      const what = `When ${eventOf(h.on)?.says}${goes}`;
      if (lane.by.includes(h.by))
        place(id, h, {
          label: h.title,
          description: [what, ...exceptionWords(h).filter((line) => !line.startsWith("Planner takes"))].join(". "),
          data: { handoff: id, ...h },
        });
      else if (h.by === "code" && h.unless && lane.id === "lane-planner") {
        place(`${id}-unless`, h, {
          label: `${h.title}, when it's ${conditionWords(h.unless)}`,
          description: "Kept from code by this team's map",
          data: { handoff: id, unless: h.unless },
        });
        edges.push({ id: `unless-${id}`, source: id, target: `${id}-unless`, label: conditionWords(h.unless), style: "dashed", color: "sky" });
      }
    }
    for (const [id, c] of Object.entries(map.checks)) {
      const asks = c.do.some((item) => askOf(item));
      if (lane.id !== (asks ? "lane-you" : "lane-code")) continue;
      const stage: Stage = c.before === "merging" ? "review" : "proposed";
      place(`check-${id}`, { from: stage }, { label: c.title, description: checkWords(c), data: { check: id, ...c } });
    }
    const rows = Math.max(1, ...used.values());
    const h = HEAD + rows * ROW - (ROW - CARD.h) + PAD;
    nodes.push({ id: lane.id, label: lane.label, kind: "group", icon: lane.icon, x: 40, y, w: width, h }, ...cards);
    y += h + 24;
  }
  const schedules = Object.entries(map.schedules);
  if (schedules.length) {
    const rows = Math.ceil(schedules.length / STAGES.length);
    const h = HEAD + rows * ROW - (ROW - CARD.h) + PAD;
    nodes.push({ id: CLOCK.id, label: CLOCK.label, kind: "group", icon: CLOCK.icon, x: 40, y, w: width, h });
    for (const [i, [id, s]] of schedules.entries())
      nodes.push({
        id: `schedule-${id}`,
        kind: "service",
        color: CLOCK.color,
        wrap: true,
        x: PAD + (i % STAGES.length) * COL,
        y: HEAD + Math.floor(i / STAGES.length) * ROW,
        w: CARD.w,
        h: CARD.h,
        parentId: CLOCK.id,
        label: s.title,
        description: `${everyWords(s.every)}: ${s.do.map(actionWords).join(", then ")}. ${s.by === "code" ? "Code" : "The planner"} does it`,
        data: { schedule: id, ...s },
      });
  }
  return { version: 1, meta: { title: `${title}: who does each hand-off`, routing: "orthogonal" }, nodes, edges };
}
