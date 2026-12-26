// A team's budget, enforced (tasks/controls.ts Limits, against tasks/spend.ts Spend). At four fifths of a limit the
// operator is warned, once per limit and period. At the limit the team pauses after the work under way; past it by a
// tenth it pauses now, since finishing that work costs too. A pause the budget made that the operator then resumed
// stays resumed for that limit and period, until they change the budget: they chose to carry on. With autoResume, a
// team only the budget paused starts again once nothing is over: when the next day or week starts, for a pause for a
// day or a week, or when the operator changes the budget so that nothing is (raising the total included). Pure: the
// watchdog applies what this decides, as controls in the team's store, the same as the operator's.
import { inForce, organisationLayer } from "./layers.ts";
import { describeLoops, loopLimitsOf } from "./loops.ts";
export { describeLoops };
import { type AccountLimits, capOf, type Control, holdOf, type Limits, pauseControl, resumeControl } from "./tasks/controls.ts";
import type { Task } from "./tasks/model.ts";
import type { Store } from "./tasks/store.ts";
import type { GroupBudget, Organisation } from "./tasks/organisation.ts";
import { type AccountSpend, dollars, limitDollars, machineIn, percentOf, type Spend, spentBy, type UsageDay, weekOf } from "./tasks/spend.ts";

// A budget in words, in its own unit (dollars, or percent of a subscription's week), with its limits on each
// subscription: what a6g budget says, and the watchdog's log when one is set.
export function describeLimits(limits: Limits): string {
  const one = (n: number | null) => (n === null ? "none" : limits.unit === "subscription" ? `${n}%` : `$${n}`);
  const shares = limits.unit === "subscription" ? " (each a share of one subscription's weekly limit)" : "";
  const each = Object.entries(limits.accounts ?? {}).map(
    ([name, own]) => `; on ${name}: ${one(own.daily)} a day, ${one(own.weekly)} a week, ${one(own.total)} in all`
  );
  const machines = Object.entries(limits.machines ?? {}).map(
    ([name, own]) => `; on the machine ${name}: ${one(own.daily)} a day, ${one(own.weekly)} a week`
  );
  const loops = limits.loops && Object.keys(limits.loops).length ? `; ${describeLoops(loopLimitsOf(limits))}` : "";
  return `${one(limits.daily)} a day, ${one(limits.weekly)} a week, ${one(limits.total)} in all since ${limits.since.slice(0, 10)}${shares}${[...each, ...machines].join("")}${loops}`;
}

export const WARN_AT = 0.8;
export const HARD_AT = 1.1;
const LIMITS = [
  { name: "daily", spent: "today", per: "a day" },
  { name: "weekly", spent: "week", per: "a week" },
  { name: "total", spent: "total", per: "in all" },
] as const;

// A limit from above the team: what its organisation lets each team spend (lib/layers.ts budget.daily, budget.weekly), or
// a department's budget over all its teams (lib/tasks/organisation.ts GroupBudget). Always in dollars. A resume doesn't
// lift it, as it does the team's own: that limit isn't the team's to pass, so raising it is what carries the team on.
export interface Cap {
  id: string;
  // Whose limit it is, in the words the operator reads: "Acme lets each team spend", "Design's teams may spend".
  whose: string;
  daily: number | null;
  weekly: number | null;
  autoResume: boolean;
  spent: { today: number; week: number };
}
// The limits `team`'s organisation puts on it, against what the team has spent.
export function capsFor(organisation: Organisation | null, spend: Pick<Spend, "today" | "week">): Cap[] {
  if (!organisation) return [];
  const rules = inForce([organisationLayer(organisation)]);
  const [daily, weekly] = (["budget.daily", "budget.weekly"] as const).map((name) => (rules[name]?.value as number | undefined) ?? null);
  if (!daily && !weekly) return [];
  const spent = { today: spend.today, week: spend.week };
  return [
    { id: organisation.id, whose: `${organisation.name} lets each team spend`, daily: daily ?? null, weekly: weekly ?? null, autoResume: true, spent },
  ];
}

// The departments `team` is in that have a budget over all their teams (organisation.ts GroupBudget).
export const budgetedGroups = (organisation: Organisation | null, team: string): { id: string; name: string; teams: string[]; budget: GroupBudget }[] =>
  Object.entries(organisation?.groups ?? {}).flatMap(([id, { name, teams, budget }]) =>
    budget && teams.includes(team) ? [{ id, name, teams, budget }] : []
  );
// Their limits, against what all of each one's teams spent: `days`, this week's use of every one of those teams.
export const groupCaps = (organisation: Organisation | null, team: string, days: UsageDay[], now: Date): Cap[] =>
  budgetedGroups(organisation, team).map(({ id, name, teams, budget }) => ({
    ...{ id: `group:${id}`, whose: `${name}'s teams may spend`, daily: budget.daily, weekly: budget.weekly, autoResume: budget.autoResume },
    spent: spentBy(teams, days, now),
  }));
// Every limit `team`'s organisation holds it to as things are: each team's own share, and its departments', for which
// what all of their teams used is read from the store they share. Throws when it can't be read: a check that left a
// limit out would start a team that limit paused.
export async function capsNow(
  store: Pick<Store, "usage">,
  organisation: Organisation | null,
  team: string,
  spend: Pick<Spend, "today" | "week">,
  now = new Date()
): Promise<Cap[]> {
  const groups = budgetedGroups(organisation, team);
  const days = groups.length && store.usage.of ? await store.usage.of([...new Set(groups.flatMap((g) => g.teams))], weekOf(now)) : [];
  return [...capsFor(organisation, spend), ...(store.usage.of ? groupCaps(organisation, team, days, now) : [])];
}

export interface BudgetMove {
  // Warnings to send, each once: `key` names its limit and period.
  warn: { key: string; text: string }[];
  // A pause or resume to make, and why, in words for the operator.
  control: Omit<Control, "id" | "version"> | null;
  why: string | null;
}

// The period a limit counts: today, this week (from Monday) or since the budget began, on the lead's clock.
function periodOf(name: (typeof LIMITS)[number]["name"], spend: Spend, limits: Limits): string {
  if (name === "daily") return `daily:${spend.day}`;
  if (name === "weekly") return `weekly:${weekOf(new Date(`${spend.day}T12:00:00`))}`;
  return `total:${limits.since.slice(0, 10)}`;
}

// What was spent against a limit, in words: shares of a subscription's week when the budget is in shares and the week
// is known, dollars otherwise.
function spentWords(spent: number, cap: number, per: string, limits: Limits, week: number | null | undefined): string {
  return limits.unit === "subscription" && week
    ? `${percentOf(spent, week)}% of the ${cap}% ${per} budget (shares of a subscription's week)`
    : `${dollars(spent)} of the ${dollars(cap)} ${per} budget`;
}

// A limit on part of what a team spends, against what it spent there: its share of the limit, or null when the week that a
// budget in shares is of isn't measured yet.
interface Share {
  name: string;
  limit: (typeof LIMITS)[number];
  cap: number;
  share: number | null;
  said: string;
}
// Each of the team's limits on one subscription (Limits.accounts), in that subscription's week.
function accountShares(limits: Limits | null, spend: Spend): Share[] {
  if (!limits) return [];
  return Object.entries(limits.accounts ?? {}).flatMap(([name, caps]) => {
    const spent: AccountSpend = spend.accounts?.[name] ?? { today: 0, week: 0, total: 0 };
    // One that was looked at and isn't known holds it to nothing: another subscription's week says nothing of this one's.
    return sharesOf(name, caps, spent, limits, spent.subscriptionWeek === undefined ? spend.subscriptionWeek : spent.subscriptionWeek);
  });
}
const sharesOf = (name: string, caps: Partial<AccountLimits>, spent: Partial<AccountSpend>, limits: Limits, week: number | null | undefined): Share[] =>
  LIMITS.flatMap((limit) => {
    const cap = caps[limit.name];
    if (!cap) return [];
    const capDollars = limitDollars(cap, limits, week);
    const amount = spent[limit.spent] ?? 0;
    return [{ name, limit, cap, share: capDollars === null ? null : amount / capDollars, said: spentWords(amount, cap, limit.per, limits, week) }];
  });

// Each machine that has spent what the team may there (Limits.machines), by the name it has now: which period that's for,
// why in words, and when it's over. It starts nobody more until then; the team goes on on the others. A budget in shares
// counts in the team's own week, as its other limits do.
export interface MachineSpent {
  period: string;
  said: string;
  until: "tomorrow" | "Monday";
}
export function machinesSpent(limits: Limits | null, spend: Spend | null): Record<string, MachineSpent> {
  const over: Record<string, MachineSpent> = {};
  if (!limits || !spend) return over;
  for (const [named, caps] of Object.entries(limits.machines ?? {})) {
    const [name, spent] = machineIn(spend.machines, named) ?? [];
    // The longest period it has used up: the shorter one's end wouldn't free it.
    const last = name && sharesOf(name, caps, spent ?? {}, limits, spend.subscriptionWeek).findLast(({ share }) => share !== null && share >= 1);
    if (name && last)
      over[name] = {
        period: periodOf(last.limit.name, spend, limits),
        said: `the team has spent ${last.said} on ${name}`,
        until: last.limit.name === "weekly" ? "Monday" : "tomorrow",
      };
  }
  return over;
}
export const machineSpentWords = (name: string, { said, until }: MachineSpent): string => `${said}, so ${name} starts nobody more until ${until}`;

// The subscriptions the team's own budget on each has closed to it, and why: it moves on to its next one (lib/steer.ts).
export function accountClosures(limits: Limits | null, spend: Spend | null): Record<string, string> {
  const closed: Record<string, string> = {};
  if (!spend) return closed;
  for (const { name, share, said } of accountShares(limits, spend))
    if (share !== null && share >= 1) closed[name] ??= `the team has spent ${said} on ${name}`;
  return closed;
}

// When a pause for these limits ends by itself, in words ("tomorrow", "on Monday"): with autoResume, at the end of the
// longest period among them; null without autoResume, or when the total is among them (that waits for the operator).
export function resumesWhen(names: string[], limits: Pick<Limits, "autoResume"> | null): string | null {
  if (!limits?.autoResume || !names.length || names.some((name) => name !== "daily" && name !== "weekly")) return null;
  return names.includes("weekly") ? "on Monday" : "tomorrow";
}
const nameOf = (trigger: string | null | undefined): string => (trigger ?? "").split(":")[0] ?? "";
// The pauses since the last resume, but the watchdog's record of a hold that settled.
const pausesSinceResume = (controls: Control[]): Control[] =>
  controls.slice(controls.findLastIndex((c) => c.kind === "resume") + 1).filter((c) => c.kind === "pause" && c.by !== "watchdog");
// When the team's pause ends by itself, at the earliest (another limit may be over by then): only one the budget alone
// made, with autoResume. Null otherwise.
export function pausedUntil(controls: Control[], limits: Limits | null): string | null {
  const pauses = pausesSinceResume(controls);
  if (!pauses.length || !pauses.every((c) => c.by === "budget" && (capOf(c.trigger)?.auto ?? limits?.autoResume))) return null;
  return resumesWhen(
    pauses.map((c) => nameOf(c.trigger)),
    { autoResume: true }
  );
}

export function budgetCheck(
  team: string,
  limits: Limits | null,
  spend: Spend,
  controls: Control[],
  all: Task[],
  paused: boolean,
  caps: readonly Cap[] = []
): BudgetMove {
  if (!caps.length && !controls.some((c) => capOf(c.trigger))) return limits ? ownCheck(team, limits, spend, controls, all, paused) : emptyMove();
  // The caps come first: what they pause, the team's own budget needn't, and its own never lifts a pause of theirs.
  const above = capsCheck(team, limits, caps, spend, controls, all, paused);
  if (!limits) return above;
  const own = ownCheck(team, limits, spend, controls, all, paused);
  const resumed = own.control?.kind === "resume" && (above.control !== null || pausesSinceResume(controls).some((c) => capOf(c.trigger)));
  const kept = own.control?.kind === "pause" && own.control.scope === "now" && above.control?.scope !== "now" ? own : above.control ? above : own;
  return { warn: [...above.warn, ...own.warn], ...(resumed && kept === own ? { control: null, why: null } : { control: kept.control, why: kept.why }) };
}
const emptyMove = (): BudgetMove => ({ warn: [], control: null, why: null });

// For a machine that only builds, before it starts another member: the limit that would have the lead pause the team as
// things are, with the period it's for, or null. The lead may be off, and what the team may spend holds all the same. The
// pause itself is the lead's to make, and one the operator resumed past stays lifted here too.
export function spentOut(
  team: string,
  limits: Limits | null,
  spend: Spend,
  controls: Control[],
  all: Task[],
  caps: readonly Cap[]
): { period: string; said: string } | null {
  const { control } = budgetCheck(team, limits, spend, controls, all, false, caps);
  return control?.kind === "pause" ? { period: (control.trigger ?? "").replace(/:hard$/, ""), said: control.note } : null;
}

// The limits from above the team, each against what counts for it. A team only the budget paused, one of those by a cap,
// starts again once every one of them allows it: a cap that's gone, or no longer reached, where it ends by itself; and
// the team's own as it always did, at the end of its period.
function capsCheck(
  team: string,
  limits: Limits | null,
  caps: readonly Cap[],
  spend: Spend,
  controls: Control[],
  all: Task[],
  paused: boolean
): BudgetMove {
  const move = emptyMove();
  const hold = holdOf(controls);
  const week = weekOf(new Date(`${spend.day}T12:00:00`));
  const over = new Set<string>();
  for (const cap of caps)
    for (const { name, spent, per } of [
      { name: "daily", spent: cap.spent.today, per: "a day" },
      { name: "weekly", spent: cap.spent.week, per: "a week" },
    ] as const) {
      const most = cap[name];
      if (!most) continue;
      const trigger = `${name}:${name === "daily" ? spend.day : week}^${cap.id}`;
      const said = `${dollars(spent)} of the ${dollars(most)} ${per} ${cap.whose}`;
      if (spent >= most * WARN_AT) move.warn.push({ key: `budget-${trigger}-${most}`, text: `Spent so far: ${said}.` });
      if (spent < most) continue;
      over.add(cap.id);
      const hard = spent >= most * HARD_AT;
      if (paused || (hold && !(hard && hold.scope !== "now")) || (move.control && !(hard && move.control.scope !== "now"))) continue;
      move.control = {
        ...pauseControl(all, team, { scope: hard ? "now" : "tasks", by: "budget", note: `${said} is spent${hard ? ", and more" : ""}` }),
        trigger: `${trigger}${cap.autoResume ? "+" : ""}${hard ? ":hard" : ""}`,
      };
      const then = cap.autoResume
        ? `It starts again ${name === "daily" ? "tomorrow" : "on Monday"}.`
        : "It waits for someone to resume it, once there's room.";
      move.why = `Spent: ${said}. The team ${hard ? "is paused now" : "pauses once the work under way is merged"}. ${then}`;
    }
  const pauses = pausesSinceResume(controls);
  if (move.control || !pauses.some((c) => capOf(c.trigger)) || !pauses.every((c) => c.by === "budget")) return move;
  const free = pauses.every((c) => {
    const cap = capOf(c.trigger);
    if (cap) return !caps.some((k) => k.id === cap.id) || (cap.auto && !over.has(cap.id));
    const name = nameOf(c.trigger);
    return (
      limits === null || (limits.autoResume && (name === "daily" || name === "weekly") && !(c.trigger ?? "").startsWith(periodOf(name, spend, limits)))
    );
  });
  if (!free) return move;
  move.control = { ...resumeControl(team, "budget", "nothing it's held to is over its limit now"), trigger: "budget" };
  move.why = "Nothing the team is held to is over its limit now, so it starts again.";
  return move;
}

// Said once, however many limits it's of.
function unmeasuredWarning(move: BudgetMove): void {
  if (!move.warn.some((w) => w.key === "budget-unmeasured"))
    move.warn.push({
      key: "budget-unmeasured",
      text: "The team's budget is in shares of a subscription, and there's no reading of the subscription yet (a6g subscriptions): it isn't checked until there is.",
    });
}
function ownCheck(team: string, limits: Limits, spend: Spend, controls: Control[], all: Task[], paused: boolean): BudgetMove {
  const move = emptyMove();
  const hold = holdOf(controls);
  // The operator carried on past a pause the budget made for this limit and period, and hasn't changed the budget since:
  // its own limits, that is (a change to its limits on one subscription alone decides nothing about that pause).
  const own = (l: Limits | null): string => JSON.stringify(l ? [l.daily, l.weekly, l.total, l.unit ?? "usd", l.since] : null);
  let lastChange = -1;
  let was: string | null = null;
  controls.forEach((c, i) => {
    if (c.kind !== "budget") return;
    if (own(c.limits) !== was) lastChange = i;
    was = own(c.limits);
  });
  const overridden = (trigger: string): boolean => {
    const paused = controls.findIndex((c) => c.kind === "pause" && c.by === "budget" && c.trigger?.startsWith(trigger));
    if (paused < 0) return false;
    const resumed = controls.findIndex((c, i) => i > paused && c.kind === "resume" && c.by !== "budget");
    return resumed > paused && resumed > lastChange;
  };
  let graceful: BudgetMove["control"] = null;
  let hard: BudgetMove["control"] = null;
  let why: string | null = null;
  let over = false;
  const overNames: string[] = [];
  for (const limit of LIMITS) {
    const cap = limits[limit.name];
    if (!cap) continue;
    const spent = spend[limit.spent];
    // A share of a subscription needs the subscription measured first (lib/subscriptions.ts); until then it isn't checked.
    const capDollars = limitDollars(cap, limits, spend.subscriptionWeek);
    const week = spend.subscriptionWeek;
    if (capDollars === null) {
      unmeasuredWarning(move);
      continue;
    }
    const share = spent / capDollars;
    const trigger = periodOf(limit.name, spend, limits);
    const said = spentWords(spent, cap, limit.per, limits, week);
    if (share >= WARN_AT)
      move.warn.push({
        key: `budget-${trigger}-${cap}${limits.unit === "subscription" ? "pct" : ""}`,
        text: `The team has spent ${said} (API-equivalent).`,
      });
    if (share < 1 || overridden(trigger)) continue;
    over = true;
    overNames.push(limit.name);
    if (share >= HARD_AT && !paused && hold?.scope !== "now" && !hard) {
      hard = { ...pauseControl(all, team, { scope: "now", by: "budget", note: `${said} is spent, and more` }), trigger: `${trigger}:hard` };
      why = `The team has spent ${said}, a tenth past it: it's paused now.`;
    } else if (!paused && !hold && !graceful) {
      graceful = { ...pauseControl(all, team, { scope: "tasks", by: "budget", note: `${said} is spent` }), trigger };
      why ??= `The team has spent ${said}: it pauses once the work under way is merged.`;
    }
  }
  // A machine's limit in shares is held once there's something to hold it to, as the others are.
  const unmeasured = Object.entries(limits.machines ?? {}).some(([name, caps]) =>
    sharesOf(name, caps, machineIn(spend.machines, name)?.[1] ?? {}, limits, spend.subscriptionWeek).some(({ share }) => share === null)
  );
  if (unmeasured) unmeasuredWarning(move);
  // The team's budget on one subscription: a warning at four fifths, and at the limit word that the team moves on (the
  // watchdog closes that subscription to it, lib/steer.ts).
  for (const { name, limit, cap, share, said } of accountShares(limits, spend)) {
    if (share === null) {
      unmeasuredWarning(move);
      continue;
    }
    if (share < WARN_AT) continue;
    const trigger = `${periodOf(limit.name, spend, limits)}@${name}`;
    const pct = limits.unit === "subscription" ? "pct" : "";
    move.warn.push(
      share >= 1
        ? {
            key: `budget-${trigger}-${cap}${pct}-spent`,
            text: `The team has spent ${said} on ${name}: it moves to its next subscription, and roles with none left wait.`,
          }
        : { key: `budget-${trigger}-${cap}${pct}`, text: `The team has spent ${said} on ${name} (API-equivalent).` }
    );
  }
  move.control = hard ?? graceful;
  // The operator hears when it starts again by itself, if it does: at the end of the longest period that's over.
  const when = resumesWhen(overNames, limits);
  move.why = move.control && why ? `${why}${when ? ` With auto-resume, it starts again ${when}.` : ""}` : null;
  // A team only the budget paused, since the last resume, starts again once nothing is over: a new day or week ends a
  // pause for the last one, and a change to the budget since the last pause ends any (the operator chose the new
  // limits). A pause of the operator's keeps it paused; the watchdog's record of a settled hold is neither.
  const pauses = pausesSinceResume(controls);
  const last = pauses.at(-1);
  const onlyBudget = pauses.length > 0 && pauses.every((c) => c.by === "budget");
  // For a day or week that's over (a pause for the total waits for the operator).
  const ended = (c: Control): boolean => {
    const name = nameOf(c.trigger);
    return (name === "daily" || name === "weekly") && !(c.trigger ?? "").startsWith(periodOf(name, spend, limits));
  };
  const changed = last !== undefined && lastChange > controls.indexOf(last);
  if (!move.control && !over && limits.autoResume && onlyBudget && last?.trigger && (changed || pauses.every(ended))) {
    if (changed) {
      move.control = { ...resumeControl(team, "budget", "the budget changed, and nothing is over it now"), trigger: "budget" };
      move.why = "The budget changed, and the team is under every limit now, so it starts again.";
    } else {
      // The longest period that ended: a new week ends a daily pause too.
      const name = pauses.some((c) => nameOf(c.trigger) === "weekly") ? "weekly" : "daily";
      const period = name === "daily" ? "day" : "week";
      move.control = {
        ...resumeControl(team, "budget", `a new ${period}: the ${name} budget starts again`),
        trigger: periodOf(name, spend, limits),
      };
      move.why = `A new ${period}, so the team the ${name} budget paused starts again.`;
    }
  }
  return move;
}
