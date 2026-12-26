// What's wrong with this machine and its teams right now, for a program to read (a6g status --json) and for a support
// bundle: "down" when no team here can run, "degraded" when something doesn't work as it should, and each thing named
// with a code that doesn't change, whose it is and a sentence.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { backupRecord, DEAD_MIN } from "./commands/backup.ts";
import { answers, lastFullRun, watchdogLoaded } from "./commands/watchdog.ts";
import { troublesOf } from "./connect/trouble.ts";
import { dispatchTrouble } from "./dispatcher.ts";
import { type MachineHealth, ONLINE_MIN, outOfRange } from "./fleet.ts";
import { readHold } from "./holds.ts";
import { isThisMachine } from "./machine.ts";
import { machineHealth } from "./machine-health.ts";
import { PACKAGE, type RegistryEntry } from "./paths.ts";
import { releaseTroubles } from "./release/standing.ts";
import { runner } from "./runner.ts";
import { lookAtLead } from "./takeover.ts";
import { openStore, type Store } from "./tasks/store.ts";
import { STOPPED, type TeamState } from "./tasks/teams.ts";
import { upgradeRecord } from "./upgrade.ts";
import { inShort, readJson } from "./util.ts";

export interface Wrong {
  // The machine's, or a team's by its name.
  team: string | null;
  // no-t3, t3-down, t3-version, claude-version, watchdog, doctor, docker, store, planner, merges-held, merges-waiting,
  // backup, upgrade, environment, lead, dispatch, connection, release, faults.
  what: string;
  says: string;
  since?: string;
}
export interface TeamHealth {
  name: string;
  factory: string;
  state: TeamState["state"];
  // Which part this machine has: it leads, stands by to, or builds.
  part: "lead" | "standby" | "worker";
  backup: { at: string | null; error: string | null } | null;
}
export interface HealthAnswer {
  status: "ok" | "degraded" | "down";
  at: string;
  factory: string;
  wrong: Wrong[];
  machine: MachineHealth;
  teams: TeamHealth[];
}

// How long the planner may wait for an answer in T3 Code before that counts as something wrong.
const WAITS_MIN = 60;

// What's wrong with who leads the team, or null: nobody does while the machine that holds the lead can't finish taking
// over, or has gone quiet. By this machine's own clock, as a takeover is (lib/takeover.ts).
async function leadWrong(entry: RegistryEntry, store: Store): Promise<{ says: string; since?: string } | null> {
  const look = await lookAtLead(entry, store);
  if (!look) return null;
  const { lease, silentMin, waits, unable } = look;
  const who = isThisMachine(lease.machine, entry.name) ? "this machine" : lease.machine;
  if (waits) return { says: `nobody leads it: ${who} holds the lead (lease ${lease.number}) and can't take over yet: ${waits}`, since: lease.since };
  if (silentMin > ONLINE_MIN)
    return {
      says: `${who}, which leads it, hasn't been heard from (lease ${lease.number})`,
      since: new Date(Date.now() - silentMin * 60_000).toISOString(),
    };
  if (unable) return { says: `this machine stands by and couldn't take over: ${unable}` };
  return null;
}

// The merges whose push failed, or whose tasks couldn't be closed (lib/commands/merge.ts).
function mergesWaiting(run: string): number {
  try {
    return readJson<unknown[]>(join(run, "unpushed.json"), []).length;
  } catch {
    return 0;
  }
}

export async function healthOf(entries: RegistryEntry[], now = Date.now()): Promise<HealthAnswer> {
  const wrong: Wrong[] = [];
  const working = entries.filter((entry) => !["paused", "complete"].some((flag) => existsSync(join(entry.run, flag))));
  const machine = machineHealth({ teams: working, watchdog: { installed: watchdogLoaded(), lastRun: lastFullRun() } });
  const add = (what: string, says: string, since?: string | null): void => void wrong.push({ team: null, what, says, ...(since ? { since } : {}) });
  if (!machine.t3.version) add("no-t3", "T3 Code (t3) isn't found, so no team runs");
  else if (outOfRange(machine.t3.version, machine.t3.range))
    add("t3-version", `T3 Code ${machine.t3.version} is outside ${machine.t3.range}, which this factory supports`);
  if (machine.t3.down) add("t3-down", "T3 Code doesn't answer, so no team runs", machine.t3.down);
  if (machine.claude.version && outOfRange(machine.claude.version, machine.claude.range))
    add("claude-version", `Claude Code ${machine.claude.version} is outside ${machine.claude.range}, which this factory is tested with`);
  if (entries.length) {
    const ran = machine.watchdog.lastRun;
    if (!machine.watchdog.installed) add("watchdog", "the watchdog isn't installed, so nothing looks after the teams");
    else if (!ran || now - Date.parse(ran) > ONLINE_MIN * 60_000)
      add("watchdog", "the watchdog is installed and doesn't run, so nothing looks after the teams", ran);
  }
  if (machine.doctor?.fails.length) add("doctor", `a6g doctor found ${machine.doctor.fails.length} failures`, machine.doctor.at);
  const down = wrong.some(({ what }) => ["no-t3", "t3-down", "watchdog"].includes(what));

  const teams: TeamHealth[] = [];
  for (const entry of entries) {
    const flag = (name: string): boolean => existsSync(join(entry.run, name));
    const hold = readHold(entry.run);
    const state = flag("paused")
      ? "paused"
      : hold && !hold.settledAt && hold.scope !== "now"
        ? "pausing"
        : flag("complete")
          ? "complete"
          : flag("idle")
            ? "idle"
            : "active";
    const part = !entry.worker ? "lead" : entry.standsBy === "waits" ? "standby" : "worker";
    const of = (what: string, says: string, since?: string | null): void => void wrong.push({ team: entry.name, what, says, ...(since ? { since } : {}) });
    const last = backupRecord(entry.run);
    teams.push({ name: entry.name, factory: entry.version, state, part, backup: last && { at: last.good?.at ?? null, error: last.error } });
    if (entry.tasks) {
      try {
        const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
        try {
          const lead = await leadWrong(entry, store);
          if (lead) of("lead", lead.says, lead.since);
        } finally {
          await store.close();
        }
      } catch (error) {
        of("store", `its task store can't be read: ${inShort(error)}`);
      }
    }
    if (part === "lead" && entry.backup) {
      const running = last?.endedAt === null && now - Date.parse(last.startedAt) <= DEAD_MIN * 60_000;
      if (last?.error) of("backup", `it wasn't backed up: ${last.error}`, last.endedAt);
      else if (last?.endedAt === null && !running)
        of("backup", `its backup stopped before it was done${last.good ? "" : ", and there's no good one"}`, last.startedAt);
      else if (!last?.good) {
        if (!running) of("backup", "team.json asks for backups, and none was made yet");
      } else if (now - Date.parse(last.good.at) > 2 * entry.backup.everyMin * 60_000) of("backup", "its backup is overdue", last.good.at);
    }
    const upgrade = upgradeRecord(entry.run);
    if (upgrade && !upgrade.doneAt && !upgrade.backAt)
      of("upgrade", `its upgrade to ${upgrade.to} never finished: a6g upgrade ${entry.name} ${upgrade.to} goes on`, upgrade.at);
    // Looked at whatever the team is doing: what a person sends it waits there meanwhile.
    if (part === "lead")
      for (const { kind, title, problem, since } of troublesOf(entry.name))
        of("connection", `its connection to ${title} doesn't work: ${problem}. a6g connect ${kind} --team ${entry.name} --test tries it`, since);
    // Its app is in use whether or not the team is at work.
    for (const { what, says, since } of await releaseTroubles(entry, now)) of(what, says, since);
    if (state === "paused" || state === "complete") continue;
    const trouble = part === "lead" ? dispatchTrouble(entry.run, now) : null;
    if (trouble) of("dispatch", `code isn't doing the hand-offs its map gives it: ${trouble}`);
    const engine = machine.docker.find((one) => one.team === entry.name);
    if (engine && !engine.answers) of("docker", "its Docker engine doesn't answer");
    const drain = join(entry.home, ".a6g", "run", "state", "drain");
    if (existsSync(drain)) of("merges-held", `its merges are held: ${readFileSync(drain, "utf8").trim()}`);
    const waiting = mergesWaiting(entry.run);
    if (waiting)
      of(
        "merges-waiting",
        `${waiting} of its merges ${waiting === 1 ? "hasn't" : "haven't"} reached the remote, or ${waiting === 1 ? "its" : "their"} tasks are still open: a6g merge --push sends and closes them`
      );
    if (part === "lead") {
      const planner = flag("planner-thread") ? readFileSync(join(entry.run, "planner-thread"), "utf8").trim() : "";
      const thread = planner ? runner.show(planner) : null;
      const quiet = thread?.updatedAt ? (now - Date.parse(thread.updatedAt)) / 60_000 : 0;
      if (!planner) of("planner", "it has no planner");
      else if (thread && STOPPED.includes(thread.status ?? ""))
        of("planner", `its planner's last turn ${thread.status === "failed" ? "failed" : `was ${thread.status}`}`, thread.updatedAt);
      else if (thread && (thread.status === "waiting" || (thread.pendingRequestCount ?? 0) > 0) && quiet > WAITS_MIN)
        of("planner", "its planner waits for an answer in T3 Code", thread.updatedAt);
    }
    const up = await Promise.all((entry.health ?? []).map((target) => answers(target)));
    if (up.some((one) => !one)) of("environment", `${up.filter((one) => !one).length} of its environment's ${up.length} addresses don't answer`);
  }
  return { status: down ? "down" : wrong.length ? "degraded" : "ok", at: new Date(now).toISOString(), factory: PACKAGE.version, wrong, machine, teams };
}
