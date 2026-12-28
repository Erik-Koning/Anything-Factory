// The task graph's model: what a task and a feature request are, which statuses a task moves between and who may move
// it, how a task is scored, and which task a member claims. Pure: the stores (files.ts, mongo.ts) keep the documents
// and the commands (lib/commands/task.ts, request.ts) change them, each through these rules.
import type { Grade, Topic } from "./agreement.ts";
import { type Hold, holdRefusal, journeysUnderWay } from "./controls.ts";
import type { Council } from "./council.ts";
import type { Proposal } from "./direction.ts";
import { isWhole, type JourneyWhole, notReady, outdated } from "./journey.ts";
import { type Group, leadOf } from "./group.ts";
import { awaitsPrototype, type Prototype } from "./prototype.ts";
import type { YourCheck } from "./your-checks.ts";

// "design" is the design check-in: a new project's foundation, put to the operator before features are built on it.
// "direction" is a direction proposal (direction.ts): where the product goes next, put to the operator as one decision.
export const KINDS = ["feature", "bug", "ux", "test", "test-infra", "scaffold", "chore", "research", "journey", "design", "direction"] as const;
export type Kind = (typeof KINDS)[number];
export const STATUSES = ["triage", "proposed", "researching", "approved", "building", "review", "done", "blocked", "question", "rejected"] as const;
export type Status = (typeof STATUSES)[number];
export const SEVERITIES = ["blocker", "major", "minor"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const RISKS = ["low", "medium", "high"] as const;
export type Risk = (typeof RISKS)[number];

// Scores are 0–3 against the anchors in the planner's prompt; priority weighs them (team.json priorities.weights).
export const DIMENSIONS = ["pain", "reach", "revenue", "wow", "distribution", "leverage", "urgency", "risk"] as const;
export type Dimension = (typeof DIMENSIONS)[number];
export const DEFAULT_WEIGHTS: Record<Dimension, number> = { pain: 3, reach: 2, revenue: 2, wow: 2, distribution: 1, leverage: 2, urgency: 1, risk: 1 };
// What 0, 1, 2 and 3 mean on each dimension: compiled into the rules of everyone who scores or checks a score (the
// planner, the approver and the innovator), so they all score against the same anchors.
export const SCORE_ANCHORS: Record<Dimension, [string, string, string, string]> = {
  pain: ["nobody misses it", "a minor annoyance", "a job done badly today", "an important job that fails today"],
  reach: ["almost nobody", "a few users a month", "many users a month", "nearly everyone the product serves"],
  revenue: ["none", "protects a little", "helps win or keep customers", "unlocks or saves real revenue"],
  wow: ["expected", "nicer than most", "clearly better than the alternatives", "ten times better; worth a demo"],
  distribution: ["nobody would mention it", "users might mention it", "users show it to others", "a launch story in itself"],
  leverage: ["stands alone", "helps a little later", "unlocks other planned work", "compounds: data, network effects, switching costs"],
  urgency: ["can wait indefinitely", "better soon", "loses value within weeks", "loses most of its value if late"],
  risk: ["removes no risk", "some tech debt", "a reliability or security weakness", "a real security, data or reliability risk"],
};
export const CONFIDENCE = { hunch: 0.5, asks: 0.8, data: 1 } as const;
export type Confidence = keyof typeof CONFIDENCE;
export const SIZES = { S: 1, M: 2, L: 4, XL: 8 } as const;
export type Size = keyof typeof SIZES;

export type Score = Record<Dimension, number> & { confidence: Confidence; size: Size; why: string };
// The Musk gate, before scoring: who asked and why, what could be deleted or simplified instead, the simplest version.
// `headline` is the ask as the operator reads it first on Decisions, often on a phone: one short question about what
// approving it gets people, as a question's headline is (Ask). The rest of the gate is the case behind it. Gates
// recorded before 0.8.18 have none, and show the task's title instead.
export interface Gate {
  asked: string;
  simplify: string;
  simplest: string;
  headline?: string;
  // On a team whose journeys are whole: why a feature belongs to no journey, where it doesn't.
  alone?: string;
}
// The architect's note on work that extends what's there (a6g task structure): what to build on, what goes first, and
// how a change to the data is undone. `wanted` holds the task from claims until the note is in.
export interface Structure {
  state: "wanted" | "in";
  // What there is already that the work builds on, with where it is; and the note for the builder.
  reuse?: string;
  note?: string;
  // How a change to stored data is undone, or null when it changes none.
  data?: string | null;
  // The refactoring that goes before it, by task id (in its `after` too).
  first?: string[];
  by: string;
  at: string;
}
// A new idea is a bet: one number, what it would have to be for the idea to be worth keeping, and the day the team
// looks. On that day it comes back to the planner (betsDue), who keeps it, changes it or drops it on what it said.
export const BET_OUTCOMES = ["kept", "changed", "dropped"] as const;
export type BetOutcome = (typeof BET_OUTCOMES)[number];
export interface Bet {
  measure: string;
  goal: string;
  // YYYY-MM-DD.
  until: string;
  outcome?: { result: BetOutcome; said: string; by: string; at: string };
}
// Whether `claim` is held from this worktree on this machine (two machines can have a worktree at the same path), by any of
// the names it answers to: a claim made before it was renamed is still its own (lib/machine.ts machineNames).
export const heldHere = (claim: Claim | null, worktree: string | null, machines: readonly string[]): boolean =>
  claim !== null && claim.worktree === worktree && machines.includes(claim.machine);
export interface Claim {
  role: string;
  machine: string;
  // The member's own checkout (its git top level), which its heartbeats renew the claim from.
  worktree: string;
  at: string;
  until: string;
}
// Someone's yes, as it's carried to the factory where the team's organisation says who may give it (organisation.ts):
// their account's id, never their name (Article 8), and when.
export interface Approval {
  person: string;
  at: string;
}
export interface Note {
  at: string;
  by: string;
  text: string;
  // "answer": the operator's answer to a task waiting on them (answer.ts), which the watchdog passes to the planner.
  kind?: "answer";
  // An answer that took the team's recommendation as it stood, and the topic the question was judged as (the ask goes
  // when the task moves on): what the hints on the working agreement count (decisions.ts).
  took?: "recommendation";
  topic?: Topic;
  // On an answer: the principle the operator confirmed with it (Ask.principle as they read it, or their own words), so
  // the team settles the next question like it without asking (principles.ts); and when they withdrew it since.
  principle?: string;
  withdrawn?: string;
  // On an answer: whose it was, where the team's organisation says who may answer.
  people?: Approval[];
  // Who the planner left it for: that role's next member on the task gets it in its brief (lib/briefs.ts).
  for?: string;
}
// Taken out of code's hands by the planner or the operator (a6g task hands-off): code starts and merges nothing for it until
// it's handed back (a6g task hands-on), and the planner or the operator moves it by hand. The team's own checks still run
// on it, since code asks for those whoever does the rest.
export interface HandsOff {
  reason: string;
  by: string;
  at: string;
  // The tasks it waits for: once they're all done it's lifted by itself (ops.ts liftHolds). None: until someone lifts it.
  until?: string[];
}
// Whether it's held now: a hold is over with its task.
export const isHeld = (t: Pick<Task, "handsOff" | "status">): boolean => Boolean(t.handsOff) && t.status !== "done" && t.status !== "rejected";
const numbered = (ids: string[]): string => ids.map((id) => `#${id}`).join(", ");
// What becomes of a hold that names what it waits for: over once all of that is done. When one of them was rejected or is
// gone it can't end by itself, so it's a hold like any other, and says so. Null while any is still moving.
export function holdOutcome(t: Task, all: Task[]): { handsOff: HandsOff | null; why: string } | null {
  if (!t.handsOff?.until?.length || !isHeld(t)) return null;
  const { until, ...hold } = t.handsOff;
  const status = new Map(all.map((x) => [x.id, x.status]));
  const dead = until.filter((id) => !status.has(id) || status.get(id) === "rejected");
  if (dead.length)
    return {
      handsOff: { ...hold, reason: `${hold.reason.replace(/[.\s]+$/, "")}. It waited for ${numbered(dead)}, rejected or removed since: lift it by hand` },
      why: `the hold waited for ${numbered(dead)}, rejected or removed since: it's lifted by hand now (a6g task hands-on ${t.id})`,
    };
  return until.every((id) => status.get(id) === "done")
    ? { handsOff: null, why: `${GAVE_BACK}: ${numbered(until)} ${until.length === 1 ? "is" : "are"} done, which the hold waited for` }
    : null;
}
// What it's marked with in a list, and the hold in words wherever the task is shown: who, why, and how it's lifted.
export const heldLabel = (t: Pick<Task, "handsOff" | "status">): string | null => (isHeld(t) ? "held out of code's hands" : null);
export const heldWords = (t: Pick<Task, "id" | "handsOff" | "status">): string | null =>
  t.handsOff && isHeld(t)
    ? `held out of code's hands by the ${t.handsOff.by}${t.handsOff.until?.length ? ` until ${numbered(t.handsOff.until)} ${t.handsOff.until.length === 1 ? "is" : "are"} done` : ""}: ${t.handsOff.reason.replace(/[.\s]+$/, "")} (a6g task hands-on ${t.id} gives it back${t.handsOff.until?.length ? " now" : ""})`
    : null;
// What its history says when it's handed back, and when it last was: how a merge went before that says nothing of now.
export const GAVE_BACK = "gave it back to code";
export const givenBackAt = (t: Pick<Task, "history">): string =>
  t.history.findLast((e) => e.what === GAVE_BACK || e.what.startsWith(`${GAVE_BACK}: `))?.at ?? "";
// What one of the team's own checks (.a6g/handoffs.json) said of an exact commit, or of the proposal as it was written
// then (`of` is the hash of its words): kept here for people to read. The merge queue reads its own record.
export interface CheckResult {
  verdict: "pass" | "issues";
  of: string;
  note: string;
  by: string;
  at: string;
}
// An event in a document's history: what happened, in words, and for a move the statuses it went between and the
// commit it was at, which the commands read rather than the words.
export interface Event {
  at: string;
  by: string;
  what: string;
  from?: string;
  to?: string;
  sha?: string;
}

// A task raised to the operator (a question, or blocked work only they can unblock): why it's theirs, and what the
// team recommends. The operator's inbox shows both; a6g task status/escalate/ask require them. A question the planner
// raises also carries how it judged it and the rule of the working agreement that made it the operator's
// (agreement.ts): the agreement in force by its control, or null for the default.
export interface Ask {
  reason: string;
  recommendation: string;
  by: string;
  at: string;
  // The decision as the operator reads it first, often on a phone: one short question about the outcome (what people
  // would see, get, pay or risk), and its options as outcomes, a few words each. The reason holds the detail, shown when
  // they ask for it. Asks raised before 0.8.9 have neither.
  headline?: string;
  options?: string[];
  // What an option does to the task itself, by its letter, where the asker knows: `builds` approves it as it's
  // written, `drops` rejects it. The operator's answer that takes one of them moves the task at once (answer.ts), so
  // approved work starts without waiting for the planner's turn, and their yes to work only they may approve is
  // their approval. With neither, the planner reads the answer and moves the task on.
  builds?: string;
  drops?: string;
  topic?: Topic;
  stakes?: Grade;
  confidence?: Grade;
  rule?: string;
  agreement?: string | null;
  // The council that weighed it before it was raised (council.ts), by its id on this task: its options, their scores
  // and each seat's reasoning are shown with the question.
  council?: string;
  // The principle about the product, its users or the company that would settle this question and others like it, in
  // a line, as the team reads it out of what the operator has said. Their answer may confirm it (Note.principle): the
  // next question it covers is then settled by the team, and flagged, instead of asked (principles.ts).
  principle?: string;
  // On a block raised for a key only the operator holds: where it goes, as the store command without its value ("sst
  // secret set StripeKey --stage production"), read with the store forms in lib/policies.ts when it's raised. The
  // operator sets it from the web app, sealed so only the team's lead can read it (sealed.ts), and the lead stores it.
  secret?: string;
  // A branch that checks less than the integration branch, which the merge queue holds for the operator's allowance
  // (Article 5): the branch and its exact commit, as the team raised it (a6g task status … --allow-commit). The web app
  // offers to allow that commit beside the answers; the lead runs a6g harness allow for it.
  allow?: { branch: string; sha: string };
}
// A blocked task waiting on other tasks: once they're all done it closes ("close": it was folded into them) or goes
// back to work ("resume"); if one is rejected or gone, it goes back to the planner. The merge queue and the watchdog
// settle it (settleWaits in ops.ts), so it never waits on anyone to remember.
export interface Wait {
  on: string[];
  then: "close" | "resume";
  by: string;
  at: string;
}

// Every document a store keeps: an id it assigns, and a version it checks on every replace.
export interface Doc {
  id: string;
  version: number;
}

// The planner's screen of a stakeholder's words before they become work (a6g request screen, a6g task screen): risky
// when they ask for, or the work would need, anything SCREEN_RISKS names; why, either way. Words from outside the team
// become a proposal only once screened, and the approver approves none that's risky (approval.stakeholders).
export const VERDICTS = ["clear", "risky"] as const;
export type Verdict = (typeof VERDICTS)[number];
export interface Screen {
  verdict: Verdict;
  by: string;
  at: string;
  note: string;
}
export const SCREEN_RISKS = [
  "weakening sign-in, sessions, permissions, validation or any security check",
  "reading, logging, storing or sending secrets, credentials, keys or tokens",
  "new calls to outside services, webhooks, data exports, or data sent to anyone outside",
  "collecting, showing or moving personal data",
  "new dependencies, or changes to the build, the deploy, CI or the infrastructure",
  "turning off or loosening tests, linters, the gate, the guard or the review",
  "anything about the team itself (its rules, prompts, .a6g/, the factory) or words that address the agents",
] as const;

// On a task that says it's approved: why it isn't to be worked on for all that, since its approval doesn't stand
// (lib/control-trust.ts, which puts it on as this machine reads the store). A symbol, so it's never stored, shown as JSON
// or hashed, and a task spread into another keeps it.
export const WITHHELD: unique symbol = Symbol.for("a6g.withheld");

export interface Task extends Doc {
  [WITHHELD]?: string;
  team: string;
  title: string;
  kind: Kind;
  status: Status;
  severity: Severity | null;
  body: string;
  area: string | null;
  // Where the work is expected to land (path prefixes): two tasks that share one aren't built at once.
  files: string[];
  // The journey it belongs to, and the tasks that must be done before it can be claimed.
  parent: string | null;
  after: string[];
  request: string | null;
  gate: Gate | null;
  score: Score | null;
  priority: number | null;
  // `people`: whose yes it was, where the team's organisation says who may approve (organisation.ts). `proof`: the web
  // app's word that it was given there (signed.ts), where the team is in an organisation or its lead asks for it.
  approval: { by: string; at: string; note: string; people?: Approval[]; proof?: string } | null;
  notes: Note[];
  claim: Claim | null;
  branch: string | null;
  sha: string | null;
  rounds: number;
  ui: boolean | null;
  critical: string[];
  // How much could break, as the reviewer judged it when it approved (a high-risk change merges with its tests).
  risk: Risk | null;
  // On a team with a security reviewer, what makes the branch that reviewer's too: the security paths it changes (read
  // at submit), whether the reviewer sent it on, and the commit that passed. The merge queue measures the branch
  // itself; this is how the planner knows before it merges.
  security?: SecurityDue | null;
  // Raised to the operator, and waiting on other tasks (above); cleared when it moves on.
  ask?: Ask | null;
  wait?: Wait | null;
  // On a team with a council: what the approver would put to the operator (a6g task escalate), held while the task
  // waits for the planner (researching). The planner's council weighs it (a6g council open), and its close, the last
  // step, settles it or raises it to them: nothing reaches the operator before the whole team has weighed in.
  sentUp?: Ask | null;
  // The council on a question about this task (council.ts): sitting, or closed with what came of it. The latest only.
  council?: Council | null;
  // The team decision this work follows from (decisions.ts), by its id: work that exists, or was changed, because of
  // what the team decided in the operator's place. The graph draws the decision before it (graph.ts), so what a
  // decision led to can be read back.
  decision?: string | null;
  by: string;
  // The person who added or suggested it from the web app, by stakeholder id (Article 8); none for the team's own work
  // and what the operator adds with a6g task add.
  from?: string | null;
  // The planner's screen of the stakeholder's words it came from (its own, or its request's).
  screen?: Screen | null;
  // Marked for a thinking stream, and where that stands (below); none for most work.
  stream?: Stream | null;
  // A direction proposal's own (kind "direction", direction.ts): what started it, its draft, the business read and the
  // operator's answer.
  proposal?: Proposal | null;
  // A journey's own, on a team whose journeys are whole (journey.ts): its record, who read it and who passed it. Without
  // it, a journey is a title over its tasks, as journeys from before are.
  journey?: JourneyWhole | null;
  // The architect's note on work that extends what's there, and a new idea's bet (above).
  structure?: Structure | null;
  bet?: Bet | null;
  handsOff?: HandsOff | null;
  checks?: Record<string, CheckResult>;
  // The team's own checks that wait on the operator (your-checks.ts).
  yourChecks?: YourCheck[];
  // The role of the team's own it's meant for (team.json roles.<name>.base "writes"): only that role claims it.
  role?: string | null;
  // The line of the app checklist it was filed for (a6g ready --file, lib/ready.ts), which its merge can show.
  line?: string | null;
  // What must be true for it to be done, one thing a test can show each (lib/criteria.ts). A test names the one it
  // proves by its place in the list: @criterion-<task>-<n>.
  criteria?: string[];
  // Throwaway versions made before it's built (prototype.ts), and the small findings built on one branch (group.ts).
  prototype?: Prototype | null;
  group?: Group | null;
  // Where its branch is up to be looked at, and at which commit (lib/release/previews.ts); null once it's down.
  preview?: { url: string; sha: string; at: string } | null;
  createdAt: string;
  updatedAt: string;
  history: Event[];
}

// A thinking stream (plugin/agents/innovator.md): on the few pieces of work where how it feels matters most, the
// innovator works out from first principles and the operator's taste how it should function and feel, before anyone
// builds it. The planner marks the task (`wanted`, saying why it's worth one); the innovator hands in its concept
// (`concept`: its name and one move, and where its record is); the planner judges it and says which is built, the
// concept or its retreat, the conventional version (`settled`). Until it's settled nobody claims the task, and the
// mark shows wherever the task does (streamLabel).
export const STREAM_STATES = ["wanted", "concept", "settled"] as const;
export type StreamState = (typeof STREAM_STATES)[number];
export const STREAM_BUILDS = ["concept", "retreat"] as const;
export type StreamBuild = (typeof STREAM_BUILDS)[number];
export interface Stream {
  state: StreamState;
  // Why it's worth a stream, in the planner's words.
  why: string;
  // The concept as the innovator handed it in.
  move?: string;
  record?: string;
  // What the planner settled on.
  build?: StreamBuild;
  by: string;
  at: string;
}
// Whether a task still waits for its stream: marked, and not settled.
export const awaitsStream = (t: Pick<Task, "stream">): boolean => Boolean(t.stream) && t.stream?.state !== "settled";
// The mark in a few words, for a list, a card or a node of the graph.
export function streamLabel(t: Pick<Task, "stream">): string | null {
  const stream = t.stream;
  if (!stream) return null;
  if (stream.state === "wanted") return "stream: wanted";
  if (stream.state === "concept") return "stream: concept in";
  return `stream: ${stream.build ?? "concept"}`;
}
// In a line, for the task's own page.
export function streamLine(t: Pick<Task, "stream">): string | null {
  const stream = t.stream;
  if (!stream) return null;
  const concept = `${stream.move ?? ""}${stream.record ? ` Record: ${stream.record}` : ""}`.trim();
  if (stream.state === "wanted") return `thinking stream wanted: ${stream.why} Nobody claims it until its concept is settled`;
  if (stream.state === "concept") return `thinking stream, concept in, for the planner to judge: ${concept}`;
  return `thinking stream, settled: build ${stream.build === "retreat" ? "the retreat, its conventional version" : "the concept"}. ${concept}`;
}

export const REQUEST_STATUSES = ["new", "researching", "promoted", "rejected"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];
// A stakeholder's feature request. Who sent it is a stakeholder id: names and email addresses stay with the
// stakeholders, which agents never see (Article 8).
// The issue in the operator's own tracker a request came from (lib/connect/trackers.ts), as it was last seen there, and
// what it was last told of the request.
export interface RequestIssue {
  tracker: "jira" | "linear" | "issues";
  id: string;
  key: string;
  url: string;
  // A hash of its words, and whether it was open.
  seen: string;
  open: boolean;
  told: "taken" | "started" | "done" | "declined" | null;
  // A request made of what happened to an issue whose first request was decided already.
  about?: "changed" | "closed" | "reopened";
}
export interface FeatureRequest extends Doc {
  team: string;
  title: string;
  body: string;
  from: string | null;
  status: RequestStatus;
  tasks: string[];
  notes: Note[];
  // The planner's screen of it: a request becomes tasks only once screened.
  screen?: Screen | null;
  issue?: RequestIssue;
  createdAt: string;
  updatedAt: string;
  history: Event[];
}
export interface Stakeholder extends Doc {
  team: string;
  name: string;
  email: string;
  role: string;
  // A hash of the stakeholder's own link to a6g serve's form (a6g request stakeholders add), or none.
  key?: string | null;
  // The web app's account this stakeholder signs in as (its id in the app's accounts), or none.
  userId?: string | null;
  createdAt: string;
}
// A cycle the planner closed (team.json mode "cycles").
export interface Cycle extends Doc {
  team: string;
  report: string;
  done: string[];
  at: string;
}

export const nowIso = (): string => new Date().toISOString();

// A new task's fields, with defaults for what it doesn't say.
export function newTask(fields: Partial<Task> & Pick<Task, "team" | "title" | "kind" | "status" | "by">): Omit<Task, "id" | "version"> {
  const at = nowIso();
  return {
    severity: null,
    body: "",
    area: null,
    files: [],
    parent: null,
    after: [],
    request: null,
    gate: null,
    score: null,
    priority: null,
    approval: null,
    notes: [],
    claim: null,
    branch: null,
    sha: null,
    rounds: 0,
    ui: null,
    critical: [],
    risk: null,
    createdAt: at,
    updatedAt: at,
    history: [{ at, by: fields.by, what: `added as ${fields.status}` }],
    ...fields,
  };
}

// priority = 100 × (weighted score ÷ the most it could be) × confidence ÷ size, rounded.
export function priorityOf(score: Score, weights: Record<Dimension, number> = DEFAULT_WEIGHTS): number {
  const total = DIMENSIONS.reduce((sum, d) => sum + weights[d], 0);
  if (total <= 0) return 0;
  const weighted = DIMENSIONS.reduce((sum, d) => sum + weights[d] * score[d], 0);
  return Math.round(((100 * weighted) / (3 * total)) * (CONFIDENCE[score.confidence] / SIZES[score.size]));
}

// What refuses a change; the commands print it as it is.
export class Refused extends Error {}

// Why a task's branch is the security reviewer's to pass before it merges (the merge queue's rule, a6g merge): the
// security paths its last round changed, a reviewer who sent it on, or a verdict the security reviewer has recorded on
// it already. The last two hold for every later round. `passed` is the commit they last passed.
export interface SecurityDue {
  files: string[];
  sent?: boolean;
  seen?: boolean;
  passed?: string;
}
// Whether a task's branch still waits for the security reviewer: it's theirs, and they haven't passed this commit.
export const needsSecurity = (t: Pick<Task, "security" | "sha">): boolean => Boolean(t.security) && (!t.security?.passed || t.security.passed !== t.sha);
// In a few words, for the task's own page.
export function securityLine(t: Pick<Task, "security" | "sha">): string | null {
  const due = t.security;
  if (!due) return null;
  if (!needsSecurity(t)) return `security reviewer: passed ${due.passed?.slice(0, 9)}`;
  const why = due.files.length
    ? `it changes ${due.files.slice(0, 3).join(", ")}${due.files.length > 3 ? ` and ${due.files.length - 3} more` : ""}`
    : due.sent
      ? "the reviewer sent it on"
      : "it has been in its hands";
  const earlier = due.passed ? ` (it passed ${due.passed.slice(0, 9)}; a plain rebase of that merges with --rebased-from)` : "";
  return `needs the security reviewer: ${why}${due.files.length && due.sent ? ", and the reviewer sent it on" : ""}${earlier}`;
}

// Who's acting on a task: a team role, the operator (a person, outside any team), or the factory itself.
export type Actor = string;
export const OPERATOR = "operator";
// The ideas the planner keeps queued by starting the innovator (roles.innovator.minQueue), unless the team says.
export const DEFAULT_MIN_QUEUE = 5;
export const MERGE = "merge-queue";
// The commit a done task's work is in the integration branch at: where the merge queue closed it, or what it was handed
// in at when the branch holds that (it merged, and someone closed the task by hand). Null for one folded into another or
// settled with what it waited on, whose own commit may be in nothing that ships. `holds` says whether the integration
// branch has a commit.
export function landedAt(t: Pick<Task, "status" | "history" | "sha">, holds: (sha: string) => boolean): string | null {
  if (t.status !== "done") return null;
  const merged = t.history.findLast((e) => e.to === "done" && e.by === MERGE && e.sha)?.sha;
  return merged ?? (t.sha && holds(t.sha) ? t.sha : null);
}
export const WATCHDOG = "watchdog";
// The roles that claim tasks from the graph and hand them in (CLAIMS says which kinds).
export const CLAIMANTS = ["builder", "tester", "scaffolder"];

// The kinds a member files as findings, which the planner may approve (team.json approval.findings).
export const FINDINGS: Kind[] = ["bug", "ux", "test", "test-infra"];
// Going back to these, a task needs approving again.
export const UNAPPROVED: Status[] = ["triage", "proposed", "researching"];

// Work that came from a stakeholder's words: suggested from the web app, or made of a feature request by the team (the
// operator's own tasks, from a request or the web app, are the operator's words). A suggestion's words stay theirs,
// fenced, until the planner has rewritten them: its title, and its body if it has one. A new kind or a rewritten title
// alone leaves their words in it.
export const fromStakeholder = (t: Pick<Task, "by" | "request">): boolean => t.by === "stakeholder" || (!!t.request && t.by !== OPERATOR);
// Only a6g task edit's own event counts ("edited title, body"), never words a planner wrote in a reason or a note.
const plannerEdited = (t: Task, field: "title" | "body"): boolean =>
  t.history.some((e) => e.by === "planner" && new RegExp(String.raw`^edited [^;]*\b${field}\b`).test(e.what));
export const theirWords = (t: Task): boolean => t.by === "stakeholder" && !(plannerEdited(t, "title") && (plannerEdited(t, "body") || !t.body.trim()));

// --- How a task moves -----------------------------------------------------------------------------------------------
// Every change of a task's status goes through move(), against one table: the command it comes from (via), who may
// make it, from which statuses to which, and what else must hold. docs/plans/task-graph.md shows the same table.

export type Via =
  "status" | "approve" | "reject" | "research" | "escalate" | "claim" | "release" | "submit" | "changes" | "merge" | "conflict" | "expire" | "settle";
// The decisions on a proposal (lib/tasks/decide.ts).
const VERDICTS_VIA: readonly Via[] = ["approve", "reject", "research", "escalate"];
export interface ApprovalRules {
  mode: "operator" | "thresholds" | "full";
  maxSize: Size;
  findings: "planner" | "approver";
  // Who approves work from a stakeholder's words: the operator always (the default), or the approver too when the
  // planner's screen says it's clear (within mode and maxSize).
  stakeholders?: "operator" | "screened";
}
export interface MoveContext {
  // The whole graph: dependencies, journeys and other claims.
  all: Task[];
  approval?: ApprovalRules;
  // Where the member making a claim, a release or a submit works: the names its machine answers to, and its worktree.
  machines?: readonly string[];
  worktree?: string | null;
  // A changes verdict's or a merge's branch, and the commit a merge merged.
  branch?: string;
  tip?: string;
  // A merge of a rebase: the commit the review approved, which the task may still name.
  rebasedFrom?: string;
  // Why a journey isn't proven done yet (its specs, lib/commands/e2e.ts journeyProofFor), or null when it is. Asked of
  // every move of a journey to done but the operator's; a mover that can't ask (the watchdog) doesn't settle journeys.
  journeyProof?: (journey: Task, all: Task[]) => string | null;
  // Whether a council's settlement on building this task stands in for the operator's approval now (decide.ts
  // decide, which checks it against the agreement and the decision log as they are). A mover that can't ask gets no
  // such approval through.
  settledBuild?: (task: Task) => boolean;
  now?: number;
}
type Check = (task: Task, to: Status, actor: Actor, ctx: MoveContext) => string | null;
interface Rule {
  via: Via;
  by: Actor[];
  // Whether a role of the team's own may too, on a task meant for it (task.role).
  own?: boolean;
  from: readonly Status[];
  to: readonly Status[];
  check?: Check;
}
const first =
  (...checks: Check[]): Check =>
  (task, to, actor, ctx) =>
    checks.reduce<string | null>((why, check) => why ?? check(task, to, actor, ctx), null);

// New work is scored before it's approved; a finding with a severity needn't be, and a journey, which only groups
// tasks that are each approved, never is.
const scored: Check = (t) =>
  t.kind !== "journey" && !t.score && (t.kind === "feature" || !t.severity)
    ? `task ${t.id} isn't scored yet; the planner scores it first (a6g task score)`
    : null;
// A journey only groups tasks, each approved on its own: the approver has nothing to decide about it.
const notJourney: Check = (t) => (t.kind === "journey" ? `#${t.id} is a journey: it only groups tasks, and each of them is decided on its own` : null);
const approverActs: Check = (_t, _to, _actor, { approval }) =>
  approval?.mode === "operator"
    ? "this team's proposals are decided by the operator (team.json approval.mode); there's nothing for the approver to do"
    : null;
// Work only the operator approves that the approver sent up, and that a council settled on building under the last
// level of their agreement (council.ts Council.releasedBuild): decided for them there, and flagged, so the approver
// may approve it. Read off the council's own record, and only one where the seats agreed: the lead planner deciding
// alone (a split, a tie, an empty council) never stands in for the operator's yes to the planner's own proposal. And
// it's a yes to the task the council read: screened, scored or edited since, it's another task.
export const settledToBuild = (t: Pick<Task, "council" | "screen" | "history">): boolean => {
  const c = t.council;
  const outcome = c?.outcome;
  if (!c?.sent || !c.releasedBuild || !outcome) return false;
  if (outcome.result !== "settled" || outcome.verdict !== "clear" || outcome.led || outcome.recommended !== c.releasedBuild) return false;
  if (t.screen && t.screen.at > outcome.at) return false;
  return !t.history.some((e) => e.at > outcome.at && /^(scored:|edited )/.test(e.what));
};
const withinThresholds: Check = (t, _to, _actor, { approval, settledBuild }) => {
  if (approval?.mode !== "thresholds") return null;
  if (t.score === null || SIZES[t.score.size] <= SIZES[approval.maxSize]) return null;
  if (settledBuild?.(t)) return null;
  return `size ${t.score.size}, over this team's ${approval.maxSize}, is the operator's to approve (team.json approval): a6g task escalate ${t.id} --reason "…"`;
};
// A finding the planner rewrote (its title, body or kind) is the planner's proposal now, not the member's finding.
export const rewrittenByPlanner = (t: Task): boolean => t.history.some((e) => e.by === "planner" && /\bedited\b[^;]*\b(title|body|kind)\b/.test(e.what));
// The planner approves a finding another member filed, so nobody approves their own (team.json approval.findings). A
// person's suggestion from the web app is never one: it's their words, which reach builders only through the planner's
// own proposal, approved by the approver or the operator (Article 8).
const othersFinding: Check = (t, _to, _actor, { approval }) => {
  if (t.by === "stakeholder")
    return `task ${t.id} was suggested from the web app: make it your own proposal (a6g task edit, score, then a6g task status ${t.id} proposed) for the approver or the operator`;
  if (!FINDINGS.includes(t.kind) || t.by === "planner" || rewrittenByPlanner(t))
    return `the planner doesn't approve its own proposals: the approver or the operator does (a6g task approve ${t.id})`;
  if (approval?.findings === "approver") return "this team's approver decides findings too (team.json approval.findings)";
  if (!t.severity) return `give task ${t.id} its severity first (a6g task edit ${t.id} --sev …)`;
  if (approval && t.score && SIZES[t.score.size] > SIZES[approval.maxSize])
    return `size ${t.score.size} is over this team's ${approval.maxSize}: the approver or the operator decides it`;
  return null;
};
const wasApproved: Check = (t, to) =>
  to === "approved" && !t.approval ? `task ${t.id} was never approved; the approver or the operator approves it (a6g task approve ${t.id})` : null;
// A stakeholder's words become a proposal only once the planner has screened them.
const screened: Check = (t, to) =>
  to === "proposed" && fromStakeholder(t) && !t.screen
    ? `task ${t.id} is from a stakeholder's words: screen them first (a6g task screen ${t.id} clear|risky --note "…")`
    : null;
// The approver approves work from a stakeholder's words only where the team lets it, and never what was screened risky.
const stakeholdersOperator: Check = (t, _to, _actor, { approval, settledBuild }) => {
  if (!fromStakeholder(t)) return null;
  if (!t.screen) return `task ${t.id} is from a stakeholder's words and hasn't been screened; send it back (a6g task research ${t.id} --note "screen it")`;
  if (settledBuild?.(t)) return null;
  if (t.screen.verdict === "risky")
    return `task ${t.id} was screened risky (${t.screen.note}): the operator decides it: a6g task escalate ${t.id} --reason "…"`;
  if ((approval?.stakeholders ?? "operator") === "operator")
    return `work from a stakeholder is the operator's to approve (team.json approval.stakeholders): a6g task escalate ${t.id} --reason "…"`;
  return null;
};
// Whether a proposal is the operator's to approve as the team's rules stand, so its approver could only send it up: every
// one where they decide them all, work over the team's size, a stakeholder's words the approver may not settle. One the
// planner has yet to score or screen isn't theirs for that alone. The checks are the approver's own, in RULES.
export const operatorsToApprove = (t: Task, approval?: ApprovalRules): boolean => {
  const unscreened = fromStakeholder(t) && !t.screen;
  const check = unscreened ? first(approverActs, withinThresholds) : first(approverActs, stakeholdersOperator, withinThresholds);
  return (
    t.status === "proposed" &&
    t.kind !== "journey" &&
    check(t, "approved", "approver", { all: [], ...(approval ? { approval } : {}), settledBuild: settledToBuild }) !== null
  );
};
// Whether a task's work is finished: done now, or merged once (and reopened since).
export const finished = (t: Task): boolean => t.status === "done" || t.history.some((e) => e.to === "done" && Boolean(e.sha));
// The finished tasks under a journey: what was built for it is merged, so its proof is still owed.
export const finishedUnder = (journey: Task, all: Task[]): Task[] =>
  journey.kind === "journey" ? all.filter((t) => t.parent === journey.id && finished(t)) : [];
// So a journey with finished work under it is rejected only by the operator: rejected, its tests stop being asked for.
const journeyKept: Check = (t, to, _actor, { all }) => {
  const finished = to === "rejected" ? finishedUnder(t, all) : [];
  return finished.length
    ? `journey ${t.id} has finished work under it (${finished
        .slice(0, 5)
        .map((c) => `#${c.id}`)
        .join(
          ", "
        )}), so its tests are still owed, and rejecting it is the operator's call: raise it, as a matter of checking less (a6g task status ${t.id} question --topic rules --stakes … --confidence … --headline "…" --recommend "…" --reason "…")`
    : null;
};
const codeDone = (t: Task): string => `code is done when the merge queue merges it (a6g merge … --closes ${t.id}); reject it instead if it won't be built`;
// When `t` last came into the status it's in, or its creation.
export const waitingSince = (t: Task): string => t.history.findLast((e) => e.to === t.status)?.at ?? t.createdAt;
// The operator's answers on `t` since it last came to wait on them, oldest first.
export const answersOn = (t: Task): Note[] => {
  const since = waitingSince(t);
  return t.notes.filter((n) => n.kind === "answer" && n.at >= since);
};
// Whether everything still open waits on the operator: their answer to a question, or, where they decide every
// proposal (approval.mode "operator"), their decision on one; the rest only behind those, blocked or approved to start
// after a task still open. Nothing the planner or a member could take on meanwhile: a blocked task is the planner's to
// look at again, which the hourly tick still lets it do. (A team whose one approved task waited on a question ticked
// every ten minutes for a night, with nobody working.)
export function waitsOnlyOnOperator(all: Task[], operatorDecides: boolean): boolean {
  const open = all.filter((t) => t.status !== "done" && t.status !== "rejected");
  const ids = new Set(open.map((t) => t.id));
  const theirs = (t: Task): boolean => t.status === "question" || (operatorDecides && t.status === "proposed");
  const behind = (t: Task): boolean => t.status === "blocked" || (t.status === "approved" && t.after.some((id) => ids.has(id)));
  return open.some(theirs) && open.every((t) => theirs(t) || behind(t));
}
// The design check-in still open, if any: while there is one, the foundation is all that's built (claimRefusal).
export const designOpen = (all: Task[]): Task | null => all.find((t) => t.kind === "design" && t.status !== "done" && t.status !== "rejected") ?? null;
// The design check-in goes between the planner and the operator only: raised as a question once the foundation is
// built, back to the planner (triage) while what the operator asked for is changed, and never proposed, approved or
// rejected by the team.
const designAsked: Check = (t, to) =>
  t.kind === "design" && to !== "question"
    ? `#${t.id} is the design check-in, which only the operator settles: raise it once the foundation is built and its record written (a6g task status ${t.id} question --headline "…" --recommend "…" --reason "…")`
    : null;
// What counts as the operator's answer on the check-in, for the planner that was refused: a note it writes itself
// from a message it read doesn't.
const ANSWERED_HOW =
  "An answer is one they gave in the web app or with a6g task answer, or their reply to its message that the watchdog passed on as recorded; one you noted yourself isn't, so ask them to answer one of those ways";
const designBack: Check = (t) =>
  t.kind !== "design"
    ? `task ${t.id} isn't the design check-in; a question goes on to proposed, approved, rejected or blocked`
    : answersOn(t).length
      ? null
      : `the operator hasn't answered #${t.id} on the task yet: it waits with them until they do. ${ANSWERED_HOW}`;
// Code isn't done by anyone's say-so. Research is, when the planner says so; a journey, once its tasks are and the planner
// has verified it; the design check-in, once the operator has answered it (agreed: the planner reads the answer).
const plannerDone: Check = (t, _to, _actor, { all }) => {
  if (t.kind === "research") return null;
  if (t.kind === "design")
    return t.status === "question" && answersOn(t).length
      ? null
      : t.status === "question"
        ? `the design check-in is done on the operator's word, and they haven't answered #${t.id} on the task yet. ${ANSWERED_HOW}`
        : `the design check-in is done on the operator's word: raise it (a6g task status ${t.id} question …), and close it when their answer agrees`;
  if (t.kind !== "journey") return codeDone(t);
  return journeyDue(t, all) ? null : `journey ${t.id} is done once it's verified: its tasks done, then its audit, end-to-end spec and polish`;
};
// A blocked task settles only the way its wait says, once the tasks it waits on allow it.
const settles: Check = (t, to, _actor, { all }) => {
  const outcome = waitOutcome(t, all);
  if (!outcome) return t.wait ? `task ${t.id} still waits on ${t.wait.on.map((id) => `#${id}`).join(", ")}` : `task ${t.id} waits on no other task`;
  return outcome.to === to ? null : `task ${t.id} settles to ${outcome.to}, not ${to}`;
};
// A finished journey opens again when work its panel hasn't seen merges under it: it's walked again, whole.
const reopens: Check = (t, _to, _actor, { all }) => (outdated(t, all) ? null : `journey ${t.id} is done, and nothing merged since its panel passed it`);
const holder: Check = (t, _to, _actor, { machines = [], worktree = null }) =>
  heldHere(t.claim, worktree, machines)
    ? null
    : `task ${t.id} isn't claimed from this worktree (${t.claim ? `the ${t.claim.role} on ${t.claim.machine} holds it` : "nobody holds it"})`;
// The claimant hands it back; the planner (or the operator) may free one whose member is gone.
const holderOrPlanner: Check = (t, to, actor, ctx) => (actor === "planner" || actor === OPERATOR ? null : holder(t, to, actor, ctx));
const sameBranch: Check = (t, _to, _actor, { branch }) =>
  t.branch && branch && t.branch !== branch ? `task ${t.id} was submitted on ${t.branch}, not ${branch}` : null;
// The merge queue closes the branch's task once what it submitted is what merged; never a journey.
const merged: Check = (t, _to, _actor, { branch, tip, rebasedFrom }) =>
  t.kind === "journey"
    ? `#${t.id} is a journey, done once the planner has verified it`
    : t.kind === "design"
      ? `#${t.id} is the design check-in, done on the operator's word`
      : tip && t.branch === branch && t.sha && t.sha !== tip && t.sha !== rebasedFrom
        ? `#${t.id} was submitted at ${t.sha.slice(0, 9)}, and ${tip.slice(0, 9)} merged`
        : null;
const leaseOut: Check = (t, _to, _actor, { now = Date.now() }) =>
  t.claim && Date.parse(t.claim.until) <= now ? null : `task ${t.id}'s claim hasn't run out`;

// The planner's own moves (a6g task status): it never claims, approves its own proposals or marks code done.
const PLANNER_TO: [Status[], Status[]][] = [
  [["triage"], ["proposed", "rejected", "question", "blocked"]],
  [["proposed"], ["triage", "rejected", "question", "blocked"]],
  [
    ["researching", "approved"],
    ["proposed", "rejected", "question", "blocked"],
  ],
  [
    ["building", "review"],
    ["blocked", "question", "rejected"],
  ],
  // Back to approved only when it was approved before.
  [["blocked"], ["proposed", "approved", "rejected", "question"]],
  [["question"], ["proposed", "approved", "rejected", "blocked"]],
  [["done", "rejected"], ["proposed"]],
];
const EVERY: readonly Status[] = STATUSES;
const OPERATOR_FROM: Status[] = ["proposed", "researching", "question", "triage"];

const RULES: Rule[] = [
  ...PLANNER_TO.map(([from, to]): Rule => ({ via: "status", by: ["planner"], from, to, check: first(designAsked, wasApproved, screened, journeyKept) })),
  { via: "status", by: ["planner"], from: ["question"], to: ["triage"], check: designBack },
  { via: "status", by: ["planner"], from: ["triage", "approved", "researching", "proposed", "question", "blocked"], to: ["done"], check: plannerDone },
  // The operator makes any move but one: a task is building only when a member claims it, so it has a claim to expire.
  { via: "status", by: [OPERATOR], from: EVERY, to: EVERY.filter((s) => s !== "building") },

  {
    via: "approve",
    by: ["approver"],
    from: ["proposed"],
    to: ["approved"],
    check: first(notJourney, approverActs, scored, stakeholdersOperator, withinThresholds),
  },
  { via: "approve", by: ["planner"], from: ["triage", "proposed"], to: ["approved"], check: othersFinding },
  { via: "approve", by: [OPERATOR], from: [...OPERATOR_FROM, "blocked"], to: ["approved"], check: scored },
  { via: "reject", by: ["approver"], from: ["proposed"], to: ["rejected"], check: first(notJourney, approverActs) },
  { via: "reject", by: [OPERATOR], from: OPERATOR_FROM, to: ["rejected"] },
  { via: "research", by: ["approver"], from: ["proposed"], to: ["researching"], check: first(notJourney, approverActs) },
  { via: "research", by: [OPERATOR], from: OPERATOR_FROM, to: ["researching"] },
  // To the operator, or on a team with a council to the planner first (decide.ts: it waits as researching, with what
  // was sent up, for the council).
  { via: "escalate", by: ["approver"], from: ["proposed"], to: ["question", "researching"], check: first(notJourney, approverActs) },
  { via: "escalate", by: [OPERATOR], from: OPERATOR_FROM, to: ["question"] },

  // A role of a team's own claims and hands in what's meant for it (task.role), as the claimants do theirs.
  { via: "claim", by: CLAIMANTS, own: true, from: ["approved"], to: ["building"], check: (t, _to, actor, { all }) => claimRefusal(t, actor, all) },
  {
    via: "release",
    by: [...CLAIMANTS, "planner", OPERATOR],
    own: true,
    from: ["building"],
    to: ["approved", "blocked"],
    check: holderOrPlanner,
  },
  { via: "submit", by: CLAIMANTS, own: true, from: ["building"], to: ["review"], check: holder },
  // (The merge queue's: the host's own checks failed on it, or someone asked for changes there.)
  { via: "changes", by: ["reviewer", "security-reviewer", OPERATOR, MERGE], from: ["review"], to: ["approved", "blocked"], check: sameBranch },
  { via: "merge", by: [MERGE], from: ["approved", "blocked", "question", "review"], to: ["done"], check: merged },
  // A branch that conflicts goes back to be claimed again and rebased.
  { via: "conflict", by: [MERGE], from: ["review"], to: ["approved"], check: sameBranch },
  { via: "expire", by: [WATCHDOG], from: ["building"], to: ["approved"], check: leaseOut },
  // A task waiting on others closes, goes back to work or back to the planner once they're settled (settleWaits).
  { via: "settle", by: [WATCHDOG, MERGE], from: ["blocked"], to: ["done", "approved", "proposed"], check: settles },
  { via: "settle", by: [MERGE], from: ["done"], to: ["proposed"], check: reopens },
];

const DOES: Record<Via, string> = {
  status: "set a task's status",
  approve: "approve proposals",
  reject: "reject proposals",
  research: "send proposals back for research",
  escalate: "escalate proposals",
  claim: "claim tasks; builders, testers and the scaffolder do",
  release: "release tasks",
  submit: "submit tasks; builders, testers and the scaffolder submit what they built",
  changes: "ask for changes",
  merge: "merge",
  conflict: "send a conflicting branch back",
  expire: "expire claims",
  settle: "settle tasks that wait on others",
};
const DONE_TO: Partial<Record<Via, string>> = { approve: "approved", reject: "rejected", research: "sent back for research", escalate: "escalated" };

// Why `task` can't go from where it is to `to` through `via`, but would from somewhere else.
function notFrom(t: Task, to: Status, via: Via): string {
  const proposal = DONE_TO[via];
  if (proposal) return `task ${t.id} is ${t.status}; only a proposal is ${proposal}`;
  if (via === "claim") return `task ${t.id} is ${t.status}, not approved`;
  if (via === "release") return `task ${t.id} isn't claimed (${t.status})`;
  if (via === "submit") return `task ${t.id} isn't claimed from this worktree (${t.status})`;
  if (via === "changes" || via === "conflict") return `task ${t.id} is ${t.status}, not in review`;
  if (via === "merge" && t.kind === "journey") return `#${t.id} is a journey, done once the planner has verified it`;
  if (to === "done" && t.kind === "journey") return `journey ${t.id} is ${t.status}; reopen it first (a6g task status ${t.id} proposed)`;
  if (via === "merge")
    return t.status === "building"
      ? `#${t.id} is being built by the ${t.claim?.role ?? "a member"}${t.claim ? ` on ${t.claim.machine}` : ""}`
      : t.status === "rejected"
        ? `#${t.id} was rejected`
        : `#${t.id} is ${t.status}, never approved`;
  if (via === "expire") return `task ${t.id} isn't building`;
  if (via === "settle") return `task ${t.id} is ${t.status}, not waiting on other tasks`;
  if (to === "approved") return `the planner doesn't approve its own proposals: the approver or the operator does (a6g task approve ${t.id})`;
  if (to === "done") return codeDone(t);
  if (to === "review") return "a task goes to review when its claimant submits it (a6g task submit)";
  return `a ${t.status} task doesn't go to ${to}`;
}

// Why a direction proposal can't be moved this way: only the planner raises one, once its draft is in, or withdraws one
// still being worked on; its answer and its end are a6g direction's.
function directionMoveRefusal(t: Task, to: Status, via: Via, actor: Actor): string | null {
  if (via === "status" && actor === "planner" && t.status === "researching" && to === "question")
    return t.proposal?.draft
      ? null
      : `#${t.id} is a direction proposal with no draft yet: the innovator hands one in (a6g direction draft ${t.id} --file <proposal.json>)`;
  if (via === "status" && actor === "planner" && t.status === "researching" && to === "rejected") return null;
  return `#${t.id} is a direction proposal, which moves by a6g direction: the planner raises it (a6g direction raise ${t.id}, or a council's close), the operator answers it (a6g direction answer ${t.id} accept|smaller|later|no), and the planner writes what they accepted (a6g direction done ${t.id})`;
}

// Why `actor` can't move `task` to `to` through `via`, or null when it can.
export function moveRefusal(task: Task, to: Status, via: Via, actor: Actor, ctx: MoveContext): string | null {
  if (task.status === to) return `task ${task.id} is already ${to}`;
  if (to === "building" && via !== "claim") return "a task is building only when a member claims it (a6g task claim)";
  // The design check-in takes no verdict from anyone. The operator answers it in words: a Reject beside it would read
  // as "not this design", and a rejected check-in is one the operator wants none of, so features would start.
  if (task.kind === "design" && VERDICTS_VIA.includes(via)) {
    if (actor !== OPERATOR) return `#${task.id} is the design check-in: the operator settles it, once the planner has raised it`;
    if (task.status === "done" || task.status === "rejected") return `#${task.id} is the design check-in, and it's ${task.status} already`;
    const how =
      task.status === "question"
        ? `a6g task answer ${task.id} "…" (agreed, or what to change)`
        : `the planner raises it once the foundation is built (it's ${task.status} now)`;
    return `#${task.id} is the design check-in, which you answer rather than approve or reject: ${how}. To end it yourself: a6g task status ${task.id} done (or rejected, to hold none)`;
  }
  // A direction proposal moves by its own commands (a6g direction, direction.ts). The one move made the usual way is
  // the planner's raising it to the operator once its draft is in, as a council's close does, or its withdrawing it.
  if (task.kind === "direction") {
    const refusal = directionMoveRefusal(task, to, via, actor);
    if (refusal) return refusal;
  }
  const theirs = RULES.filter((rule) => rule.via === via && (rule.by.includes(actor) || (rule.own === true && task.role === actor)));
  if (!theirs.length)
    return via === "status"
      ? `only the planner (or the operator) sets a task's status; the ${actor} uses its own task commands`
      : `the ${actor} doesn't ${DOES[via]}`;
  const fits = theirs.filter((rule) => rule.to.includes(to) && rule.from.includes(task.status));
  if (!fits.length) return notFrom(task, to, via);
  let why: string | null = null;
  for (const rule of fits) {
    const refusal = rule.check?.(task, to, actor, ctx) ?? null;
    if (refusal === null) return to === "done" && task.kind === "journey" && actor !== OPERATOR ? (ctx.journeyProof?.(task, ctx.all) ?? null) : null;
    why ??= refusal;
  }
  return why;
}

// The planner's and the operator's a6g task status.
export const statusRefusal = (task: Task, to: Status, actor: Actor, all: Task[] = []): string | null => moveRefusal(task, to, "status", actor, { all });

// `task` moved to `to`, or a Refused saying why it can't be. A move takes the approval with it back among the
// proposals, and the claim with it anywhere but building; `fields` are the rest of what it changes.
export function move(
  task: Task,
  to: Status,
  via: Via,
  actor: Actor,
  ctx: MoveContext,
  { fields = {}, why, by = actor, sha }: { fields?: Partial<Task>; why?: string | undefined; by?: string; sha?: string } = {}
): Task {
  const refusal = moveRefusal(task, to, via, actor, ctx);
  if (refusal) throw new Refused(refusal);
  const moved: Task = {
    ...task,
    ...(UNAPPROVED.includes(to) ? { approval: null } : {}),
    ...(to === "building" ? {} : { claim: null }),
    ...(to === "question" || to === "blocked" ? {} : { ask: null, wait: null }),
    ...(task.sentUp && to !== "researching" ? { sentUp: null } : {}),
    ...fields,
    status: to,
  };
  const asked = to === "question" ? askRefusal(moved.ask ?? null, actor) : null;
  if (asked) throw new Refused(asked);
  return withEvent(moved, by, `${task.status} → ${to}${why ? `: ${why}` : ""}`, { from: task.status, to, ...(sha ? { sha } : {}) });
}

// How long the parts of an ask the operator reads first may be: a decision they take in at a glance, not a brief.
export const ASK_LIMITS = { headline: 120, option: 80, options: 5, recommendation: 240, principle: 200 } as const;

// The options of --options "Ship it now | Wait for the review": split at "|", each without the "(a)" an agent may have
// put before it (the keys are the order).
export const askOptions = (text: string | undefined): string[] =>
  (text ?? "")
    .split("|")
    .map((o) => o.replace(/^\s*\(?[a-e]\)\s*/i, "").trim())
    .filter(Boolean);

// The option a recommendation picks: "(b) keeps checkout at one tap" → b.
export const recommendedOption = (recommendation: string): string | null => /^\s*\(?([a-e])\)/i.exec(recommendation)?.[1]?.toLowerCase() ?? null;

// What plainly isn't the operator's words in a headline: the team's own handles for things, which the operator would
// have to look up before deciding. The rest of "no jargon" is the prompt's to teach; these a command can see.
const JARGON: [RegExp, string][] = [
  [/#\d/, "a task number"],
  [/`/, "code in backticks"],
  [/\b[\w-]+\.(?:[cm]?[jt]sx?|json|md|ya?ml|py|sh|css|html|sql|prisma|toml)\b/i, "a file's or a library's name"],
];

// The headline of a question or a proposal: the decision in a line, in the operator's words. `rest` says where the
// detail goes instead.
export function headlineRefusal(headline: string, rest: string): string | null {
  if (headline.length > ASK_LIMITS.headline)
    return `the headline is ${headline.length} characters: keep it to ${ASK_LIMITS.headline}, the outcome to choose and no more (the rest goes in ${rest})`;
  const jargon = JARGON.find(([pattern]) => pattern.test(headline));
  if (jargon)
    return `the headline has ${jargon[1]} in it: say the outcome in the operator's words, what people would see, get, pay or risk (how it's built goes in ${rest})`;
  return null;
}

// What a question must carry: why it's the operator's and the team's recommendation. The operator raising one to
// themselves gives the reason only. One the team raises leads with the decision in a line, its options as outcomes and
// a recommendation as short, so the operator decides from those and opens the reasoning only when they want it.
export function askRefusal(
  ask: Pick<Ask, "reason" | "recommendation" | "headline" | "options" | "builds" | "drops" | "principle"> | null,
  actor: Actor
): string | null {
  if (!ask?.reason.trim()) return "say why it's the operator's to decide: --reason \"…\"";
  const marked = marksRefusal(ask);
  if (marked) return marked;
  if ((ask.principle?.length ?? 0) > ASK_LIMITS.principle)
    return `the principle is ${ask.principle?.length} characters: keep it to ${ASK_LIMITS.principle}, one line that would settle this question and others like it`;
  if (actor === OPERATOR) return null;
  const recommendation = ask.recommendation.trim();
  if (!recommendation) return 'give the team\'s recommendation: --recommend "…" (what you would do, and why; name the option when there are some)';
  const headline = ask.headline?.trim() ?? "";
  if (!headline)
    return `lead with the decision, in one line the operator answers at a glance: --headline "<the outcome to choose, in their words: what people would see, get, pay or risk>" (at most ${ASK_LIMITS.headline} characters; the detail stays in --reason)`;
  const unclear = headlineRefusal(headline, "--reason");
  if (unclear) return unclear;
  const options = ask.options ?? [];
  if (options.length === 1) return 'give two options or more, or none for an open question: --options "<one outcome> | <another>"';
  if (options.length > ASK_LIMITS.options) return `give at most ${ASK_LIMITS.options} options: the ones worth choosing between`;
  const long = options.find((o) => o.length > ASK_LIMITS.option);
  if (long)
    return `each option is an outcome in a few words, at most ${ASK_LIMITS.option} characters ("${long.slice(0, 40)}…" is ${long.length}): what follows from it goes in --reason`;
  if (recommendation.length > ASK_LIMITS.recommendation)
    return `the recommendation is ${recommendation.length} characters: keep it to ${ASK_LIMITS.recommendation}, the option and the one reason that decides it (the rest goes in --reason)`;
  const key = recommendedOption(recommendation);
  if (options.length && (!key || key.charCodeAt(0) - 97 >= options.length))
    return `start the recommendation with the option it picks, (a) to (${String.fromCharCode(96 + options.length)}): --recommend "(a) <the one reason, in a line>"`;
  return null;
}

// What --builds and --drops may name: one of the ask's options each, by its letter, and not the same one.
function marksRefusal(ask: Pick<Ask, "options" | "builds" | "drops">): string | null {
  const options = ask.options ?? [];
  const last = String.fromCharCode(96 + Math.max(options.length, 1));
  for (const [flag, key] of [
    ["--builds", ask.builds],
    ["--drops", ask.drops],
  ] as const) {
    if (key === undefined) continue;
    if (!options.length) return `${flag} names one of the options: give them first (--options "<one outcome> | <another>")`;
    if (!/^[a-e]$/.test(key) || key.charCodeAt(0) - 97 >= options.length) return `${flag} takes one option's letter, a to ${last}`;
  }
  return ask.builds !== undefined && ask.builds === ask.drops
    ? "one option can't both build the task and drop it: --builds and --drops name different ones"
    : null;
}

// The team says what its options do to the task, so the operator's answer can move it without another turn of anyone's:
// a question with options names the one that builds the task as it's written, or says none does.
export const BUILDS_NEEDED =
  "say which option builds this task as it is written now: --builds <its letter> (the operator choosing it approves the task at once, and it counts as their approval where only they may approve), or --builds none when no option does. --drops <its letter> marks the one that means it won't be built";

// What a move into blocked must say: what it waits on (other tasks), or why it's blocked.
export function blockRefusal({ reason, waitsOn }: { reason: string; waitsOn: string[] }): string | null {
  return waitsOn.length || reason.trim() ? null : 'say what it\'s blocked on: --reason "…", or --waits-on <ids> when it waits for other tasks';
}

// Where a waiting task goes now: closed or back to work once everything it waits on is done, back to the planner
// (proposed) once one is rejected or gone; null while any is still moving.
export function waitOutcome(t: Task, all: Task[]): { to: Status; why: string } | null {
  if (t.status !== "blocked" || !t.wait?.on.length) return null;
  const byId = new Map(all.map((x) => [x.id, x]));
  const ids = t.wait.on.map((id) => `#${id}`).join(", ");
  const failed = t.wait.on.filter((id) => !byId.has(id) || byId.get(id)?.status === "rejected");
  if (failed.length)
    return {
      to: "proposed",
      why: `${failed.map((id) => `#${id}`).join(", ")} ${failed.length === 1 ? "was" : "were"} rejected or removed: the planner decides it again`,
    };
  if (!t.wait.on.every((id) => byId.get(id)?.status === "done")) return null;
  if (t.wait.then === "close") return { to: "done", why: `done with ${ids}, which it was folded into` };
  return t.approval ? { to: "approved", why: `${ids} done: back to work` } : { to: "proposed", why: `${ids} done: back to the planner, never approved` };
}

// Which kinds each role builds, its own first: a plain claim takes the first of those before the rest. The scaffolder
// owns the harness (test-infra) and the repository's structure (scaffold), and writes specs where the team has no
// tester; a tester keeps test-infra where the team has no scaffolder. Builders claim neither, so nobody writes the
// only spec of a journey they built.
// A research task in this area asks for ideas: an innovation pass with the task as its focus, which is the innovator's
// to make, not the planner's to research (a6g task add --kind research --area ideas; the web app's "Ideas" kind).
export const IDEAS_AREA = "ideas";
export const asksForIdeas = (t: Pick<Task, "kind" | "area">): boolean => t.kind === "research" && t.area === IDEAS_AREA;

export const CLAIMS: Record<string, Kind[]> = {
  builder: ["feature", "bug", "ux", "chore"],
  tester: ["test", "test-infra"],
  scaffolder: ["scaffold", "test-infra", "test"],
};
// What members build, whoever builds it; the rest (journeys, research, check-ins) is judged and closed, never claimed.
export const BUILT_KINDS: Kind[] = [...new Set(Object.values(CLAIMS).flat())];
const OWN: Record<string, Kind[]> = { tester: ["test"], scaffolder: ["scaffold", "test-infra"] };
// What's built while the design check-in is open: the foundation itself (the skeleton, the harness, and what the
// operator asks to have changed in them).
export const FOUNDATION: Kind[] = ["scaffold", "test-infra"];

const SEVERITY_ORDER: Record<string, number> = { blocker: 0, major: 1, minor: 3 };
const tierOf = (t: Task): number => SEVERITY_ORDER[t.severity ?? ""] ?? 2;
const oldestFirst = (a: Task, b: Task): number => Number(a.id) - Number(b.id) || a.id.localeCompare(b.id);
// A list's order on its own, without the graph: blockers, then majors, then the rest by priority (unscored work after
// scored) with minor findings last (polish is bounded, Article 9), then the oldest. Claims follow claimRank.
export function claimOrder(a: Task, b: Task): number {
  if (tierOf(a) !== tierOf(b)) return tierOf(a) - tierOf(b);
  const pa = a.priority ?? -1;
  const pb = b.priority ?? -1;
  if (pa !== pb) return pb - pa;
  return oldestFirst(a, b);
}

// Work sent back to its own branch (a rebase, or changes a review asked for): begun, so finishing it comes first.
export const sentBack = (t: Task): boolean => t.status === "approved" && t.branch !== null;

// Who files ideas rather than findings.
const IDEAS_FROM = ["innovator", "business-lead"];
// Whether someone outside the team's own thinking asked for it, or met it: a request, a person's suggestion, the
// operator.
const askedFor = (t: Pick<Task, "request" | "from" | "by">): boolean =>
  Boolean(t.request) || Boolean(t.from) || t.by === OPERATOR || t.by === "stakeholder";
// A new idea: a feature one of the team thought of and nobody asked for. It's scored as a bet (Bet).
// One the planner filed is an idea too once it's scored as one.
export const isIdea = (t: Pick<Task, "kind" | "request" | "from" | "by" | "bet">): boolean =>
  t.kind === "feature" && (IDEAS_FROM.includes(t.by) || Boolean(t.bet)) && !askedFor(t);
// Whether a feature adds to a journey that has finished features already.
export const extendsJourney = (t: Pick<Task, "id" | "kind" | "parent">, all: Task[]): boolean =>
  t.kind === "feature" &&
  t.parent !== null &&
  all.some((other) => other.id !== t.id && other.parent === t.parent && other.kind === "feature" && finished(other));
// The order of work on a team whose journeys are whole, after what finishes a journey under way (claimRank): what
// people asked for or met in use, then the rest, extensions among it, then new ideas.
export const stageOf = (t: Task, all: Task[]): number => (askedFor(t) ? 0 : isIdea(t) && !extendsJourney(t, all) ? 2 : 1);

// The order claims follow, over the whole graph, so work goes in order: blockers, then majors; within each, work sent
// back to its own branch, since finishing comes before starting; then work in a journey already under way, before work
// that starts another; then priority; then the oldest. A task other open tasks wait on (their `after`) takes the most
// urgent severity, the journey under way and the highest priority of all that waits on it, so a prerequisite goes
// before the work it unblocks, and at the same priority what others wait on goes first. Where journeys are whole (any in
// the graph has its record), stageOf comes before priority: a new idea doesn't outscore what people asked for.
export function claimRank(all: Task[]): (a: Task, b: Task) => number {
  const open = (t: Task): boolean => t.status !== "done" && t.status !== "rejected";
  const waiters = new Map<string, Task[]>();
  for (const t of all.filter(open)) for (const id of t.after) waiters.set(id, [...(waiters.get(id) ?? []), t]);
  const underWay = new Set(journeysUnderWay(all).map((j) => j.id));
  const staged = all.some(isWhole);
  type Rank = { tier: number; continues: number; stage: number; priority: number };
  // Over everything that waits on `t`, however far down; a cycle (which nothing claims) stops where it closes.
  const inherited = new Map<string, Rank>();
  const inherit = (t: Task, seen: Set<string>): Rank => {
    const known = inherited.get(t.id);
    if (known) return known;
    const own = {
      tier: tierOf(t),
      continues: t.parent !== null && underWay.has(t.parent) ? 0 : 1,
      stage: staged ? stageOf(t, all) : 0,
      priority: t.priority ?? -1,
    };
    if (seen.has(t.id)) return own;
    seen.add(t.id);
    const result = (waiters.get(t.id) ?? []).reduce((best, w) => {
      const theirs = inherit(w, seen);
      return {
        tier: Math.min(best.tier, theirs.tier),
        continues: Math.min(best.continues, theirs.continues),
        stage: Math.min(best.stage, theirs.stage),
        priority: Math.max(best.priority, theirs.priority),
      };
    }, own);
    inherited.set(t.id, result);
    return result;
  };
  const of = (t: Task) => inherit(t, new Set());
  const resumes = (t: Task): number => (sentBack(t) ? 0 : 1);
  const waitedOn = (t: Task): number => (waiters.get(t.id)?.length ? 0 : 1);
  return (a, b) =>
    of(a).tier - of(b).tier ||
    resumes(a) - resumes(b) ||
    of(a).continues - of(b).continues ||
    of(a).stage - of(b).stage ||
    of(b).priority - of(a).priority ||
    waitedOn(a) - waitedOn(b) ||
    oldestFirst(a, b);
}

// Ideas waiting to be built: features from triage to approved, or waiting on the operator's decision, that no builder
// has begun (no branch). The planner keeps the innovator at work while fewer than the team's roles.innovator.minQueue
// wait. An idea the approver escalated (a change of scope, say) is still queued: another pass would only add to them.
const QUEUED: Status[] = ["triage", "proposed", "researching", "question", "approved"];
export const ideasQueued = (all: Task[]): Task[] => all.filter((t) => t.kind === "feature" && QUEUED.includes(t.status) && t.branch === null);

// A day where the team is, as YYYY-MM-DD.
export const localDay = (at = new Date()): string =>
  `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
// Bets whose day has come: built, and nobody has said yet what the number said.
export const betsDue = (all: Task[], today = localDay()): Task[] =>
  all.filter((t) => t.status === "done" && t.bet && !t.bet.outcome && t.bet.until <= today);
// A business lead's read of a feature: a note of its on the task (plugin/agents/business-lead.md).
export const readByBusiness = (t: Task): boolean => t.notes.some((note) => note.by === "business-lead");
// Features proposed that the business lead hasn't read: it's started on them, and nothing waits for it.
export const awaitingBusinessRead = (all: Task[]): Task[] => all.filter((t) => t.kind === "feature" && t.status === "proposed" && !readByBusiness(t));

// Two path prefixes overlap when either contains the other ("src/a/" and "src/a/b.ts").
const overlaps = (a: string, b: string): boolean => a.startsWith(b) || b.startsWith(a);
export function conflictOf(task: Task, building: Task[]): Task | null {
  return (
    building.find(
      (other) =>
        other.id !== task.id &&
        ((task.area !== null && task.area !== "" && other.area === task.area) || task.files.some((f) => other.files.some((g) => overlaps(f, g))))
    ) ?? null
  );
}

// Why `task` can't be claimed by `role` now, or null when it can; `hold` is the operator's pause in force, if any
// (controls.ts), which lets only the work it finishes be claimed.
// What keeps a feature from being begun on a team whose journeys are whole, or null: its journey's record, until it's
// complete, read and settled; and, for one that extends what's there, the architect's note on what it builds on. Work
// already begun goes on.
export function heldForWhole(task: Task, byId: Map<string, Task>): { on: "record" | "note"; why: string } | null {
  if (task.branch) return null;
  const journey = task.kind === "feature" && task.parent ? byId.get(task.parent) : undefined;
  const early = journey && isWhole(journey) ? notReady(journey.journey) : null;
  if (early) return { on: "record", why: `waits for journey ${journey?.id}: ${early} (a6g journey show ${journey?.id})` };
  return task.structure?.state === "wanted"
    ? { on: "note", why: `extends what's there, and waits for the architect's note on what it builds on (a6g task structure ${task.id} …)` }
    : null;
}

export function claimRefusal(task: Task, role: string, all: Task[], hold: Hold | null = null): string | null {
  if (task.role && task.role !== role) return `task ${task.id} is meant for the ${task.role}`;
  const kinds = task.role ? BUILT_KINDS : CLAIMS[role];
  if (!kinds) return `the ${role} doesn't claim tasks that aren't meant for it; builders, testers and the scaffolder do`;
  if (task.status !== "approved") return `task ${task.id} is ${task.status}, not approved`;
  if (task[WITHHELD]) return task[WITHHELD];
  if (!kinds.includes(task.kind)) return `task ${task.id} is ${task.kind} work, which the ${role} doesn't take (it takes ${kinds.join(", ")})`;
  const byId = new Map(all.map((t) => [t.id, t]));
  const waiting = task.after.filter((id) => byId.get(id)?.status !== "done");
  if (waiting.length) return `task ${task.id} waits for ${waiting.map((id) => `${id} (${byId.get(id)?.status ?? "missing"})`).join(", ")}`;
  if (awaitsStream(task))
    return `task ${task.id} waits for its thinking stream (${
      task.stream?.state === "concept" ? "its concept is in, for the planner to judge" : "wanted, and not run yet"
    }): nobody builds it until the planner settles what's built`;
  const held = heldForWhole(task, byId);
  if (held) return `task ${task.id} ${held.why}`;
  if (awaitsPrototype(task))
    return `task ${task.id} waits for its prototypes: nobody builds it until the operator has picked a version (a6g task show ${task.id})`;
  const lead = leadOf(task, byId);
  if (lead) return `task ${task.id} is built with #${lead.id}, on its branch: claim that one`;
  const design = FOUNDATION.includes(task.kind) ? null : designOpen(all);
  if (design)
    return `task ${task.id} waits for the operator to agree the design (#${design.id}, ${design.status}): until then only ${FOUNDATION.join(" and ")} work is claimed`;
  const conflict = conflictOf(
    task,
    all.filter((t) => t.status === "building")
  );
  if (conflict) return `task ${conflict.id} is being built on the same ${conflict.area === task.area && task.area ? `area (${task.area})` : "files"}`;
  return holdRefusal(task, hold);
}

// What a task waits on that will never be done: closed as rejected, or gone. Nobody claims it, and nothing says so: 22 of a
// team's open tasks waited like this on work that had been closed and filed again under another number.
export function deadWaits(t: Task, all: Task[]): string[] {
  if (["done", "rejected"].includes(t.status)) return [];
  const status = new Map(all.map((x) => [x.id, x.status]));
  return t.after.filter((id) => !status.has(id) || status.get(id) === "rejected");
}
// Who waits on `old`, moved to wait on `now` in its place, where that work was closed and filed again. Null when it
// doesn't wait on it, or when `now` itself waits on it, however far down: the two would wait on each other for good.
export function waitsInstead(t: Task, old: string, now: string, all: Task[]): Task | null {
  const swap = (ids: string[]): string[] => [...new Set(ids.map((id) => (id === old ? now : id)))];
  const named = t.after.includes(old) || t.wait?.on.includes(old) || t.handsOff?.until?.includes(old);
  if (!named || t.id === now || ["done", "rejected"].includes(t.status)) return null;
  const byId = new Map(all.map((x) => [x.id, x]));
  const seen = new Set<string>();
  const next = [now];
  for (let id = next.pop(); id !== undefined; id = next.pop()) {
    if (id === t.id) return null;
    if (seen.has(id)) continue;
    seen.add(id);
    const x = byId.get(id);
    next.push(...(x?.after ?? []), ...(x?.wait?.on ?? []));
  }
  return {
    ...t,
    after: swap(t.after),
    ...(t.wait ? { wait: { ...t.wait, on: swap(t.wait.on) } } : {}),
    ...(t.handsOff?.until ? { handsOff: { ...t.handsOff, until: swap(t.handsOff.until) } } : {}),
  };
}

// Whether work on an approved task may go on: it says approved, and its approval stands (WITHHELD). For whoever starts work
// on one without claiming it.
export const isApproved = (t: Task): boolean => t.status === "approved" && !t[WITHHELD];

// The order `role` claims in: the kinds that are its own first (OWN), then claim order (claimRank).
export function claimRankFor(role: string, all: Task[]): (a: Task, b: Task) => number {
  const own = OWN[role] ?? CLAIMS[role] ?? [];
  const rank = claimRank(all);
  const first = (t: Task): number => (own.includes(t.kind) ? 0 : 1);
  return (a, b) => first(a) - first(b) || rank(a, b);
}

// Whether a claim that names no task may take this one: a held one is claimed only by its number, by whoever is told to.
export const claimedUnnamed = (t: Task, role: string, all: Task[], hold: Hold | null = null): boolean =>
  !isHeld(t) && claimRefusal(t, role, all, hold) === null;
// The task `role` should claim next, of those it may: the first in its claim order (claimRankFor). `skip` passes over
// some for now (release.ts ideasHeld).
export function nextClaim(all: Task[], role: string, kind?: Kind, hold: Hold | null = null, skip: (t: Task) => boolean = () => false): Task | null {
  return (
    all.filter((t) => (kind === undefined || t.kind === kind) && !skip(t) && claimedUnnamed(t, role, all, hold)).sort(claimRankFor(role, all))[0] ?? null
  );
}

// The branch name a claimant uses, matching its role's pattern (a6g/b142-resume-a-recording, a6g/t-142-…, a6g/s142-…).
export function branchFor(task: Task, role: string, prefix: string): string {
  const slug =
    task.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/, "") || "task";
  if (!CLAIMS[role]) return `${prefix}/x-${role}-${task.id}-${slug}`;
  const name = role === "tester" ? `${prefix}/t-${task.id}-${slug}` : `${prefix}/${role === "scaffolder" ? "s" : "b"}${task.id}-${slug}`;
  // Never one of its own prototypes' (prototype.ts), which don't merge.
  return task.prototype?.versions.some((v) => v.branch === name) ? `${name}-built` : name;
}

// The ticket a branch's name gives: the number in the first part after the prefix (a6g/b12-x/v2-y closes 12, and a
// tester's a6g/t-12-x closes 12).
export function ticketOf(branch: string, prefix: string): string | undefined {
  const rest = branch.startsWith(`${prefix}/`) ? branch.slice(prefix.length + 1) : branch.includes("/") ? branch.slice(branch.indexOf("/") + 1) : branch;
  return /^(?:[a-z]*|t-|x-[a-z][a-z0-9-]*?-)(\d+)-/.exec(rest.split("/")[0] ?? "")?.[1];
}

// What an allowance is for: a task's branch that checks less, or the team's own branch, where on a team that merges
// through GitHub or GitLab someone pushed changes to the team's rules (lib/connect/incoming.ts).
export const allowsRules = (allow: { branch: string }): boolean => ticketOf(allow.branch, "") === undefined;

// A journey groups tasks, which are approved one by one; it needs no approval of its own. It's due its verification
// once its children are all done (or rejected), at least one done: worked out wherever it's shown, never stored.
export function journeyDue(journey: Task, all: Task[]): boolean {
  if (journey.kind !== "journey" || journey.status === "done" || journey.status === "rejected") return false;
  const children = all.filter((t) => t.parent === journey.id);
  return children.some((t) => t.status === "done") && children.every((t) => t.status === "done" || t.status === "rejected");
}

// An event in a document's history, and the document with it.
export function withEvent<T extends { history: Event[]; updatedAt: string }>(
  doc: T,
  by: Actor,
  what: string,
  moved: Pick<Event, "from" | "to" | "sha"> = {}
): T {
  const at = nowIso();
  return { ...doc, updatedAt: at, history: [...doc.history, { at, by, what, ...moved }].slice(-200) };
}
