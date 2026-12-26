// The task graph as files in the team's run folder (~/.a6g/runs/<team>/tasks/142.json, requests/r12.json, …), one
// document each, where the launchd watchdog can read them and only the factory's commands write them (the guard
// refuses agents the run folder). Creating and replacing hold the collection's lock, so ids are never given twice and
// a replace sees the version it checks.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { acquireSlot } from "../lock.ts";
import { daysOnce, replacesDay, type UsageDay } from "./spend.ts";
import { ownOrganisation } from "../organisation.ts";
import { defaultRunDir, readRegistry } from "../paths.ts";
import { readJson, writeFileAtomic, writeJson } from "../util.ts";
import type { DataMark } from "./data.ts";
import type { Doc } from "./model.ts";
import type { Collection, Store } from "./store.ts";
import { chained, type TrailEntry, type TrailHead, type TrailStore } from "./trail.ts";

const PREFIX = { tasks: "", requests: "r", stakeholders: "s", cycles: "c", controls: "k", decisions: "d" } as const;

function collection<T extends Doc>(dir: string, prefix: string): Collection<T> {
  const file = (id: string) => join(dir, `${id}.json`);
  // Only canonical numbers (7, never 007): the id and the file's name must be one string.
  const named = new RegExp(`^${prefix}(0|[1-9]\\d*)\\.json$`);
  const read = (path: string): T | null => {
    try {
      return JSON.parse(readFileSync(path, "utf8")) as T;
    } catch {
      return null;
    }
  };
  const locked = async <R>(fn: () => R): Promise<R> => {
    const release = await acquireSlot([join(dir, ".lock")], { waitMin: 1, holder: "task store", pollMs: 25 });
    if (!release) throw new Error(`the task store at ${dir} stayed locked for a minute`);
    try {
      return fn();
    } finally {
      release();
    }
  };
  const counter = join(dir, ".next");
  const counted = (): number => (existsSync(counter) ? Number(readFileSync(counter, "utf8")) || 0 : 0);
  const ids = (): number[] =>
    existsSync(dir)
      ? readdirSync(dir)
          .flatMap((name) => named.exec(name)?.[1] ?? [])
          .map(Number)
      : [];
  return {
    async all() {
      return ids()
        .sort((a, b) => a - b)
        .flatMap((n) => read(file(`${prefix}${n}`)) ?? []);
    },
    async get(id) {
      return named.test(`${id}.json`) ? read(file(id)) : null;
    },
    create(fields) {
      return locked(() => {
        const next = Math.max(counted(), ...ids().map((n) => n + 1), 1);
        const doc = { ...fields, id: `${prefix}${next}`, version: 1 } as T;
        writeJson(file(doc.id), doc);
        writeFileSync(counter, String(next + 1));
        return doc;
      });
    },
    createAs(id, fields) {
      const match = named.exec(`${id}.json`);
      if (!match) return Promise.resolve(null);
      return locked(() => {
        if (existsSync(file(id))) return null;
        const doc = { ...fields, id, version: 1 } as T;
        writeJson(file(id), doc);
        writeFileSync(counter, String(Math.max(counted(), Number(match[1]) + 1)));
        return doc;
      });
    },
    replace(doc) {
      return locked(() => {
        const current = read(file(doc.id));
        if (!current || current.version !== doc.version) return null;
        const written = { ...doc, version: doc.version + 1 };
        writeJson(file(doc.id), written);
        return written;
      });
    },
  };
}

// The folder beside a run folder for what agents never read: ~/.a6g/runs/<team>.private/.
export const privateDir = (run: string): string => join(dirname(run), `${basename(run)}.private`);

// The team's audit trail (trail.ts): an entry a line in trail.jsonl, only ever added to but when old ones are let go. The
// last entry is noted beside the run folder too, so that a file cut short is seen.
export function fileTrail(run: string, chain: string): TrailStore {
  const file = join(run, "trail.jsonl");
  const noted = join(privateDir(run), "trail-head.json");
  const lines = (): string[] => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);
  // A line that isn't an entry any more still stands for something: the check says so (trail.ts trailCheck).
  const parsed = (line: string): TrailEntry => {
    try {
      return JSON.parse(line) as TrailEntry;
    } catch {
      return {} as TrailEntry;
    }
  };
  // Read once for as long as the file stays as it was: a check reads it a page at a time.
  let read: { size: number; at: number; entries: TrailEntry[] } | null = null;
  const entries = (): TrailEntry[] => {
    if (!existsSync(file)) return [];
    const { size, mtimeMs: at } = statSync(file);
    if (read?.size !== size || read.at !== at) read = { size, at, entries: lines().map(parsed) };
    return read.entries;
  };
  const head = (): (TrailHead & { from: number }) | null => readJson<(TrailHead & { from: number }) | null>(noted, null);
  const locked = async <R>(fn: () => R): Promise<R> => {
    const release = await acquireSlot([join(run, ".trail-lock")], { waitMin: 1, holder: "audit trail", pollMs: 25 });
    if (!release) throw new Error(`the audit trail in ${run} stayed locked for a minute`);
    try {
      return fn();
    } finally {
      release();
    }
  };
  return {
    append: (events) =>
      locked(() => {
        // A line whose writer was stopped halfway was never an entry: its event is written again.
        const text = existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
        const whole = text.lastIndexOf(10) + 1;
        if (whole < text.length) truncateSync(file, whole);
        // The later of what's noted and what the file ends with: a writer may have stopped between the two.
        const known = head();
        const end = whole
          ? parsed(
              text
                .subarray(text.lastIndexOf(10, whole - 2) + 1, whole)
                .toString("utf8")
                .trim()
            )
          : null;
        let last: TrailHead | null = end && Number.isInteger(end.seq) && end.seq > (known?.seq ?? 0) ? end : known;
        const added = events.map((event) => (last = chained(chain, last, event)) as TrailEntry);
        appendFileSync(file, added.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
        if (last) writeJson(noted, { seq: last.seq, hash: last.hash, from: known?.from ?? 1 });
        return added;
      }),
    has: async (id) => lines().some((line) => line.includes(id) && parsed(line).id === id),
    // In the order they stand in the file, which is what says whether one was moved. A line that can't be read comes with
    // the ones before it.
    read: async (from, to) => {
      let at = 0;
      return entries().filter((entry) => {
        if (Number.isInteger(entry.seq)) at = Math.max(at, entry.seq);
        return at >= from && at <= to;
      });
    },
    head: async () => head(),
    drop: (to) =>
      locked(() => {
        const known = head();
        const kept = entries().filter((entry) => !(entry.seq <= to));
        writeFileAtomic(file, kept.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
        if (known) writeJson(noted, { ...known, from: Math.max(known.from, to + 1) });
      }),
    putBack: (back, end) =>
      locked(() => {
        writeFileAtomic(file, back.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
        mkdirSync(privateDir(run), { recursive: true, mode: 0o700 });
        writeJson(noted, end);
      }),
  };
}

const usedIn = (run: string, from: string): UsageDay[] => {
  const dir = join(run, "usage-days");
  return existsSync(dir)
    ? daysOnce(
        readdirSync(dir)
          .filter((name) => name.endsWith(".json") && name.slice(0, 10) >= from)
          .sort()
          .flatMap((name) => readJson<UsageDay>(join(dir, name)) ?? [])
      )
    : [];
};

export function fileStore(run: string, team: string): Store {
  return {
    kind: "files",
    tasks: collection(join(run, "tasks"), PREFIX.tasks),
    requests: collection(join(run, "requests"), PREFIX.requests),
    // Stakeholders' names and addresses live beside the run folder, not in it: members have $A6G_RUN and search it, and
    // the guard refuses the private folder whatever path or glob names it (Article 8).
    stakeholders: collection(join(privateDir(run), "stakeholders"), PREFIX.stakeholders),
    cycles: collection(join(run, "cycles"), PREFIX.cycles),
    controls: collection(join(run, "controls"), PREFIX.controls),
    decisions: collection(join(run, "decisions"), PREFIX.decisions),
    data: {
      read: async () => readJson<DataMark | null>(join(run, "data.json"), null),
      write: async (next, was) => {
        if ((readJson<DataMark | null>(join(run, "data.json"), null)?.version ?? null) !== (was?.version ?? null)) return false;
        writeJson(join(run, "data.json"), next);
        return true;
      },
    },
    // usage-days/<day>.<machine>.json, replaced whole; the one under a name this machine had before goes.
    usage: {
      publish: async (days) => {
        const file = (day: UsageDay, machine: string): string => join(run, "usage-days", `${day.day}.${machine}.json`);
        for (const day of days) {
          writeJson(file(day, day.machine), day);
          for (const name of day.formerly ?? []) {
            const was = readJson<UsageDay | null>(file(day, name), null);
            if (was && replacesDay(day, was)) rmSync(file(day, name), { force: true });
          }
        }
      },
      since: async (from) => usedIn(run, from),
      // Each team's own run folder on this machine: a group's budget in the operator's own file is for those alone
      // (lib/organisation.ts).
      of: async (teams, from) => teams.flatMap((one) => usedIn(one === team ? run : (readRegistry(one)?.run ?? defaultRunDir(one)), from)),
    },
    trail: fileTrail(run, team),
    organisation: async () => ownOrganisation(team),
    publish: async () => {},
    report: async () => {},
    team: async () => null,
    close: async () => {},
  };
}
