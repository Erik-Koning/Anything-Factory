// This machine's side of an ask about its part in a team, from the web app (lib/tasks/mac.ts, docs/plans/several-macs.md):
// to build for one, to leave it, or to lead it. As with an ask to start a project (lib/orders.ts), a machine takes them
// only once its operator said so at its terminal (a6g connect app --projects <dir>), and only those the web app it's
// linked to signed, whatever else it takes. The watchdog looks for them each minute, beside the starts, and carries one
// out in a process of its own (a6g projects join, leave or lead <team>, lib/commands/macs.ts).
//
// One that has to wait, for the team's rules to name a lead or for a member to finish, ends its process and is taken up
// again by a later minute, so a Mac that sleeps or restarts meanwhile goes on where it was.
//
// The team's lead has a part too: another Mac can only build for a team whose rules name its lead, so on an ask to join
// one whose rules don't, the lead names itself (lib/commands/name-lead.ts).
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { startJob } from "./actions.ts";
import { applied, firstUse, markApplied } from "./holds.ts";
import { mayLead } from "./lead.ts";
import { leaving } from "./leaving.ts";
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
import { readRegistry, type RegistryEntry } from "./paths.ts";
import { unproven } from "./signed-asks.ts";
import { accounts } from "./subscriptions.ts";
import { type Control, macSaidControl } from "./tasks/controls.ts";
import { type MacAsk, macAskWords, macEnded, macFrom, macOf, macOpen, type MacProgress, macsOf, type MacState, macStepWords } from "./tasks/mac.ts";
import { type MongoClientLike, storeOver } from "./tasks/mongo.ts";
import { signatureMark } from "./tasks/signed.ts";
import { githubRepoOf, START_TEAM } from "./tasks/start.ts";
import type { Store } from "./tasks/store.ts";

// How long a Mac that waits for the team's lead goes before it looks again, when the lead has said nothing.
const LOOK_AGAIN_MIN = 5;

export interface MacOrder {
  team: string;
  store: Store;
  state: MacState;
}

// The newest ask of `machine` (the app's id for it) about each team, with where it stands, by team name.
export async function macOrders(client: MongoClientLike, database: string, machine: string, now = Date.now()): Promise<MacOrder[]> {
  const rows = await client.db(database).collection("controls").find({ kind: "mac" }).toArray();
  const teams = new Set(
    rows
      .filter(
        (row) =>
          (row["mac"] as { machine?: unknown } | null)?.machine === machine && now - Date.parse(String(row["at"] ?? "")) < ASKS_KEPT_DAYS * 86_400_000
      )
      .map((row) => String(row["team"] ?? ""))
      .filter((team) => START_TEAM.test(team))
  );
  const orders: MacOrder[] = [];
  for (const team of [...teams].sort()) {
    const store = storeOver(client, { name: team, tasks: { store: "mongo", database, lead: null } });
    const state = macOf(await store.controls.all(), machine, now);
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
  if (ask.do === "leave")
    return !entry
      ? `${here} isn't on ${team}.`
      : leads
        ? `${here} leads ${team}, and a team can't do without its lead. Make another Mac its lead first, or stop the team.`
        : null;
  if (ask.do === "lead") {
    if (!entry) return `${here} isn't on ${team}: it joins first.`;
    if (leads) return `${here} leads ${team} already.`;
    return mayLead(entry.tasks).some((name) => isThisMachine(name, team))
      ? null
      : `${here} doesn't stand by to lead ${team}: its rules name who may ("standby" under "tasks" in .a6g/team.json), and ${here} isn't among them.`;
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

// Whether the ask is one this Mac acts on at all: as it should be, signed, and not acted on before. Null, or why not.
const notTaken = (state: MacState): string | null => {
  const checked = macFrom(state.ask);
  if ("problem" in checked) return checked.problem;
  const forged = unproven(state.control);
  if (forged) return forged;
  return state.own === null && !firstUse(ORDERS, signatureMark(state.control.proof ?? ""))
    ? "That ask was acted on once already: a copy of it isn't."
    : null;
};

// Whether one that waits is due another look: the lead has said something since, or it's been a while; those who finish
// their work here are looked at each minute.
function due(team: string, state: MacState, now: number): boolean {
  if (state.step === "leaving") return true;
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
const launchMac = (team: string, { ask, control }: MacState): void => launch(ask.do, team, (key, pid) => keepOrderPid(key, pid, control.id), macKey(team));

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
    if (!macOpen(state) || orderRunning(macKey(team))) continue;
    const { ask, own } = state;
    const say = (progress: Omit<MacProgress, "of">) => store.controls.create(macSaidControl(team, here, { of: state.control.id, ...progress }));
    if (own === null) {
      if (busy && ask.do === "join") continue;
      const refusal = notTaken(state) ?? macRefusal(ask, team, setting);
      if (refusal) {
        await say({ step: "refused", problem: refusal });
        deps.log(`refused the web app's ask of ${macAskWords(ask)} (${team}): ${refusal}`);
        continue;
      }
      // At once: this same run of the watchdog looks for work here next.
      const entry = ask.do === "leave" ? readRegistry(team) : null;
      if (entry) leaving(entry.run);
      await say({ step: "picked-up", problem: null });
      deps.log(`picked up the web app's ask of ${macAskWords(ask)} (${team}): a6g projects shows how it goes`);
      await deps.tell?.(team, ask);
    } else if (own === "waits" || own === "leaving") {
      if ((busy && ask.do === "join") || !due(team, state, now)) continue;
    } else {
      await say({
        step: "failed",
        stoppedAt: own,
        problem: `It stopped while ${macStepWords({ ask, step: own }).toLowerCase()}, without saying why.`,
        fix: `Its log is ${underHome(orderLog(macKey(team)))} on ${here}. To carry on from where it stopped, there:`,
        command: `a6g projects ${ask.do} ${team}`,
      });
      deps.log(`${ask.do} ${team} stopped at "${own}" without a last word: said so to the web app`);
      continue;
    }
    busy ||= ask.do === "join";
    start(team, state);
  }
}

// The lead's part, among the operator's other asks: an ask that another Mac build for the team starts one job, which sees
// to it that the team's rules name this machine as its lead where every Mac reads them. Resolves to lines for the log.
export function applyMacAsks(
  entry: RegistryEntry,
  controls: readonly Control[],
  start: (entry: RegistryEntry, control: Control) => void = startJob
): string[] {
  const done = applied(entry.run);
  const log: string[] = [];
  for (const { control, ask, step, lost } of macsOf(controls)) {
    if (done(control.id)) continue;
    markApplied(entry.run, [control.id]);
    if (ask.do !== "join" || macEnded({ step }) || lost) continue;
    const forged = unproven(control);
    if (forged) {
      log.push(`left the ask of ${macAskWords(ask)} (${control.id}) alone: ${forged}`);
      continue;
    }
    start(entry, control);
    log.push(`the web app asked ${macAskWords(ask)} (${control.id}): seeing to it that the team's rules name its lead`);
  }
  return log;
}
