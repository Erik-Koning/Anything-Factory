// This machine's part of the audit trail (lib/tasks/trail.ts): what's done here is noted at once, as a file each in the
// team's run folder (~/.a6g/runs/<team>/trail-notes/), and put in the trail when the store is closed, or by the watchdog's
// next run. So writing the trail never makes anyone wait for more than a moment, and never fails what it records: what
// couldn't be noted is counted, and said.
//
// A team keeps one when its team.json says so (tasks.trail) or when it's in an organisation. Agents write none of these
// files, as they write nothing in the run folder (lib/guard.ts).
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Team } from "./config.ts";
import { acquireSlot } from "./lock.ts";
import { machineName } from "./machine.ts";
import { keptOrganisation } from "./organisation.ts";
import { readRegistry, type RegistryEntry } from "./paths.ts";
import { OPERATOR } from "./tasks/model.ts";
import { openStore, type Store } from "./tasks/store.ts";
import {
  actorOf,
  checkTrail,
  digest,
  letGo,
  organisationChain,
  recorded,
  type TrailEvent,
  trailEvent,
  type TrailHead,
  type TrailReport,
} from "./tasks/trail.ts";
import { git, readJson, writeFileAtomic, writeJson } from "./util.ts";

type Of = Pick<Team, "name" | "tasks">;
export type Noted = Partial<TrailEvent> & Pick<TrailEvent, "does">;

export function keepsTrail(team: { name: string; tasks?: Team["tasks"] | undefined }, run: string): boolean {
  if (team.tasks?.trail) return true;
  try {
    return keptOrganisation(team.name, run) !== null;
  } catch {
    // An organisation whose file can't be read is still one.
    return true;
  }
}

// --- Noting ----------------------------------------------------------------------------------------------------------

const notesDir = (run: string): string => join(run, "trail-notes");
const missedFile = (run: string): string => join(run, "trail-missed.json");
const stateFile = (run: string): string => join(run, "trail-state.json");
// What this machine keeps for the next entry: the map's version, the settings' hashes, and the last entry it has seen.
interface State {
  map?: string | null;
  settings?: Record<string, string>;
  seen?: Record<string, TrailHead>;
  pruned?: string;
}
const stateOf = (run: string): State => {
  try {
    return readJson<State>(stateFile(run), {});
  } catch {
    return {};
  }
};
const keepState = (run: string, change: State): void => writeJson(stateFile(run), { ...stateOf(run), ...change });

// Who acts here, when what's written doesn't say: the role a member's instance names, the code that runs on its own (the
// watchdog says so once), or else the operator at the terminal.
let code: string | null = null;
export const actingAs = (name: string): void => void (code = `code:${name}`);
// The same for one piece of work, in a process that goes on as whoever began it.
export async function asCode<T>(name: string, work: () => Promise<T>): Promise<T> {
  const was = code;
  actingAs(name);
  try {
    return await work();
  } finally {
    code = was;
  }
}
const caller = (): string => (process.env.A6G_ROLE ? actorOf(process.env.A6G_ROLE) : (code ?? OPERATOR));

// A member that starts: by code, once T3 Code has started it; by the planner, as the guard lets it (lib/guard.ts).
export const noteStart = (
  team: { name: string; tasks?: Team["tasks"] | undefined },
  run: string,
  { role, model, thread }: { role: string; model?: string | undefined; thread?: string }
): void =>
  noteTrail(team, run, {
    does: "member.started",
    target: `role:${role}`,
    detail: [model, thread && `thread ${thread}`].filter(Boolean).join(", ") || null,
  });

// A commit's whole hash, since the merge queue and the task graph write a short one: so a merge, its task and the release
// it went out in name the same commit. As it was given where the checkout doesn't know it.
function whole(team: string, commit: string | null | undefined): string | null {
  if (!commit || !/^[0-9a-f]{7,39}$/.test(commit)) return commit ?? null;
  const home = readRegistry(team)?.home ?? (process.env.A6G_TEAM === team ? process.env.A6G_HOME_DIR : undefined);
  try {
    return (home && git(home, "rev-parse", "--verify", "--quiet", `${commit}^{commit}`)) || commit;
  } catch {
    return commit;
  }
}

let count = 0;
// Notes something done, for a team that keeps a trail. It never throws: what couldn't be noted is said here, and the
// watchdog puts in the trail how many.
export function noteTrail(team: { name: string; tasks?: Team["tasks"] | undefined }, run: string, event: Noted): void {
  try {
    if (!keepsTrail(team, run)) return;
    const who = event.who ?? caller();
    const full = trailEvent({
      map: stateOf(run).map ?? null,
      ...event,
      who,
      commit: whole(team.name, event.commit),
      for: event.for ?? (who === OPERATOR || /^(person|web):/.test(who) ? null : OPERATOR),
      where: `machine:${machineName()}`,
    });
    mkdirSync(notesDir(run), { recursive: true });
    // Named by when, so they go in as they were done.
    const name = `${String(Date.now()).padStart(15, "0")}-${String(process.pid).padStart(7, "0")}-${String(count++).padStart(5, "0")}.json`;
    writeFileAtomic(join(notesDir(run), name), JSON.stringify(full));
  } catch (error) {
    missed(run, event.does, error as Error);
  }
}
function missed(run: string, what: string, error: Error): void {
  console.error(`audit trail: ${what} isn't in it: ${error.message.split("\n")[0]}`);
  try {
    const was = readJson<{ count: number; since: string }>(missedFile(run), { count: 0, since: new Date().toISOString() });
    writeFileSync(missedFile(run), JSON.stringify({ ...was, count: was.count + 1, why: error.message.split("\n")[0]?.slice(0, 200) }));
  } catch {}
}

// --- Putting them in -------------------------------------------------------------------------------------------------

// One left this long ago may be from a writer that stopped halfway, so it may be in already.
const LEFT_MS = 10_000;
// Puts what's noted in the trail, unless another process is at it. Resolves to how many went in.
export async function flushNotes(store: Store, run: string): Promise<number> {
  const dir = notesDir(run);
  const waiting = (): string[] => (existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".json")) : []);
  if (!waiting().length) return 0;
  const release = await acquireSlot([join(run, ".trail-notes-lock")], { waitMin: 0, holder: "audit trail" });
  if (!release) return 0;
  try {
    const people = new Map<string, string>();
    const known = async (id: string): Promise<string> => {
      const stakeholder = /^web:(s\d+)$/.exec(id)?.[1];
      if (!stakeholder) return id;
      if (!people.has(id)) people.set(id, `person:${(await store.stakeholders.get(stakeholder))?.userId ?? stakeholder}`);
      return people.get(id) as string;
    };
    let put = 0;
    for (const name of waiting().sort()) {
      const file = join(dir, name);
      const event = readJson<TrailEvent>(file, null as unknown as TrailEvent);
      if (event && !(Date.now() - Number(name.slice(0, 15)) > LEFT_MS && (await store.trail.has(event.id)))) {
        await store.trail.append([{ ...event, who: await known(event.who), for: event.for && (await known(event.for)) }]);
        put++;
      }
      rmSync(file, { force: true });
    }
    return put;
  } finally {
    release();
  }
}
// How long the oldest note has waited, in minutes.
export function notesWait(run: string): number {
  const oldest = existsSync(notesDir(run))
    ? readdirSync(notesDir(run))
        .filter((n) => n.endsWith(".json"))
        .sort()[0]
    : undefined;
  return oldest ? (Date.now() - Number(oldest.slice(0, 15))) / 60_000 : 0;
}

// How long a command waits for its notes to go in as it ends; the watchdog takes what's left.
const CLOSE_MS = 3000;
// The team's store, with each write to its graph noted, and what's noted put in as it closes.
export function withTrail(store: Store, team: Of, run: string): Store {
  if (!keepsTrail(team, run)) return store;
  return {
    ...recorded(store, ({ who, ...event }) => noteTrail(team, run, { ...event, ...(who ? { who } : {}) })),
    close: async () => {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<void>((done) => void (timer = setTimeout(done, CLOSE_MS)));
      await Promise.race([flushNotes(store, run).catch(() => {}), late]);
      clearTimeout(timer);
      await store.close();
    },
  };
}

// --- The team's rules ------------------------------------------------------------------------------------------------

// The files that set a team's rules, each with its hash: its own .a6g/ (but what's written there as it runs), and its
// organisation as this machine has it.
function ruleFiles(home: string, run: string): Record<string, string> {
  const found: Record<string, string> = {};
  const add = (name: string, file: string): void => {
    if (existsSync(file)) found[name] = digest(readFileSync(file, "utf8"));
  };
  for (const folder of ["", "roles"]) {
    const dir = join(home, ".a6g", folder);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true }))
      if (entry.isFile() && /\.(json|md)$/.test(entry.name)) add([".a6g", folder, entry.name].filter(Boolean).join("/"), join(dir, entry.name));
  }
  add("organisation", join(run, "organisation.json"));
  return found;
}
// Notes the rules that changed since this machine last looked, whoever changed them: they're files, so who isn't known,
// only that agents can't. `mapHash` is asked for only when something changed.
export function noteRules(team: Of, home: string, run: string, mapHash: () => string | null): void {
  try {
    if (!keepsTrail(team, run)) return;
    const now = ruleFiles(home, run);
    const was = stateOf(run).settings;
    const names = [...new Set([...Object.keys(now), ...Object.keys(was ?? {})])].filter((name) => now[name] !== was?.[name]).sort();
    if (!names.length) return;
    const quietly = (read: () => string | null): string | null => {
      try {
        return read() || null;
      } catch {
        return null;
      }
    };
    const map = quietly(mapHash);
    keepState(run, { settings: now, map });
    const who = `machine:${machineName()}`;
    if (!was) return noteTrail(team, run, { does: "rules.kept", who, map, after: digest(now), detail: `${names.length} files as they stand` });
    for (const name of names)
      noteTrail(team, run, {
        does: "rules.changed",
        who,
        target: name,
        map,
        before: was[name] ?? null,
        after: now[name] ?? null,
        commit: name === "organisation" ? null : quietly(() => git(home, "log", "-1", "--format=%H", "--", name)),
      });
  } catch (error) {
    missed(run, "a change to the rules", error as Error);
  }
}

// --- The watchdog's part ---------------------------------------------------------------------------------------------

// A team whose tickets are on a GitHub board has its trail in its run folder.
export const FILES: Team["tasks"] = { store: "files", database: "a6g", lead: null };
// What the watchdog does for a team that keeps a trail, each full run (tendTrail).
export async function tendTeamTrail(
  entry: Pick<RegistryEntry, "name" | "tasks" | "run" | "worker">,
  tell: { log: (text: string) => void; say: (kind: string, text: string) => Promise<void> }
): Promise<void> {
  const team = { name: entry.name, tasks: entry.tasks ?? FILES };
  if (!keepsTrail(team, entry.run)) return;
  const said: [string, string][] = [];
  try {
    const store = await openStore(team, entry.run);
    try {
      await tendTrail(team, entry.run, store, { log: tell.log, say: (kind, text) => void said.push([kind, text]), prunes: !entry.worker });
    } finally {
      await store.close();
    }
  } catch (error) {
    tell.log(`audit trail: ${(error as Error).message.split("\n")[0]}`);
  }
  for (const [kind, text] of said) await tell.say(kind, text);
}

const STUCK_MIN = 15;
// Puts in what's left, says what was missed, checks that the last entry this machine saw is still there, and lets go of
// what's older than the organisation keeps. `say` tells the operator, at most hourly for one kind.
export async function tendTrail(
  team: Of,
  run: string,
  store: Store,
  { log, say, prunes = true }: { log: (text: string) => void; say: (kind: string, text: string) => void; prunes?: boolean }
): Promise<void> {
  if (!keepsTrail(team, run)) return;
  try {
    if (existsSync(missedFile(run))) {
      const { count: n, since } = readJson<{ count: number; since: string }>(missedFile(run), { count: 0, since: "" });
      rmSync(missedFile(run), { force: true });
      noteTrail(team, run, { does: "trail.missed", who: "code:watchdog", detail: `${n} since ${since}` });
      say("trail-missed", `${n} thing${n === 1 ? "" : "s"} done since ${since.slice(0, 16)} couldn't be written to its audit trail; the trail says so.`);
    }
    await flushNotes(store, run);
    const why = await unseen(store, run, team.name);
    if (why) say("trail-changed", `Its audit trail isn't as this Mac last saw it: ${why}. a6g audit verify ${team.name} says where.`);
    else await see(store, run, team.name);
    const organisation = keptOrganisation(team.name, run);
    const days = organisation?.retention.trailDays ?? null;
    const today = new Date().toISOString().slice(0, 10);
    // Where the site keeps the organisation it lets go of its teams' trails too (web/server/trail.ts), and is the one that
    // remembers how far: a machine that did as well would look to it like someone cutting the trail's start off.
    if (prunes && store.kind === "files" && days && stateOf(run).pruned !== today) {
      const gone = await letGo(store.trail, new Date(Date.now() - days * 86_400_000).toISOString(), {
        who: "code:watchdog",
        for: organisation && organisationChain(organisation.id),
        where: `machine:${machineName()}`,
        detail: `older than ${days} days`,
        before: null,
        commit: null,
        map: null,
      });
      keepState(run, { pruned: today });
      if (gone) log(`audit trail: let go of ${gone} entries older than ${days} days`);
      if (!why) await see(store, run, team.name);
    }
  } catch (error) {
    const waits = notesWait(run);
    log(`audit trail: ${(error as Error).message.split("\n")[0]}`);
    if (waits > STUCK_MIN)
      say(
        "trail-stuck",
        `What it does hasn't reached its audit trail for ${Math.round(waits)} minutes (${(error as Error).message.split("\n")[0]}). It's kept on this Mac until it does.`
      );
  }
}

// The last entry this machine saw, which the trail must still hold: a trail cut short or written anew in its store is
// found by what was kept apart from it.
export const lastSeen = (run: string, chain: string): TrailHead | null => stateOf(run).seen?.[chain] ?? null;
async function see(store: Store, run: string, chain: string): Promise<void> {
  const head = await store.trail.head();
  if (head) keepState(run, { seen: { ...stateOf(run).seen, [chain]: { seq: head.seq, hash: head.hash } } });
}
async function unseen(store: Store, run: string, chain: string): Promise<string | null> {
  const seen = lastSeen(run, chain);
  if (!seen) return null;
  const [head, [entry]] = [await store.trail.head(), await store.trail.read(seen.seq, seen.seq)];
  // Let go since, as the trail says of itself when it's checked.
  if (!entry && head && head.from > seen.seq) return null;
  if (!entry) return `entry ${seen.seq} is gone`;
  return entry.hash === seen.hash ? null : `entry ${seen.seq} is another now`;
}

// The operator takes the trail as it stands, knowing what's wrong with it: said in the trail, and this machine looks for
// what it holds now.
export async function acceptTrail(store: Store, team: Of, run: string, chain: string, problems: number): Promise<void> {
  const trail = chain === team.name ? store.trail : store.trailOf?.(chain);
  const [entry] = trail
    ? await trail.append([
        trailEvent({
          who: caller(),
          where: `machine:${machineName()}`,
          does: "trail.accepted",
          detail: `with ${problems} problem${problems === 1 ? "" : "s"}`,
        }),
      ])
    : [];
  if (entry) keepState(run, { seen: { ...stateOf(run).seen, [chain]: { seq: entry.seq, hash: entry.hash } } });
}

export async function checkTeamTrail(store: Store, run: string, team: string, chain = team): Promise<TrailReport> {
  const trail = chain === team ? store.trail : store.trailOf?.(chain);
  if (!trail) throw new Error("this team's store keeps its own trail only");
  const seen = lastSeen(run, chain);
  return checkTrail(chain, trail, seen ? [{ head: seen, whose: "this machine" }] : []);
}
