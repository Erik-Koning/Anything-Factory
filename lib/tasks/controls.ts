// What the operator asks of a team, from the CLI (a6g pause, resume, budget, agreement, decision review) or the web
// app: an append-only log in the team's store, beside its task graph (k1, k2, …). The watchdog applies each new one in
// the run folder (lib/holds.ts); claims read the latest pause from the store itself, so a hold stops new work the
// moment it's asked for, and the commands that ask the operator or decide for them read the latest agreement there.
//
// A pause has a scope:
//   now        what pausing always did: nothing starts or merges; running members finish their turn.
//   tasks      the work under way finishes (built, reviewed, sent back and fixed, merged); nothing new is claimed.
//   journeys   the journeys under way (or those chosen) finish, verification and polish included; nothing else starts.
// Either graceful scope ends in the same pause as "now" once nothing in it can move (it has settled), with a report of
// where the team stands; work stays stopped until the operator resumes it. Or, when they asked for that with the pause
// (`until` "reset"), until the usage limit the team waits on resets: its lead's watchdog resumes it then (lib/holds.ts
// keepReset), for a team paused because its subscription was used up.
//
// One kind is no ask but the budget's word to the operator: a `warning` that four fifths of a limit is spent (or that
// the budget can't be checked yet), recorded by the lead's watchdog as it warns them on the machine, so the web app
// emails it too (web/server/events.ts). Nothing applies it.
import { type Agreement, DEFAULT_AGREEMENT, normalised } from "./agreement.ts";
import { type Approval, designOpen, FOUNDATION, journeyDue, nowIso, Refused, type Doc, type Task, WITHHELD } from "./model.ts";
import type { MacAsk, MacProgress } from "./mac.ts";
import type { MapAsk } from "./map.ts";
import type { CheckAsk } from "./your-checks.ts";
import type { SecretAsk } from "./sealed.ts";
import { SILENT_MINUTES, START_EXPIRES_HOURS, type StartAsk, startCommand, startEnded, type StartProgress, type StartStep } from "./start.ts";

export const HOLD_SCOPES = ["now", "tasks", "journeys"] as const;
export type HoldScope = (typeof HOLD_SCOPES)[number];
export const isHoldScope = (value: unknown): value is HoldScope => typeof value === "string" && (HOLD_SCOPES as readonly string[]).includes(value);

// A team's spending limits, each optional: per calendar day and week on the lead's clock, and in all since `since`
// (lib/budget.ts enforces them). In API-equivalent US dollars (lib/prices.ts), or with `unit` "subscription", in
// percent of one Claude subscription's weekly limit (lib/subscriptions.ts measures what that comes to): 60 is three
// fifths of a subscription's week, 150 one and a half subscriptions'. With `autoResume`, a team the budget paused for
// a day or a week starts again when the next one does. `accounts` limits what the team spends on one subscription, in
// the same unit (percent of that subscription's week): reaching one moves the team to its next subscription
// (lib/steer.ts), it doesn't pause it.
export interface Limits {
  daily: number | null;
  weekly: number | null;
  total: number | null;
  since: string;
  autoResume: boolean;
  unit?: "usd" | "subscription";
  accounts?: Record<string, AccountLimits>;
  // What the team may spend on one machine a day and a week, by the machine's name, in the budget's unit: at its limit that
  // one starts nobody more until the next day or week does, and the team goes on on the others (lib/budget.ts machinesSpent).
  machines?: Record<string, Pick<AccountLimits, "daily" | "weekly">>;
  // When spending that goes nowhere is stopped (lib/loops.ts): a task, and the team, after so many API-equivalent dollars
  // with nothing moving forward; null turns one off, and one left out is the factory's (LOOP_DEFAULTS). A budget with
  // no limit of its own may carry only these.
  loops?: { task?: number | null; team?: number | null };
}
export interface AccountLimits {
  daily: number | null;
  weekly: number | null;
  total: number | null;
}

// The operator's review of a decision the team made for them (lib/tasks/decisions.ts): agreed, or overturned with what
// to do instead.
export const REVIEW_VERDICTS = ["agreed", "overturned"] as const;
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];
export interface ReviewAsk {
  decision: string;
  verdict: ReviewVerdict;
  note: string;
}

// Which subscriptions a team runs on, on one machine (lib/subscriptions.ts TeamUse): every role's list (`role` null), or
// one role's own, in order. An empty list clears it: a role's own goes back to the team's, the team's to the machine's own
// login. `machine`: the one that's for, by the id the web app linked it under; without one it's the lead's.
export interface SubscriptionsAsk {
  role: string | null;
  use: string[];
  machine?: { id: string; name: string };
}

// What the operator may ask a team's lead to do at once, from the web app; the lead's watchdog runs each as a job of its
// own (a6g act), so its minute never waits on one:
//   rotate      a fresh planner thread, once the planner is idle with no member running (a6g rotate)
//   env         its environment restarted, the app and its stack (a6g env restart), once nothing holds the app
//   upgrade     the team moved to the newest factory version installed on its lead (a6g upgrade), the pin committed
//   wake        the watchdog run for it now (a6g start), not at its next run; a paused team stays paused
//   unregister  the team taken off its lead (a6g unregister: its T3 instances and registry entry; its checkout, run
//               folder and history stay, and a6g register brings it back), and off the web app with it (retiredOf)
//   interrupt   every member at work and the planner's turn stopped at once (lib/actions.ts interruptTeam), on a team
//               paused now: the web app's Stop and interrupt, and a6g pause --interrupt, ask for the pause with it
//   allow       one commit of a branch that checks less allowed to merge (a6g harness allow), as the operator answers a
//               question that carries it (Ask.allow): `allow` says which, and why
//   check       the operator's verdict on one of the team's own checks (a6g verdict check), where the map gives it to
//               them: `check` says which, on what, and the verdict
//   map         the team's map of hand-offs changed (.a6g/handoffs.json), or played back against its history: `map` says how
export const TEAM_ACTIONS = ["rotate", "env", "upgrade", "wake", "unregister", "interrupt", "allow", "check", "map"] as const;
export type TeamAction = (typeof TEAM_ACTIONS)[number];
export const isTeamAction = (value: unknown): value is TeamAction => typeof value === "string" && (TEAM_ACTIONS as readonly string[]).includes(value);

// What an ask to allow a commit allows: the task whose question carried it, the branch, its exact commit, and the
// operator's reason, which goes with the allowance as a6g harness allow --why does.
export interface AllowAsk {
  task: string;
  branch: string;
  sha: string;
  why: string;
}

// The lead's word on an action: a job runs it (started), it can't yet and why (waiting), or what came of it (done,
// failed), with what the job said.
export const ACTED_OUTCOMES = ["started", "waiting", "done", "failed"] as const;
export type ActedOutcome = (typeof ACTED_OUTCOMES)[number];
export interface Acted {
  of: string;
  outcome: ActedOutcome;
  said: string;
}

export interface Control extends Doc {
  team: string;
  // `start` and `starting` come before the team does: an ask to start it, and the machine's word on each step
  // (start.ts), and `stop-start`, an ask to call one off (`of`: which). The watchdog of the team they made passes over
  // them. `retire` and `restore` take the team off the web app and put it back (retiredOf); only the app reads them. `action` asks the team's lead to do something at once
  // (TEAM_ACTIONS), and `acted` is the lead's word on it. `warning` is the budget's word to the operator (its note).
  // `secret` asks the lead to store a secret the operator sealed to it (sealed.ts); the lead's word on it is an `acted`
  // too. `mac` asks one Mac to build for the team, leave it or lead it, `mac-said` is that Mac's word on it, or the
  // lead's, and `mac-withdrawn` takes the ask back (mac.ts).
  kind:
    | "pause"
    | "resume"
    | "budget"
    | "agreement"
    | "review"
    | "subscriptions"
    | "start"
    | "starting"
    | "stop-start"
    | "retire"
    | "restore"
    | "action"
    | "acted"
    | "warning"
    | "secret"
    | "mac"
    | "mac-said"
    | "mac-withdrawn";
  // "operator" (the CLI), "web:<stakeholder id>" (an admin on the web app), "budget" (the watchdog, at a limit),
  // "reset" (the watchdog, ending a pause asked to end at the usage limit's reset), or "machine:<name>" (a machine's
  // word on an ask to start a team).
  by: string;
  at: string;
  // The operator's words: a resume's feedback goes to the planner.
  note: string;
  // A pause: how far work goes, and what may still be claimed, fixed when it was asked for.
  scope: HoldScope | null;
  tasks: string[];
  journeys: string[];
  // A pause of the operator's that ends by itself: "reset", once the usage limit the team waits on resets. Absent or
  // null: it stays until they resume the team.
  until?: "reset" | null;
  // A budget: the limits from now on (null: none).
  limits: Limits | null;
  // A pause or resume the budget made: which limit, for which period ("daily:2026-11-04", "weekly:2026-11-02",
  // "total:2026-10-02"), and ":hard" for the pause past the limit's last tenth. Null for the operator's. A warning: the
  // limit, period and amount it warns of (lib/budget.ts BudgetMove's key).
  trigger?: string | null;
  // An agreement: the working agreement from now on, whole (lib/tasks/agreement.ts).
  agreement?: Agreement | null;
  // A review: the operator's verdict on one decision.
  review?: ReviewAsk | null;
  // Subscriptions: the list from now on.
  subscriptions?: SubscriptionsAsk | null;
  // A start: the ask, or null to withdraw the one before it.
  start?: StartAsk | null;
  // Starting: where the machine has got with an ask.
  starting?: StartProgress | null;
  // An ask to one Mac about its part in the team, and where it, or the lead, has got with one.
  mac?: MacAsk | null;
  macSaid?: MacProgress | null;
  // An ask to call a start off, or to withdraw one to a Mac: the id of the ask it's about, so it says nothing of another
  // under the same name.
  of?: string | null;
  // An action: what the lead is asked to do, and for allow, the commit.
  action?: TeamAction | null;
  allow?: AllowAsk | null;
  // For map, the change (map.ts).
  map?: MapAsk | null;
  // An ask to record the operator's verdict on a check of the team's own.
  check?: CheckAsk;
  // Acted: the lead's word on an action.
  acted?: Acted | null;
  // A secret: for which task, where it goes and to which Mac's key; never the value.
  secret?: SecretAsk | null;
  // Whose yes this is, where the team's organisation says who may ask it (organisation.ts needOf): the machine that
  // applies it checks them against the organisation again (lib/control-trust.ts).
  approvals?: Approval[];
  // The web app's signature over an ask only the operator may make (signed.ts): allowing a commit, storing a secret, changing
  // the map.
  sig?: string;
  // And its signature over the whole ask, which every ask of the web app's carries (signed.ts proven).
  proof?: string;
}

// The pause in force, from the latest pause or resume.
export interface Hold {
  control: string;
  scope: HoldScope;
  tasks: string[];
  journeys: string[];
  since: string;
  by: string;
  note: string;
  // "reset" when it ends by itself at the usage limit's reset (endsAtReset).
  until?: "reset" | null;
}

// When a pause asked to end at the usage limit's reset does, as the lead's readings of the team's subscriptions said at
// `found`: `at` is null while none says when, `why` is the limit in words ("default has used its week"), and `guess`
// says no subscription was closed to the team then, so it's the limit nearest its end ("default's week, at 63%").
export interface ResetAt {
  at: string | null;
  why: string;
  guess: boolean;
  found: string;
}

// A hold as the watchdog keeps it (the run folder's hold.json) and reports it to the web app: what's still moving,
// what can't move without the operator, and once it settled, when and the report. And for one that ends at the usage
// limit's reset, when that is.
export interface HoldState extends Hold {
  settledAt: string | null;
  left: string[];
  stuck: string[];
  report: string | null;
  reset?: ResetAt | null;
  // Kept by a machine that took over from a lead that had paused the team, where nothing signed proves the pause
  // (lib/takeover.ts): the store has none that counts here, and the team stays paused all the same.
  carried?: boolean;
}

// Work that's begun: being built, in review, or sent back for changes (approved again, its branch made).
const started = (t: Task): boolean => t.status === "building" || t.status === "review" || (t.status === "approved" && t.branch !== null);
const finished = (t: Task): boolean => t.status === "done" || t.status === "rejected";

// The journeys under way: not finished, with a task begun or done.
export function journeysUnderWay(all: Task[]): Task[] {
  return all.filter((j) => j.kind === "journey" && !finished(j) && all.some((t) => t.parent === j.id && (started(t) || t.status === "done")));
}

const blank = { note: "", scope: null, tasks: [], journeys: [], limits: null };

// A pause, its scope fixed against the graph as it is now. `journeys` picks some of those under way; by default, all.
// `until` "reset" ends it at the usage limit's reset.
export function pauseControl(
  all: Task[],
  team: string,
  ask: { scope: HoldScope; journeys?: string[] | undefined; by: string; note?: string; until?: "reset" | null | undefined },
  at = nowIso()
): Omit<Control, "id" | "version"> {
  const tasks = ask.scope === "now" ? [] : all.filter(started).map((t) => t.id);
  let journeys: string[] = [];
  if (ask.scope === "journeys") {
    const underWay = journeysUnderWay(all).map((j) => j.id);
    if (ask.journeys?.length) {
      for (const id of ask.journeys) {
        const j = all.find((t) => t.id === id);
        if (!j || j.kind !== "journey") throw new Refused(`#${id} isn't a journey`);
        if (finished(j)) throw new Refused(`journey #${id} is ${j.status} already`);
      }
      journeys = [...new Set(ask.journeys)];
    } else journeys = underWay;
    if (!journeys.length) throw new Refused("no journey is under way: pause after the current tasks, or now");
  }
  return {
    ...blank,
    team,
    kind: "pause",
    by: ask.by,
    at,
    note: ask.note?.trim() ?? "",
    scope: ask.scope,
    tasks,
    journeys,
    ...(ask.until ? { until: ask.until } : {}),
  };
}

export const resumeControl = (team: string, by: string, note = "", at = nowIso()): Omit<Control, "id" | "version"> => ({
  ...blank,
  team,
  kind: "resume",
  by,
  at,
  note: note.trim(),
});

// The budget's warning to the operator, in its words (`note`), for the limit and period `trigger` names: once each.
export const warningControl = (team: string, text: string, trigger: string, at = nowIso()): Omit<Control, "id" | "version"> => ({
  ...blank,
  team,
  kind: "warning",
  by: "budget",
  at,
  note: text,
  trigger,
});

export const budgetControl = (team: string, by: string, limits: Limits | null, at = nowIso()): Omit<Control, "id" | "version"> => ({
  ...blank,
  team,
  kind: "budget",
  by,
  at,
  limits,
});

// The pause in force, of those since the last resume: a pause now outranks a graceful one (a stopped team isn't
// reopened by asking it to finish something; the watchdog records one when a hold settles), otherwise the latest.
// Controls come oldest first, as the store lists them.
export function holdOf(controls: Control[]): Hold | null {
  const pauses = controls.slice(controls.findLastIndex((c) => c.kind === "resume") + 1).filter((c) => c.kind === "pause" && c.scope);
  const chosen = pauses.findLast((c) => c.scope === "now") ?? pauses.at(-1);
  if (!chosen?.scope) return null;
  return {
    control: chosen.id,
    scope: chosen.scope,
    tasks: chosen.tasks,
    journeys: chosen.journeys,
    since: chosen.at,
    by: chosen.by,
    note: chosen.note,
    ...(endsAtReset(controls) ? { until: "reset" as const } : {}),
  };
}

// Who resumes a team at the usage limit's reset: the lead's watchdog, under this name.
export const RESET = "reset";

// Whether the pause in force ends by itself at the usage limit's reset: the operator's latest pause since the last
// resume asked for that (a later one that didn't takes it back), and the budget made none since, as a team it paused
// waits for the budget or the operator. The watchdog's record of a hold that settled is neither's.
export function endsAtReset(controls: Control[]): boolean {
  const pauses = controls
    .slice(controls.findLastIndex((c) => c.kind === "resume") + 1)
    .filter((c) => c.kind === "pause" && c.scope && c.by !== "watchdog");
  return !budgetHolds(controls) && pauses.at(-1)?.until === "reset";
}

// Whether the budget made one of the pauses in force.
export const budgetHolds = (controls: Control[]): boolean =>
  controls.slice(controls.findLastIndex((c) => c.kind === "resume") + 1).some((c) => c.kind === "pause" && c.scope && c.by === "budget");

// The pause the watchdog records once a graceful hold has settled, so every machine's claims see the team stopped.
export const settledControl = (team: string, hold: Hold, at = nowIso()): Omit<Control, "id" | "version"> => ({
  ...blank,
  team,
  kind: "pause",
  by: "watchdog",
  at,
  note: `the pause after ${describeHold(hold)} settled`,
  scope: "now",
});

// The limits in force: the latest budget's.
// The limit from above the team that a pause by "budget" was made for (lib/budget.ts Cap), or null for the team's own
// budget. Its trigger names it after the period, with a + where the pause ends by itself: "daily:2026-12-22^acme+".
export function capOf(trigger: string | null | undefined): { id: string; auto: boolean } | null {
  const id = (trigger ?? "").replace(/:hard$/, "").split("^")[1];
  return id === undefined ? null : { id: id.replace(/\+$/, ""), auto: id.endsWith("+") };
}

export const limitsOf = (controls: Control[]): Limits | null => controls.findLast((c) => c.kind === "budget")?.limits ?? null;

// A new working agreement, whole: the one in force from the moment it's recorded.
export const agreementControl = (team: string, by: string, agreement: Agreement, at = nowIso()): Omit<Control, "id" | "version"> => ({
  ...blank,
  team,
  kind: "agreement",
  by,
  at,
  agreement,
});

// The working agreement in force, and the control that set it (null: nobody has, so it's the default).
export function agreementOf(controls: Control[]): { agreement: Agreement; control: Control | null } {
  const control = controls.findLast((c) => c.kind === "agreement" && c.agreement) ?? null;
  return { agreement: control ? normalised(control.agreement) : DEFAULT_AGREEMENT, control };
}

// The operator's review of a decision (lib/tasks/decisions.ts checks it against the record first).
export const reviewControl = (team: string, by: string, review: ReviewAsk, at = nowIso()): Omit<Control, "id" | "version"> => ({
  ...blank,
  team,
  kind: "review",
  by,
  at,
  note: review.note,
  review,
});

// The team's subscriptions on a machine from now on (its watchdog writes the list and moves the roles, lib/steer.ts).
export const subscriptionsControl = (team: string, by: string, ask: SubscriptionsAsk, at = nowIso()): Omit<Control, "id" | "version"> => ({
  ...blank,
  team,
  kind: "subscriptions",
  by,
  at,
  subscriptions: { role: ask.role, use: [...new Set(ask.use)], ...(ask.machine ? { machine: ask.machine } : {}) },
});

// An ask to start the team `team` (start.ts), or null to withdraw the one before it.
export const startControl = (team: string, by: string, ask: StartAsk | null, at = nowIso()): Omit<Control, "id" | "version"> => ({
  ...blank,
  team,
  kind: "start",
  by,
  at,
  start: ask,
});

// A machine's word on an ask: the step it has reached, or why it stopped.
export const startingControl = (team: string, machine: string, progress: StartProgress, at = nowIso()): Omit<Control, "id" | "version"> => ({
  ...blank,
  team,
  kind: "starting",
  by: `machine:${machine}`,
  at,
  starting: progress,
});

// An ask to call off the start that the ask `of` made, while its machine is at it.
export const stopStartControl = (team: string, by: string, of: string, at = nowIso()): Omit<Control, "id" | "version"> => ({
  ...blank,
  team,
  kind: "stop-start",
  by,
  at,
  of,
});

// An ask to one Mac about its part in the team (mac.ts), and a machine's word on it.
export const macControl = (team: string, by: string, ask: MacAsk, at = nowIso()): Omit<Control, "id" | "version"> => ({
  ...blank,
  team,
  kind: "mac",
  by,
  at,
  mac: ask,
});
export const macSaidControl = (team: string, machine: string, progress: MacProgress, at = nowIso()): Omit<Control, "id" | "version"> => ({
  ...blank,
  team,
  kind: "mac-said",
  by: `machine:${machine}`,
  at,
  macSaid: progress,
});

export const macWithdrawnControl = (team: string, by: string, of: string, at = nowIso()): Omit<Control, "id" | "version"> => ({
  ...blank,
  team,
  kind: "mac-withdrawn",
  by,
  at,
  of,
});

// The team off the web app from now on (`note`: why, for the record), or back on it. Its tasks and history stay; only
// what the app lists changes.
export const retireControl = (team: string, by: string, note = "", at = nowIso()): Omit<Control, "id" | "version"> => ({
  ...blank,
  team,
  kind: "retire",
  by,
  at,
  note: note.trim(),
});
export const restoreControl = (team: string, by: string, at = nowIso()): Omit<Control, "id" | "version"> => ({
  ...blank,
  team,
  kind: "restore",
  by,
  at,
});

// The control that took the team off the web app, while it's off: the newest of its retires, restores and asks to
// unregister it (deleting it, on the web app), when that isn't a restore. Controls come oldest first, as the store
// lists them.
const offOrOn = (c: Control): boolean => c.kind === "retire" || c.kind === "restore" || (c.kind === "action" && c.action === "unregister");
export const retiredOf = (controls: readonly Control[]): Control | null => {
  const last = controls.findLast(offOrOn);
  return last && last.kind !== "restore" ? last : null;
};
// That control, while the team is still off: a report from its lead after it means a machine runs it again (one that was
// asleep, or a lead moved to another machine), and a team a machine runs is never hidden. A team deleted (an ask to
// unregister it) stays off whatever its lead reports in the minute before it's taken off: a6g register on its Mac puts it
// back.
export const offSite = (team: { status: { at: string } | null }, retired: Control | null): Control | null =>
  retired && (retired.kind === "action" || !(team.status?.at && team.status.at > retired.at)) ? retired : null;

// An ask for the team's lead to do something at once (TEAM_ACTIONS); `note` is the operator's, for the record. An ask
// to allow a commit says which (`allow`).
export const actionControl = (
  team: string,
  by: string,
  action: TeamAction,
  note = "",
  at = nowIso(),
  allow: AllowAsk | null = null
): Omit<Control, "id" | "version"> => ({
  ...blank,
  team,
  kind: "action",
  by,
  at,
  note: note.trim(),
  action,
  ...(action === "allow" && allow ? { allow } : {}),
});

// The lead's word on an action: what came of it, or how far it has got.
// The operator's verdict on one of the team's own checks.
export const checkControl = (team: string, by: string, check: CheckAsk, at = nowIso()): Omit<Control, "id" | "version"> => ({
  ...actionControl(team, by, "check", check.note, at),
  check,
});
// A change to the team's map, or a try at one.
export const mapControl = (team: string, by: string, map: MapAsk, note = "", at = nowIso()): Omit<Control, "id" | "version"> => ({
  ...actionControl(team, by, "map", note, at),
  map,
});
export const actedControl = (team: string, machine: string, acted: Acted, at = nowIso()): Omit<Control, "id" | "version"> => ({
  ...blank,
  team,
  kind: "acted",
  by: `machine:${machine}`,
  at,
  acted,
});

// Each action and where it stands: the lead's newest word on it, or "asked" while it has said nothing. Newest first.
export interface ActionState {
  control: Control;
  action: TeamAction;
  outcome: ActedOutcome | "asked";
  said: string;
  at: string;
}
export function actionsOf(controls: readonly Control[]): ActionState[] {
  const words = new Map<string, Control>();
  for (const c of controls) if (c.kind === "acted" && c.acted) words.set(c.acted.of, c);
  return controls
    .filter((c) => c.kind === "action" && isTeamAction(c.action))
    .map((control): ActionState => {
      const word = words.get(control.id);
      return {
        control,
        action: control.action as TeamAction,
        outcome: word?.acted?.outcome ?? "asked",
        said: word?.acted?.said ?? "",
        at: word?.at ?? control.at,
      };
    })
    .reverse();
}

// What each action is, as a button names it and as a line of a list begins.
export const ACTION_WORDS: Record<TeamAction, { button: string; asked: string }> = {
  rotate: { button: "Restart the planner", asked: "Asked to restart the planner" },
  env: { button: "Restart the environment", asked: "Asked to restart the environment" },
  upgrade: { button: "Upgrade the factory", asked: "Asked to upgrade the factory" },
  wake: { button: "Wake it now", asked: "Asked to wake the team now" },
  unregister: { button: "Delete the team", asked: "Asked to delete the team" },
  interrupt: { button: "Stop and interrupt", asked: "Asked to stop the team and interrupt its work" },
  allow: { button: "Allow this commit", asked: "Asked to allow a commit that checks less" },
  check: { button: "Give the check", asked: "Asked to record a check" },
  map: { button: "Change who does what", asked: "Asked to change who does each hand-off" },
};

// Whether an action is still on its way: asked, started or waiting. One of the same kind (for allow and check, the same task's)
// isn't asked again meanwhile.
export const actionOpen = (s: Pick<ActionState, "outcome">): boolean => s.outcome === "asked" || s.outcome === "started" || s.outcome === "waiting";
export const sameAction = (s: Pick<ActionState, "action" | "control">, action: TeamAction, task: string | null = null): boolean =>
  s.action === action && (action === "allow" ? s.control.allow?.task === task : action === "check" ? s.control.check?.task === task : true);

// Where an ask to start a team stands: the newest ask under its name and the machine's newest word on it ("waiting"
// until it has said anything; "expired" once nothing picked it up in START_EXPIRES_HOURS). Null when there's no ask, or
// the newest was withdrawn.
export interface StartState {
  control: Control;
  ask: StartAsk;
  step: StartStep | "waiting" | "expired";
  // Over without a last word, at the step it had reached: its machine has said nothing for SILENT_MINUTES, or isn't linked
  // to the web app any more, which only the app knows (web/server/starts.ts). Null for one that isn't.
  lost: "silent" | "unlinked" | null;
  // The ask to call it off that its machine hasn't answered yet; and, for one that's over because one was carried out,
  // whose ask that was (a control's `by`).
  stopping: Control | null;
  calledOff: string | null;
  stoppedAt: StartStep | null;
  problem: string | null;
  // For one that stopped: what the command that failed said, what to do about it at the machine, and the command to
  // run there, when it's one the factory gives (start.ts startCommand).
  said: string | null;
  fix: string | null;
  command: string | null;
  // What the machine's steps did that the operator should know (the repository cloned or forked, the team waiting for
  // them), in order.
  notes: string[];
  // When it was asked, and when the machine last said anything about it.
  asked: string;
  at: string;
}
export function startOf(controls: Control[], now = Date.now()): StartState | null {
  const control = controls.findLast((c) => c.kind === "start");
  if (!control?.start) return null;
  const steps = controls.filter((c) => c.kind === "starting" && c.starting?.of === control.id);
  const said = steps.at(-1);
  // One that ended was the answer to an ask before it; carried on since, it can be called off again.
  const ended = controls.findLastIndex((c) => c.starting?.of === control.id && startEnded(c.starting.step));
  const underWay = said?.starting && !startEnded(said.starting.step);
  const stops = controls.filter((c) => c.kind === "stop-start" && c.of === control.id);
  const expired = !said && now - Date.parse(control.at) > START_EXPIRES_HOURS * 3_600_000;
  return {
    control,
    ask: control.start,
    step: said?.starting?.step ?? (expired ? "expired" : "waiting"),
    lost: underWay && now - Date.parse(said.at) > SILENT_MINUTES * 60_000 ? "silent" : null,
    stopping: underWay ? (stops.findLast((c) => controls.indexOf(c) > ended) ?? null) : null,
    calledOff: said?.starting?.step === "failed" && said.starting.calledOff === true ? (stops.at(-1)?.by ?? "operator") : null,
    stoppedAt: said?.starting?.stoppedAt ?? null,
    problem: said?.starting?.problem ?? null,
    said: said?.starting?.said ?? null,
    fix: said?.starting?.fix ?? null,
    command: startCommand(said?.starting?.command, control.team, control.start),
    notes: steps.flatMap((c) => (c.starting?.note ? [c.starting.note] : [])),
    asked: control.at,
    at: said?.at ?? control.at,
  };
}

// Whether its machine is at it: picked up, and not yet started, stopped or refused.
export const startUnderWay = (state: Pick<StartState, "step">): boolean => state.step !== "waiting" && state.step !== "expired" && !startEnded(state.step);

const ids = (list: string[]): string => list.map((id) => `#${id}`).join(", ");
export function describeHold(hold: Pick<Hold, "scope" | "tasks" | "journeys">): string {
  if (hold.scope === "now") return "now";
  if (hold.scope === "journeys") return `journey${hold.journeys.length === 1 ? "" : "s"} ${ids(hold.journeys)}`;
  return hold.tasks.length ? `the work under way (${ids(hold.tasks)})` : "the work under way (none)";
}

// Whether `task` may be claimed while `hold` is in force; null when it may.
export function holdRefusal(task: Task, hold: Hold | null): string | null {
  if (!hold) return null;
  if (hold.scope === "now") return "the operator paused the team: claim nothing until they resume it";
  if (hold.tasks.includes(task.id)) return null;
  if (hold.scope === "journeys" && task.parent !== null && hold.journeys.includes(task.parent)) return null;
  return `the operator is pausing the team after ${describeHold(hold)}; #${task.id} is outside that, so it waits until they resume it`;
}

const inScope = (t: Task, hold: Hold): boolean =>
  hold.tasks.includes(t.id) || (hold.scope === "journeys" && t.parent !== null && hold.journeys.includes(t.parent));

// A proposal no one has decided on for this long is waiting for the operator, as far as a hold is concerned.
export const UNDECIDED_MIN = 30;

// When a task was last claimed: its claim, or the latest move to building in its history.
const claimedAt = (t: Task): string | null => t.claim?.at ?? t.history.findLast((e) => e.to === "building")?.at ?? null;

// Where a graceful hold stands: `left` is what can still move (work, or the planner's and members' turns), `stuck` what
// can't without the operator. It has settled when nothing's left and no member is at work.
export function settling(hold: Hold, all: Task[], membersAtWork: number, now = Date.now()): { settled: boolean; left: string[]; stuck: string[] } {
  const left: string[] = [];
  const stuck: string[] = [];
  const byId = new Map(all.map((t) => [t.id, t]));
  // What's being built or in review finishes first; but work outside the hold claimed after it was asked for (by a
  // member on a factory version older than holds, or a claim that crossed it) isn't waited for: it waits for the resume.
  for (const t of all) {
    if (t.status !== "building" && t.status !== "review") continue;
    const line = `#${t.id} ${t.status === "building" ? "being built" : "in review"}: ${t.title}`;
    const at = claimedAt(t);
    if (!inScope(t, hold) && at !== null && at > hold.since)
      stuck.push(`${line} (started after the pause was asked, outside it: it waits for the resume)`);
    else left.push(line);
  }
  const scoped = all.filter((t) => t.kind !== "journey" && inScope(t, hold) && !finished(t) && t.status !== "building" && t.status !== "review");
  const design = designOpen(all);
  for (const t of scoped) {
    const waiting = t.after.filter((id) => byId.get(id)?.status !== "done");
    const outside = waiting.filter((id) => {
      const dep = byId.get(id);
      return !dep || !inScope(dep, hold) || dep.status === "blocked" || dep.status === "question" || dep.status === "rejected";
    });
    if (t.status === "blocked" || t.status === "question") stuck.push(`#${t.id} ${t.status}: ${t.title}`);
    else if (outside.length) stuck.push(`#${t.id} waits for ${ids(outside)}, which can't finish in this hold`);
    // Nobody claims it while the design check-in is open (model.ts claimRefusal), and that's the operator's to settle.
    else if (t.status === "approved" && design && !FOUNDATION.includes(t.kind))
      stuck.push(`#${t.id} waits for the design check-in (#${design.id}), which is the operator's to answer: ${t.title}`);
    else if (t[WITHHELD]) stuck.push(`${t[WITHHELD]}: ${t.title}`);
    else if (t.status === "approved") left.push(`#${t.id} to build${waiting.length ? ` after ${ids(waiting)}` : ""}: ${t.title}`);
    else if (now - Date.parse(t.updatedAt) >= UNDECIDED_MIN * 60_000) stuck.push(`#${t.id} ${t.status}, waiting for a decision: ${t.title}`);
    else left.push(`#${t.id} ${t.status}, for the planner or approver: ${t.title}`);
  }
  if (hold.scope === "journeys")
    for (const id of hold.journeys) {
      const j = byId.get(id);
      if (!j || finished(j)) continue;
      if (journeyDue(j, all)) left.push(`journey #${id} due its verification (the planner's)`);
      else if (!all.some((t) => t.parent === id && !finished(t))) stuck.push(`journey #${id} has no open tasks, and isn't done`);
    }
  if (membersAtWork > 0) left.push(`${membersAtWork} member${membersAtWork === 1 ? "" : "s"} at work`);
  return { settled: left.length === 0, left, stuck };
}

// What the operator reads once a hold settles: what got done since it was asked for, each journey, what waits for
// them, and what's next. Plain text, for email and the web app alike.
export function holdReport(hold: Hold, all: Task[], stuck: string[], extra: string[] = []): string {
  const doneSince = all.filter((t) => t.kind !== "journey" && t.status === "done" && t.history.some((e) => e.to === "done" && e.at >= hold.since));
  const journeys = all.filter((t) => t.kind === "journey");
  const questions = all.filter((t) => t.status === "question");
  const open = (status: string) => all.filter((t) => t.kind !== "journey" && t.status === status).length;
  const lines = [
    `Paused after ${describeHold(hold)}, as asked at ${hold.since.slice(0, 16).replace("T", " ")} UTC${hold.note ? ` ("${hold.note}")` : ""}.`,
    "",
    doneSince.length ? `Done since then (${doneSince.length}):` : "Nothing was finished since then.",
    ...doneSince.map((t) => `  #${t.id} ${t.title}`),
  ];
  if (journeys.length) {
    lines.push("", "Journeys:");
    for (const j of journeys) {
      const kids = all.filter((t) => t.parent === j.id && t.status !== "rejected");
      lines.push(`  #${j.id} ${j.title}: ${j.status}, ${kids.filter((t) => t.status === "done").length}/${kids.length} tasks done`);
    }
  }
  if (questions.length) lines.push("", "Waiting for you:", ...questions.map((t) => `  #${t.id} ${t.title}`));
  if (stuck.length) lines.push("", "Stopped in the hold, and why:", ...stuck.map((s) => `  ${s}`));
  lines.push("", `Not started: ${open("approved")} approved, ${open("proposed") + open("triage") + open("researching")} still being decided.`);
  if (extra.length) lines.push("", ...extra);
  lines.push(
    "",
    hold.until === "reset"
      ? "Work stays stopped until the team's usage limit resets, as you asked, or until you resume it (the web app's Resume, or a6g resume <team>), with any feedback for the planner."
      : "Work stays stopped until you resume the team (the web app's Resume, or a6g resume <team>), with any feedback for the planner."
  );
  return lines.join("\n");
}
