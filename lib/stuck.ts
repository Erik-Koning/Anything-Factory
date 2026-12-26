// Work that's ready and that nobody starts says why: one line, for a6g status, the board and the overview, with what the
// operator can do about it. Whatever holds a start lets go by itself or tells somebody once, so a team can stand still for
// an hour with each part of it sure that all is well. This looks at the whole: is work ready, has nobody been started for a
// while, and what's the worst of what holds it?
//
// The judgment is whyStuck, and knows nothing but what it's given. stuckNow gives it what this machine knows: what the
// dispatcher's last look said of each start (lib/dispatcher.ts), and for the rest, and for a team whose planner starts its
// members, the same refusals the guard would give now.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { instancesOf, loadTeam } from "./config.ts";
import { codeStarts } from "./dispatch.ts";
import { dispatchTrouble, readDispatchState } from "./dispatcher.ts";
import { loadHandoffs } from "./handoffs.ts";
import { laneRefusal } from "./lanes.ts";
import { LIGHT_ROLES, machineBusy } from "./load.ts";
import { machineName } from "./machine.ts";
import { runningByInstance } from "./members.ts";
import { outageWaits, signInAgain } from "./outages.ts";
import type { RegistryEntry } from "./paths.ts";
import { ideasHeld } from "./release.ts";
import { readSteering, startWait } from "./steer.ts";
import * as t3 from "./t3.ts";
import { holdOf } from "./tasks/controls.ts";
import { CLAIMS, claimRefusal, conflictOf, isHeld, sentBack, type Task } from "./tasks/model.ts";
import { measurePace } from "./tasks/ops.ts";
import { openStore } from "./tasks/store.ts";
import type { Stuck } from "./tasks/teams.ts";

export const STUCK_MIN = 15;

// What holds a start, the worst first: what may last for hours, or never pass by itself, before what passes with the work
// that's under way.
const WORST = ["outage", "subscription", "budget", "tries", "failed", "drain", "restart", "load", "planner", "places"] as const;
export type Reason = (typeof WORST)[number];
export interface Held {
  by: Reason;
  why: string;
  do?: string;
}
// Something a member could be started for now, were it not for what holds it.
export interface Ready {
  // Its task, by number; null for a start that's about none (a round of ideas), which goes by its title.
  task: string | null;
  title: string;
  role: string;
  since: string;
  // Null when nothing holds it: it starts at the next look.
  held: Held | null;
}

// Why nobody has been started for a quarter of an hour though work is ready, or null when somebody has, or none is.
export function whyStuck({ team, ready, lastStart, now }: { team: string; ready: Ready[]; lastStart: string | null; now: number }): Stuck | null {
  const long = (at: string): boolean => now - Date.parse(at) >= STUCK_MIN * 60_000;
  if (lastStart && !long(lastStart)) return null;
  const waits = ready.flatMap((r) => (r.held && long(r.since) ? [{ ...r, held: r.held }] : [])).sort((a, b) => a.since.localeCompare(b.since));
  const by = WORST.find((reason) => waits.some((r) => r.held.by === reason));
  const first = waits.find((r) => r.held.by === by);
  if (!by || !first) return null;
  const held = waits.filter((r) => r.held.by === by && r.held.why === first.held.why);
  const todo = first.held.do ?? TODO[by]?.(team, first);
  return {
    why: `${named(held)} ${held.length === 1 ? "waits" : "wait"}${words(first)}.`,
    since: lastStart && lastStart > first.since ? lastStart : first.since,
    ...(todo ? { do: todo } : {}),
  };
}
const named = (held: Ready[]): string => {
  const names = held.map((r) => (r.task ? `#${r.task}` : r.title));
  const [last, more] = [names.slice(0, 3).at(-1), names.length - 2];
  if (names.length === 1) return names[0] as string;
  return names.length <= 3 ? `${names.slice(0, -1).join(", ")} and ${last}` : `${names.slice(0, 2).join(", ")} and ${more} more`;
};
const words = ({ role, held }: Ready & { held: Held }): string => {
  const why = held.why.replace(/[.\s]+$/, "");
  if (held.by === "subscription") return ` for a subscription: ${why}`;
  if (held.by === "budget") return ` for the budget: ${why}`;
  if (held.by === "planner") return ` for the planner, who starts the ${role}s here and hasn't started one for it`;
  return `: ${why}`;
};
// What the operator can do, where there's something; the rest passes by itself.
const TODO: Partial<Record<Reason, (team: string, first: Ready) => string>> = {
  subscription: (team) =>
    `a6g subscriptions shows how much of each is used, and a6g subscriptions use ${team} <name>,<name> lets the team run on another when one closes.`,
  budget: (team) => `Raise it with a6g budget ${team}, or on the team's Settings page.`,
  tries: (_team, { task }) =>
    task
      ? `See what came of it with a6g task show ${task}, then leave a note that helps the next one: a6g task note ${task} "…".`
      : "The planner has been told, and decides what becomes of it.",
  failed: () => "a6g doctor says what's wrong on this team's Mac.",
  drain: () => "a6g drain off, from the team's checkout, lets members start again.",
  planner: (team) => `Read its thread in T3 Code to see why, or give it a fresh one: a6g rotate ${team}.`,
};

// The same for a team as it stands, on the machine that leads it; null, too, where that can't be told from here.
export async function stuckNow(entry: RegistryEntry, now = Date.now()): Promise<Stuck | null> {
  const { run, home, name } = entry;
  if (entry.worker || !entry.tasks || ["paused", "complete", "idle"].some((flag) => existsSync(join(run, flag)))) return null;
  const team = loadTeam(home, { strict: false });
  const map = loadHandoffs(home, team);
  const code = map.mode === "on" || map.mode === "half";
  const last = code ? readDispatchState(run) : null;
  const trouble = code ? dispatchTrouble(run, now) : null;
  const store = await openStore(team, run);
  try {
    const all = await store.tasks.all();
    const hold = holdOf(await store.controls.all());
    const roles = Object.keys(team.roles).filter((role) => role !== "planner");
    const running = runningByInstance(
      run,
      roles.flatMap((role) => instancesOf(team, role))
    );
    const lastStart = t3.lastStartOn(roles.flatMap((role) => instancesOf(team, role)));
    // Who is at work isn't known, so neither is whether anyone was started.
    if (!running || lastStart === null) return null;
    const starts = (last?.waiting ?? []).flatMap((w) => (w.role && w.by && !trouble ? [{ ...w, role: w.role, by: w.by }] : []));
    const ideas = ideasHeld(home, team, all);
    const inReview = all.filter((t) => t.status === "review" && t.branch && t.sha);

    // What a member may claim now, each with the role that takes it.
    const free = all.flatMap((t) => {
      if (t.status !== "approved" || isHeld(t) || ideas?.holds(t)) return [];
      if (codeStarts(map, t) && !sentBack(t) && conflictOf(t, inReview)) return [];
      const role = roles.find(
        (r) => (CLAIMS[r] || team.roles[r]?.base === "writes") && laneRefusal(team, r, t) === null && !claimRefusal(t, r, all, hold)
      );
      return role ? [{ t, role }] : [];
    });
    const spent = new Set(starts.filter((w) => w.by === "tries").map((w) => w.task));
    // Its line is the dispatcher's: what has run out of tries, or is out of code's hands, takes no place in it.
    const inLine = all.map((t) => (t.status === "approved" && (isHeld(t) || spent.has(t.id)) ? { ...t, status: "blocked" as const } : t));
    const pace = free.length ? await measurePace(team, run, store, { all: inLine, counts: running, skip: ideas?.holds }) : null;

    const subscriptions = readSteering(run)?.roles;
    const claude = (role: string): Held | null => {
      const wait = startWait(run, role, team.roles[role]?.model ?? entry.model);
      if (!wait) return null;
      const again = wait.by === "outage" ? signInAgain(run, role, subscriptions) : null;
      return { by: wait.by, why: wait.why, ...(again ? { do: again } : {}) };
    };
    // The planner can't start anyone while it's held itself.
    const planner = (): Held => {
      const out = outageWaits(run, subscriptions)["planner"];
      const again = out ? signInAgain(run, "planner", subscriptions) : null;
      return claude("planner") ?? (out ? { by: "outage", why: out.why, ...(again ? { do: again } : {}) } : { by: "planner", why: "" });
    };
    const load = (role: string): Held | null => {
      const busy = LIGHT_ROLES.includes(role) ? null : machineBusy();
      return busy ? { by: "load", why: `${machineName()} is too busy (${busy})` } : null;
    };
    const places = (role: string): Held | null => {
      const at = instancesOf(team, role).reduce((sum, id) => sum + (running[id] ?? 0), 0);
      const limit = team.roles[role]?.limit ?? 0;
      return at >= limit ? { by: "places", why: `${at} of ${limit} ${role} places are taken` } : null;
    };
    const said = (w: (typeof starts)[number] | undefined): Held | null =>
      w ? ((w.by === "load" ? load(w.role) : null) ?? { by: w.by, why: w.why }) : null;

    const claims = free.map(({ t, role }): Ready => {
      const mine = codeStarts(map, t);
      const inBudget = !pace?.waiting || sentBack(t) || pace.starts.some((s) => s.id === t.id);
      const lies = mine ? starts.find((w) => w.task === t.id) : undefined;
      const full = places(role);
      const held =
        claude(role) ??
        (lies && lies.by !== "places" && lies.by !== "load" ? said(lies) : null) ??
        (!inBudget && !full && pace?.why ? ({ by: "budget", why: pace.why.replace(/ \(a6g task pace\)\.$/, "") } as const) : null) ??
        (mine && trouble
          ? { by: "failed" as const, why: `code couldn't look at what's due: ${trouble}`, do: `a6g dispatch ${name} shows where it stands.` }
          : null) ??
        load(role) ??
        full ??
        (mine ? said(lies) : planner());
      return { task: t.id, title: t.title, role, since: since(t), held };
    });
    // A review, a council or a round of ideas, which nobody claims, is the dispatcher's to know of.
    const others = starts
      .filter((w) => !free.some(({ t }) => t.id === w.task))
      .map((w): Ready => ({ task: w.task, title: w.title, role: w.role, since: w.since, held: claude(w.role) ?? said(w) }));
    // A builder on another machine is known by its claim alone.
    const claimed = all.flatMap((t) => t.history.findLast((e) => e.to === "building")?.at ?? []);
    return whyStuck({ team: name, ready: [...claims, ...others], lastStart: [lastStart, ...claimed].sort().at(-1) || null, now });
  } finally {
    await store.close();
  }
}
// Since when a task could be started: its approval, or its last way back to one.
const since = (t: Task): string => t.history.findLast((e) => e.to === "approved")?.at ?? t.updatedAt;
