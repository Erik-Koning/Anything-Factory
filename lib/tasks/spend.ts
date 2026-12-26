// A team's use and spend as the store keeps them (lib/usage.ts collects them from the transcripts): the documents, and
// the sums budgets and the web app read. Pure, for the CLI and the web app alike.
import type { Reason } from "../attribution.ts";
import type { Limits } from "./controls.ts";
import type { Task } from "./model.ts";

// A day's use by one role, model, task (or reason) and subscription.
export interface UsageRow {
  role: string;
  model: string;
  // The task it was for, or null with the reason it was made instead (lib/attribution.ts); a row counted before 0.8.35
  // has a task only from the branch it ran on, and no reason.
  task: string | null;
  reason?: Reason;
  // The subscription it ran on (lib/subscriptions.ts), by its name on the machine that counted it; missing in rows
  // counted before 0.7.0, which all ran on that machine's own login.
  account?: string;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  // API-equivalent US dollars; requests of a model the price table doesn't know add nothing, and are counted here.
  cost: number;
  unpriced: number;
  // The sessions it came from, each by the start of its id (every member is one), and its dollars by UTC hour
  // ("2026-12-19T14"); missing in rows counted before 0.8.35.
  sessions?: string[];
  hours?: Record<string, number>;
}

// One machine's use on one day (a calendar day on that machine's clock, YYYY-MM-DD).
export interface UsageDay {
  team: string;
  day: string;
  machine: string;
  // The machine's id, which a rename doesn't change, and the names it had before (lib/machine.ts); missing in days
  // published before 0.10.0.
  id?: string;
  formerly?: string[];
  // Which Claude account each subscription in its rows is, and that one's week; missing in days published before 0.10.0.
  subscriptions?: Record<string, SubscriptionThere>;
  rows: UsageRow[];
  updatedAt: string;
}
// A subscription as one machine has it: its account, as the hash its report has (lib/fleet.ts), null when it can't tell;
// and one week of it in API-equivalent dollars as that machine measured it, null before it has.
export interface SubscriptionThere {
  login: string | null;
  week: number | null;
}

// A machine that was renamed publishes a day under its new name, and that replaces what it published of the same day under
// an earlier one. Another machine may have that name by now, so its days are told apart by their id.
export const replacesDay = (now: UsageDay, was: Pick<UsageDay, "machine" | "id" | "updatedAt">): boolean =>
  Boolean(now.formerly?.includes(was.machine)) && (was.id === undefined || (was.id === now.id && was.updatedAt < now.updatedAt));
// For whoever adds days up: each once, also while the one that was replaced is still there (a machine that stopped
// between writing the new one and taking the old one away).
export function daysOnce(days: UsageDay[]): UsageDay[] {
  const renamed = new Map<string, UsageDay[]>();
  const key = (day: UsageDay): string => `${day.team}:${day.day}`;
  for (const day of days) if (day.formerly?.length) renamed.set(key(day), [...(renamed.get(key(day)) ?? []), day]);
  return renamed.size ? days.filter((day) => !renamed.get(key(day))?.some((now) => replacesDay(now, day))) : days;
}

// Whose a day is, by its machine's id. One published before there were any is the machine's that had its name: first one
// that was renamed since, as another may have the name by now.
export function whose(days: UsageDay[]): (day: UsageDay) => string {
  const ids = new Map<string, string>();
  for (const { id, machine } of days) if (id) ids.set(machine, id);
  for (const { id, formerly = [] } of days) if (id) for (const name of formerly) ids.set(name, id);
  return (day) => day.id ?? ids.get(day.machine) ?? day.machine;
}

// Every machine's days as this one adds them up. A subscription's name is its machine's own, and two may call different
// accounts the same ("default", each one's own login) or one account differently. So by account: another machine's rows on
// an account that's here too (`here`) go by the name it has here; those on one that isn't keep theirs, with the machine's
// beside it where that name is another account's, and are measured by that machine's week (`weeks`), never by this one's.
// What a machine never said the account of goes by its name.
export function byLogin(
  days: UsageDay[],
  here: Record<string, SubscriptionThere>,
  isMine: (day: UsageDay) => boolean
): { days: UsageDay[]; weeks: Record<string, number | null> } {
  const from = whose(days);
  const theirs = days.filter((day) => day.subscriptions && !isMine(day)).sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : 1));
  // What each machine said last, for its days from before it said so; and each account's latest week and machines.
  const last = new Map<string, Record<string, SubscriptionThere>>();
  const accounts = new Map<string, { week: number | null; names: Map<string, string> }>();
  for (const day of theirs) {
    last.set(from(day), { ...last.get(from(day)), ...day.subscriptions });
    for (const [name, { login, week }] of Object.entries(day.subscriptions ?? {})) {
      if (!login) continue;
      const account = accounts.get(login) ?? { week: null, names: new Map<string, string>() };
      account.names.set(`${name} ${from(day)}`, day.machine);
      accounts.set(login, { ...account, week: week ?? account.week });
    }
  }
  const weeks: Record<string, number | null> = {};
  const names = new Map<string, string>();
  for (const [login, { week, names: called }] of accounts) {
    const known = Object.entries(here).find(([, mine]) => mine.login === login)?.[0];
    const [key = "", machine = ""] = [...called].sort(([a], [b]) => (a < b ? -1 : 1))[0] ?? [];
    const name = key.split(" ")[0] ?? "";
    const others = [...accounts].some(([other, { names: its }]) => other !== login && [...its.keys()].some((k) => k.split(" ")[0] === name));
    // One here that doesn't say its account may be this one: it goes by its name.
    const label = known ?? (here[name]?.login || (others && !here[name]) ? `${name} (${machine})` : name);
    names.set(login, label);
    if (!Object.hasOwn(here, label)) weeks[label] = week;
  }
  return {
    days: days.map((day) => {
      if (isMine(day)) return day;
      const said = { ...last.get(from(day)), ...day.subscriptions };
      return {
        ...day,
        rows: day.rows.map((row) => {
          const login = said[row.account ?? OWN_LOGIN]?.login;
          return login ? { ...row, account: names.get(login) ?? row.account ?? OWN_LOGIN } : row;
        }),
      };
    }),
    weeks,
  };
}

// A calendar day on the clock that counted it, YYYY-MM-DD.
export const dayOf = (at: Date): string => at.toLocaleDateString("sv-SE");

export const round = (dollars: number): number => Math.round(dollars * 1e6) / 1e6;

// The Monday of `at`'s week, on the same clock as dayOf.
export function weekOf(at: Date): string {
  const monday = new Date(at);
  monday.setDate(at.getDate() - ((at.getDay() + 6) % 7));
  return dayOf(monday);
}

// What a team spent: today, this week (from Monday) and since `since` (a day; every day when null), every machine's
// added up, with the requests no price covered.
export interface Spend {
  // Today on the clock that counted it (dayOf): where the web app's charts end, whatever its own clock says.
  day: string;
  today: number;
  week: number;
  total: number;
  since: string | null;
  unpriced: number;
  at: string;
  // One Claude subscription's week in API-equivalent dollars, as last measured (lib/subscriptions.ts); null before.
  subscriptionWeek?: number | null;
  // What each subscription's own usage report said, for the record.
  subscriptions?: { account: string; percent: number; resetsAt: string }[];
  // The same figures for each subscription the team ran on, with that subscription's week in dollars as last measured.
  accounts?: Record<string, AccountSpend>;
  // And for each machine it ran on, by the name it has now, with those it had.
  machines?: Record<string, MachineSpend>;
}
export interface MachineSpend {
  today: number;
  week: number;
  formerly?: string[];
}
export interface AccountSpend {
  today: number;
  week: number;
  total: number;
  subscriptionWeek?: number | null;
}

// Rows from before subscriptions were told apart ran on the counting machine's own login, "default" by its name.
export const OWN_LOGIN = "default";

export function spendOf(days: UsageDay[], now: Date, since: string | null = null): Spend {
  const today = dayOf(now);
  const week = weekOf(now);
  const from = since ? dayOf(new Date(since)) : null;
  const spend: Spend = { day: today, today: 0, week: 0, total: 0, since: from, unpriced: 0, at: now.toISOString() };
  const accounts: Record<string, AccountSpend> = {};
  for (const day of days) {
    for (const row of day.rows) {
      const account = (accounts[row.account ?? OWN_LOGIN] ??= { today: 0, week: 0, total: 0 });
      if (day.day === today) account.today += row.cost;
      if (day.day >= week) account.week += row.cost;
      if (!from || day.day >= from) account.total += row.cost;
    }
    const cost = day.rows.reduce((sum, r) => sum + r.cost, 0);
    if (day.day === today) spend.today += cost;
    if (day.day >= week) spend.week += cost;
    if (!from || day.day >= from) {
      spend.total += cost;
      spend.unpriced += day.rows.reduce((sum, r) => sum + r.unpriced, 0);
    }
  }
  for (const account of Object.values(accounts))
    Object.assign(account, { today: round(account.today), week: round(account.week), total: round(account.total) });
  return { ...spend, today: round(spend.today), week: round(spend.week), total: round(spend.total), accounts, machines: byMachine(days, today, week) };
}

function byMachine(days: UsageDay[], today: string, week: string): Record<string, MachineSpend> {
  const from = whose(days);
  const each = new Map<string, MachineSpend & { name: string; at: string }>();
  for (const day of days) {
    const was = each.get(from(day)) ?? { name: day.machine, at: "", today: 0, week: 0 };
    const cost = day.rows.reduce((sum, row) => sum + row.cost, 0);
    each.set(from(day), {
      // The name it has is the one it published under last.
      ...(day.updatedAt >= was.at ? { name: day.machine, at: day.updatedAt } : { name: was.name, at: was.at }),
      today: was.today + (day.day === today ? cost : 0),
      week: was.week + (day.day >= week ? cost : 0),
      formerly: [...new Set([...(was.formerly ?? []), ...(day.formerly ?? []), was.name, day.machine])],
    });
  }
  return Object.fromEntries(
    [...each.values()].map(({ name, today: spentToday, week: spentThisWeek, formerly = [] }) => {
      const had = formerly.filter((other) => other !== name);
      return [name, { today: round(spentToday), week: round(spentThisWeek), ...(had.length ? { formerly: had } : {}) }];
    })
  );
}

// What a department's teams spent, all together: each team's documents once, on the clock that counted them.
export function spentBy(teams: readonly string[], days: UsageDay[], now: Date): { today: number; week: number } {
  const { today, week } = spendOf(
    days.filter((day) => teams.includes(day.team)),
    now
  );
  return { today, week };
}

// The week in dollars a share of "a subscription's week" means for a team that ran on several: what it spent this week
// over the shares of each one's week that was (so its percentage is the sum of each subscription's). Null when a
// subscription it spent on hasn't been measured, or it spent nothing this week.
export function blendedWeek(accounts: Record<string, AccountSpend>, weeks: Record<string, number | null>): number | null {
  let spent = 0;
  let share = 0;
  for (const [name, account] of Object.entries(accounts)) {
    if (!account.week) continue;
    const week = weeks[name];
    if (!week) return null;
    spent += account.week;
    share += account.week / week;
  }
  return share ? round(spent / share) : null;
}

// Where the team's dollars went (lib/attribution.ts): every one is a role's, and a task's or a reason's. By role, each
// role's dollars by what they were for; by task, each task's by role; by reason, each reason's by role. `members` counts
// the sessions (each one a member's thread) a part came from. Rows counted before 0.8.35 that ran on no task's branch
// said nothing of what they were for: they're `unattributed`, the role's still. Most first throughout.
export interface SpendPart {
  cost: number;
  requests: number;
  // Null when some of it was counted before sessions were kept, so the members can't be told apart.
  members: number | null;
}
export interface SpendBreakdown {
  total: number;
  unpriced: number;
  // The first and last day counted, or null with nothing.
  from: string | null;
  to: string | null;
  roles: (SpendPart & { role: string; parts: (SpendPart & { task: string | null; reason: Reason | null })[] })[];
  tasks: (SpendPart & { id: string; roles: (SpendPart & { role: string })[] })[];
  reasons: (SpendPart & { reason: Reason; roles: (SpendPart & { role: string })[] })[];
  unattributed: SpendPart & { roles: (SpendPart & { role: string })[] };
}
export function spendBreakdown(days: UsageDay[], period: { from?: string | null; to?: string | null } = {}): SpendBreakdown {
  interface Tally {
    cost: number;
    requests: number;
    sessions: Set<string>;
    unknown: number;
  }
  const tally = (): Tally => ({ cost: 0, requests: 0, sessions: new Set(), unknown: 0 });
  const roles = new Map<string, { all: Tally; parts: Map<string, Tally> }>();
  const tasks = new Map<string, { all: Tally; roles: Map<string, Tally> }>();
  const reasons = new Map<Reason, { all: Tally; roles: Map<string, Tally> }>();
  const unattributed = { all: tally(), roles: new Map<string, Tally>() };
  const add = (t: Tally, row: UsageRow) => {
    t.cost += row.cost;
    t.requests += row.requests;
    // A session's id is its own across machines.
    if (row.sessions?.length) for (const session of row.sessions) t.sessions.add(session);
    else t.unknown += 1;
  };
  const inside = <K>(map: Map<K, Tally>, key: K): Tally => {
    let t = map.get(key);
    if (!t) map.set(key, (t = tally()));
    return t;
  };
  let total = 0;
  let unpriced = 0;
  let from: string | null = null;
  let to: string | null = null;
  for (const day of days) {
    if ((period.from && day.day < period.from) || (period.to && day.day > period.to)) continue;
    for (const row of day.rows) {
      total += row.cost;
      unpriced += row.unpriced;
      if (row.cost || row.requests) {
        if (!from || day.day < from) from = day.day;
        if (!to || day.day > to) to = day.day;
      }
      const role = roles.get(row.role) ?? { all: tally(), parts: new Map<string, Tally>() };
      roles.set(row.role, role);
      add(role.all, row);
      add(inside(role.parts, row.task ? `task:${row.task}` : row.reason ? `reason:${row.reason}` : "unattributed"), row);
      if (row.task) {
        const task = tasks.get(row.task) ?? { all: tally(), roles: new Map<string, Tally>() };
        tasks.set(row.task, task);
        add(task.all, row);
        add(inside(task.roles, row.role), row);
      } else if (row.reason) {
        const reason = reasons.get(row.reason) ?? { all: tally(), roles: new Map<string, Tally>() };
        reasons.set(row.reason, reason);
        add(reason.all, row);
        add(inside(reason.roles, row.role), row);
      } else {
        add(unattributed.all, row);
        add(inside(unattributed.roles, row.role), row);
      }
    }
  }
  const part = (t: Tally): SpendPart => ({ cost: round(t.cost), requests: t.requests, members: t.unknown ? null : t.sessions.size });
  const byCost = <T extends { cost: number }>(list: T[]): T[] => list.sort((a, b) => b.cost - a.cost);
  const byRole = (map: Map<string, Tally>) => byCost([...map].map(([role, t]) => ({ role, ...part(t) })));
  return {
    total: round(total),
    unpriced,
    from,
    to,
    roles: byCost(
      [...roles].map(([role, r]) => ({
        role,
        ...part(r.all),
        parts: byCost(
          [...r.parts].map(([key, t]) => ({
            task: key.startsWith("task:") ? key.slice(5) : null,
            reason: key.startsWith("reason:") ? (key.slice(7) as Reason) : null,
            ...part(t),
          }))
        ),
      }))
    ),
    tasks: byCost([...tasks].map(([id, t]) => ({ id, ...part(t.all), roles: byRole(t.roles) }))),
    reasons: byCost([...reasons].map(([reason, t]) => ({ reason, ...part(t.all), roles: byRole(t.roles) }))),
    unattributed: { ...part(unattributed.all), roles: byRole(unattributed.roles) },
  };
}

// Spend by journey and by task, every machine's and day's in `days` added up: a task's cost goes to its journey too
// (its parent), and what ran on no task's branch (the planner's own work) is "the planner and the team". Most first.
export function spendByWork(days: UsageDay[], tasks: Task[]): { journeys: { id: string | null; cost: number }[]; tasks: { id: string; cost: number }[] } {
  const parent = new Map(tasks.map((t) => [t.id, t.kind === "journey" ? t.id : t.parent]));
  const byTask = new Map<string, number>();
  const byJourney = new Map<string | null, number>();
  for (const day of days)
    for (const row of day.rows) {
      if (row.task) byTask.set(row.task, (byTask.get(row.task) ?? 0) + row.cost);
      const journey = row.task ? (parent.get(row.task) ?? null) : null;
      byJourney.set(journey, (byJourney.get(journey) ?? 0) + row.cost);
    }
  const sorted = <K>(map: Map<K, number>) => [...map].map(([id, cost]) => ({ id, cost: round(cost) })).sort((a, b) => b.cost - a.cost);
  return { journeys: sorted(byJourney), tasks: sorted(byTask) };
}

// Dollars in words: cents under $10, whole dollars to $10,000 (with a thousands comma), then compact.
export function dollars(n: number): string {
  if (n >= 10_000) return `$${Math.round(n / 1000)}K`;
  if (n >= 1000) return `$${Math.round(n).toLocaleString("en-US")}`;
  return n < 10 ? `$${n.toFixed(2)}` : `$${Math.round(n)}`;
}

// What a team spent, against its budget when it has one, in a line; this week by subscription when it ran on more than
// one, or on one with a limit of its own.
export function describeSpend(spend: Spend, limits: Limits | null): string {
  const week = spend.subscriptionWeek ?? null;
  const sub = limits?.unit === "subscription";
  const of = (cap: number | null | undefined) => (cap ? ` of ${sub ? `${cap}%` : dollars(cap)}` : "");
  const figure = (n: number) => (sub && week ? `${percentOf(n, week)}%` : dollars(n));
  const parts = [
    `${figure(spend.today)} today${of(limits?.daily)}`,
    `${figure(spend.week)} this week${of(limits?.weekly)}`,
    `${figure(spend.total)} ${spend.since ? `since ${spend.since}` : "in all"}${of(limits?.total)}`,
  ];
  const unit = sub
    ? week
      ? ` (shares of one subscription's week, about ${dollars(week)} API-equivalent)`
      : " (API-equivalent dollars: no subscription reading yet, so the budget's shares aren't checked)"
    : week
      ? ` (this week is ${percentOf(spend.week, week)}% of a subscription's week)`
      : "";
  const by = Object.entries(spend.accounts ?? {});
  const each =
    by.length > 1 || Object.keys(limits?.accounts ?? {}).length
      ? `; this week by subscription: ${by
          .map(([name, a]) => {
            const own = limits?.accounts?.[name]?.weekly;
            const share = a.subscriptionWeek ? ` (${percentOf(a.week, a.subscriptionWeek)}% of its week)` : "";
            return `${name} ${dollars(a.week)}${share}${own ? ` of ${sub ? `${own}%` : dollars(own)}` : ""}`;
          })
          .join(", ")}`
      : "";
  const capped = Object.entries(limits?.machines ?? {}).map(([name, own]) => {
    const [now, spent] = machineIn(spend.machines, name) ?? [name, { today: 0, week: 0 }];
    return `${now} ${[
      own.daily ? `${figure(spent.today)} today${of(own.daily)}` : "",
      own.weekly ? `${figure(spent.week)} this week${of(own.weekly)}` : "",
    ]
      .filter(Boolean)
      .join(" and ")}`;
  });
  const machines = capped.length ? `; by machine: ${capped.join(", ")}` : "";
  return `Spent${sub && week ? "" : " (API-equivalent)"}: ${parts.join(", ")}${unit}${each}${machines}${spend.unpriced ? `; ${spend.unpriced} requests of models with no price` : ""}.`;
}

// `dollars` as a percentage of one subscription's week (`week` dollars), to one decimal below 10%.
export const percentOf = (dollars: number, week: number): number => {
  const p = (dollars / week) * 100;
  return p < 10 ? Math.round(p * 10) / 10 : Math.round(p);
};

// The machine called `name` among those a team spent on, with the name it has now: one that has the name before one that
// had it.
export function machineIn(machines: Spend["machines"], name: string): [string, MachineSpend] | null {
  const all = Object.entries(machines ?? {});
  return all.find(([now]) => now === name) ?? all.find(([, { formerly }]) => formerly?.includes(name)) ?? null;
}

// A limit in dollars: as set, or a share of a subscription's week; null when that can't be known yet.
export const limitDollars = (cap: number, limits: Pick<Limits, "unit">, week: number | null | undefined): number | null =>
  limits.unit === "subscription" ? (week ? (cap / 100) * week : null) : cap;

// A limit in words: "$40" or "60% of a subscription's week".
export const limitWords = (cap: number, limits: Pick<Limits, "unit">): string =>
  limits.unit === "subscription" ? `${cap}% of a subscription's week` : dollars(cap);
