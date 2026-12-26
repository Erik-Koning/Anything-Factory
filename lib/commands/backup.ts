// a6g backup <team> [--to <folder>] [--keep <n>]: the team in one file (lib/backup.ts), checked once it's written; and
// the watchdog's part, on the schedule team.json gives (backup.every).
// a6g restore <file> --into <checkout>: a team put back from one, where there's nothing of it. With --rehearse it goes
// into a temporary place, is held against the backup document by document, timed, and thrown away.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { type Backup, backupName, backupsIn, belong, type Contents, contentsOf, differences, digestOf, NOT_IN_IT, pack, putFiles, putGraph, putTrail, unpack } from "../backup.ts"; // prettier-ignore
import { signedOnly } from "../app.ts";
import { BACKUPS_KEPT, loadTeam } from "../config.ts";
import { forgetTeam } from "../control-trust.ts";
import { acquireSlot } from "../lock.ts";
import { isThisMachine, machineName } from "../machine.ts";
import { pathWord, underHome } from "../orders.ts";
import { A6G_HOME, defaultRunDir, entryOf, FACTORY_ROOT, PACKAGE, readRegistry, type RegistryEntry, teamFile } from "../paths.ts";
import { operatorOnly } from "../session.ts";
import { fileStore, privateDir } from "../tasks/files.ts";
import type { Counts } from "../tasks/migrate.ts";
import { OPERATOR } from "../tasks/model.ts";
import { openStore, type Store } from "../tasks/store.ts";
import { trailEvent } from "../tasks/trail.ts";
import { flushNotes } from "../trail.ts";
import { die, parseArgs, readJson, writeJson } from "../util.ts";

const USAGE = "usage: a6g backup <team> [--to <folder>] [--keep <n>]";
const RESTORE_USAGE = "usage: a6g restore <file> --into <the team's checkout> | a6g restore <file> --rehearse";

// How the last one went, in the run folder: the watchdog and a6g status read it.
export interface BackupRecord {
  startedAt: string;
  // Null while it runs, or when it died half way.
  endedAt: string | null;
  error: string | null;
  // The last that was written and checked, which a later failure doesn't take away.
  good: { at: string; file: string; sha256: string } | null;
  rehearsedAt?: string;
  // The commits of the team's branch that were on no remote then: they're on this machine alone, and in no backup.
  unpushed?: number;
}
const recordFile = (run: string): string => join(run, "backup.json");
export const backupRecord = (run: string): BackupRecord | null => {
  try {
    return readJson<BackupRecord | null>(recordFile(run), null);
  } catch {
    return null;
  }
};

// How many commits of the team's branch no remote has, or null when git can't say.
function onlyHere(home: string): number | null {
  const said = spawnSync("git", ["rev-list", "--count", "HEAD", "--not", "--remotes"], { cwd: home, encoding: "utf8" });
  return said.status === 0 ? Number(said.stdout.trim()) : null;
}

const first = (error: unknown): string => (error as Error).message.split("\n")[0] ?? "";
const counted = (counts: Counts): string =>
  Object.entries(counts)
    .filter(([, n]) => n > 0)
    .map(([name, n]) => `${n} ${n === 1 ? name.replace(/s$/, "") : name}`)
    .join(", ") || "nothing yet";
const size = (bytes: number): string => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

const trailWords = ({ trail }: Contents): string =>
  trail ? `, and its audit trail (${trail.entries.length} ${trail.entries.length === 1 ? "entry" : "entries"})` : "";

export const defaultBackups = (team: string): string => join(A6G_HOME, "backups", team);
const expand = (path: string): string => (path.startsWith("~/") ? join(homedir(), path.slice(2)) : resolve(path));

function folderFor(entry: Whose, to: string | null): string {
  if (to === null) {
    const dir = defaultBackups(entry.name);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }
  const dir = expand(to);
  // Never made here: with its disk away, a folder of that name would be made on this one.
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`${dir} isn't there: connect its disk, or make the folder first`);
  if (`${realpathSync(dir)}/`.startsWith(`${realpathSync(entry.home)}/`))
    throw new Error(`${dir} is in the team's checkout, which its members read; choose a folder outside it`);
  return dir;
}

// Writes one, reads it back, and only then says there is one and lets the oldest go.
type Whose = Pick<RegistryEntry, "name" | "home" | "run" | "tasks" | "backup">;
async function write(
  entry: Whose,
  { to, keep, scheduled }: { to: string | null; keep: number; scheduled: boolean }
): Promise<{ said: string[]; good: NonNullable<BackupRecord["good"]> }> {
  if (!entry.tasks) throw new Error(`${entry.name} keeps its tickets on a GitHub board, which the factory doesn't back up`);
  const dir = folderFor(entry, to);
  const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
  let contents: Contents;
  try {
    // What was done a moment ago is noted and not in the audit trail yet.
    await flushNotes(store, entry.run).catch(() => {});
    contents = await contentsOf(entry.home, entry.run, store);
  } finally {
    await store.close();
  }
  const at = new Date().toISOString();
  const sha256 = digestOf(contents);
  const last = backupRecord(entry.run)?.good;
  // A team at rest: another copy of the same would only push an older one out.
  if (
    scheduled &&
    last?.sha256 === sha256 &&
    existsSync(last.file) &&
    resolve(last.file, "..") === dir &&
    unpack(readFileSync(last.file)).header.sha256 === sha256
  )
    return { said: [`nothing has changed since ${underHome(last.file)}, so it stands`], good: { ...last, at } };
  const bytes = pack(contents, { team: entry.name, at, factory: PACKAGE.version, machine: machineName(), store: store.kind });
  let file = join(dir, backupName(entry.name, at));
  for (let n = 2; existsSync(file); n++) file = join(dir, backupName(entry.name, at).replace(/Z(?:-\d+)?\./, `Z-${n}.`));
  const partial = join(dir, `.${basename(file)}.partial`);
  try {
    const fd = openSync(partial, "w", 0o600);
    try {
      writeSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    chmodSync(partial, 0o600);
    const { header } = unpack(readFileSync(partial));
    if (header.sha256 !== sha256) throw new Error("it read back as something else than what was written");
    renameSync(partial, file);
  } finally {
    rmSync(partial, { force: true });
  }
  const said = [
    `${entry.name} is in ${underHome(file)} (${size(bytes.length)}): ${counted(unpack(bytes).header.counts)}${trailWords(contents)}. Read back and checked.`,
    ...contents.leftOut.map((what) => `  left out: ${what}`),
    `  never in a backup: ${NOT_IN_IT.join("; ")}`,
  ];
  const all = backupsIn(dir, entry.name);
  // The one from before the team's last upgrade stays, which a6g upgrade --back names (lib/upgrade.ts).
  const before = readJson<{ backup?: string | null } | null>(join(entry.run, "upgrade.json"), null)?.backup;
  const gone = all.slice(0, Math.max(0, all.length - keep)).filter((name) => join(dir, name) !== before);
  for (const name of gone) rmSync(join(dir, name));
  if (gone.length) said.push(`  kept the newest ${keep}; ${gone.length} older ${gone.length === 1 ? "one is" : "ones are"} gone`);
  return { said, good: { at, file, sha256 } };
}

export async function backup(argv: string[]): Promise<number> {
  operatorOnly("backup");
  const { positional, options } = parseArgs(argv, { booleans: ["scheduled"] });
  const name = positional[0] ?? die(USAGE);
  const entry = readRegistry(name) ?? die(`no team named ${name}`);
  const keep = options["keep"] === undefined ? (entry.backup?.keep ?? BACKUPS_KEPT) : Number(options["keep"]);
  if (!Number.isInteger(keep) || keep < 1) die(`--keep: how many to keep, at least 1\n${USAGE}`);
  if (options["to"] !== undefined && typeof options["to"] !== "string") die(USAGE);
  const to = typeof options["to"] === "string" ? options["to"] : (entry.backup?.to ?? null);
  try {
    const { said } = await made(entry, { to, keep, scheduled: Boolean(options["scheduled"]) });
    for (const line of said) console.info(line.startsWith(" ") ? line : `a6g: ${line}`);
    if (to === null && !options["scheduled"])
      console.info(
        "  It's on the same disk as the team, and holds stakeholders' addresses unencrypted: keep a copy somewhere else you trust (--to, or team.json backup.to)."
      );
    return 0;
  } catch (error) {
    console.error(`a6g: ${name} wasn't backed up: ${first(error)}`);
    return 1;
  }
}

// Makes one, one at a time, and notes how it went.
async function made(entry: Whose, how: Parameters<typeof write>[1]): ReturnType<typeof write> {
  const release = await acquireSlot([join(entry.run, ".backup.lock")], { waitMin: 10, holder: "backup" });
  if (!release) throw new Error("another backup of it has been running for ten minutes");
  const before = backupRecord(entry.run);
  const record: BackupRecord = {
    startedAt: new Date().toISOString(),
    endedAt: null,
    error: null,
    good: before?.good ?? null,
    ...(before?.rehearsedAt ? { rehearsedAt: before.rehearsedAt } : {}),
  };
  writeJson(recordFile(entry.run), record);
  try {
    const done = await write(entry, how);
    const unpushed = onlyHere(entry.home);
    if (unpushed)
      done.said.push(
        `  not in it: ${unpushed} ${unpushed === 1 ? "commit" : "commits"} of the team's branch that no remote has. The code is git's to keep: push it somewhere`
      );
    writeJson(recordFile(entry.run), { ...record, endedAt: new Date().toISOString(), good: done.good, ...(unpushed ? { unpushed } : {}) });
    return done;
  } catch (error) {
    writeJson(recordFile(entry.run), { ...record, endedAt: new Date().toISOString(), error: first(error) });
    throw error;
  } finally {
    release();
  }
}

// One before something that changes the team's data (lib/upgrade.ts): the file, or an error, and then nothing is changed.
export async function backupNow(entry: Whose): Promise<string> {
  return (await made(entry, { to: entry.backup?.to ?? null, keep: entry.backup?.keep ?? BACKUPS_KEPT, scheduled: false })).good.file;
}

// --- The schedule ----------------------------------------------------------------------------------------------------

// How long one may take before it's taken for dead, and how long after a failed one the next try is.
export const DEAD_MIN = 60;
const RETRY_MIN = 60;

function startBackup(entry: RegistryEntry): void {
  const out = openSync(join(entry.run, "backup.log"), "w");
  try {
    spawn(process.execPath, [entryOf(FACTORY_ROOT), "backup", entry.name, "--scheduled"], {
      cwd: A6G_HOME,
      detached: true,
      stdio: ["ignore", out, out],
      env: { ...process.env, A6G_HANDED_OVER: "1" },
    })
      .on("error", () => {})
      .unref();
  } finally {
    closeSync(out);
  }
}

// The watchdog, each full run, on the machine that leads: starts one that's due, as a job of its own, and says when one
// failed or never ended.
export async function mindBackups(
  entry: RegistryEntry,
  {
    log,
    alert,
    once,
    start = startBackup,
    now = Date.now(),
  }: {
    log(text: string): void;
    alert(kind: string, text: string): Promise<void>;
    once(name: string, minutes: number): boolean;
    start?: (entry: RegistryEntry) => void;
    now?: number;
  }
): Promise<void> {
  if (!entry.backup || entry.worker || !entry.tasks) return;
  const since = (at: string | undefined | null): number => (at ? (now - Date.parse(at)) / 60_000 : Number.POSITIVE_INFINITY);
  const last = backupRecord(entry.run);
  if (last && last.endedAt === null && since(last.startedAt) < DEAD_MIN) return;
  const problem = last?.error ?? (last && last.endedAt === null ? "it stopped before it was done" : null);
  if (problem && once("backup-failed", 360)) {
    log(`the team's backup failed: ${problem}`);
    await alert(
      "backup-failed",
      `${entry.name} wasn't backed up: ${problem}. ${last?.good ? `The last good one is from ${last.good.at.slice(0, 16).replace("T", " ")} UTC` : "There's none yet"}; a6g backup ${entry.name} tries now.`
    );
  }
  if (since(last?.good?.at) < entry.backup.everyMin || since(last?.startedAt) < Math.min(RETRY_MIN, entry.backup.everyMin)) return;
  log("backing the team up");
  // Noted before it starts: one that dies at once is a failure the operator hears of, not one started again each run.
  writeJson(recordFile(entry.run), { ...last, startedAt: new Date(now).toISOString(), endedAt: null, error: null, good: last?.good ?? null });
  start(entry);
}

// For a6g status: null where there has never been one.
export function describeBackup(run: string, now = Date.now()): string | null {
  const last = backupRecord(run);
  if (!last) return null;
  const hours = (at: string): string => {
    const h = Math.round((now - Date.parse(at)) / 3_600_000);
    return h < 1 ? "within the hour" : h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
  };
  const good = last.good ? `backed up ${hours(last.good.at)} (${underHome(last.good.file)})` : "never backed up";
  const alone = last.unpushed ? `; ${last.unpushed} of its commits ${last.unpushed === 1 ? "was" : "were"} on no remote then, so in no backup` : "";
  return `${good}${alone}${last.error ? `; the last try failed: ${last.error}` : ""}${last.rehearsedAt ? `; a restore was rehearsed ${hours(last.rehearsedAt)}` : ""}`;
}

// --- Restoring -------------------------------------------------------------------------------------------------------

const open = (file: string): Backup => {
  if (!existsSync(file)) die(`no file ${file}`);
  try {
    return unpack(readFileSync(file));
  } catch (error) {
    die(`${file} isn't restored: ${first(error)}`);
  }
};
const seconds = (from: number): string => `${((performance.now() - from) / 1000).toFixed(1)} s`;

async function rehearse(file: string): Promise<number> {
  const from = performance.now();
  const { header, contents } = open(file);
  const place = mkdtempSync(join(tmpdir(), "a6g-rehearsal-"));
  try {
    const run = join(place, "runs", header.team);
    const store = fileStore(run, header.team);
    const dirs = { team: join(place, "checkout", ".a6g"), state: join(place, "checkout", ".a6g", "run", "state"), run };
    await putGraph(contents, store);
    await putTrail(contents, store);
    for (const group of ["team", "state", "run"] as const) putFiles(contents.files[group], dirs[group]);
    const wrong = await differences(contents, store, dirs);
    if (wrong.length) {
      console.error(`a6g: the rehearsal of ${basename(file)} differs from the backup in ${wrong.length}: ${wrong.slice(0, 10).join(", ")}`);
      return 1;
    }
    const team = loadTeam(join(place, "checkout"), { strict: false });
    console.info(
      `a6g: ${header.team}, from ${header.at.slice(0, 16).replace("T", " ")} UTC, restored into a temporary place in ${seconds(from)}: ${counted(header.counts)}${trailWords(contents)}, ${header.files} files, each held against the backup and the same.${
        team.name === header.team ? "" : ` Its team.json names ${team.name}.`
      } Nothing here was changed.`
    );
    // Against the team it's from, when that's on this machine: a6g status says when a restore was last tried.
    const entry = readRegistry(header.team);
    const kept = entry ? backupRecord(entry.run) : null;
    if (entry && kept) writeJson(recordFile(entry.run), { ...kept, rehearsedAt: new Date().toISOString() });
    return 0;
  } finally {
    rmSync(place, { recursive: true, force: true });
  }
}

// Whether a store has anything of the team's in it already.
const holdsTasks = async (store: Store): Promise<boolean> => Object.values(await (await import("../tasks/migrate.ts")).countsOf(store)).some((n) => n > 0);

export async function restore(argv: string[]): Promise<number> {
  operatorOnly("restore");
  const { positional, options } = parseArgs(argv, { booleans: ["rehearse"] });
  const file = resolve(positional[0] ?? die(RESTORE_USAGE));
  if (options["rehearse"]) return rehearse(file);
  if (typeof options["into"] !== "string") die(RESTORE_USAGE);
  const from = performance.now();
  const { header, contents } = open(file);
  const name = header.team;
  const home = existsSync(options["into"]) ? realpathSync(options["into"]) : die(`no folder ${options["into"]}: clone the team's repository there first`);
  if (!existsSync(join(home, ".git"))) die(`${home} isn't a checkout: clone the team's repository there first, on its integration branch`);
  const live = readRegistry(name);
  if (live)
    die(
      `a team named ${name} is registered here (${underHome(live.home)}), and a restore never writes over one: a6g restore ${basename(file)} --rehearse tries it, and a6g unregister ${name} takes that team off first`
    );
  const run = defaultRunDir(name);
  const state = join(home, ".a6g", "run", "state");
  // Half done by an earlier try with this same file: carried on.
  const mark = join(run, "restoring.json");
  const resume = readJson<{ sha256?: string }>(mark, {}).sha256 === header.sha256;
  const own = existsSync(teamFile(home));
  if (own && loadTeam(home, { strict: false }).name !== name)
    die(`${home} is the team ${loadTeam(home, { strict: false }).name}'s, and the backup is ${name}'s`);
  if (!resume) {
    const there = [
      ...Object.keys(contents.files.run).map((path) => join(run, path)),
      ...Object.keys(contents.files.state).map((path) => join(state, path)),
    ].find((path) => existsSync(path));
    if (there || existsSync(join(run, "tasks")))
      die(
        `something of ${name} is here already (${underHome(there ?? join(run, "tasks"))}): a restore writes over nothing. Move ${underHome(run)} and ${underHome(state)} aside first`
      );
  }
  // Every file has its place, before the first is written.
  try {
    belong(contents.files.team, join(home, ".a6g"), home);
    belong(contents.files.state, state, home);
    belong(contents.files.run, run);
  } catch (error) {
    die(`${basename(file)} isn't restored: ${first(error)}`);
  }
  // The team's own files first, when the checkout has none: they say where its tasks live.
  const differ = putFiles(contents.files.team, join(home, ".a6g"));
  const { tasks } = loadTeam(home);
  // Putting a document back isn't doing it again: the audit trail gets one entry for all of it, at the end.
  const store = await openStore({ name, tasks: { ...tasks, trail: false } }, run);
  let trail: Awaited<ReturnType<typeof putTrail>>;
  try {
    if (!resume) {
      if (await holdsTasks(store))
        die(
          `${tasks.store === "mongo" ? `the database (${tasks.database}) has ${name}'s tasks already, so there's nothing to restore them from here for: a6g register ${pathWord(home)}` : `${underHome(run)} has ${name}'s tasks already`}. Nothing was written over`
        );
      mkdirSync(run, { recursive: true });
      // What this machine knew of an earlier team's asks and approvals here isn't about the ones coming back.
      forgetTeam(run);
      writeJson(mark, { sha256: header.sha256, at: new Date().toISOString() });
    }
    await putGraph(contents, store, { resume: true });
    putFiles(contents.files.state, state);
    putFiles(contents.files.run, run);
    trail = await putTrail(contents, store, { resume });
    const { trail: _trail, ...rest } = contents;
    const wrong = await differences(trail === "put" ? contents : rest, store, { state, run });
    if (wrong.length)
      die(`${name} came back with ${wrong.length} things that aren't as the backup has them (${wrong.slice(0, 10).join(", ")}): it isn't ready to run`);
    if (tasks.trail || trail !== "none")
      await store.trail.append([
        trailEvent({
          who: OPERATOR,
          where: `machine:${machineName()}`,
          does: "backup.restored",
          target: `team ${name}`,
          detail: `from the backup made on ${header.machine} at ${header.at}, ${
            trail === "put"
              ? `with its trail up to entry ${contents.trail?.head.seq}`
              : trail === "there"
                ? "beside the trail that was here"
                : "without its trail"
          }`,
          after: header.sha256,
        }),
      ]);
  } finally {
    await store.close();
  }
  if (existsSync(privateDir(run))) chmodSync(privateDir(run), 0o700);
  rmSync(mark);
  console.info(
    [
      `a6g: ${name} is back as it was on ${header.at.slice(0, 16).replace("T", " ")} UTC, in ${seconds(from)}: ${counted(header.counts)}${trail === "put" ? trailWords(contents) : ""}, ${header.files} files, each held against the backup.`,
      own
        ? differ.length
          ? `  The checkout's own ${differ
              .map((path) => `.a6g/${path}`)
              .slice(0, 5)
              .join(
                ", "
              )} differ${differ.length === 1 ? "s" : ""} from the backup's, and ${differ.length === 1 ? "was" : "were"} left as git has ${differ.length === 1 ? "it" : "them"}.`
          : ""
        : "  Its own files in .a6g/ came from the backup: look them over and commit them.",
      isThisMachine(header.machine)
        ? ""
        : `  It was made on ${header.machine}. If that machine still runs the team, stop it there first (a6g pause ${name}): two would work on one repository.`,
      trail === "there" ? "  Its audit trail is the one that was there already, which goes on; the backup's was left." : "",
      ...contents.leftOut.map((what) => `  left out when it was made: ${what}`),
      contents.files.run["controls-trusted.jsonl"] !== undefined && !signedOnly()
        ? "  It took only signed asks where it ran, and this machine takes any: a6g connect app --signed, before it starts, if it should here too."
        : "",
      `  Never in a backup: ${NOT_IN_IT.join("; ")}.`,
      `  Next: a6g check ${pathWord(home)}, a6g register ${pathWord(home)}, then a6g start ${name}${existsSync(join(run, "paused")) ? `. It was paused, and still is until a6g resume ${name}` : ""}.`,
    ]
      .filter(Boolean)
      .join("\n")
  );
  return 0;
}
