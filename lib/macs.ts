// This machine's side of an ask about its part in a team, from the web app (lib/tasks/mac.ts, docs/plans/several-macs.md):
// to build for one, to leave it, or to lead it. As with an ask to start a project (lib/orders.ts), a machine takes them
// only once its operator said so at its terminal (a6g connect app --projects <dir>), and only those the web app it's
// linked to signed, whatever else it takes. The watchdog looks for them each minute, beside the starts, and carries one
// out in a process of its own (a6g projects join, leave or lead <team>, lib/commands/macs.ts).
//
// One that has to wait, for the team's rules to name a lead or for a member to finish, ends its process and is taken up
// again by a later minute, so a Mac that sleeps or restarts meanwhile goes on where it was.
//
// The team's lead has a part too: another Mac can only build for a team whose rules name its lead, and only take the lead
// of one whose rules say it may. Where they don't, the lead puts that in them (lib/commands/name-lead.ts).
import { existsSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { startJob } from "./actions.ts";
import { type LastWord, lastWord, type Took, took, tookOf } from "./asks-taken.ts";
import { applied, firstUse, markApplied } from "./holds.ts";
import { holdsLead, mayLead } from "./lead.ts";
import { leaves, leaving, stopLeaving } from "./leaving.ts";
import { isThisMachine, machineName } from "./machine.ts";
import {
  ASKS_KEPT_DAYS,
  githubAccount,
  launch,
  macKey,
  macsAtWork,
  orderLog,
  orderMade,
  orderRunning,
  keepOrderPid,
  ORDERS,
  ORDERS_DATABASE,
  type ProjectsSetting,
  projectsSetting,
  startsAtWork,
  underHome,
} from "./orders.ts";
import { defaultRunDir, readRegistry, type RegistryEntry } from "./paths.ts";
import { unproven } from "./signed-asks.ts";
import { accounts } from "./subscriptions.ts";
import { type Control, macSaidControl } from "./tasks/controls.ts";
import { type MacAsk, macAskWords, macEnded, macFrom, macOf, macOpen, macsOf, type MacState, macStepWords } from "./tasks/mac.ts";
import { type MongoClientLike, storeOver } from "./tasks/mongo.ts";
import { signatureMark } from "./tasks/signed.ts";
import { githubRepoOf, START_EXPIRES_HOURS, START_TEAM } from "./tasks/start.ts";
import type { Store } from "./tasks/store.ts";
import { readJson, writeJson } from "./util.ts";

// How long a Mac that waits for the team's lead goes before it looks again, when the lead has said nothing.
const LOOK_AGAIN_MIN = 5;

export interface MacOrder {
  team: string;
  store: Store;
  state: MacState;
}

// A team's controls as a Mac reads its asks from them: without a withdrawal that the web app didn't sign, since whoever can
// write to the store could keep a Mac on a team, or off it, with one.
export const asSigned = (controls: readonly Control[]): Control[] => controls.filter((c) => c.kind !== "mac-withdrawn" || unproven(c) === null);

// The newest ask of `machine` (the app's id for it) about each team, with where it stands, by team name.
export async function macOrders(client: MongoClientLike, database: string, machine: string, now = Date.now()): Promise<MacOrder[]> {
  const rows = await client.db(database).collection("controls").find({ kind: "mac" }).toArray();
  // However long ago one was made that still keeps this machine from starting anybody (staysOn).
  const counts = (team: string, at: string): boolean =>
    now - Date.parse(at) < ASKS_KEPT_DAYS * 86_400_000 || leaves(readRegistry(team)?.run ?? defaultRunDir(team));
  const teams = new Set(
    rows
      .filter((row) => (row["mac"] as { machine?: unknown } | null)?.machine === machine)
      .map((row) => ({ team: String(row["team"] ?? ""), at: String(row["at"] ?? "") }))
      .filter(({ team, at }) => START_TEAM.test(team) && counts(team, at))
      .map(({ team }) => team)
  );
  const orders: MacOrder[] = [];
  for (const team of [...teams].sort()) {
    const store = storeOver(client, { name: team, tasks: { store: "mongo", database, lead: null } });
    const state = macOf(asSigned(await store.controls.all()), machine, now);
    if (state) orders.push({ team, store, state });
  }
  return orders;
}

// Where a team's checkout goes on a Mac that joins it: beside where a start would put one, under the same name.
export const joinPath = (repo: string, dir: string): string => join(dir, `${githubRepoOf(repo)?.name ?? "team"}-a6g`);

// Why this machine won't do what `ask` asks of it, in words for whoever asked, or null when it will.
export function macRefusal(ask: MacAsk, team: string, setting: ProjectsSetting, github: () => string | null = () => githubAccount()): string | null {
  const here = machineName();
  const entry = readRegistry(team);
  const leads = entry !== null && !entry.worker;
  if (ask.do === "leave" && entry?.worker && holdsLead(entry))
    return `${here} has the lead of ${team}, and is still taking over, so the team would be without one. Make another Mac its lead first, or stop the team.`;
  if (ask.do === "leave")
    return !entry
      ? `${here} isn't on ${team}.`
      : leads
        ? `${here} leads ${team}, and a team can't do without its lead. Make another Mac its lead first, or stop the team.`
        : null;
  if (ask.do === "lead") {
    if (!entry) return `${here} isn't on ${team}: it joins first.`;
    return leads ? `${here} leads ${team} already.` : null;
  }
  if (leads) return `${here} leads ${team} already.`;
  const on = githubRepoOf(ask.repo ?? "");
  if (!on) return "The team's repository isn't on GitHub, which is where another Mac gets its code.";
  const checkout = joinPath(on.full, setting.dir);
  if (entry && entry.home !== checkout) return null;
  if (!entry && existsSync(checkout) && orderMade(macKey(team))?.checkout !== checkout)
    return `${underHome(checkout)} is there already on ${here}, where the team's checkout would go. Move it out of the way, then ask again.`;
  const known = accounts().map((a) => a.name);
  const unknown = (ask.use ?? []).filter((sub) => !known.includes(sub));
  if (unknown.length) return `${here} has no subscription named ${unknown.join(", ")} (it has ${known.join(", ")}).`;
  const login = github();
  if (!login) return `${here} isn't signed in to GitHub: run gh auth login there, then ask again.`;
  if (on.owner.toLowerCase() !== login.toLowerCase() && ask.trusted !== true)
    return `${on.full} isn't ${login}'s: ask again, ticking that you trust its code to run on ${here}.`;
  return null;
}

// Whether the ask is one this Mac acts on at all: as it should be, signed, made within the day, and not acted on before,
// whatever the team's store says of it. Null, or why not.
function notTaken({ ask, control }: Pick<MacState, "ask" | "control">, now = Date.now()): string | null {
  const checked = macFrom(ask);
  if ("problem" in checked) return checked.problem;
  const forged = unproven(control);
  if (forged) return forged;
  const was = tookOf(control);
  if (was === "over" || was === "stopped") return "That ask was acted on once already: a copy of it isn't.";
  return was === null && now - Date.parse(control.at) > START_EXPIRES_HOURS * 3_600_000
    ? "That ask is more than a day old, and is dropped: ask again."
    : null;
}

// Whether one that waits is due another look: the lead has said something since, or it's been a while; those who finish
// their work here, and a takeover that isn't through yet, are looked at each minute.
function due(team: string, state: MacState, now: number): boolean {
  if (state.step === "leaving" || state.step === "leading") return true;
  let looked = 0;
  try {
    looked = statSync(join(ORDERS, `${macKey(team)}.pid`)).mtimeMs;
  } catch {}
  return Date.parse(state.at) > looked || now - looked > LOOK_AGAIN_MIN * 60_000;
}

export interface MacDeps {
  client: MongoClientLike;
  database?: string;
  log: (text: string) => void;
  launch?: (team: string, state: MacState) => void;
  tell?: (team: string, ask: MacAsk) => Promise<void> | void;
  now?: number;
}
// One that has the lead goes on taking over until it's through, whatever becomes of the process that began it.
function hasLead(team: string): boolean {
  const entry = readRegistry(team);
  return entry !== null && holdsLead(entry);
}
const launchMac = (team: string, { ask, control }: MacState): void => launch(ask.do, team, (key, pid) => keepOrderPid(key, pid, control.id), macKey(team));

// Nobody is started here for a team this Mac was asked to leave (lib/leaving.ts), also when leaving stopped halfway: until
// that ask is withdrawn, or turned down, or another takes its place.
function staysOn(team: string, state: MacState): boolean {
  const entry = readRegistry(team);
  const goes = state.ask.do === "leave" && !state.withdrawn && !["refused", "done", "expired"].includes(state.step);
  if (goes || !entry || !leaves(entry.run) || orderRunning(macKey(team))) return false;
  stopLeaving(entry.run);
  return true;
}

// The watchdog's part, each minute, beside takeOrders: an ask nobody has picked up is refused in words, or picked up; one
// that waits is taken up again when it's due; and one whose process is gone without a last word is said to have stopped.
// Joining takes turns with the starts, since it takes as much of the machine as one.
export async function takeMacAsks(deps: MacDeps): Promise<void> {
  const setting = projectsSetting();
  if (!setting) return;
  const here = machineName();
  const now = deps.now ?? Date.now();
  let busy = startsAtWork() || macsAtWork();
  const start = deps.launch ?? launchMac;
  for (const { team, store, state } of await macOrders(deps.client, deps.database ?? ORDERS_DATABASE, setting.machine.id, now)) {
    if (staysOn(team, state)) deps.log(`${here} isn't leaving ${team} any more: members start here again`);
    const { ask, own } = state;
    // A Mac that was off for hours halfway through one is back: it goes on leaving, or says that it stopped. One whose team
    // never named its lead is over.
    const back = state.lost && !macEnded(state) && !state.withdrawn && own !== "waits";
    if (!(macOpen(state) || back) || orderRunning(macKey(team))) continue;
    const { control } = state;
    // One this Mac hasn't taken is looked at as a new one, whatever is said of it in the store.
    const mine: Took | null = tookOf(control);
    const say = (progress: LastWord) => store.controls.create(macSaidControl(team, here, { of: state.control.id, ...progress }));
    // It said how that ended, and the store was away for it.
    const said = lastWord(control);
    if (said) {
      await say(said);
      deps.log(`said again how the web app's ask of ${macAskWords(ask)} (${team}) ended: ${macStepWords({ ask, step: said.step }).toLowerCase()}`);
      continue;
    }
    if (own === null || mine !== "open") {
      if (busy && ask.do === "join") continue;
      const refusal = notTaken(state, now) ?? macRefusal(ask, team, setting);
      if (refusal) {
        const word: LastWord = { step: "refused", problem: refusal };
        if (mine === null) took(control, "over", { said: word });
        await say(word);
        deps.log(`refused the web app's ask of ${macAskWords(ask)} (${team}): ${refusal}`);
        continue;
      }
      // Before it's said, and again should saying so fail: it's this Mac's from here on.
      took(control, "open");
      // At once: this same run of the watchdog looks for work here next.
      const entry = ask.do === "leave" ? readRegistry(team) : null;
      if (entry) leaving(entry.run);
      await say({ step: "picked-up", problem: null });
      deps.log(`picked up the web app's ask of ${macAskWords(ask)} (${team}): a6g projects shows how it goes`);
      await deps.tell?.(team, ask);
    } else if (own === "waits" || own === "leaving" || (own === "leading" && hasLead(team))) {
      if ((busy && ask.do === "join") || !due(team, state, now)) continue;
    } else {
      const word: LastWord = {
        step: "failed",
        stoppedAt: own,
        problem: `It stopped while ${macStepWords({ ask, step: own }).toLowerCase()}, without saying why.`,
        fix: `Its log is ${underHome(orderLog(macKey(team)))} on ${here}. To carry on from where it stopped, there:`,
        command: `a6g projects ${ask.do} ${team}`,
      };
      took(control, "stopped", { said: word });
      await say(word);
      deps.log(`${ask.do} ${team} stopped at "${own}" without a last word: said so to the web app`);
      continue;
    }
    busy ||= ask.do === "join";
    start(team, state);
  }
}

// Whether the lead has something to do before another Mac can do as `ask` says: name itself in the team's rules for one that
// joins, or name that Mac there as one that may lead. The job looks at the rules themselves, on the remote too.
const leadsPart = (entry: RegistryEntry, { do: what, name }: MacAsk): boolean =>
  what === "join" || (what === "lead" && !mayLead(entry.tasks).includes(name) && !isThisMachine(name, entry.name));
const nameKey = (team: string): string => `${team}.lead`;
export const keepNaming = (team: string, control: string): void => keepOrderPid(nameKey(team), process.pid, control);
// The rules' new commit, from before it's pushed until the lead's checkout has it, with the ask it's for: between the two
// the remote is ahead of the checkout, and no merge goes on.
interface RulesPushing {
  control: string;
  commit: string;
}
const pushingFile = (run: string): string => join(run, "rules-pushing.json");
export const rulesPushing = (run: string): RulesPushing | null => readJson<RulesPushing | null>(pushingFile(run), null);
export const keepRulesPushing = (run: string, pushing: RulesPushing | null): void =>
  pushing ? writeJson(pushingFile(run), pushing) : rmSync(pushingFile(run), { force: true });

// The lead's part, among the operator's other asks: an ask that another Mac build for the team, or lead it, starts one job,
// which sees to it that the team's rules say so where every Mac reads them; again for one whose job was cut short.
// Resolves to lines for the log.
export function applyMacAsks(
  entry: RegistryEntry,
  controls: readonly Control[],
  start: (entry: RegistryEntry, control: Control) => void = startJob
): string[] {
  const done = applied(entry.run);
  const log: string[] = [];
  const running = orderRunning(nameKey(entry.name));
  // Whatever has become of the ask since: the team's merges wait for this.
  const half = running ? null : rulesPushing(entry.run);
  const its = half ? controls.find(({ id }) => id === half.control) : undefined;
  if (its) {
    start(entry, its);
    return [`the change of the team's rules for ${its.id} was cut short after its push: taking it into the checkout`];
  }
  for (const state of macsOf(asSigned(controls))) {
    const { control, ask } = state;
    const cutShort = done(control.id) && tookOf(control, "lead") === "open" && !running;
    if (done(control.id) && !cutShort) continue;
    markApplied(entry.run, [control.id]);
    if (!leadsPart(entry, ask) || !macOpen(state)) continue;
    const forged = unproven(control) ?? (cutShort || firstUse(entry.run, signatureMark(control.proof ?? "")) ? null : "it was acted on once already");
    if (forged) {
      log.push(`left the ask of ${macAskWords(ask)} (${control.id}) alone: ${forged}`);
      continue;
    }
    took(control, "open", { part: "lead" });
    start(entry, control);
    log.push(
      `the web app asked ${macAskWords(ask)} (${control.id}): ${cutShort ? "going on with" : "seeing to it that"} ${
        cutShort ? "naming" : "the team's rules name"
      } ${ask.do === "join" ? "its lead" : `${ask.name} as one that may lead`}${cutShort ? " in the team's rules, which was cut short" : ""}`
    );
  }
  return log;
}
