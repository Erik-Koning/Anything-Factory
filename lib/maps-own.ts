// A team's own checks and schedules on the web app (lib/tasks/map-own.ts), on its lead: what's reported of them, a change
// asked for there put in the team's file, and what a new one would have come to over the team's history.
import type { Team } from "./config.ts";
import {
  actionWords,
  type Check,
  checksFor,
  conditionWords,
  everyMinutes,
  everyWords,
  type Handoffs,
  mayDo,
  packLayers,
  type Schedule,
} from "./handoffs.ts";
import type { CheckChange, MapOwn, OwnAsk, ScheduleChange } from "./tasks/map-own.ts";
import type { Task } from "./tasks/model.ts";

type Loose = Record<string, unknown>;

export function ownView(map: Handoffs, team: Pick<Team, "roles">): MapOwn {
  const may = mayDo(map, team.roles);
  const says = (actions: string[]) => actions.map((action) => ({ do: action, says: actionWords(action) }));
  const does = (actions: string[]) => ({ do: actions.length === 1 ? (actions[0] ?? "") : "", does: actions.map(actionWords).join(", then ") });
  return {
    checks: Object.fromEntries(
      Object.entries(map.checks).map(([id, c]) => {
        const { path = [], risk = [], ...rest } = c.when ?? {};
        const also = Object.keys(rest).length ? conditionWords(rest) : null;
        return [id, { title: c.title, before: c.before, ...does(c.do), path, risk, also, brief: c.brief ?? null }];
      })
    ),
    schedules: Object.fromEntries(
      Object.entries(map.schedules).map(([id, s]) => [id, { title: s.title, every: s.every, ...does(s.do), brief: s.brief ?? null }])
    ),
    may: { approved: says(may.approved), merging: says(may.merging), schedule: says(may.schedule) },
  };
}

// The team's file with the ask's checks and schedules in it: an entry keeps what the ask doesn't name.
export function withOwn(file: Loose, ask: OwnAsk, now: Handoffs): Loose {
  // Whether a layer under the file has one of that name: then it's taken away by saying so, and a new one starts clean.
  const under = (section: "checks" | "schedules", id: string): boolean =>
    packLayers(now.pack.name).layers.some(({ raw }) => Object.hasOwn((raw[section] as Loose | undefined) ?? {}, id)) ||
    Object.entries(now.from).some(([key, layer]) => key.startsWith(`${section}.${id}.`) && layer !== "team");
  const put = <T extends object>(section: "checks" | "schedules", changes: Record<string, T | null>, entry: (change: T, id: string) => Loose): void => {
    const own = { ...((file[section] as Record<string, Loose | null> | undefined) ?? {}) };
    for (const [id, change] of Object.entries(changes)) {
      if (change) own[id] = { ...(now[section][id] ? own[id] : under(section, id) ? { brief: null, note: null } : {}), ...entry(change, id) };
      else if (under(section, id)) own[id] = null;
      else delete own[id];
    }
    if (Object.keys(own).length) file[section] = own;
    else delete file[section];
  };
  if (ask.checks)
    put<CheckChange>("checks", ask.checks, (c, id) => {
      const was: Check | undefined = now.checks[id];
      const entry: Loose = {
        ...(c.title === undefined ? {} : { title: c.title }),
        ...(c.before === undefined ? {} : { before: c.before }),
        ...(c.do === undefined ? {} : { do: [c.do] }),
        ...(c.brief === undefined ? {} : { brief: c.brief }),
      };
      if (c.path || c.risk) {
        const { path = [], risk = [], ...rest } = was?.when ?? {};
        const next = { path: c.path ?? path, risk: c.risk ?? risk };
        const when = { ...rest, ...(next.path.length ? { path: next.path } : {}), ...(next.risk.length ? { risk: next.risk } : {}) };
        entry["when"] = Object.keys(when).length ? when : null;
      } else if (!was && under("checks", id)) entry["when"] = null;
      return entry;
    });
  if (ask.schedules)
    put<ScheduleChange>("schedules", ask.schedules, (s) => ({
      ...(s.title === undefined ? {} : { title: s.title }),
      ...(s.every === undefined ? {} : { every: s.every }),
      // Whatever can be asked for from there is code's to do: a step's copy and its limits are the factory's.
      ...(s.do === undefined ? {} : { do: [s.do], by: "code" }),
      ...(s.brief === undefined ? {} : { brief: s.brief }),
    }));
  return file;
}

// What the map's checks and schedules that aren't in today's would have come to over the team's history, a line each.
export function ownTryWords(map: Handoffs, today: Handoffs, all: Task[]): string[] {
  const isNew = <T>(now: T | undefined, was: T | undefined): boolean => JSON.stringify(now) !== JSON.stringify(was);
  const merged = all.filter((t) => t.status === "done" && t.sha);
  const proposed = all.filter((t) => t.kind !== "journey" && t.kind !== "direction" && t.kind !== "design");
  const days = (Date.now() - Math.min(Date.now(), ...all.map((t) => Date.parse(t.createdAt)))) / 86_400_000;
  const times = ({ every }: Schedule): string => {
    const min = everyMinutes(every);
    const n = min ? Math.floor((days * 1440) / min) : every.endsWith("merges") ? Math.floor(merged.length / Number(every.split(" ")[0])) : null;
    return n === null ? "" : `, so about ${n} times in the ${Math.max(1, Math.round(days))} days of its history`;
  };
  return [
    ...Object.entries(map.checks)
      .filter(([id, c]) => isNew(c, today.checks[id]))
      .map(([id, c]) => {
        const [past, what] = c.before === "merging" ? [merged, "branches merged"] : [proposed, "pieces of work proposed"];
        const waited = past.filter(
          ({ kind, severity, area, files, risk, ui }) =>
            checksFor({ checks: { [id]: c } }, c.before, { kind, severity, area, files, risk: risk ?? null, ...(ui === null ? {} : { ui }) }).length
        ).length;
        return `${c.title}: ${waited} of the ${past.length} ${what} would have waited for it, going by the files each task named.`;
      }),
    ...Object.entries(map.schedules)
      .filter(([id, s]) => isNew(s, today.schedules[id]))
      .map(([, s]) => `${s.title}: ${everyWords(s.every).toLowerCase()}${times(s)}.`),
  ];
}
