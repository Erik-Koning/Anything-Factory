// What a6g support puts in its file: enough to see why a factory misbehaves, and nothing of whose it is or what it
// makes. It's made of what may be said, never by taking out what mayn't: numbers and codes, the factory's own sentences
// with their gaps left empty (lib/own-words.ts), the settings a schema lists (explain.ts settingsOnly), and teams as
// "team 1". So a kind of name nobody thought of isn't in it either.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { arch, platform as os, release } from "node:os";
import { join } from "node:path";
import { backupRecord } from "./commands/backup.ts";
import { ROLES } from "./config.ts";
import { dataOf } from "./data.ts";
import { settingsOnly } from "./explain.ts";
import { healthOf } from "./health.ts";
import { DOCTOR_FILE } from "./machine-health.ts";
import { factoryWords, type OwnWords } from "./own-words.ts";
import { A6G_HOME, currentVersion, type RegistryEntry, versionsDir } from "./paths.ts";
import { COLLECTIONS } from "./tasks/migrate.ts";
import { KINDS, STATUSES } from "./tasks/model.ts";
import { openStore } from "./tasks/store.ts";
import { upgradeRecord } from "./upgrade.ts";
import { readJson } from "./util.ts";

const LINES = 200;
// A thread's or a machine's state, as the log says it.
const STATES = [
  "active",
  "paused",
  "pausing",
  "complete",
  "idle",
  "running",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "none",
  "files",
  "mongo",
  "lead",
  "worker",
];

export interface Lines {
  said: string[];
  // How many of the last lines were none of the factory's own sentences.
  leftOut: number;
}
// The last lines of a log as the factory's sentences, the same one after another counted rather than repeated.
export function saidIn(words: OwnWords, lines: string[]): Lines {
  const said: { at: string; text: string; n: number }[] = [];
  let leftOut = 0;
  for (const line of lines.slice(-LINES)) {
    const [, at = "", text = ""] = /^(?:(\d{4}-\d\d-\d\dT[\d:.]+Z) )?(.*)$/.exec(line) ?? [];
    const own = words.say(text);
    const last = said.at(-1);
    if (own === null) leftOut++;
    else if (last?.text === own) last.n++;
    else said.push({ at, text: own, n: 1 });
  }
  return { said: said.map(({ at, text, n }) => `${at ? `${at} ` : ""}${text}${n > 1 ? ` (${n} times)` : ""}`), leftOut };
}
const linesOf = (path: string): string[] => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : []);

async function graphOf(entry: RegistryEntry, words: OwnWords): Promise<unknown> {
  if (!entry.tasks) return "a GitHub board";
  try {
    const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
    try {
      const tasks = await store.tasks.all();
      const count = (of: readonly string[], field: "status" | "kind") =>
        Object.fromEntries(of.map((one) => [one, tasks.filter((task) => task[field] === one).length]).filter(([, n]) => n));
      const counts: Record<string, number> = {};
      for (const name of COLLECTIONS) counts[name] = (await store[name].all()).length;
      const mark = await store.data.read();
      return { store: store.kind, form: mark?.version ?? 1, counts, status: count(STATUSES, "status"), kind: count(KINDS, "kind") };
    } finally {
      await store.close();
    }
  } catch (error) {
    return { store: entry.tasks.store, unreadable: words.gap((error as Error).message.split("\n")[0] ?? "") };
  }
}

export async function bundleOf(entries: RegistryEntry[]): Promise<object> {
  const roles = new Set<string>(Object.keys(ROLES));
  const words = factoryWords([...roles, ...STATES, ...STATUSES, ...KINDS]);
  const said = (text: string | null | undefined): string | null => (text ? words.gap(text) : null);
  const nameOf = (name: string | null): string | null => (name === null ? null : `team ${entries.findIndex((entry) => entry.name === name) + 1}`);
  const health = await healthOf(entries);
  const settings = (path: string, schema: string): unknown => {
    try {
      return existsSync(path) ? settingsOnly(schema, JSON.parse(readFileSync(path, "utf8")), roles) : null;
    } catch {
      return "it can't be read as JSON";
    }
  };
  const doctor = readJson<{ at?: string; fails?: string[]; warns?: string[] } | null>(DOCTOR_FILE, null);
  return {
    what: "What a6g support says of a factory. Names, words from tasks, paths, addresses and keys aren't in it: … and (set) stand where one was. Nothing sent it anywhere.",
    at: health.at,
    status: health.status,
    wrong: health.wrong.map((one) => ({ ...one, team: nameOf(one.team), says: said(one.says) })),
    factory: {
      version: health.factory,
      current: currentVersion(),
      installed: existsSync(versionsDir)
        ? readdirSync(versionsDir)
            .filter((name) => /^\d+\.\d+\.\d+$/.test(name) && existsSync(join(versionsDir, name, "package.json")))
            .map((version) => ({
              version,
              form: dataOf(version),
              dirty: readJson<{ dirty?: boolean }>(join(versionsDir, version, ".build.json"), {}).dirty === true,
            }))
        : [],
    },
    machine: {
      os: os(),
      release: release(),
      arch: arch(),
      node: process.version,
      t3: health.machine.t3,
      claude: health.machine.claude,
      watchdog: health.machine.watchdog,
      docker: health.machine.docker.map(({ team, answers }) => ({ team: nameOf(team), answers })),
    },
    doctor: doctor && { at: doctor.at, fails: saidIn(words, doctor.fails ?? []), warns: saidIn(words, doctor.warns ?? []) },
    watchdog: saidIn(words, linesOf(join(A6G_HOME, "watchdog.log"))),
    teams: await Promise.all(
      entries.map(async (entry, i) => {
        const backup = backupRecord(entry.run);
        const upgrade = upgradeRecord(entry.run);
        const { name: _name, ...how } = health.teams[i] ?? { name: "" };
        return {
          team: `team ${i + 1}`,
          ...how,
          backup: backup && { at: backup.good?.at ?? null, error: said(backup.error), rehearsedAt: backup.rehearsedAt ?? null },
          upgrade: upgrade && { from: upgrade.from, to: upgrade.to, at: upgrade.at, doneAt: upgrade.doneAt, backAt: upgrade.backAt ?? null },
          graph: await graphOf(entry, words),
          settings: settings(join(entry.home, ".a6g", "team.json"), "team.schema.json"),
          handoffs: settings(join(entry.home, ".a6g", "handoffs.json"), "handoffs.schema.json"),
          watchdog: saidIn(words, linesOf(join(entry.run, "watchdog.log"))),
          dispatch: saidIn(words, linesOf(join(entry.run, "dispatch.log"))),
        };
      })
    ),
  };
}
