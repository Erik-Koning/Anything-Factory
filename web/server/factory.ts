// The factory's own task code, over the app's MongoClient: the same store, move table and decisions as the a6g CLI.
// The app keeps no rules of its own about tasks or requests; it only reads, and writes through these.
//
// Only these modules of ../lib/tasks are imported: mongo.ts (storeOver), store.ts (update), model.ts, requests.ts,
// decide.ts, answer.ts, add.ts, teams.ts, graph.ts, controls.ts, agreement.ts, decisions.ts, spend.ts, start.ts,
// mac.ts, on-team.ts, direction.ts and sealed.ts (server/secrets.ts).
// Never files.ts, ops.ts, machines.ts, migrate.ts or mongoUri.ts, and never openStore (the Keychain, the run folder and
// child processes are the CLI's).
import { seatsOf } from "../../lib/tasks/journey.ts";
import { approvalPart, approvalProven, proven, signed, signedPart } from "../../lib/tasks/signed.ts";
import { controlSigningKey } from "./control-key.ts";
import { addTask, type TaskInput } from "../../lib/tasks/add.ts";
import { type Agreement, agreementChanges, agreementFrom, directionSetting, type Level, LEVEL_NAMES, sameAgreement } from "../../lib/tasks/agreement.ts";
import { answer } from "../../lib/tasks/answer.ts";
import {
  actionControl,
  actionOpen,
  actionsOf,
  agreementControl,
  agreementOf,
  type AllowAsk,
  budgetControl,
  checkControl,
  type Control,
  holdOf,
  type HoldScope,
  type Limits,
  limitsOf,
  macControl,
  macWithdrawnControl,
  mapControl,
  pauseControl,
  restoreControl,
  resumeControl,
  retireControl,
  retiredOf,
  sameAction,
  startControl,
  stopStartControl,
  subscriptionsControl,
  type TeamAction,
} from "../../lib/tasks/controls.ts";
import type { MapAsk } from "../../lib/tasks/map.ts";
import type { CheckAsk } from "../../lib/tasks/your-checks.ts";
import type { StartAsk } from "../../lib/tasks/start.ts";
import { type MacAsk, macFrom } from "../../lib/tasks/mac.ts";
import { byNameNow, type TeamMachine } from "../../lib/tasks/on-team.ts";
import { councilTightened, type DecisionRecord, requestReview } from "../../lib/tasks/decisions.ts";
import type { UsageDay } from "../../lib/tasks/spend.ts";
import { type Decision, decide } from "../../lib/tasks/decide.ts";
import { answerDirection, askDirection, type DirectionVerdict } from "../../lib/tasks/direction.ts";
import { type Approval, type FeatureRequest, OPERATOR, Refused, type Stakeholder, type Task } from "../../lib/tasks/model.ts";
import { type MongoClientLike, storeOver } from "../../lib/tasks/mongo.ts";
import { type Principle, withdrawPrinciple } from "../../lib/tasks/principles.ts";
import { addRequest, stakeholderFor } from "../../lib/tasks/requests.ts";
import { type Store, update } from "../../lib/tasks/store.ts";
import type { TeamDoc } from "../../lib/tasks/teams.ts";
import { cache } from "react";
import { config } from "./config.ts";
import { graphDb, mongo } from "./db.ts";
import { organisationOfTeam } from "./organisations.ts";
import { teamTasks } from "./task-cache.ts";
import { trailed } from "./trail.ts";
import { beforeOrganisations, offSite, operatorPaused, quietSince } from "./views.ts";

export { Refused };
export type { Cycle, FeatureRequest, Stakeholder, Task } from "../../lib/tasks/model.ts";
export type { TeamDoc, TeamSubscriptions } from "../../lib/tasks/teams.ts";
export type { Control, HoldScope, HoldState, Limits, ResetAt, StartState } from "../../lib/tasks/controls.ts";
export type { StartAsk } from "../../lib/tasks/start.ts";
export {
  ACTION_WORDS,
  actionsOf,
  agreementOf,
  budgetHolds,
  describeHold,
  holdOf,
  isHoldScope,
  isTeamAction,
  journeysUnderWay,
  limitsOf,
  retiredOf,
} from "../../lib/tasks/controls.ts";
export type { ActionState, AllowAsk, TeamAction } from "../../lib/tasks/controls.ts";
export { actionOpen, sameAction } from "../../lib/tasks/controls.ts";
export type { Agreement } from "../../lib/tasks/agreement.ts";
export type { DecisionRecord } from "../../lib/tasks/decisions.ts";
export { limitDollars, percentOf, spendByWork, type Spend, type UsageDay } from "../../lib/tasks/spend.ts";

const stores = new Map<string, Store>();
// The client they're over: a script or a test that closed it (db.ts closeMongo) gets new ones.
let storesOver: unknown = null;

// An operator's approval that's given here, now, carries the app's signature where the team's Mac may ask for it: in an
// organisation, or a Mac that takes signed asks alone (lib/signed-asks.ts). `was` is the task as it's stored: an approval
// that's there already is somebody else's word, and is never signed for having been read.
async function vouched<T extends Pick<Task, "team" | "kind" | "title" | "body" | "createdAt" | "approval" | "proposal">>(
  store: Store,
  task: T,
  was: Task | null
): Promise<T> {
  if (!task.approval || (was && approvalPart({ ...task, approval: was.approval }) === approvalPart(task))) return task;
  const asked = (await organisationOfTeam(task.team)) !== null || (await store.team())?.status?.signedOnly === true;
  return asked ? approvalProven(task, controlSigningKey()) : task;
}

// An ask its lead takes only signed, as that lead can read it. Whose yes it carries is in what's signed, and a factory
// version from before organisations takes that for another's signature and refuses it: it's told nothing of them. It
// checks nobody's rights either, so what was asked for here is all there is; who agreed is in the site's own records.
async function readable<T extends Omit<Control, "id" | "version">>(own: Store, control: T): Promise<T> {
  if (!control.approvals?.length || signedPart(control) === null) return control;
  const team = await own.team();
  if (!team || !beforeOrganisations(team)) return control;
  const { approvals: _approvals, ...rest } = control;
  return rest as T;
}

// A team's store, one per team for the life of the process (never closed: closing would close the shared client): its
// every task is read from what this server keeps (task-cache.ts), with what changed since: the
// factory's own code that reads a team's tasks (deciding a proposal, adding a task) reads no more than a page does.
// Writes go to the database as they always did; the next read takes them in.
export function storeFor(team: string): Store {
  if (storesOver !== mongo()) {
    stores.clear();
    storesOver = mongo();
  }
  let store = stores.get(team);
  if (!store) {
    const own = storeOver(mongo() as unknown as MongoClientLike, { name: team, tasks: { store: "mongo", database: config().a6gDatabase, lead: null } });
    // What the operator asks of the team's lead carries the app's signature where only the operator may ask it.
    // And each write goes in the team's audit trail, where it keeps one (trail.ts).
    store = trailed(team, {
      ...own,
      tasks: {
        ...own.tasks,
        all: () => teamTasks(team),
        create: async (task) => own.tasks.create(await vouched(own, task, null)),
        createAs: async (id, task) => own.tasks.createAs(id, await vouched(own, task, null)),
        replace: async (task) => own.tasks.replace(await vouched(own, task, task.approval ? await own.tasks.get(task.id) : null)),
      },
      controls: {
        ...own.controls,
        create: async (control) => own.controls.create(proven(signed(await readable(own, control), controlSigningKey()), controlSigningKey())),
      },
    });
    stores.set(team, store);
  }
  return store;
}

// What a page reads more than once (its layouts and the page itself, each rendered at once), read once per request
// (React's cache: a server action reads afresh, and the page it renders after reads again).
const teamRows = cache(() => graphDb().collection<{ _id: string }>("teams").find({}).sort({ _id: 1 }).toArray());

// Every team that has published its settings (a6g register writes them; the lead's watchdog its status), but those
// taken off the site (retirements), unless `retired`: those are only for what keeps a team's name taken.
export async function allTeams({ retired = false }: { retired?: boolean } = {}): Promise<TeamDoc[]> {
  const [rows, off] = await Promise.all([teamRows(), retired ? Promise.resolve(new Map<string, Control>()) : retirements()]);
  return rows
    .map(({ _id, ...doc }) => ({ status: null, name: _id, title: _id, ...doc }) as unknown as TeamDoc)
    .filter((team) => !offSite(team, off.get(team.name) ?? null));
}

// Whose yes an ask carries, where the team's organisation says who may give it (server/approvals.ts yesTo). Asked for
// last, once everything else about the ask holds: it may keep the ask for a second person instead.
export type Yes = () => Promise<Approval[]>;
async function sent(store: Store, control: Omit<Control, "id" | "version">, yes: Yes | undefined): Promise<Control> {
  const approvals = (await yes?.()) ?? [];
  return store.controls.create(approvals.length ? { ...control, approvals } : control);
}

const numbered = (id: string): number => Number(/^k(\d+)$/.exec(id)?.[1] ?? 0);

// A team's tasks, its controls and what it decided for the operator, each read once per request: the tasks from what
// this server keeps of them, with what changed since (task-cache.ts).
export const tasksFor = cache((team: string): Promise<Task[]> => teamTasks(team));
export const controlsFor = cache((team: string): Promise<Control[]> => storeFor(team).controls.all());
export const decisionsFor = cache((team: string): Promise<DecisionRecord[]> => storeFor(team).decisions.all());

// The teams taken off the site, each with the control that took it off: the newest of a team's retires and restores is
// a retire (lib/tasks/controls.ts). An admin (from the overview) or the team's lead (a6g unregister) takes one off; an
// admin or a6g register puts it back. A report from its lead since puts it back too (views.ts offSite): the pages ask
// that of each team with its state.
export const retirements = cache(async (): Promise<Map<string, Control>> => {
  const rows = await graphDb()
    .collection("controls")
    .find({ $or: [{ kind: { $in: ["retire", "restore"] } }, { kind: "action", action: "unregister" }] })
    .toArray();
  const byTeam = new Map<string, Control[]>();
  for (const { _id: _ignored, ...doc } of rows) {
    const control = doc as unknown as Control;
    byTeam.set(control.team, [...(byTeam.get(control.team) ?? []), control]);
  }
  const off = new Map<string, Control>();
  for (const [team, controls] of byTeam) {
    const retired = retiredOf(controls.sort((a, b) => numbered(a.id) - numbered(b.id)));
    if (retired) off.set(team, retired);
  }
  return off;
});

// The teams a person has paused or stopped and not resumed (views.ts operatorPaused), from one read of every team's
// pauses and resumes, once per request: what waits on them isn't counted as waiting on you.
export const pausedTeams = cache(async (): Promise<Set<string>> => {
  const rows = await graphDb()
    .collection("controls")
    .find({ kind: { $in: ["pause", "resume"] } })
    .toArray();
  const byTeam = new Map<string, Control[]>();
  for (const { _id: _ignored, ...doc } of rows) {
    const control = doc as unknown as Control;
    byTeam.set(control.team, [...(byTeam.get(control.team) ?? []), control]);
  }
  const paused = new Set<string>();
  for (const [team, controls] of byTeam) if (operatorPaused(controls.sort((a, b) => numbered(a.id) - numbered(b.id)))) paused.add(team);
  return paused;
});

export const teamDoc = (team: string): Promise<TeamDoc | null> => storeFor(team).team();

// The person's stakeholder record on `team`: the one linked to their account, or the one with their email (made when
// new, by the factory's stakeholderFor), linked to it. Names and emails live here and in the accounts only.
export async function stakeholderOf(team: string, person: { userId: string; name: string; email: string }, role: string): Promise<Stakeholder> {
  const store = storeFor(team);
  const linked = (await store.stakeholders.all()).find((s) => s.userId === person.userId);
  if (linked) return linked;
  const found = await stakeholderFor(store, team, { name: person.name, email: person.email, role });
  if (found.userId === person.userId) return found;
  return update(store.stakeholders, found.id, (s) => ({ ...s, userId: person.userId }));
}

// The stakeholder linked to an account on `team`, without making one.
export async function linkedStakeholder(team: string, userId: string): Promise<Stakeholder | null> {
  return (await storeFor(team).stakeholders.all()).find((s) => s.userId === userId) ?? null;
}

// An account leaves a team: its stakeholder stays (the requests name it), no longer linked.
export async function unlinkStakeholder(team: string, userId: string): Promise<void> {
  const linked = await linkedStakeholder(team, userId);
  if (linked) await update(storeFor(team).stakeholders, linked.id, (s) => ({ ...s, userId: null }));
}

// A request from the web: from the person's stakeholder, by "operator" for an admin and "stakeholder" otherwise. The
// request carries ids and roles only.
export function sendRequest(
  team: string,
  { title, body, from, admin }: { title: string; body: string; from: string; admin: boolean }
): Promise<FeatureRequest> {
  return addRequest(storeFor(team), team, { title: title.trim(), body: body.trim(), from, by: admin ? OPERATOR : "stakeholder" });
}

// An admin's decision, as the operator, with the team's approval rules from its published settings (`read`, when the
// action read them already).
export async function decideAsOperator(
  team: string,
  id: string,
  decision: Decision,
  text: string,
  read?: TeamDoc | null,
  approvals?: Approval[]
): Promise<Task> {
  const settings = read === undefined ? await teamDoc(team) : read;
  if (!settings?.approval) throw new Refused(`${team} hasn't published its approval rules (a6g register publishes them)`);
  return decide(storeFor(team), id, decision, { who: OPERATOR, approval: settings.approval, text: text.trim(), approvals });
}

// An admin's answer to what waits on them (a question, or blocked work), as the operator: a note marked as the answer,
// which the lead's watchdog passes to the planner within a minute.
// `recommended`: the answer is the team's recommendation as it stood, with no words of the operator's (`text` empty):
// the factory writes the recommendation's and marks the note so (the hints on the working agreement count those).
// `seen`: that recommendation as the page showed it, which the factory holds the answer to. `read`: the task as the
// action read it just now, so it isn't read again.
// `principle`: the answer also confirms the principle the question carries, as the page showed it (only with the
// recommendation, which it goes with): the team then settles the next question it covers itself
// (lib/tasks/principles.ts). The factory holds the answer to that text, as it does to the recommendation's.
export const answerAsOperator = (
  team: string,
  id: string,
  text: string,
  recommended = false,
  seen?: string,
  read?: Task,
  principle?: string | null,
  approvals?: Approval[]
): Promise<Task> =>
  answer(storeFor(team), id, {
    who: OPERATOR,
    text,
    recommended,
    seen: recommended ? seen : undefined,
    read,
    approvals,
    ...(principle && recommended ? { principle: true as const, principleSeen: principle } : {}),
  });

// A principle the operator confirmed with an answer, withdrawn by an admin as the operator (lib/tasks/principles.ts):
// the team stops deciding by it; what it settled stands, for them to review.
export const withdrawPrincipleAsOperator = (team: string, id: string, approvals?: Approval[]): Promise<Principle> =>
  withdrawPrinciple(storeFor(team), id, OPERATOR, approvals);

// A direction proposal answered as the operator (lib/tasks/direction.ts): accepted (as written, or in their wording),
// its smaller step, not now (until when) or no, on the draft they read (`seen`, when it was handed in). Being signed
// in as someone who may decide for the team is enough: no authenticator code.
export const answerDirectionAsOperator = (
  team: string,
  id: string,
  ask: { verdict: DirectionVerdict; wording: string | null; until: string | null; reason: string; seen: string; approvals?: Approval[] }
): Promise<Task> => answerDirection(storeFor(team), id, { who: OPERATOR, ...ask });

// A direction pass asked for from the web app, as the operator: any time, one at a time. The planner starts the
// innovator on it at its next turn.
export async function askDirectionFromWeb(team: string, { focus, mode }: { focus: string; mode: "finish" | "cycles" }): Promise<Task> {
  const store = storeFor(team);
  const { agreement } = agreementOf(await store.controls.all());
  return askDirection(store, team, {
    who: OPERATOR,
    focus: focus.trim() || null,
    why: "the operator asked for one on the web app",
    state: { setting: directionSetting(agreement, mode), mode, min: null, running: null, lastPass: null, budgetBound: false, cycles: [], idleSince: null },
  });
}

// A task from the web, through the factory's addTask: an admin's as the operator (a proposal, or approved as it's
// added), anyone else's by "stakeholder", which goes to triage for the planner. Either way it records who it came from,
// by their stakeholder id, never their name (Article 8).
// A journey on a team whose journeys are whole keeps a record, whoever adds it.
export async function addTaskFromWeb(team: string, input: Omit<TaskInput, "from">, { admin, from }: { admin: boolean; from: string }): Promise<Task> {
  const settings = input.kind === "journey" ? await teamDoc(team) : null;
  const seats = settings?.whole ? seatsOf(settings.roles) : null;
  const fields: TaskInput = { ...input, title: input.title.trim(), body: input.body?.trim() ?? "", from, seats };
  return admin ? addTask(storeFor(team), team, fields, OPERATOR) : addTask(storeFor(team), team, { ...fields, approved: false }, "stakeholder");
}

// The operator's controls on `team`, oldest first: what was asked for, and when (the lead's watchdog applies each within
// a minute, and reports where the team stands in its status).
export const controlsOf = (team: string): Promise<Control[]> => storeFor(team).controls.all();

// A pause from the web, by an admin's stakeholder id: its scope fixed against the graph as it is now (controls.ts).
// `until` "reset" ends it when the usage limit the team waits on resets; asked of a team paused already, that's all it
// changes.
export async function pauseFromWeb(
  team: string,
  ask: { scope: HoldScope; journeys: string[]; note: string; from: string; until?: "reset" | null }
): Promise<Control> {
  const store = storeFor(team);
  // On the web the journeys are ticked, those under way to start with: none ticked is a mistake, not "the default".
  if (ask.scope === "journeys" && !ask.journeys.length) throw new Refused("Tick the journeys to finish before the team pauses.");
  const journeys = ask.scope === "journeys" ? ask.journeys : undefined;
  return store.controls.create(
    pauseControl(await teamTasks(team), team, { scope: ask.scope, journeys, by: `web:${ask.from}`, note: ask.note, until: ask.until })
  );
}

// A resume from the web; the note goes to the planner as the operator's feedback.
export const resumeFromWeb = (team: string, { note, from, yes }: { note: string; from: string; yes?: Yes }): Promise<Control> =>
  sent(storeFor(team), resumeControl(team, `web:${from}`, note), yes);

// An action for the team's lead to do at once (lib/tasks/controls.ts TEAM_ACTIONS), by an admin's stakeholder id. One
// of the same kind (for allowing a commit, the same task's) that its lead hasn't finished yet is refused, so a second
// press doesn't run it twice. Deleting the team pauses it now first, so nothing starts or merges in the minute before
// its lead takes it off: from the moment it's asked, it's off the web app too (retiredOf). Interrupting its work
// stops it now first too, unless it's stopped already, so nothing interrupted is started again.
export async function actionFromWeb(
  team: string,
  ask: { action: TeamAction; note: string; from: string; allow?: AllowAsk; check?: CheckAsk; map?: MapAsk; yes?: Yes }
): Promise<Control> {
  const store = storeFor(team);
  const controls = await store.controls.all();
  const open = actionsOf(controls).find((s) => sameAction(s, ask.action, ask.allow?.task ?? ask.check?.task ?? null) && actionOpen(s));
  if (open)
    throw new Refused(`That was asked already, ${open.outcome === "waiting" ? "and waits" : "and its Mac is on it"}: it shows here when it's done.`);
  if (ask.action === "allow" && !ask.allow) throw new Refused("Say which commit to allow.");
  if (ask.action === "check" && !ask.check) throw new Refused("Say which check.");
  if (ask.action === "map" && !ask.map) throw new Refused("Say what to change in the map.");
  const by = `web:${ask.from}`;
  const approvals = (await ask.yes?.()) ?? [];
  const held = holdOf(controls);
  if ((ask.action === "unregister" && !held) || (ask.action === "interrupt" && held?.scope !== "now"))
    await store.controls.create(
      pauseControl([], team, {
        scope: "now",
        by,
        note: ask.note || (ask.action === "unregister" ? "Deleted from the web app" : "Stopped and interrupted from the web app"),
      })
    );
  const control = ask.map
    ? mapControl(team, by, ask.map, ask.note)
    : ask.check
      ? checkControl(team, by, ask.check)
      : actionControl(team, by, ask.action, ask.note, undefined, ask.allow ?? null);
  return sent(store, control, async () => approvals);
}

// What the team used, day by day and machine by machine, from `from` (YYYY-MM-DD) on (lib/usage.ts publishes it).
export const usageOf = (team: string, from: string): Promise<UsageDay[]> => storeFor(team).usage.since(from);
// The same of several teams at once, for what an organisation's groups spend.
export const usageOfTeams = async (teams: readonly string[], from: string): Promise<UsageDay[]> =>
  teams[0] ? ((await storeFor(teams[0]).usage.of?.(teams, from)) ?? []) : [];

// What a budget in `unit` does to the team's limits on single subscriptions and single machines: `names` of those it has,
// whether they stay, and why it's refused, when it would take them away and nobody has said so. Pure.
export function accountsAfter(
  current: Limits | null,
  unit: "usd" | "subscription",
  drop: boolean
): { names: string; stay: boolean; refusal: string | null } {
  const each = [...Object.keys(current?.accounts ?? {}), ...Object.keys(current?.machines ?? {})];
  const names = each.length > 1 ? `${each.slice(0, -1).join(", ")} and ${each.at(-1)}` : (each[0] ?? "");
  const stay = each.length > 0 && (current?.unit ?? "usd") === unit;
  const refusal =
    !each.length || stay || drop
      ? null
      : `Nothing changed: the team's limits on ${names} are in ${unit === "usd" ? "percent of a subscription's week" : "dollars"}, as its budget was, and would go. To change what the budget is in, tick that they may.`;
  return { names, stay, refusal };
}

// A budget from the web, by an admin's stakeholder id: each limit in dollars, or null for none (all null clears it). The
// total keeps counting from when the budget began, unless `restart`. The team's limits on one subscription (a6g budget
// --account) and on one machine (machineLimitsFromWeb) stay, whatever becomes of its own, but they're counted in the
// budget's unit: a change of that takes them away, and only when `dropAccounts` says so.
export async function budgetFromWeb(
  team: string,
  ask: {
    daily: number | null;
    weekly: number | null;
    total: number | null;
    unit: "usd" | "subscription";
    autoResume: boolean;
    restart: boolean;
    // When spending that goes nowhere is stopped (lib/loops.ts): each one given, a limit or null for off; those not
    // given are the factory's.
    loops?: { task?: number | null; team?: number | null };
    dropAccounts?: boolean;
    from: string;
    yes?: Yes;
  }
): Promise<Control> {
  const store = storeFor(team);
  const current = limitsOf(await store.controls.all());
  const { daily, weekly, total } = ask;
  const loops = ask.loops && Object.keys(ask.loops).length ? ask.loops : null;
  const { stay, refusal } = accountsAfter(current, ask.unit, ask.dropAccounts === true);
  if (refusal) throw new Refused(refusal);
  const { accounts, machines } = (stay ? current : null) ?? {};
  const limits: Limits | null =
    daily === null && weekly === null && total === null && !loops && !accounts && !machines
      ? null
      : {
          daily,
          weekly,
          total,
          unit: ask.unit,
          autoResume: ask.autoResume,
          since: ask.restart || !current ? new Date().toISOString() : current.since,
          ...(accounts ? { accounts } : {}),
          ...(machines ? { machines } : {}),
          ...(loops ? { loops } : {}),
        };
  return sent(store, budgetControl(team, `web:${ask.from}`, limits), ask.yes);
}

// Whether a budget says how much may be spent, on anything: with that, what it's in is settled (a limit on one machine is
// counted as the rest is).
export const inUnit = (limits: Limits | null): "usd" | "subscription" | null =>
  limits && (limits.daily !== null || limits.weekly !== null || limits.total !== null || Object.keys({ ...limits.accounts, ...limits.machines }).length)
    ? (limits.unit ?? "usd")
    : null;

// What the team may spend on one of its machines, a day and a week (a6g budget --machine), by an admin's stakeholder id: in
// the budget's unit, beside the rest of the budget, which stays. Both null takes the limit away. `machines` are the team's
// records: one that was renamed goes by the name it has now, and so do its limits.
export async function machineLimitsFromWeb(
  team: string,
  ask: { machine: string; daily: number | null; weekly: number | null; unit: "usd" | "subscription"; from: string; yes?: Yes },
  machines: readonly TeamMachine[]
): Promise<Control> {
  const store = storeFor(team);
  const current = limitsOf(await store.controls.all());
  const { machine, daily, weekly } = ask;
  const { [machine]: before, ...others } = byNameNow(current?.machines ?? {}, machines);
  if ((before?.daily ?? null) === daily && (before?.weekly ?? null) === weekly)
    throw new Refused(before ? `Nothing changed: that is ${machine}'s limit already.` : `Nothing changed: ${machine} has no limit to take away.`);
  const { machines: _before, ...rest } = current ?? {
    daily: null,
    weekly: null,
    total: null,
    unit: ask.unit,
    autoResume: false,
    since: new Date().toISOString(),
  };
  const each = daily === null && weekly === null ? others : { ...others, [machine]: { daily, weekly } };
  const limits: Limits = { ...rest, unit: inUnit(current) ?? ask.unit, ...(Object.keys(each).length ? { machines: each } : {}) };
  return sent(store, budgetControl(team, `web:${ask.from}`, inUnit(limits) || limits.loops ? limits : null), ask.yes);
}

// What the team decided in the operator's place, oldest first (lib/tasks/decisions.ts). The app only reads these: the
// planner records them with a6g decision record, and the lead's watchdog writes each review onto its record.
export const decisionsOf = (team: string): Promise<DecisionRecord[]> => storeFor(team).decisions.all();

// An admin's review of one of them, as the operator, by their stakeholder id: a control, like a pause, which the lead's
// watchdog writes onto the record, passing an overturn to the planner within a minute.
export const reviewFromWeb = (team: string, ask: { id: string; verdict: string; note: string; from: string; approvals?: Approval[] }): Promise<Control> =>
  requestReview(storeFor(team), team, { id: ask.id, verdict: ask.verdict, note: ask.note, by: `web:${ask.from}`, approvals: ask.approvals });

// A new working agreement from the web, whole, by an admin's stakeholder id: the one in force from the moment it's
// recorded (the commands that ask the operator or decide for them read the newest), told to the planner within a
// minute. Resolves to the control and what changed, in words; one that changes nothing is refused.
export async function agreementFromWeb(
  team: string,
  ask: {
    level?: unknown;
    topics: unknown;
    notes: unknown;
    contact?: unknown;
    direction?: unknown;
    from: string;
    yes?: (changes: string[]) => ReturnType<Yes>;
  }
): Promise<{ control: Control; changes: string[] }> {
  const store = storeFor(team);
  const controls = await store.controls.all();
  const { agreement: current } = agreementOf(controls);
  // A form that doesn't say how often the team proposes where the product goes keeps what's in force; and so does
  // one that doesn't say the level, which the page's slider sets on its own (levelFromWeb).
  const made = agreementFrom({
    ...ask,
    level: ask.level === undefined ? current.level : ask.level,
    direction: ask.direction === undefined ? current.direction : ask.direction,
  });
  if ("problem" in made) throw new Refused(made.problem);
  // A topic its council only advises on since the operator overturned one of its decisions there, left to the council
  // again: recorded though nothing in the agreement differs, since the agreement set anew is where it starts afresh.
  const again = councilTightened(await store.decisions.all(), controls)
    .map((t) => t.topic)
    .filter((topic) => made.topics[topic] === "ask" && made.council?.includes(topic));
  if (sameAgreement(current, made) && !again.length) throw new Refused("Nothing changed: the agreement says that already.");
  const changes = [...agreementChanges(current, made), ...again.map((topic) => `the council settles ${topic} again`)];
  return { control: await sent(store, agreementControl(team, `web:${ask.from}`, made), ask.yes && (() => ask.yes!(changes))), changes };
}

// The agreement's level alone, from the web's slider, by an admin's stakeholder id: the rest of the agreement stays as
// it's in force. Resolves to the control and what changed, in words; the level it's already at is refused.
export async function levelFromWeb(
  team: string,
  ask: { level: Level; from: string; yes?: (changes: string[]) => ReturnType<Yes> }
): Promise<{ control: Control; changes: string[] }> {
  const store = storeFor(team);
  const { agreement: current } = agreementOf(await store.controls.all());
  if (current.level === ask.level) throw new Refused(`Nothing changed: the team is at "${LEVEL_NAMES[ask.level]}" already.`);
  const made: Agreement = { ...current, level: ask.level };
  const changes = agreementChanges(current, made);
  return { control: await sent(store, agreementControl(team, `web:${ask.from}`, made), ask.yes && (() => ask.yes!(changes))), changes };
}

// The team's subscriptions from the web, by an admin's stakeholder id: every role's list, or one role's own, in order
// (an empty list clears it). Only what the team's lead last reported it has may be named, and only by a team whose
// lead reads the control (it reports its subscriptions when it does): the lead's watchdog writes the list and moves the
// roles within a minute. With `on`, the same for another of the team's machines, which takes the ones asked of it by the
// app's id for it, and says in its own record what it has. One that changes nothing is refused.
export async function subscriptionsFromWeb(
  team: string,
  ask: { role: string | null; use: string[]; from: string; on?: { id: string; record: TeamMachine }; yes?: Yes }
): Promise<Control> {
  const doc = await teamDoc(team);
  const { on } = ask;
  const whose = on ? on.record.name : "The team's Mac";
  const reported = on ? on.record.subscriptions : doc?.status?.subscriptions;
  if (!doc || !reported) throw new Refused(`${whose} doesn't take its subscriptions from here yet: it needs a newer factory version.`);
  if (ask.role !== null && !doc.roles.includes(ask.role)) throw new Refused(`The team has no ${ask.role}.`);
  const known = reported.available.map((a) => a.name);
  const use = [...new Set(ask.use)];
  const unknown = use.filter((name) => !known.includes(name));
  if (unknown.length) throw new Refused(`${whose} has no subscription named ${unknown.join(", ")}.`);
  const current = reported.use[ask.role ?? "*"] ?? [];
  if (current.length === use.length && current.every((name, i) => name === use[i]))
    throw new Refused(use.length ? "Nothing changed: it runs on those already, in that order." : "Nothing changed: there's no list to clear.");
  const machine = on ? { machine: { id: on.id, name: on.record.name } } : {};
  return sent(storeFor(team), subscriptionsControl(team, `web:${ask.from}`, { role: ask.role, use, ...machine }), ask.yes);
}

// An ask to one linked Mac about its part in the team (lib/tasks/mac.ts), by an admin's stakeholder id: signed, as all is
// that's asked here, since it makes that Mac run the team's code. The Mac takes it within a minute, and says how it goes.
export async function macFromWeb(team: string, ask: MacAsk, { from, yes }: { from: string; yes?: Yes }): Promise<Control> {
  const checked = macFrom(ask);
  if ("problem" in checked) throw new Refused(checked.problem);
  return sent(storeFor(team), macControl(team, `web:${from}`, checked), yes);
}

// Takes back the ask `of`, by an admin's stakeholder id: signed too, or the Mac goes on with it (lib/macs.ts asSigned).
export const macWithdrawnFromWeb = (team: string, of: string, { from, yes }: { from: string; yes?: Yes }): Promise<Control> =>
  sent(storeFor(team), macWithdrawnControl(team, `web:${from}`, of), yes);

// An admin takes the team off the site, by their stakeholder id, with a note for the record: only once no Mac runs it
// (views.ts quietSince), since one that still did would carry on unseen. Its tasks, history and name stay.
export async function retireFromWeb(team: string, { note, from, yes }: { note: string; from: string; yes?: Yes }, now = Date.now()): Promise<Control> {
  const doc = await teamDoc(team);
  if (!doc) throw new Refused("No such team.");
  const store = storeFor(team);
  if (offSite(doc, retiredOf(await store.controls.all()))) throw new Refused("It's off the site already.");
  if (!quietSince(doc, now)) {
    const at = doc.status?.at;
    throw new Refused(
      at
        ? `A Mac runs ${doc.title || team}: it reported ${Math.max(1, Math.round((now - Date.parse(at)) / 60_000))} min ago. Unregister it on that Mac (a6g unregister ${team}), which takes it off the site too.`
        : `${doc.title || team} was published less than 15 minutes ago, so a Mac may be starting it. Unregister it on that Mac (a6g unregister ${team}), or wait.`
    );
  }
  return sent(store, retireControl(team, `web:${from}`, note), yes);
}

// An admin puts a team that's off the site back on it.
export async function restoreFromWeb(team: string, { from, yes }: { from: string; yes?: Yes }): Promise<Control> {
  const doc = await teamDoc(team);
  if (!doc) throw new Refused("No such team.");
  const store = storeFor(team);
  if (!offSite(doc, retiredOf(await store.controls.all()))) throw new Refused("It's on the site already.");
  return sent(store, restoreControl(team, `web:${from}`), yes);
}

// An ask to start the team `team` (lib/tasks/start.ts), by an admin's stakeholder id on it; null withdraws the one
// before it. A control under the new team's name, where the machine it names reads it.
export const startFromWeb = (team: string, ask: StartAsk | null, from: string): Promise<Control> =>
  storeFor(team).controls.create(startControl(team, `web:${from}`, ask));

// An ask to stop the start under way that the ask `of` made, by an admin's stakeholder id on the team it was to make.
export const stopStartFromWeb = (team: string, of: string, from: string): Promise<Control> =>
  storeFor(team).controls.create(stopStartControl(team, `web:${from}`, of));
