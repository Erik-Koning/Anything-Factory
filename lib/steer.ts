// Keeps each of a team's roles on an open subscription on this machine (lib/subscriptions.ts chooseFor): the watchdog
// each run, `a6g register`, and `a6g subscriptions use` at once. A role runs on a subscription through its T3 instance's
// homePath (lib/t3.ts), as T3 Code runs an instance on a login of its own.
//
// A role moves only when nothing of it is at work, since T3 Code would resume a session of it (after a restart, or a
// failed turn it retries) under the new login, where that Claude session isn't. A member role moves once its members
// at work have finished, and none of it starts until then (the guard, a worker's watchdog); each member does one task,
// so that's soon. The planner moves when it's idle with no member running, the moment `a6g rotate` waits for: its
// thread is retired and the watchdog starts a fresh one on the new subscription at its next run.
//
// A role no subscription is open to waits: the guard starts none of its members, a worker's watchdog none of its
// builders, and a waiting planner gets no tick, no message (they're kept for it) and no new thread. What's running
// finishes. It lifts by itself when a subscription opens. What each role runs on, what moves once it can, and what
// waits: <run>/subscription.json, written by the factory alone.
//
// A role whose model's own limit is used up on a subscription, with no other model to run on there, moves to its next
// subscription or waits, as if that one were closed (lib/subscriptions.ts barredOn).
//
// A role whose model's own weekly limit (Fable's, on some plans) is used up on the subscription it runs on runs on Opus
// there until that limit resets (lib/subscriptions.ts fallbackFor): its members and the watchdog's threads start on
// Opus, and the guard holds the planner to it. A planner thread keeps the model it started on, so one on Fable then is
// retired once it's free, as for a move, and the watchdog starts the next on Opus; and back on Fable once it resets.
//
// A member role whose model this Mac's Claude Code is too old for (T3 Code refuses to start it, lib/claude-code.ts) runs
// on that model's fallback the same way until Claude Code is updated. The planner keeps its own: T3 Code starts the
// planner's thread from its CLI, which doesn't check.
import { platform } from "./platform/index.ts";
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { accountClosures, machineSpentWords, type MachineSpent, machinesSpent } from "./budget.ts";
import { restartAsked } from "./actions.ts";
import { type ClaudeCode, claudeCodeHere, tooOldFor, tooOldWords } from "./claude-code.ts";
import { appSettings, signedOnly } from "./app.ts";
import { applied, firstUse, markApplied, readLimits, whoAsked } from "./holds.ts";
import { inForce, modelAllowed, organisationLayer } from "./layers.ts";
import { fallbackModel, familyOf, modelId, modelName } from "./models.ts";
import { machineName, namesAnywhere } from "./machine.ts";
import { keptOrganisation } from "./organisation.ts";
import { FACTORY_ROOT, type RegistryEntry } from "./paths.ts";
import { writeRouteLauncher } from "./routes.ts";
import {
  type Account,
  barredOn,
  routeFolders,
  accountAt,
  accountLogin,
  accounts,
  type Choice,
  chooseFor,
  describeFallback,
  describeWait,
  type Fallback,
  fallbackFor,
  gate,
  listFor,
  limitNow,
  loginHash,
  nextReset,
  owns,
  setTeamUses,
  subscriptionLimits,
  subscriptionState,
  type TeamUse,
  teamUses,
  untilWords,
} from "./subscriptions.ts";
import { accountOf, outageRefusal, outageWaits, outageWords } from "./outages.ts";
import { runner } from "./runner.ts";
import { runningByInstance } from "./members.ts";
import { unproven } from "./signed-asks.ts";
import * as t3 from "./t3.ts";
import type { Control, Limits } from "./tasks/controls.ts";
import { signatureMark } from "./tasks/signed.ts";
import type { Spend } from "./tasks/spend.ts";
import type { TeamSubscriptions } from "./tasks/teams.ts";
import { hash, readJson, writeJson } from "./util.ts";

export interface Steering {
  // Each role's subscription as its instance has it (null: this Mac's own login, which nothing watches).
  roles: Record<string, string | null>;
  // A role to move once it can (the planner, while it's at work), and where to.
  moving: Record<string, string | null>;
  // Roles no subscription is open to: why, and until when as far as the readings say.
  waiting: Choice["waiting"];
  // Roles on another model than their own for now (lib/subscriptions.ts fallbackFor). Missing in a file written
  // before there were any.
  models?: Record<string, Fallback>;
  at: string;
}

export const steeringFile = (run: string): string => join(run, "subscription.json");
export function readSteering(run: string): Steering | null {
  try {
    return readJson<Steering | null>(steeringFile(run), null);
  } catch {
    return null;
  }
}

const who = (role: string): string => (role === "planner" ? "planner" : `${role}s`);
const runs = (role: string): string => (role === "planner" ? "runs" : "run");
const named = (name: string | null): string => name ?? `${platform.here}'s own login`;

// The roles' fallbacks as the last steering chose them that still hold: a limit whose reset has passed holds none, before
// the watchdog next says so. A role that waits starts nothing, so it has none.
export function heldFallbacks(steering: Steering | null, now = new Date()): Record<string, Fallback> {
  return Object.fromEntries(
    Object.entries(steering?.models ?? {}).filter(
      ([role, fallback]) => !steering?.waiting[role] && (!fallback.until || Date.parse(fallback.until) > now.getTime())
    )
  );
}

// A role's fallback while it holds: none when the role's own model is another than the one it fell back from
// (team.json changed since).
export function fallbackOf(run: string | null, role: string, own: string, now = new Date()): Fallback | null {
  const fallback = run ? heldFallbacks(readSteering(run), now)[role] : undefined;
  return fallback && fallback.from === own ? fallback : null;
}

// The model a role's members and the watchdog's threads of it start on now: its own, or its fallback.
export const modelNow = (run: string | null, role: string, own: string, now = new Date()): string => fallbackOf(run, role, own, now)?.model ?? own;

// What the team spent as this machine last counted it (the run folder's spend.json).
function spendKept(run: string): Spend | null {
  try {
    return readJson<Spend | null>(join(run, "spend.json"), null);
  } catch {
    return null;
  }
}
// The machines that have spent what the team may there (lib/budget.ts), each in words; and this one's own limit, once it
// has. It goes on with those at work, and starts nobody.
export const machineLimitWords = (run: string): string[] =>
  Object.entries(machinesSpent(readLimits(run), spendKept(run))).map(([name, spent]) => machineSpentWords(name, spent));
// Under the name it had, too, until what it used is counted under its new one.
export function spentHere(run: string): MachineSpent | null {
  const over = machinesSpent(readLimits(run), spendKept(run));
  return namesAnywhere().flatMap((name) => over[name] ?? [])[0] ?? null;
}

// Why no member of `role` can start now (the guard, the dispatcher, a worker's watchdog), or null: none of its
// subscriptions is open, Claude turns away or doesn't answer what starts on the one it has, or it's moving to another
// once those at work have finished. `own`: the role's own model.
export const waitRefusal = (run: string | null, role: string, own: string | null = null): string | null => startWait(run, role, own)?.refusal ?? null;
// The same with which kind of thing holds it and why in few words, for whoever only says so (lib/stuck.ts).
export interface StartWait {
  by: "restart" | "limit" | "subscription" | "outage";
  why: string;
  refusal: string;
}
export function startWait(run: string | null, role: string, own: string | null = null): StartWait | null {
  // The operator asked to restart the planner: nothing new starts, so those at work finish and it can be.
  const restart = run && role !== "planner" ? restartAsked(run) : null;
  if (restart)
    return {
      by: "restart",
      why: "you asked to restart the planner, which it does once those at work have finished",
      refusal: `no ${role} can start now: the operator asked to restart the planner (${restart}), and it restarts once those at work have finished and you're idle. Start no one; you carry on from a fresh thread right after.`,
    };
  const spent = run && role !== "planner" ? spentHere(run) : null;
  if (spent) {
    const why = `${spent.said}, so ${machineName()} starts nobody more until ${spent.until}`;
    return {
      by: "limit",
      why,
      refusal: `no ${role} can start on this machine now: ${why}. Carry on with what needs no ${role}; the team's other machines go on.`,
    };
  }
  const steering = run ? readSteering(run) : null;
  const wait = steering?.waiting[role];
  if (wait)
    return {
      by: "subscription",
      why: describeWait(wait),
      refusal: `no ${role} can start now: no subscription it runs on is open (${describeWait(wait)}). Carry on with what needs no ${role}; the watchdog says when they can start again.`,
    };
  // One Claude turned away since the watchdog last chose the roles' subscriptions, or on a login it doesn't choose for.
  const limit = run && role !== "planner" ? limitNow(accountOf(role, steering?.roles), own && modelNow(run, role, own)) : null;
  if (limit)
    return {
      by: "subscription",
      why: describeWait(limit),
      refusal: `no ${role} can start now: ${describeWait(limit)}. Carry on with what needs no ${role}.`,
    };
  const outage = run && role !== "planner" ? outageRefusal(run, role, steering?.roles) : null;
  if (outage) return { by: "outage", why: outage, refusal: `no ${role} can start now: ${outage}. Carry on with what needs no ${role}.` };
  if (steering && role !== "planner" && Object.hasOwn(steering.moving, role)) {
    const why = `the ${who(role)} move from ${named(steering.roles[role] ?? null)} to ${named(steering.moving[role] ?? null)} once those at work have finished`;
    return { by: "subscription", why, refusal: `no ${role} can start now: ${why}. Start them after that; it's soon.` };
  }
  return null;
}

// For the planner's ticks: the members that wait or are moving, so it starts none of them yet, and those that start on
// another model than its table's for now.
export function steeringNote(run: string): string {
  const restart = restartAsked(run);
  if (restart)
    return ` The operator asked to restart your thread (${restart}): start no members; once those at work have reported and you're idle, the watchdog restarts you on a fresh thread, and you carry on from your log.`;
  const steering = readSteering(run);
  const waiting = Object.entries(steering?.waiting ?? {})
    .filter(([role]) => role !== "planner")
    .map(([role, wait]) => `${who(role)} (${describeWait(wait)})`);
  const moving = Object.entries(steering?.moving ?? {})
    .filter(([role]) => role !== "planner")
    .map(([role, to]) => `${who(role)} (moving to ${named(to)} once those at work finish)`);
  const fallbacks = Object.entries(heldFallbacks(steering))
    .filter(([role]) => role !== "planner")
    .map(([role, fallback]) => `${who(role)} with target.model "${fallback.model}" ${untilWords(fallback.until)} (${fallback.why})`);
  const outages = [...outageWords(run), ...machineLimitWords(run)];
  return `${outages.length ? ` ${outages.join(". ")}.` : ""}${waiting.length || moving.length ? ` Waiting for a subscription, so start none of them yet: ${[...waiting, ...moving].join("; ")}.` : ""}${
    fallbacks.length ? ` On another model than your table's for now, which the guard holds you to: start ${fallbacks.join("; ")}.` : ""
  }`;
}

// Why the planner can't be retired now (members running, a turn under way, a person to answer), or null when it can.
// `then` says what happens once it can ("rotate", "it moves").
export function plannerBusy(run: string, then: string): string | null {
  const file = join(run, "planner-thread");
  const old = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  if (!old) return null;
  const busy = t3.runningChildren(old);
  if (busy === null) return "T3 Code's database couldn't be read, so it isn't known whether the planner's members are running; try again";
  if (busy) return `the planner has ${busy} members running; they report to it, so ${then} once they've finished`;
  const thread = runner.show(old);
  if (!thread && t3.threadExists(old) !== false) return `T3 Code couldn't say what planner ${old} is doing; try again`;
  // One T3 Code left queued with nothing running (lib/t3.ts stalled) is free: nothing of its own will start.
  if (thread && !thread.archived && runner.midTurn(thread)) return `the planner is in the middle of a turn (${thread.status}); ${then} once it's idle`;
  // Waiting on a person: an answer would resume the old planner beside the new one.
  if (thread && !thread.archived && (thread.status === "waiting" || (thread.pendingRequestCount ?? 0) > 0))
    return `the planner is waiting for an answer in T3 Code; answer it (or dismiss the request), then ${then}`;
  return null;
}

// Retires the planner's thread, so the watchdog starts a fresh one; resolves to the old one's id ("" for none).
export function retirePlanner(run: string): string {
  const file = join(run, "planner-thread");
  const old = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  if (!old) return "";
  appendFileSync(join(run, "planner-thread.retired"), `${old}\n`);
  rmSync(file);
  return old;
}

export interface SteerResult {
  // Lines for the team's log.
  said: string[];
  // The planner's instance moved to another login: its next thread starts at the watchdog's next run, once T3 Code has
  // read the instance's new login.
  plannerMoved: boolean;
  // What the operator is told, once per change: null when nothing changed.
  tell: { key: string; text: string } | null;
  steering: Steering;
}

// The team's registry entry as steering reads it: each role's model, which an entry registered before roles had their
// own lacks (`model` for all), and register's call before it writes the entry may leave out.
export type SteerEntry = Pick<RegistryEntry, "name" | "run" | "worker"> & Partial<Pick<RegistryEntry, "model" | "models">>;

// Chooses each role's subscription and moves those that should and can, and each role's model while its own model's
// limit is used up there, or this Mac's Claude Code is too old for it (`here`, read when not given). Null when T3
// Code's settings can't be read.
export function steer(entry: SteerEntry, now = new Date(), here?: ClaudeCode): SteerResult | null {
  const instances = t3.teamInstances(entry.name);
  if (!instances) return null;
  const list = accounts();
  const roles = Object.keys(instances);
  const current: Record<string, string | null> = Object.fromEntries(roles.map((role) => [role, accountAt(instances[role]?.homePath, list)]));
  const spend = spendKept(entry.run);
  const use = teamUses()[entry.name];
  const state = subscriptionState();
  const ownModel = (role: string): string | null => entry.models?.[role] ?? entry.model ?? null;
  // The models the team's organisation allows, where it says: a role on another runs on the first of them, and no
  // fallback goes past them.
  const organisation = keptOrganisation(entry.name, entry.run);
  const lock = organisation ? inForce([organisationLayer(organisation)])["models"]?.lock : null;
  const allowed = lock ? (lock.value as string[]) : null;
  const lockedOut = (role: string): boolean => Boolean(allowed && ownModel(role) && !modelAllowed(allowed, ownModel(role) as string));
  const runsOn = Object.fromEntries(roles.map((role) => [role, lockedOut(role) ? modelId(allowed?.[0] as string) : ownModel(role)]));
  const barred = barredOn(entry.name, runsOn, list, { state, allowed, now });
  const choice = chooseFor(roles, current, {
    use,
    accounts: list,
    state,
    limits: subscriptionLimits(),
    closedFor: accountClosures(readLimits(entry.run), spend),
    barred,
    now,
  });
  const previous = readSteering(entry.run);
  const homes: Record<string, string | null> = {};
  const moving: Record<string, string | null> = {};
  const said: string[] = [];
  const changes: string[] = [];
  // What changed, without a reading's figures: the alert's key, so the same change isn't sent twice running.
  const signature: string[] = [];
  for (const role of roles) {
    const from = current[role] ?? null;
    const to = choice.roles[role] ?? null;
    if (to === from || choice.waiting[role]) continue;
    // Why: it isn't listed for that one (any more), that one closed, or one before it in its list has room.
    const order = listFor(use, role, list);
    const shut = from ? choice.gates[from] : undefined;
    const why =
      !from || !order.includes(from)
        ? `it runs on ${order.join(", then ") || `${platform.here}'s own login`} now`
        : shut && !shut.open
          ? shut.why
          : barred(role, from)
            ? barred(role, from)?.why
            : `${to} comes before ${from} in its list, and has room`;
    // Something of it at work: it moves once that's done.
    let busy: string | null;
    if (role === "planner") busy = plannerBusy(entry.run, "it moves");
    else if (entry.worker) {
      // A worker's builders are threads its watchdog started (worker-threads.json), not the planner's members.
      let started: Record<string, { id: string }[]> = {};
      try {
        started = readJson<Record<string, { id: string }[]>>(join(entry.run, "worker-threads.json"), {});
      } catch {}
      const n = (started[role] ?? []).filter(({ id }) => runner.isAtWork(id)).length;
      busy = n ? `${n} at work` : null;
    } else {
      const id = instances[role]?.id ?? "";
      const running = runningByInstance(entry.run, [id]);
      busy = running === null ? "T3 Code's database couldn't be read" : running[id] ? `${running[id]} at work` : null;
    }
    if (busy) {
      moving[role] = to;
      if (!previous || !Object.hasOwn(previous.moving, role) || previous.moving[role] !== to)
        said.push(
          `the ${who(role)} ${role === "planner" ? "moves" : "move"} from ${named(from)} to ${named(to)} once ${role === "planner" ? "it's" : "they're"} free (${why}): ${busy}`
        );
      continue;
    }
    homes[role] = to === null ? null : (list.find((a: Account) => a.name === to)?.configDir ?? null);
    changes.push(`${who(role)} from ${named(from)} to ${named(to)} (${why})`);
    signature.push(`${role}:${from}>${to}`);
  }
  if (Object.keys(homes).length) {
    // Written only on a machine that has a route: another's settings stay as they were.
    const folders = routeFolders(list);
    t3.setHomes(entry.name, homes, folders.length ? { launcher: writeRouteLauncher(entry.run, FACTORY_ROOT), folders } : undefined);
    for (const change of changes) said.push(`moved the ${change}`);
    if (Object.hasOwn(homes, "planner")) {
      const retired = retirePlanner(entry.run);
      if (retired) said.push(`retired planner ${retired}: the next one starts on ${named(choice.roles["planner"] ?? null)}`);
    }
  }
  // A wait is news when what closed its subscriptions changed, not when only a reading's figures did.
  const was = previous?.waiting ?? {};
  const same = (a: Choice["waiting"][string] | undefined, b: Choice["waiting"][string]): boolean => !!a && (a.key ?? a.why) === (b.key ?? b.why);
  for (const [role, wait] of Object.entries(choice.waiting))
    if (!same(was[role], wait)) {
      said.push(`the ${who(role)} wait for a subscription: ${describeWait(wait)}`);
      changes.push(`${who(role)} wait: ${describeWait(wait)}`);
      signature.push(`${role}:wait:${wait.key ?? wait.why}`);
    }
  for (const role of Object.keys(was))
    if (!choice.waiting[role] && roles.includes(role)) {
      said.push(`the ${who(role)} can start again, on ${named(choice.roles[role] ?? null)}`);
      changes.push(`${who(role)} can start again, on ${named(choice.roles[role] ?? null)}`);
      signature.push(`${role}:open:${choice.roles[role] ?? ""}`);
    }
  const on: Record<string, string | null> = Object.fromEntries(
    roles.map((role) => [role, Object.hasOwn(homes, role) ? (choice.roles[role] ?? null) : (current[role] ?? null)])
  );
  // Each role's model for now: its own, or its fallback while the subscription its instance runs on has used up its own
  // model's limit. A role that waits starts nothing, so it needs none.
  const models: Record<string, Fallback> = {};
  let claude: ClaudeCode | null = here ?? null;
  for (const role of roles) {
    const own = ownModel(role);
    if (!own || choice.waiting[role]) continue;
    if (lock && allowed && lockedOut(role)) {
      const why = `${lock.by.label} allows only ${allowed.map((m) => modelName(modelId(m))).join(", ")} (${lock.why})`;
      models[role] = { from: own, model: modelId(allowed[0] as string), subscription: on[role] ?? "", until: null, why, cause: "organisation" };
      continue;
    }
    const fallback = fallbackFor(own, on[role] ?? null, state, now);
    if (fallback && allowed && !modelAllowed(allowed, fallback.model)) continue;
    if (fallback) {
      models[role] = fallback;
      continue;
    }
    const to = role === "planner" ? null : fallbackModel(own);
    if (!to || (allowed && !modelAllowed(allowed, to))) continue;
    claude ??= claudeCodeHere();
    const min = tooOldFor(own, claude);
    if (min) models[role] = { from: own, model: to, subscription: on[role] ?? "", until: null, why: tooOldWords(own, min, claude), cause: "claude-code" };
  }
  // News when a role falls back or comes back, not when only a reading's figures changed.
  const had = previous?.models ?? {};
  const turned = new Set<string>();
  for (const [role, fallback] of Object.entries(models))
    if (had[role]?.model !== fallback.model || had[role]?.subscription !== fallback.subscription) {
      said.push(`the ${who(role)} ${runs(role)} ${describeFallback(fallback)}`);
      changes.push(`${who(role)} ${runs(role)} ${describeFallback(fallback)}`);
      signature.push(`${role}:model:${fallback.subscription}:${fallback.model}`);
      turned.add(role);
    }
  for (const [role, fallback] of Object.entries(had))
    if (!models[role] && roles.includes(role) && !choice.waiting[role]) {
      const because =
        fallback.cause === "claude-code"
          ? `: ${platform.here}'s Claude Code is new enough for it`
          : fallback.cause === "organisation"
            ? ": the team's organisation allows it"
            : on[role] === fallback.subscription
              ? `: ${owns(fallback.subscription)} ${modelName(fallback.from)} limit has room again`
              : "";
      const back = `${who(role)} ${runs(role)} on ${modelName(fallback.from)} again${because}`;
      said.push(`the ${back}`);
      changes.push(back);
      signature.push(`${role}:model:${fallback.from}`);
      turned.add(role);
    }
  // The planner's thread keeps the model it started on: one on its own model while that's used up, or on its fallback
  // once its own has room again, is retired when it's free (as for a move), and the watchdog starts the next one on the
  // model it runs on now.
  const plannerOwn = ownModel("planner");
  const thread = existsSync(join(entry.run, "planner-thread")) ? readFileSync(join(entry.run, "planner-thread"), "utf8").trim() : "";
  if (
    plannerOwn &&
    (fallbackModel(plannerOwn) || models["planner"]?.cause === "organisation") &&
    thread &&
    roles.includes("planner") &&
    !Object.hasOwn(homes, "planner") &&
    !Object.hasOwn(moving, "planner") &&
    !choice.waiting["planner"]
  ) {
    const want = models["planner"]?.model ?? plannerOwn;
    const started = t3.threadModel(thread);
    const wrong =
      started !== null && started !== want && (models["planner"] ? familyOf(started) === familyOf(plannerOwn) : started === fallbackModel(plannerOwn));
    if (wrong) {
      const busy = plannerBusy(entry.run, `it restarts on ${modelName(want)}`);
      if (!busy) said.push(`retired planner ${retirePlanner(entry.run)}, on ${started}: the next one starts on ${modelName(want)}`);
      else if (turned.has("planner")) said.push(`the planner restarts on ${modelName(want)} once it's free: ${busy}`);
    }
  }
  const steering: Steering = { roles: on, moving, waiting: choice.waiting, models, at: now.toISOString() };
  writeJson(steeringFile(entry.run), steering);
  const tell = changes.length ? { key: `subscriptions-${hash(...signature)}`, text: `Subscriptions: the team's ${changes.join("; the ")}.` } : null;
  return { said, plannerMoved: Object.hasOwn(homes, "planner"), tell, steering };
}

// When the usage limit the team waits on resets (lib/subscriptions.ts nextReset), for a pause asked to end then: from
// its roles' waits as last steered, and the readings of every subscription its roles may run on.
export function resetFor(entry: Pick<RegistryEntry, "name" | "run">, now = new Date()): ReturnType<typeof nextReset> {
  const steering = readSteering(entry.run);
  const list = accounts();
  const use = teamUses()[entry.name];
  const roles = Object.keys(steering?.roles ?? {});
  const names = [...new Set((roles.length ? roles : ["planner"]).flatMap((role) => listFor(use, role, list)))];
  return nextReset(names, steering?.waiting ?? {}, subscriptionState(), subscriptionLimits(), now);
}

// Whether an ask for the team's subscriptions is this machine's to apply: the lead takes those for no machine in
// particular, and each those addressed to it, under the id the web app linked it as.
const isOurs = (control: Control, entry: Pick<RegistryEntry, "worker">): boolean =>
  control.subscriptions?.machine ? control.subscriptions.machine.id === appSettings()?.machine.id : !entry.worker;
// Why one that's ours isn't taken, or null. Which asks a lead takes is settled before they get here (lib/control-trust.ts);
// a worker that takes only signed ones checks its own, each once.
const refusedHere = (control: Control, entry: SteerEntry): string | null => {
  if (!entry.worker || !signedOnly()) return null;
  const why = unproven(control);
  if (why) return why;
  return firstUse(entry.run, signatureMark(control.proof as string)) ? null : "It's a copy of one asked before.";
};

// The operator's `subscriptions` controls the run folder hasn't applied yet (the web app's; a6g subscriptions use
// writes the list itself): each one's list is written where that command writes it, oldest first, and the team is
// steered once. A subscription this machine doesn't have, or a role the team doesn't, is refused whole and said in
// the log: the list stays as it was. Resolves to lines for the team's log; empty when there was none.
export function applySubscriptionControls(entry: SteerEntry, controls: Control[], now = new Date()): string[] {
  const done = applied(entry.run);
  const fresh = controls.filter((c) => c.kind === "subscriptions" && isOurs(c, entry) && !done(c.id));
  if (!fresh.length) return [];
  const said: string[] = [];
  const known = accounts().map((a) => a.name);
  const roles = Object.keys(t3.teamInstances(entry.name) ?? {});
  const uses = teamUses();
  const mine = { ...(uses[entry.name] ?? {}) };
  let changed = false;
  for (const control of fresh) {
    const ask = control.subscriptions;
    if (!ask) continue;
    const whose = ask.role ? `the ${ask.role} role's` : "the team's";
    const refused = refusedHere(control, entry);
    if (refused) {
      said.push(`left alone ${control.id}, which sets ${whose} subscriptions here: ${refused}`);
      continue;
    }
    const unknown = ask.use.filter((name) => !known.includes(name));
    if (unknown.length) {
      said.push(
        `${whoAsked(control.by)} asked for ${whose} subscriptions to be ${ask.use.join(", then ")} (${control.id}), but ${platform.here} has no ${unknown.join(", ")} (it has ${known.join(", ")}): nothing changed`
      );
      continue;
    }
    if (ask.role && roles.length && !roles.includes(ask.role)) {
      said.push(
        `${whoAsked(control.by)} asked for the ${ask.role}'s own subscriptions (${control.id}), but the team has no ${ask.role} here: nothing changed`
      );
      continue;
    }
    const key = ask.role ?? "*";
    if (ask.use.length) mine[key] = ask.use;
    else delete mine[key];
    changed = true;
    said.push(
      ask.use.length
        ? `${whoAsked(control.by)} set ${whose} subscriptions (${control.id}): ${ask.use.join(", then ")}`
        : `${whoAsked(control.by)} cleared ${whose} subscriptions (${control.id}): ${ask.role ? "they follow the team's list" : `the team runs on ${platform.here}'s own login`}`
    );
  }
  if (changed) {
    if (Object.keys(mine).length) uses[entry.name] = mine;
    else delete uses[entry.name];
    setTeamUses(uses);
    const steered = steer(entry, now);
    if (steered) said.push(...steered.said);
    else said.push("T3 Code's settings couldn't be read: the roles move at the watchdog's next run");
  }
  markApplied(
    entry.run,
    fresh.map((c) => c.id)
  );
  return said;
}

// --- When the lead changes ---------------------------------------------------------------------------------------------

// Which subscriptions a team runs on is each machine's own, since each has its own logins. So a machine that takes the
// lead keeps what was chosen for the team on it, and one where nothing was runs it on what the lead before it had, where
// it's signed in to the same accounts.

type Here = { name: string; login: string | null };
// The subscription that another machine calls `name` (`there` is what it has), as this one has it: by account, or by name
// where either doesn't say which account it is.
const theSame = (name: string, there: TeamSubscriptions["available"], here: Here[]): Here | undefined => {
  const login = there.find((a) => a.name === name)?.login;
  return (login && here.find((a) => a.login === login)) || here.find((a) => a.name === name && !(login && a.login));
};
// The lists of the lead before (`there`), in this machine's names. What isn't here is left out, and named.
export function sameHere(there: Pick<TeamSubscriptions, "available" | "use">, here: Here[]): { use: TeamUse; missing: string[] } {
  const missing = new Set<string>();
  const find = (name: string): string[] => {
    const same = theSame(name, there.available, here);
    if (!same) missing.add(name);
    return same ? [same.name] : [];
  };
  const lists = Object.entries(there.use).map(([role, names]): [string, string[]] => [role, [...new Set(names.flatMap(find))]]);
  return { use: Object.fromEntries(lists.filter(([, names]) => names.length)), missing: [...missing] };
}
const hereNow = (): Here[] => {
  const state = subscriptionState();
  return accounts().map((account) => {
    const login = accountLogin(account, state);
    return { name: account.name, login: login && loginHash(login) };
  });
};
// The team's limits on single subscriptions go by the lead's names for them (`there`). On a worker, the same: each on the
// account that name is there, under the name it has here, and one on an account that isn't here holds nothing here.
export function limitsHere(limits: Limits | null, there: TeamSubscriptions | null | undefined, here: Here[] = hereNow()): Limits | null {
  if (!limits?.accounts || !there) return limits;
  const accounts = Object.entries(limits.accounts).flatMap(([name, own]) => {
    const same = theSame(name, there.available, here);
    return same ? [[same.name, own] as const] : [];
  });
  return { ...limits, accounts: Object.fromEntries(accounts) };
}
const useWords = (use: TeamUse): string =>
  Object.entries(use)
    .map(([role, names]) => `${role === "*" ? "" : `the ${role} on `}${names.join(", then ")}`)
    .join("; ");
const listed = (use: TeamUse | undefined): use is TeamUse => Object.values(use ?? {}).some((names) => names.length > 0);

// What a machine that may take the lead wouldn't have of the subscriptions the team runs on now.
export const subscriptionsMissing = (team: string, there: TeamSubscriptions | null | undefined): string[] =>
  there && !listed(teamUses()[team]) ? sameHere(there, hereNow()).missing : [];

// This machine takes the lead from `from` (null: nobody can say which that was, and it may have been this one). Resolves to
// what the operator should know of it, or null.
export function adoptSubscriptions(team: string, from: string | null, there: TeamSubscriptions | null | undefined): string | null {
  const uses = teamUses();
  const own = uses[team];
  const change = `a6g subscriptions use ${team} <name>`;
  if (listed(own)) {
    if (!there || !from || isDeepStrictEqual(own, there.use)) return null;
    return `Its members run on the subscriptions chosen on ${platform.here} (${useWords(own)}), not on ${from}'s (${listed(there.use) ? useWords(there.use) : "its own login"}): ${change} changes them.`;
  }
  if (!there || !listed(there.use)) return null;
  const { use, missing } = sameHere(there, hereNow());
  const before = from ?? "the lead before";
  if (!listed(use))
    return `${before} ran it on ${useWords(there.use)}, which ${platform.here} doesn't have, so its members run on ${platform.here}'s own login: ${change} chooses another.`;
  setTeamUses({ ...uses, [team]: use });
  const without = missing.length ? ` It ran on ${missing.join(", ")} too, which ${platform.here} doesn't have.` : "";
  return `Its members run on ${useWords(use)} here, as on ${before}.${without}`;
}

// The subscriptions on this machine and which the team runs on here, as its lead reports them to the web app
// (lib/tasks/teams.ts), and every machine of the team in its record (lib/tasks/on-team.ts): names and readings, and which account each is as a hash, never a login or a folder.
export function subscriptionsView(entry: Pick<RegistryEntry, "name" | "run">, now = new Date()): TeamSubscriptions {
  const list = accounts();
  const names = list.map((a) => a.name);
  const state = subscriptionState();
  const limits = subscriptionLimits();
  const spend = spendKept(entry.run);
  const closedFor = accountClosures(readLimits(entry.run), spend);
  const steering = readSteering(entry.run);
  return {
    available: list.map((account) => {
      const { name } = account;
      const login = accountLogin(account, state);
      const reading = state.readings[name];
      const live = reading && Date.parse(reading.resetsAt) > now.getTime() ? reading : null;
      const shut = closedFor[name] ?? gate(name, state, limits, names, now).why;
      return { name, login: login && loginHash(login), percent: live ? live.percent : null, resetsAt: live ? live.resetsAt : null, closed: shut ?? null };
    }),
    use: teamUses()[entry.name] ?? {},
    roles: steering?.roles ?? {},
    moving: steering?.moving ?? {},
    waiting: {
      ...outageWaits(entry.run, steering?.roles),
      ...Object.fromEntries(Object.entries(steering?.waiting ?? {}).map(([role, wait]) => [role, { why: wait.why, until: wait.until }])),
    },
    models: Object.fromEntries(
      Object.entries(heldFallbacks(steering, now)).map(([role, fallback]) => [
        role,
        { model: fallback.model, name: modelName(fallback.model), until: fallback.until, why: fallback.why },
      ])
    ),
  };
}
