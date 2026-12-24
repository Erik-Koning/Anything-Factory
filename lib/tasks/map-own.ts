// A team's own checks and schedules (lib/handoffs.ts) as the web app shows, adds, changes and takes them away: a part of
// its map (map.ts), asked for, signed and checked on its Mac with the rest. What one does is chosen from what the team has
// already: its steps, its roles, the factory's own jobs, and asking whoever decides. What a step runs and what a role is
// told stay files in the repository: they decide what runs on the team's Mac, so nobody types them here.
//
// The web app reads this file, so nothing here runs a program or reads a file.
import type { Risk } from "./model.ts";

export type Before = "approved" | "merging";
// Something a check or a schedule may do: as the team's file has it, and in words.
export interface MayDo {
  do: string;
  says: string;
}
export interface OwnCheck {
  title: string;
  before: Before;
  do: string;
  does: string;
  // Work it's only for: files under these, and these risks. Any other condition the file has, in words: it stays.
  path: string[];
  risk: Risk[];
  also: string | null;
  // What whoever gives it is told.
  brief: string | null;
}
export interface OwnSchedule {
  title: string;
  every: string;
  // Empty for one that does several things, which is changed in the file; `does` says them.
  do: string;
  does: string;
  brief: string | null;
}
// What a Mac reports of them. One whose factory version takes no change to them from the web app reports none of this.
export interface MapOwn {
  checks: Record<string, OwnCheck>;
  schedules: Record<string, OwnSchedule>;
  may: Record<Before | "schedule", MayDo[]>;
}

// A change to one, or a whole new one (`add`); null takes it away.
export type CheckChange = Partial<Pick<OwnCheck, "title" | "before" | "do" | "path" | "risk" | "brief">> & { add?: true };
export type ScheduleChange = Partial<Pick<OwnSchedule, "title" | "every" | "do" | "brief">> & { add?: true };
export interface OwnAsk {
  checks?: Record<string, CheckChange | null>;
  schedules?: Record<string, ScheduleChange | null>;
}
export const OWN_LIMITS = { title: 60, paths: 20, path: 200, brief: 500 } as const;

// How often a schedule comes round: "30m", "6h", "day", "week", "cycle" or "10 merges".
const EVERY = /^(?:([1-9]\d{0,3})\s*(m|h)|day|week|cycle|([1-9]\d{0,2}) merges)$/;
// How long a turn lasts, in minutes; null for one counted in cycles or merges.
export function everyMinutes(every: string): number | null {
  const found = EVERY.exec(every);
  if (!found) return null;
  if (every === "day") return 1440;
  if (every === "week") return 7 * 1440;
  return found[1] ? Number(found[1]) * (found[2] === "h" ? 60 : 1) : null;
}
export function everyProblem(every: unknown): string | null {
  if (typeof every !== "string" || !EVERY.test(every)) return 'like "30m", "6h", "day", "week", "cycle" or "10 merges"';
  return (everyMinutes(every) ?? 60) < 15 ? "15m at the least" : null;
}
export const everyWords = (every: string): string =>
  ({ day: "Every day", week: "Every week", cycle: "Once a cycle" })[every] ??
  (every.endsWith("merges") ? `Every ${every}` : `Every ${every.replace(/\s*m$/, " minutes").replace(/\s*h$/, " hours")}`);

// A name for a new one, from its title: what the file and the record call it.
export function ownId(title: string, taken: readonly string[], or: string): string {
  const said = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, 36)
    .replace(/-+$/, "");
  const name = said || or;
  let id = name;
  for (let n = 2; taken.includes(id); n++) id = `${name}-${n}`;
  return id;
}

// Whose words a note with it is for a person to read: any other is told to an agent, so it's the file's to say.
const READ_BY_PEOPLE: readonly string[] = ["ask operator", "notify"];
export const takesNote = (does: string): boolean => READ_BY_PEOPLE.includes(does);

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const RISK_ORDER: readonly Risk[] = ["low", "medium", "high"];
const ID = /^[a-z][a-z0-9-]{0,39}$/;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// What a title and a note may be. A string says what's wrong.
function wordsOf(what: string, title: unknown, brief: unknown): { title?: string; brief?: string | null } | string {
  if (title !== undefined && (typeof title !== "string" || !title.trim() || title.length > OWN_LIMITS.title || /[\r\n]/.test(title)))
    return `${what}: a name for it, on one line, ${OWN_LIMITS.title} characters at most`;
  if (brief !== undefined && brief !== null && (typeof brief !== "string" || brief.length > OWN_LIMITS.brief))
    return `${what}: what to look at, ${OWN_LIMITS.brief} characters at most`;
  return {
    ...(title === undefined ? {} : { title: (title as string).trim() }),
    ...(brief === undefined ? {} : { brief: (brief as string | null)?.trim() || null }),
  };
}
// The note a change leaves: whatever was sent, none that an agent would be told, nor one that a person was.
function noteOf(asked: string | null | undefined, was: { do: string; brief: string | null } | null, does: string): string | null | undefined {
  if (takesNote(does)) return asked;
  return was && takesNote(was.do) && was.brief ? null : undefined;
}

function checkOf(raw: Record<string, unknown>, was: OwnCheck | null, own: MapOwn): CheckChange {
  const what = `the check ${JSON.stringify(was?.title ?? (typeof raw["title"] === "string" && raw["title"].trim() ? raw["title"].slice(0, OWN_LIMITS.title) : "you add"))}`;
  const words = wordsOf(what, raw["title"], raw["brief"]);
  if (typeof words === "string") throw new Error(words);
  if (!was && words.title === undefined) throw new Error(`${what}: give it a name`);
  const before = raw["before"] ?? was?.before;
  if (before !== "approved" && before !== "merging") throw new Error(`${what}: it holds either before a proposal is approved, or before work merges`);
  const does = raw["do"] ?? was?.do;
  if ((!was || does !== was.do || before !== was.before) && !own.may[before].some((m) => m.do === does))
    throw new Error(`${what}: choose who or what gives it, from what this team has`);
  const path = raw["path"] === undefined ? (was?.path ?? []) : raw["path"];
  if (!Array.isArray(path) || path.length > OWN_LIMITS.paths || path.some((p) => typeof p !== "string" || p.length > OWN_LIMITS.path || /[\r\n]/.test(p)))
    throw new Error(`${what}: the folders and files it's only for, ${OWN_LIMITS.paths} at most`);
  const paths = [...new Set((path as string[]).map((p) => p.trim().replace(/^\.?\//, "")).filter(Boolean))];
  const risk = raw["risk"] === undefined ? (was?.risk ?? []) : raw["risk"];
  if (!Array.isArray(risk) || risk.some((r) => !RISK_ORDER.includes(r as Risk))) throw new Error(`${what}: a risk is ${RISK_ORDER.join(", ")}`);
  const risks = RISK_ORDER.filter((r) => risk.includes(r));
  if (risks.length && before === "approved") throw new Error(`${what}: nobody has judged a risk before a proposal is approved`);
  const note = noteOf(words.brief, was, String(does));
  return {
    ...(was ? {} : { add: true as const }),
    ...(words.title !== undefined && words.title !== was?.title ? { title: words.title } : {}),
    ...(before !== was?.before ? { before } : {}),
    ...(does !== was?.do ? { do: String(does) } : {}),
    ...(same(paths, was?.path ?? []) ? {} : { path: paths }),
    ...(same(risks, was?.risk ?? []) ? {} : { risk: risks }),
    ...(note === undefined || note === (was?.brief ?? null) ? {} : { brief: note }),
  };
}
function scheduleOf(raw: Record<string, unknown>, was: OwnSchedule | null, own: MapOwn): ScheduleChange {
  const what = `the schedule ${JSON.stringify(was?.title ?? (typeof raw["title"] === "string" && raw["title"].trim() ? raw["title"].slice(0, OWN_LIMITS.title) : "you add"))}`;
  const words = wordsOf(what, raw["title"], raw["brief"]);
  if (typeof words === "string") throw new Error(words);
  if (!was && words.title === undefined) throw new Error(`${what}: give it a name`);
  const every = raw["every"] ?? was?.every;
  const wrong = everyProblem(every);
  if (wrong) throw new Error(`${what}: how often, ${wrong}`);
  const does = raw["do"] ?? was?.do;
  if ((!was || does !== was.do) && !own.may.schedule.some((m) => m.do === does)) throw new Error(`${what}: choose what it does, from what this team has`);
  const note = noteOf(words.brief, was, String(does));
  return {
    ...(was ? {} : { add: true as const }),
    ...(words.title !== undefined && words.title !== was?.title ? { title: words.title } : {}),
    ...(every !== was?.every ? { every: String(every) } : {}),
    ...(does !== was?.do ? { do: String(does) } : {}),
    ...(note === undefined || note === (was?.brief ?? null) ? {} : { brief: note }),
  };
}

// The checks and schedules an ask changes, held to the ones the team has: only what differs is kept. A string says what's
// wrong.
export function ownAskOf(raw: { checks?: unknown; schedules?: unknown }, own: MapOwn | undefined): OwnAsk | string {
  if (raw.checks === undefined && raw.schedules === undefined) return {};
  const read = <T>(section: "checks" | "schedules", has: Record<string, T>, one: (raw: Record<string, unknown>, was: T | null) => object) => {
    const given = raw[section] ?? {};
    if (!isObject(given)) throw new Error(`${section} name the ones that change`);
    const kept: Record<string, object | null> = {};
    for (const [id, wanted] of Object.entries(given)) {
      const was = Object.hasOwn(has, id) ? (has[id] as T) : null;
      if (!ID.test(id)) throw new Error("a name in lower case, digits and hyphens");
      if (wanted === null) {
        if (!was) throw new Error(`the map has no ${section === "checks" ? "check" : "schedule"} ${id}`);
        kept[id] = null;
        continue;
      }
      if (!isObject(wanted)) throw new Error(`${id}: say what changes`);
      const next = one(wanted, was);
      if (Object.keys(next).length) kept[id] = next;
    }
    return Object.keys(kept).length ? kept : null;
  };
  try {
    if (!own) throw new Error("the team's Mac runs a factory version that takes no change to these from here: change them in .a6g/handoffs.json there");
    const checks = read("checks", own.checks, (wanted, was) => checkOf(wanted, was, own));
    const schedules = read("schedules", own.schedules, (wanted, was) => scheduleOf(wanted, was, own));
    return { ...(checks ? { checks } : {}), ...(schedules ? { schedules } : {}) } as OwnAsk;
  } catch (error) {
    return (error as Error).message;
  }
}

const forWords = (path: readonly string[] | undefined, risk: readonly Risk[] | undefined): string =>
  [path?.length ? `files under ${path.join(" or ")}` : "", risk?.length ? `${risk.join(" or ")} risk` : ""].filter(Boolean).join(", and ");
export const beforeWords = (before: Before): string => (before === "merging" ? "before work merges" : "before a proposal is approved");

// What it changes of them, a line each, saying all it does: a second person may agree to these words alone.
export function ownAskWords(ask: OwnAsk, own: MapOwn | null | undefined): string[] {
  const says = (does: string): string => Object.values(own?.may ?? {}).flat().find((m) => m.do === does)?.says ?? does; // prettier-ignore
  const note = (brief: string | null | undefined): string[] =>
    brief === undefined ? [] : [brief ? `it says ${JSON.stringify(brief)}` : "it says nothing more"];
  const line = (kind: string, title: string, isNew: boolean, parts: string[]): string =>
    `${isNew ? `Add the ${kind}` : `The ${kind}`} ${JSON.stringify(title)}: ${parts.join(", ")}`;
  return [
    ...Object.entries(ask.checks ?? {}).map(([id, c]) => {
      const was = own?.checks[id];
      if (!c) return `Take away the check ${JSON.stringify(was?.title ?? id)}`;
      const isNew = c.add === true;
      const only = forWords(c.path, c.risk);
      return line("check", isNew ? (c.title ?? id) : (was?.title ?? id), isNew, [
        ...(c.title !== undefined && !isNew ? [`call it ${JSON.stringify(c.title)}`] : []),
        ...(c.before ? [beforeWords(c.before)] : []),
        ...(c.do ? [says(c.do)] : []),
        ...(isNew
          ? [only ? `only for ${only}` : "for all of it"]
          : [
              ...(c.path ? [c.path.length ? `only for files under ${c.path.join(" or ")}` : "whatever files it touches"] : []),
              ...(c.risk ? [c.risk.length ? `only for ${c.risk.join(" or ")} risk` : "whatever its risk"] : []),
            ]),
        ...note(c.brief),
      ]);
    }),
    ...Object.entries(ask.schedules ?? {}).map(([id, s]) => {
      const was = own?.schedules[id];
      if (!s) return `Take away the schedule ${JSON.stringify(was?.title ?? id)}`;
      const isNew = s.add === true;
      return line("schedule", isNew ? (s.title ?? id) : (was?.title ?? id), isNew, [
        ...(s.title !== undefined && !isNew ? [`call it ${JSON.stringify(s.title)}`] : []),
        ...(s.every ? [everyWords(s.every).toLowerCase()] : []),
        ...(s.do ? [says(s.do)] : []),
        ...note(s.brief),
      ]);
    }),
  ];
}

// What the web app's signature covers of it: all of it, in one order.
export const ownAskPart = (ask: OwnAsk): unknown[] => {
  const inOrder = <T>(all: Record<string, T | null> | undefined, parts: (one: T) => unknown[]): unknown[] =>
    Object.entries(all ?? {})
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([id, one]) => [id, one && parts(one)]);
  const said = (value: unknown): unknown[] => (value === undefined ? [] : [value]);
  return [
    inOrder(ask.checks, (c) => [c.add ?? false, said(c.title), said(c.before), said(c.do), said(c.path), said(c.risk), said(c.brief)]),
    inOrder(ask.schedules, (s) => [s.add ?? false, said(s.title), said(s.every), said(s.do), said(s.brief)]),
  ];
};
