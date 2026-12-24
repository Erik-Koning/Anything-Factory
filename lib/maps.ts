// A team's map of hand-offs as a file that changes: what the lead tells the web app of it, the versions it had, and a
// change asked for on the web app, put in the file as the operator would put it (a6g handoffs use | back).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import type { Team } from "./config.ts";
import { inForce } from "./layers.ts";
import {
  actionWords,
  checkWords,
  conditionWords,
  eventOf,
  everyWords,
  exceptionWords,
  FLOORS,
  type Handoff,
  type Handoffs,
  handoffsFile,
  loadHandoffs,
  type OfTeam as Of,
  packLayers,
  packNames,
  readHandoffsFile,
  readPack,
  resolveHandoffs,
  STAGE_WORDS,
  WHO,
} from "./handoffs.ts";
import { ownTryWords, ownView, withOwn } from "./maps-own.ts";
import { releaseLayer } from "./release/layer.ts";
import { quantile, replay } from "./replay.ts";
import { MAP_WHO, type MapAsk, type MapRule, type MapView } from "./tasks/map.ts";
import type { Task } from "./tasks/model.ts";
import { readJson, writeFileAtomic, writeJson } from "./util.ts";

export const HANDOFFS_SCHEMA = "https://raw.githubusercontent.com/Erik-Koning/Anything-Factory/main/schema/handoffs.schema.json";
type Loose = Record<string, unknown>;

// --- Versions --------------------------------------------------------------------------------------------------------

// Every version that has been in force, in the run folder, the latest last: seen by the watchdog each minute and by the
// dispatcher before it acts, so a file changed by hand is kept like one a command wrote. A version is another hash (what
// the dispatcher records its work with), which a new pack or release.json makes too, with the file as it was.
export interface MapVersion {
  at: string;
  hash: string;
  why: string;
  text: string | null;
  // When the operator went back from it.
  undone?: string;
}
type TeamOf = Of & Pick<Team, "policies" | "sandbox">;
const VERSIONS_MOST = 50;
const versionsFile = (run: string): string => join(run, "handoffs-history.json");
export const mapVersions = (run: string): MapVersion[] => readJson<MapVersion[]>(versionsFile(run), []);
const textOf = (home: string): string | null => (existsSync(handoffsFile(home)) ? readFileSync(handoffsFile(home), "utf8") : null);
const NO_FILE = "the default, with no file";
// The file's first version, going by the repository: it isn't in it yet, or came with one commit and is as it came.
const isFirst = (home: string): boolean => {
  const path = relative(home, handoffsFile(home));
  const git = (...args: string[]) => spawnSync("git", args, { cwd: home, encoding: "utf8" });
  const commits = git("log", "--format=%h", "-2", "--", path).stdout?.split("\n").filter(Boolean).length ?? 0;
  return commits === 0 || (commits === 1 && git("diff", "--quiet", "HEAD", "--", path).status === 0);
};
// Keeps the version in force, unless it's the last one kept. Nothing for a map that doesn't hold up, which was never in
// force, nor for a team that never had a file.
export function noteMapVersion(home: string, run: string, team: TeamOf): void {
  const versions = mapVersions(run);
  const text = textOf(home);
  if (text === null && !versions.length) return;
  let map: Handoffs;
  try {
    map = loadHandoffs(home, team);
  } catch {
    return;
  }
  const last = versions.findLast((v) => !v.undone);
  if (last?.hash === map.hash) {
    // The same map, written another way: kept as it's written now.
    if (last.text !== text)
      writeJson(
        versionsFile(run),
        versions.map((v) => (v === last ? { ...v, text } : v))
      );
    return;
  }
  const at = new Date().toISOString();
  const words = `the ${map.pack.name} pack, ${map.mode}`;
  const why = text === null ? NO_FILE : last?.text === text ? `${words}: the same file, and its pack, release.json or roles changed` : words;
  const first = versions.length || !isFirst(home) ? [] : [{ at, hash: resolveHandoffs({}, team).map.hash, why: NO_FILE, text: null }];
  writeJson(versionsFile(run), [...versions, ...first, { at, hash: map.hash, why, text }].slice(-VERSIONS_MOST));
}
// The version a way back leads to, or null: the last one kept with another file than the one there now.
export function versionBefore(home: string, run: string): MapVersion | null {
  const text = textOf(home);
  return mapVersions(run).findLast((v) => !v.undone && v.text !== text) ?? null;
}
// Puts the version before back, and says which it is; null when there's none. What it replaces stays in the list, as
// gone back from, so going back again leads further.
export function mapBack(home: string, run: string, team: TeamOf): MapVersion | null {
  noteMapVersion(home, run, team);
  const to = versionBefore(home, run);
  if (!to) return null;
  const file = handoffsFile(home);
  if (to.text === null) rmSync(file, { force: true });
  else writeFileAtomic(file, to.text);
  const versions = mapVersions(run);
  const from = versions.findLastIndex((v) => v.at === to.at && v.hash === to.hash && !v.undone);
  const undone = new Date().toISOString();
  writeJson(
    versionsFile(run),
    versions.map((v, i) => (i > from && !v.undone ? { ...v, undone } : v))
  );
  return to;
}

// --- For the web app -------------------------------------------------------------------------------------------------

// `kept`: why the layer above keeps it from code, where it does: then it isn't the team's to give.
const ruleOf = (id: string, h: Handoff, map: Handoffs, kept: string | null): MapRule => {
  const event = eventOf(h.on);
  const may = MAP_WHO.filter((who) => event?.by.includes(who));
  const { risk = [], ...rest } = h.unless ?? {};
  return {
    id,
    title: h.title,
    from: STAGE_WORDS[h.from],
    to: STAGE_WORDS[h.to],
    on: event?.says ?? h.on,
    does: h.do.map(actionWords).join(", then "),
    by: WHO[h.by],
    may: may.length === MAP_WHO.length && !kept ? may : [],
    only: h.when ? conditionWords(h.when) : null,
    except: Object.keys(rest).length ? conditionWords(rest) : null,
    risks: event?.knows.includes("risk") ? risk : null,
    tellAfter: h.wakeAfterMin ?? null,
    note: kept ?? h.note ?? null,
    changed: map.changed.includes(id),
  };
};
export function mapView(home: string, run: string, team: TeamOf): MapView {
  const release = releaseLayer(home, team);
  let raw: unknown = {};
  let problem: string | null = null;
  try {
    raw = readHandoffsFile(home);
  } catch (error) {
    problem = (error as Error).message;
  }
  let found = resolveHandoffs(raw, team, { release });
  if (found.problems.length) {
    problem ??= found.problems.slice(0, 3).join("; ");
    found = resolveHandoffs({}, team, { release });
  }
  const { map } = found;
  const rules = inForce(team.layers ?? []);
  const kept = (id: string): string | null => {
    const lock = rules[`handoffs.${id}.by`]?.lock;
    return lock ? `${lock.by.label} keeps it from code: ${lock.why}` : null;
  };
  return {
    hash: map.hash,
    pack: map.pack.name,
    packs: packNames().map((name) => {
      const pack = readPack(name);
      return { name, title: pack.title, for: pack.for };
    }),
    mode: map.mode,
    rules: Object.entries(map.handoffs).map(([id, h]) => ruleOf(id, h, map, kept(id))),
    checks: Object.values(map.checks).map((c) => ({ title: c.title, says: checkWords(c) })),
    schedules: Object.values(map.schedules).map((s) => ({
      title: s.title,
      says: `${everyWords(s.every)}, by ${s.by === "code" ? "code" : "the planner"}`,
    })),
    own: ownView(map, team),
    floors: [...FLOORS],
    back: versionBefore(home, run) !== null,
    problem: problem && problem.slice(0, 500),
  };
}

// --- A change asked for there ----------------------------------------------------------------------------------------

// The team's file with an ask in it: an entry keeps what the ask doesn't name, and so does everything else in the file.
export function withAsk(raw: unknown, ask: MapAsk, now: Handoffs): Loose {
  const file: Loose = { $schema: HANDOFFS_SCHEMA, ...(raw as Loose) };
  if (ask.pack) Object.assign(file, { extends: ask.pack }, file["pin"] === undefined ? {} : { pin: packLayers(ask.pack).hash });
  if (ask.mode) file["mode"] = ask.mode;
  if (ask.checks || ask.schedules) withOwn(file, ask, now);
  if (!ask.rules) return file;
  const own = { ...((file["handoffs"] as Record<string, Loose> | undefined) ?? {}) };
  for (const [id, change] of Object.entries(ask.rules)) {
    const entry: Loose = { ...own[id] };
    if (change.by) entry["by"] = change.by;
    if (change.risks) {
      const { risk: _risk, ...rest } = now.handoffs[id]?.unless ?? {};
      const unless = { ...rest, ...(change.risks.length ? { risk: change.risks } : {}) };
      entry["unless"] = Object.keys(unless).length ? unless : null;
    }
    if (change.tellAfter !== undefined) entry["wakeAfterMin"] = change.tellAfter;
    own[id] = entry;
  }
  return { ...file, handoffs: own };
}

// A team's history played back against a map beside the one in force: a line for each hand-off that came up.
export function tryWords(map: Handoffs, today: Handoffs, all: Task[], team: Of & Pick<Team, "review">): string[] {
  const options = { roles: Object.keys(team.roles), required: team.review.required };
  const [found, now] = [replay(map, all, options), replay(today, all, options)];
  const odd = ["task.submitted", "verdicts.passed"].flatMap((event) => found.seen[event]?.unexpected ?? []);
  return [
    ...(found.rows.length ? [] : ["Nothing in its history was handed over yet."]),
    ...found.rows.map((row) => {
      const was = now.rows.find((r) => r.handoff === row.handoff)?.code ?? 0;
      const took = row.code === row.times ? "code takes them all" : row.code ? `code takes ${row.code}, the planner the rest` : "the planner takes them";
      return `${row.title}: ${row.times} times, and ${took}${was === row.code ? "" : ` (code takes ${was} on today's map)`}. They waited ${Math.round(quantile(row.waits, 0.5))} min in the middle, ${Math.round(quantile(row.waits, 0.9))} min or more for the slowest tenth.`;
    }),
    ...(odd.length ? [`Reviews or merges the rules wouldn't have had due: ${odd.length} (${[...new Set(odd)].slice(0, 8).join(", ")}).`] : []),
    ...ownTryWords(map, today, all),
  ];
}
