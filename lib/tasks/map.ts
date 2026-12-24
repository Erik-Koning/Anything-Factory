// A team's map of hand-offs (lib/handoffs.ts) as the web app shows and changes it. The map is a file in the team's
// checkout, which the web app never sees: the team's lead reports it whole with the team's state, in words, and a change
// is an ask to the lead (controls.ts, the action "map"), which it checks and writes as the operator would at the terminal.
//
// The web app reads this file, so nothing here runs a program or reads a file.
import { type MapOwn, type OwnAsk, ownAskOf, ownAskPart, ownAskWords } from "./map-own.ts";
import type { Risk } from "./model.ts";

export const MAP_MODES = ["off", "shadow", "half", "on"] as const;
export type MapMode = (typeof MAP_MODES)[number];
export const MAP_WHO = ["code", "planner"] as const;
export type MapWho = (typeof MAP_WHO)[number];
export const RISK_LEVELS: readonly Risk[] = ["low", "medium", "high"];
// The stages a hand-off can start from, in the order work goes through them, in the words a rule's `from` is given in.
export const MAP_STAGES = ["Came in", "Proposed", "Approved", "Building", "In review", "Merging", "Done"] as const;

export interface MapRule {
  id: string;
  title: string;
  // The stages it goes between, the event it answers and what's done, in words.
  from: string;
  to: string;
  on: string;
  does: string;
  // Who takes it, in words ("Code", "Planner", "Approver", "You"), and which of code and the planner it may be given to:
  // both, or none where it isn't a team's to change.
  by: string;
  may: MapWho[];
  // Work it's only for, and what the planner takes instead of code, in words.
  only: string | null;
  except: string | null;
  // The risks whose work the planner takes instead: null where nothing has judged a risk by then.
  risks: Risk[] | null;
  // Code tries each minute; the planner hears after so many minutes.
  tellAfter: number | null;
  note: string | null;
  // The team's own file set or changed it.
  changed: boolean;
}
export interface MapView {
  // The map's own hash: a change says which map it was made to.
  hash: string;
  pack: string;
  packs: { name: string; title: string; for: string }[];
  mode: MapMode;
  rules: MapRule[];
  checks: { title: string; says: string }[];
  schedules: { title: string; says: string }[];
  // The same, as they can be changed from the web app (map-own.ts): absent from a Mac whose factory version takes none.
  own?: MapOwn;
  // What no map changes.
  floors: string[];
  // Whether there's an earlier version to go back to.
  back: boolean;
  // Why the file doesn't hold up, when it doesn't: the rest is the default then, and nothing is changed from the app.
  problem: string | null;
}

export interface RuleAsk {
  by?: MapWho;
  risks?: Risk[];
  tellAfter?: number | null;
}
// A change to a map, or the way back to the version before it. `only` "try" changes nothing: the lead plays the team's
// history back against it and says what would have gone differently.
export interface MapAsk extends OwnAsk {
  only?: "try";
  base: string;
  back?: true;
  pack?: string;
  mode?: MapMode;
  rules?: Record<string, RuleAsk>;
}
export const TELL_MOST = 7 * 24 * 60;

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

// An ask as someone sent it, held to the map it's about: only what differs from it is kept. A string says what's wrong.
export function mapAskOf(raw: unknown, view: MapView): MapAsk | string {
  if (!isObject(raw)) return "a change to the map says what changes";
  if (view.problem) return `the team's map doesn't hold up, so it's mended on its Mac first: ${view.problem}`;
  if (raw["base"] !== view.hash) return "the map changed since you opened it: look at it again, then change it";
  const ask: MapAsk = { base: view.hash, ...(raw["only"] === "try" ? { only: "try" as const } : {}) };
  if (raw["back"] === true) return view.back ? { ...ask, back: true } : "there's no earlier version to go back to";
  const { pack, mode, rules } = raw;
  if (pack !== undefined && pack !== view.pack) {
    if (typeof pack !== "string" || !view.packs.some((p) => p.name === pack)) return `a pack is ${view.packs.map((p) => p.name).join(", ")}`;
    ask.pack = pack;
  }
  if (mode !== undefined && mode !== view.mode) {
    if (!(MAP_MODES as readonly unknown[]).includes(mode)) return `a mode is ${MAP_MODES.join(", ")}`;
    ask.mode = mode as MapMode;
  }
  if (rules !== undefined && !isObject(rules)) return "rules name the hand-offs that change";
  const changed: Record<string, RuleAsk> = {};
  // What a rule is today says nothing of what it is in another pack, so with a new one every rule sent is kept.
  const fresh = ask.pack !== undefined;
  for (const [id, wanted] of Object.entries(rules ?? {})) {
    const rule = view.rules.find((r) => r.id === id);
    if (!rule) return `the map has no hand-off ${id.slice(0, 40)}`;
    if (!isObject(wanted)) return `${rule.title}: say what changes`;
    const next: RuleAsk = {};
    const { by, risks, tellAfter } = wanted;
    if (by !== undefined && (fresh || String(by) !== rule.by.toLowerCase())) {
      if (!rule.may.includes(by as MapWho)) return `${rule.title} isn't one that can be given to ${by === "code" ? "code" : "the planner"}`;
      next.by = by as MapWho;
    }
    if (risks !== undefined) {
      if (!Array.isArray(risks) || risks.some((r) => !RISK_LEVELS.includes(r as Risk))) return `${rule.title}: a risk is ${RISK_LEVELS.join(", ")}`;
      if (!rule.risks) return `${rule.title}: nobody has judged the risk by then`;
      const sorted = RISK_LEVELS.filter((r) => risks.includes(r));
      if (fresh || sorted.join() !== rule.risks.join()) next.risks = sorted;
    }
    if (tellAfter !== undefined && (fresh || tellAfter !== rule.tellAfter)) {
      if (tellAfter !== null && !(Number.isInteger(tellAfter) && (tellAfter as number) >= 1 && (tellAfter as number) <= TELL_MOST))
        return `${rule.title}: the planner hears after 1 to ${TELL_MOST} minutes, or never`;
      next.tellAfter = tellAfter as number | null;
    }
    if (Object.keys(next).length) changed[id] = next;
  }
  if (Object.keys(changed).length) ask.rules = changed;
  const own = ownAskOf(raw, view.own);
  if (typeof own === "string") return own;
  if (ask.pack && (own.checks || own.schedules)) return "change what the map starts from first, and then its checks and schedules";
  Object.assign(ask, own);
  return ask.pack || ask.mode || ask.rules || ask.checks || ask.schedules ? ask : "nothing in it changes the map";
}

// What an ask changes, a line each, in the words of the map it was made to.
export function mapAskWords(ask: MapAsk, view: Pick<MapView, "pack" | "packs" | "mode" | "rules" | "own"> | null): string[] {
  if (ask.back) return ["Back to the version before"];
  const title = (id: string): string => view?.rules.find((r) => r.id === id)?.title ?? id;
  return [
    ...(ask.pack ? [`Start from the ${view?.packs.find((p) => p.name === ask.pack)?.title ?? ask.pack} pack`] : []),
    ...(ask.mode
      ? [
          `Turn it ${ask.mode === "half" ? "on for odd-numbered tasks" : ask.mode === "shadow" ? "to shadow: code writes down what it would do" : ask.mode}`,
        ]
      : []),
    ...Object.entries(ask.rules ?? {}).flatMap(([id, r]) => [
      ...(r.by ? [`${title(id)}: ${r.by === "code" ? "code takes it" : "the planner takes it"}`] : []),
      ...(r.risks ? [`${title(id)}: ${r.risks.length ? `the planner takes ${r.risks.join(" and ")} risk` : "code takes every risk"}`] : []),
      ...(r.tellAfter !== undefined
        ? [`${title(id)}: ${r.tellAfter === null ? "the planner isn't told how long it waits" : `the planner hears after ${r.tellAfter} min`}`]
        : []),
    ]),
    ...ownAskWords(ask, view?.own),
  ];
}
// What the web app's signature covers of an ask: all of it, in one order.
export const mapAskPart = (ask: MapAsk): string =>
  JSON.stringify([
    ask.only ?? "",
    ask.base,
    ask.back ?? false,
    ask.pack ?? "",
    ask.mode ?? "",
    Object.entries(ask.rules ?? {})
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([id, r]) => [id, r.by ?? "", r.risks ?? null, r.tellAfter === undefined ? "" : r.tellAfter]),
    ...(ask.checks || ask.schedules ? ownAskPart(ask) : []),
  ]);
