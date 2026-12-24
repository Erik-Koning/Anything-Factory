// What a6g upgrade does besides registering the team on another release (lib/commands/team.ts): it moves the team's
// data to the form that release wants, once a backup of it is written, and it keeps what going back needs.
//
// Going back (a6g upgrade <team> --back) is the release before registering the team again. Its data stays as it is:
// every step leaves it in a form that release works with (lib/data.ts), so the work done since isn't lost. What was
// never meant to be gone back over is refused before anything is changed.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { backupNow } from "./commands/backup.ts";
import { dataOf, FACTORY_DATA, markOf, moveForward, readable, startIn, stepsDue } from "./data.ts";
import { STEPS } from "./data-steps.ts";
import type { LoadedTeam } from "./config.ts";
import { unknownTo } from "./explain.ts";
import { machineName } from "./machine.ts";
import { FACTORY_ROOT, PACKAGE, type RegistryEntry, versionDir } from "./paths.ts";
import { isLead } from "./tasks/machines.ts";
import { openStore } from "./tasks/store.ts";
import { asCode } from "./trail.ts";
import { readJson, writeJson } from "./util.ts";

// The team's last upgrade, in its run folder.
export interface UpgradeRecord {
  from: string;
  to: string;
  at: string;
  // Null until the team runs on `to`.
  doneAt: string | null;
  // The backup made before its data was moved, where it was.
  backup: string | null;
  backAt?: string;
}
const recordFile = (run: string): string => join(run, "upgrade.json");
export const upgradeRecord = (run: string): UpgradeRecord | null => readJson<UpgradeRecord | null>(recordFile(run), null);

export function noteUpgrade(entry: Pick<RegistryEntry, "run" | "version">, to: string): void {
  // Registered on the same release again: what it came from is still what it was.
  if (entry.version === to) return;
  // One that never finished, gone on with: its backup is of the data as it was before any of it was moved, which no
  // later one is.
  const last = upgradeRecord(entry.run);
  const goesOn = last !== null && !last.doneAt && !last.backAt && last.to === to && last.from === entry.version;
  writeJson(recordFile(entry.run), {
    from: entry.version,
    to,
    at: goesOn ? last.at : new Date().toISOString(),
    doneAt: null,
    backup: goesOn ? last.backup : null,
  });
}
const change = (run: string, fields: Partial<UpgradeRecord>): void => {
  const last = upgradeRecord(run);
  if (last) writeJson(recordFile(run), { ...last, ...fields });
};
export const upgradeDone = (run: string): void => {
  if (upgradeRecord(run)?.doneAt === null) change(run, { doneAt: new Date().toISOString() });
};
export const wentBack = (run: string, was: UpgradeRecord): void => writeJson(recordFile(run), { ...was, backAt: new Date().toISOString() });

// Moves the team's data to this factory's form, where steps are due: on the lead, with a backup first. The release the
// team is on goes on working with it, so this comes before the team is moved.
export async function bringForward(team: LoadedTeam, run: string, log: (text: string) => void): Promise<void> {
  if (FACTORY_DATA === 1 || team.board.type !== "tasks" || !isLead(team)) return;
  const store = await openStore(team, run);
  try {
    await startIn(store, STEPS, FACTORY_DATA);
    const due = stepsDue(await markOf(store.data), STEPS, FACTORY_DATA);
    if (!due.length) return;
    const file = await backupNow({ name: team.name, home: team.home, run, tasks: team.tasks, ...(team.backup ? { backup: team.backup } : {}) });
    if (!upgradeRecord(run)?.backup) change(run, { backup: file });
    log(`its data is about to change form, so there's a backup of it first: ${file}`);
    const by = { factory: PACKAGE.version, machine: machineName() };
    await asCode("upgrade", () => moveForward(store, STEPS, { form: FACTORY_DATA, by, log }));
  } finally {
    await store.close();
  }
}

// Why another installed release can't work with the team's data as it is now, or null.
export async function dataUnfitFor(team: LoadedTeam, run: string, version: string): Promise<string | null> {
  const form = dataOf(version);
  if (form >= FACTORY_DATA || team.board.type !== "tasks") return null;
  const store = await openStore(team, run);
  try {
    readable(await markOf(store.data), form, version);
    return null;
  } catch (error) {
    return (error as Error).message;
  } finally {
    await store.close();
  }
}

// The settings in the team's team.json that another installed release doesn't know, and would run it without. One this
// release doesn't know either (a word misspelled, a setting of long ago) does nothing now, so nothing's lost.
export function settingsLostIn(team: LoadedTeam, version: string): string[] {
  const unknownIn = (root: string): string[] => {
    const schema = join(root, "schema", "team.schema.json");
    return existsSync(schema) ? unknownTo(JSON.parse(readFileSync(schema, "utf8")) as object, JSON.parse(readFileSync(team.file, "utf8"))) : [];
  };
  const unused = unknownIn(FACTORY_ROOT);
  return unknownIn(versionDir(version)).filter((setting) => !unused.includes(setting));
}
