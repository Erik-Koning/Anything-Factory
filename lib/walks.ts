// Walks: someone who has only the app tries to do one thing in it, as one kind of person, on one device, and says what
// they saw. Specs show that what was built still works; a walk shows whether a person gets there. A walker member makes
// one (plugin/agents/walker.md), and the factory's command writes its record (a6g walk, lib/commands/walks.ts):
// .a6g/run/state/walks/w<n>.json, with the exact commit it was of, which no agent writes.
//
// Where the operator's checklist turns walks on (.a6g/app.json "walks"), a journey closes only once its specs pass and
// its last two walks were clean: finished, and nothing major found. A new major finding under the journey starts the
// count again, whatever becomes of the finding since: walking again costs less than arguing about it.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "./paths.ts";
import { landedAt, type Severity, type Task } from "./tasks/model.ts";
import { spendBreakdown, type UsageDay } from "./tasks/spend.ts";
import { writeJson } from "./util.ts";

export const DEVICES = {
  phone: { width: 390, height: 844, isMobile: true, deviceScaleFactor: 2 },
  desktop: { width: 1440, height: 900, isMobile: false, deviceScaleFactor: 1 },
} as const;
export type Device = keyof typeof DEVICES;
// How a page is looked at: as it comes, on a slow connection, with none, or with the app's own requests failing.
export const LOOKS = ["normal", "slow", "offline", "error"] as const;
export type How = (typeof LOOKS)[number];
// The states every journey is seen in: those the command can make, and the empty one, which takes a person with
// nothing in the app yet.
export const SEEN = ["empty", "slow", "offline", "error"] as const;

export interface Look {
  path: string;
  how: How;
  as?: string;
  status: number;
  // The first words the page showed, and its screenshot.
  said: string;
  shot: string;
  at: string;
}
export interface Walk {
  id: string;
  journey: string;
  persona: string;
  goal: string;
  device: Device;
  commit: string;
  by: string;
  startedAt: string;
  // The preview it was made on, and its address (lib/release/previews.ts); the team's own running app without one.
  preview?: { name: string; url: string };
  looks: Look[];
  // What of the app's own data it compared a page with, by the read command's name.
  compared: { name: string; args: string[]; at: string }[];
  // From here on, once it's recorded.
  endedAt?: string;
  steps?: { did: string; saw: string }[];
  // What someone with nothing in the app yet sees.
  empty?: string;
  // Every finding it made, with the severity it was filed at.
  findings?: { id: string; severity: Severity | null }[];
}

// The two walks a journey needs, one after the other.
export const CLEAN = 2;
// The share of the team's spend walks may take, unless the operator says, and the days it's measured over.
export const WALK_SHARE = 10;
export const SHARE_DAYS = 30;
export const STEPS_LEAST = 3;

const walksDir = (home: string): string => join(stateDir(home), "walks");
const walkFile = (home: string, id: string): string => join(walksDir(home), `${id}.json`);
const major = (severity: Severity | null): boolean => severity === "blocker" || severity === "major";
export const finishedWalk = (walk: Walk): boolean => Boolean(walk.endedAt);
// The findings of a walk that are major: by the severity they were filed at or the one they have now, whichever is
// worse, so one judged after the walk counts, and one made smaller later doesn't clean it.
export const majorsOf = (walk: Walk, tasks: Pick<Task, "id" | "severity">[]): string[] =>
  (walk.findings ?? []).filter((f) => major(f.severity) || major(tasks.find((t) => t.id === f.id)?.severity ?? null)).map((f) => f.id);
export const isClean = (walk: Walk, tasks: Pick<Task, "id" | "severity">[]): boolean => finishedWalk(walk) && !majorsOf(walk, tasks).length;
// Whether a look showed the app itself, not a page that isn't there or one that failed.
export const showed = (look: Pick<Look, "status">): boolean => look.status > 0 && look.status < 400;
// A walk that saw no page of the app as it comes shows nothing of the app, clean or not.
export const sawTheApp = (walk: Walk): boolean => walk.looks.some((look) => look.how === "normal" && showed(look));

// Every walk of a team's, oldest first. One that can't be read is passed over: it shows nothing.
export function readWalks(home: string): Walk[] {
  const dir = walksDir(home);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .flatMap((name) => {
      if (!/^w\d+\.json$/.test(name)) return [];
      try {
        return [JSON.parse(readFileSync(join(dir, name), "utf8")) as Walk];
      } catch {
        return [];
      }
    })
    .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
}
export const readWalk = (home: string, id: string): Walk | null => readWalks(home).find((walk) => walk.id === id) ?? null;

// Starts a walk's record under the next free number: two started at once get one each.
export function createWalk(home: string, fields: Omit<Walk, "id" | "looks" | "compared">): Walk {
  mkdirSync(walksDir(home), { recursive: true });
  for (let n = Number(readWalks(home).at(-1)?.id.slice(1) ?? 0) + 1; ; n++) {
    const walk: Walk = { id: `w${n}`, ...fields, looks: [], compared: [] };
    try {
      writeFileSync(walkFile(home, walk.id), `${JSON.stringify(walk, null, 2)}\n`, { flag: "wx" });
      return walk;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}
export const saveWalk = (home: string, walk: Walk): void => writeJson(walkFile(home, walk.id), walk);

// The steps of a walk as the walker wrote them: a line each, what they did -> what they saw. Throws naming the line
// that isn't one.
export function parseSteps(text: string): { did: string; saw: string }[] {
  const steps = text
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*]|\d+[.)])\s+/, "").trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const [did = "", saw = ""] = line.split(/\s*(?:->|→)\s*(.*)/s, 2).map((part) => part.trim());
      if (!did || !saw) throw new Error(`a step says what you did and what you saw, as "opened Orders -> an empty table, no words": ${line.slice(0, 80)}`);
      return { did, saw };
    });
  if (steps.length < STEPS_LEAST) throw new Error(`a walk has at least ${STEPS_LEAST} steps, each what you did -> what you saw; this has ${steps.length}`);
  return steps;
}

// The findings that make a walk not clean: those it names, and all its walker filed since it started, under the journey
// or not. One filed under another journey is left out while that one is being walked too: it's the other walker's.
// Each keeps the severity it had then.
export function findingsOf(walk: Walk, named: string[], tasks: Task[], walks: Walk[] = []): { id: string; severity: Severity | null }[] {
  const others = walks
    .filter((other) => other.journey !== walk.journey && (!other.endedAt || other.endedAt >= walk.startedAt))
    .map((other) => other.journey);
  const mine = tasks.filter(
    (t) =>
      named.includes(t.id) ||
      (t.by === walk.by && t.createdAt >= walk.startedAt && (t.parent === walk.journey || t.parent === null || !others.includes(t.parent)))
  );
  return mine.map((t) => ({ id: t.id, severity: t.severity }));
}

export interface JourneyWalks {
  // The clean walks in a row that count, newest first.
  clean: Walk[];
  last: Walk | null;
  // Why it isn't walked enough yet, or null when it is.
  missing: string | null;
}
type Contains = (ancestor: string, commit: string) => boolean;
// The walks that say something of the app as it is. One on a preview walked a branch: until that's merged, it's of code
// nobody has.
export const ofTheApp = (walks: Walk[], contains: Contains): Walk[] => walks.filter((walk) => !walk.preview || contains(walk.commit, "HEAD"));

const sameWalk = (a: Walk, b: Walk): boolean => a.device === b.device && a.persona.trim().toLowerCase() === b.persona.trim().toLowerCase();

// Where a journey stands. `contains(a, b)`: whether commit b holds commit a.
export function walked(journey: Pick<Task, "id">, tasks: Task[], walks: Walk[], contains: Contains): JourneyWalks {
  const all = walks.filter((walk) => walk.journey === journey.id && finishedWalk(walk)).reverse();
  const done = ofTheApp(all, contains);
  const last = done[0] ?? null;
  const clear = (walk: Walk): boolean => isClean(walk, tasks) && sawTheApp(walk);
  const under = tasks.filter((t) => t.parent === journey.id);
  // The newest major finding under it: walks before it don't count.
  const found = under.filter((t) => (t.kind === "bug" || t.kind === "ux") && major(t.severity)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const clean: Walk[] = [];
  let repeated = false;
  for (const walk of done) {
    if (!clear(walk) || (found && (walk.endedAt ?? "") <= found.createdAt)) break;
    // The same person on the same device again is the same walk: the second has to see something the first couldn't.
    if (clean.some((other) => sameWalk(other, walk))) repeated = true;
    else clean.push(walk);
    if (clean.length === CLEAN) break;
  }
  const j = `journey ${journey.id}`;
  const missing = (): string | null => {
    if (!last && all.length)
      return `${j} has only been walked on a preview of a branch that isn't merged: it needs ${CLEAN} clean walks in a row of what is`;
    if (!last) return `${j} hasn't been walked: it needs ${CLEAN} clean walks in a row (nothing major found)`;
    if (clean.length < CLEAN) {
      if (repeated) return `${j} has one clean walk counted: the next is as another person, or on the other device`;
      if (!clean.length && !sawTheApp(last)) return `${j}'s last walk (${last.id}) saw no page of the app, only errors: walk it again`;
      if (!clean.length && !isClean(last, tasks)) return `${j}'s last walk (${last.id}) found something major: fix it, then ${CLEAN} clean walks in a row`;
      if (!clean.length) return `${j} has a major finding (#${found?.id}) since its last walk (${last.id}): fix it, then ${CLEAN} clean walks in a row`;
      return `${j} has ${clean.length} clean walk (${clean.map((walk) => walk.id).join(", ")}) of the ${CLEAN} in a row it needs`;
    }
    // Its latest merge has been walked at least once.
    const newest = clean[0] as Walk;
    const unseen = under.find((t) => {
      const at = landedAt(t, (sha) => contains(sha, "HEAD"));
      return at !== null && !contains(at, newest.commit);
    });
    return unseen ? `${j} changed since its last walk (${newest.id}): #${unseen.id} merged, and nobody has walked it since` : null;
  };
  return { clean, last, missing: missing() };
}

// A journey whose tests pass and that still needs a walk: how many it has had, since when it has waited, and what the
// next is made on, which is never what the last clean one was. `over`: why code may start none, for the planner.
export interface Unwalked {
  journey: string;
  done: number;
  since: string;
  device: Device;
  missing: string;
  over: string | null;
}
// Walks that found something major, one after another, before it's the planner's to say what's wrong with the journey.
export const UNCLEAN_MOST = 5;
// The next walk a journey needs, or null: it's walked enough, or what the last one found is still open, and walking it
// again before that's settled would only find it again.
export function nextWalk(journey: Task, tasks: Task[], walks: Walk[], contains: Contains): Unwalked | null {
  const { clean, last, missing } = walked(journey, tasks, walks, contains);
  if (!missing) return null;
  const done = ofTheApp(walks, contains).filter((walk) => walk.journey === journey.id && finishedWalk(walk));
  const settled = (id: string): boolean => ["done", "rejected"].includes(tasks.find((t) => t.id === id)?.status ?? "done");
  if (last && majorsOf(last, tasks).some((id) => !settled(id))) return null;
  const since = [...done].reverse().findIndex((walk) => isClean(walk, tasks) && sawTheApp(walk));
  const unclean = since < 0 ? done.length : since;
  return {
    journey: journey.id,
    done: done.length,
    since: last?.endedAt ?? "",
    device: (clean[0] ?? last)?.device === "phone" ? "desktop" : "phone",
    missing,
    over:
      unclean >= UNCLEAN_MOST
        ? `its last ${unclean} walks each found something major or saw only errors: say what's wrong with the journey before another`
        : null,
  };
}

// When a journey was last seen in each state, by any finished walk of it: null for one it never was. Only a look that
// showed the app counts, and each by its own date, so a state seen a year ago isn't made new by today's walk.
export function statesSeen(journey: string, walks: Walk[]): Record<(typeof SEEN)[number], string | null> {
  const done = walks.filter((walk) => walk.journey === journey && finishedWalk(walk));
  const last = (state: (typeof SEEN)[number]): string | null =>
    done
      .flatMap((walk) =>
        state === "empty"
          ? walk.empty && sawTheApp(walk)
            ? [walk.endedAt ?? ""]
            : []
          : walk.looks.filter((look) => look.how === state && showed(look)).map((look) => look.at)
      )
      .sort()
      .at(-1) ?? null;
  return Object.fromEntries(SEEN.map((state) => [state, last(state)])) as Record<(typeof SEEN)[number], string | null>;
}
export const unseenStates = (journey: string, walks: Walk[]): string[] => {
  const seen = statesSeen(journey, walks);
  return SEEN.filter((state) => !seen[state]);
};

// What walks have taken of the team's spend, in percent, and whether that's all they may have. A walker on a model
// with no price costs what nobody can say, so no more start until it has one: a share that can't be measured is no limit.
export function walkShare(days: UsageDay[], most: number): { percent: number; most: number; over: boolean; unpriced: boolean } {
  const { total, roles } = spendBreakdown(days);
  const walker = roles.find((r) => r.role === "walker");
  const spent = walker?.cost ?? 0;
  const rows = days.flatMap((day) => day.rows).filter((row) => row.role === "walker");
  const [requests, unknown] = [rows.reduce((sum, row) => sum + row.requests, 0), rows.reduce((sum, row) => sum + row.unpriced, 0)];
  const unpriced = unknown > requests / 10;
  const percent = total > 0 ? (100 * spent) / total : 0;
  return { percent: Math.round(percent * 10) / 10, most, over: unpriced || (spent > 0 && percent >= most), unpriced };
}
