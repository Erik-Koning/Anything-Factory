// Practice, on a schedule, so the first time a backup is restored or a version taken back isn't the night it's needed.
//
// A backup is made of the live app's data and restored into a place that's made for it and thrown away, by the
// operator's own commands as they last agreed to them. It's the one time real data leaves where it lives, so it's in a
// folder only this person can read, gone when the job ends (or, if that dies, at the watchdog's next look), and a place
// that couldn't be thrown away is said at once, and tried again each hour and before the next.
//
// A version is taken back on a preview, never on the live app: the one before is put up, then the newest, then the
// first again by preview.rollback, and each is asked which commit it is.
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { attested, genuine, type Signed } from "../attest.ts";
import type { LoadedTeam } from "../config.ts";
import { messageOperator } from "../dispatcher.ts";
import { acquireSlot, sameProcess, startOf } from "../lock.ts";
import { entryOf, FACTORY_ROOT, stateDir } from "../paths.ts";
import { withCopy } from "../steps.ts";
import { git, readJson, writeJson } from "../util.ts";
import { parseRelease, type PreviewRules, type ReleaseRules } from "./config.ts";
import { at, type Place, putUp, runFor, takeDown, untilAnswers, type Went } from "./preview-jobs.ts";
import { readPreview, REHEARSAL } from "./previews.ts";
import { knownLive } from "./record.ts";
import { agreedPart, agreedTo, missingWords, openSecrets, runHeld } from "./run.ts";

// The throwaway place that may still be there, and the folder a backup was in, until that's gone: written before either
// is made.
interface Left {
  place: string;
  // False until the backup is about to be restored into it: before that there's nothing of it to take away. One from
  // before this was written down may be there.
  there?: boolean;
  folder: string | null;
  at: string;
  owner: { pid: number; started: string | null };
  // When taking it away was last begun, and whether the operator has heard that it doesn't go.
  tried?: string;
  told?: boolean;
}
type Whose = LoadedTeam;
// The only names a rehearsal gives: a command that removes is never handed another.
const PLACE = new RegExp(`^${REHEARSAL}-\\d{12}$`);
const leftFile = (home: string): string => join(stateDir(home), "rehearsals.json");
export const rehearsing = (home: string): boolean => existsSync(leftFile(home));
export const isRehearsal = (name: string): boolean => PLACE.test(name);
// As it's written, to show it or for the operator to strike it off; what acts on it asks for one the factory wrote.
export function leftShown(home: string): Left | null {
  try {
    const left = readJson<Signed<Left> | null>(leftFile(home), null);
    return left && isRehearsal(left.place ?? "") ? left : null;
  } catch {
    return null;
  }
}
export function leftOver(home: string, team: Whose): Left | null {
  const left = leftShown(home);
  return left && genuine(team, "release", "rehearsal", left) ? left : null;
}
const keepLeft = (home: string, team: Whose, left: Left | null): void =>
  left ? writeJson(leftFile(home), attested(team, "release", "rehearsal", left)) : rmSync(leftFile(home), { force: true });
// The backup itself: a folder withCopy made (lib/steps.ts), and nothing else.
function dropFolder(left: Left): void {
  if (left.folder && dirname(left.folder) === realpathSync(tmpdir()) && basename(left.folder).startsWith("a6g-step-"))
    rmSync(left.folder, { recursive: true, force: true });
}
// The operator took it away themselves.
export function forgetLeft(home: string, name: string): boolean {
  const left = leftShown(home);
  if (left?.place !== name) return false;
  dropFolder(left);
  rmSync(leftFile(home), { force: true });
  return true;
}
// One at a time makes such a place or takes one away; null while another does.
async function inTurn<T>(run: string, use: () => Promise<T>): Promise<T | null> {
  const release = await acquireSlot([join(run, ".rehearsal.lock")], { waitMin: 0, holder: "rehearsal" });
  if (!release) return null;
  try {
    return await use();
  } finally {
    release();
  }
}
const UNDER_WAY = "another rehearsal is under way";

// Called by the watchdog every minute, on any machine: a rehearsal that died, or couldn't clear up, left a copy of real
// data on this disk, or in its throwaway place, which goes now and not at the next one, a week from here. On a machine
// that doesn't lead any more too, since only it knows of the place.
const TRY_AGAIN_MS = 3_600_000;
export function mindRehearsals({ home, run, team }: Pick<Place, "home" | "run" | "team">): string[] {
  const left = leftOver(home, team);
  if (!left || sameProcess(left.owner.pid, left.owner.started)) return [];
  const [cutOff, there] = [left.folder !== null && !left.tried, left.there !== false];
  dropFolder(left);
  if (!there) keepLeft(home, team, null);
  else if (left.tried && Date.now() - Date.parse(left.tried) < TRY_AGAIN_MS) return [];
  else {
    keepLeft(home, team, { ...left, folder: null, tried: new Date().toISOString() });
    startClearing(home, run, team.name, left.place);
  }
  if (!cutOff) return [`release: taking away ${left.place}, which a rehearsal left`];
  const said = `Restoring a backup for practice was cut off at ${left.at.slice(0, 16)}. The backup it had made is deleted from this machine${there ? `, and ${left.place}, the throwaway place it may have put your data in, is being taken away: you hear if it doesn't go` : ""}.`;
  messageOperator(run, `rehearsal:${left.place}`, `# A rehearsal was cut off\n\n${said}\n`);
  return [`release: ${said}`];
}
// A job of its own (a6g release watch <place>), since the watchdog's minute doesn't wait for it.
function startClearing(home: string, run: string, team: string, place: string): void {
  mkdirSync(join(run, "releases"), { recursive: true, mode: 0o700 });
  const log = openSync(join(run, "releases", "rehearsals.log"), "a");
  const child = spawn(process.execPath, [entryOf(FACTORY_ROOT), "release", "watch", place, "--team", team], {
    cwd: home,
    detached: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, A6G_RUN: run },
  });
  closeSync(log);
  child.on("error", () => {});
  child.unref();
}

// Takes away the place one left, by the commands as they were agreed to, whatever the file says since: those made it.
// Why it couldn't, or null.
async function takeAway({ home, run, team }: Place, place: string): Promise<string | null> {
  const agreed = agreedTo(run, team);
  const rules = agreed && parseRelease(agreed.file, "what you agreed to").backup;
  if (!agreed || !rules) return `nothing you agreed to says how (a6g release trust --team ${team.name})`;
  const { values, missing } = await openSecrets(run, team.name, rules.secrets);
  if (missing.length) return missingWords(team.name, missing);
  const gone = await withCopy(home, { sha: agreed.commit, trusted: null, programs: [] }, async (copy) =>
    typeof copy === "string"
      ? runHeld(home, copy, rules.remove, { limits: rules, env: { A6G_PLACE: place, A6G_SHA: agreed.commit, A6G_BACKUP: "" }, values, real: true })
      : { ok: false, said: copy.why }
  );
  return gone.ok ? null : `backup.remove: ${gone.said}`;
}
const stillThere = (left: Left, why: string): string =>
  `${left.place} is still there, with a copy of your data in it, since ${left.at.slice(0, 16)}: ${why}`;
// Whoever calls it says why it didn't go.
const clearLeft = async (place: Place): Promise<Went> => {
  const { home, team } = place;
  const left = leftOver(home, team);
  if (!left) return { ok: true, said: "nothing is left of a rehearsal" };
  dropFolder(left);
  const why = left.there === false ? null : await takeAway(place, left.place);
  keepLeft(home, team, why === null ? null : { ...left, folder: null, tried: new Date().toISOString(), told: true });
  return why === null ? { ok: true, said: `${left.place} is taken away` } : { ok: false, why: stillThere(left, why) };
};
// What an earlier one left, taken away by the watchdog's job, or now because the operator asks. They hear once that it
// doesn't go, and it's tried again each hour.
export async function clearRehearsal(place: Place, { asked = false } = {}): Promise<Went> {
  const before = leftShown(place.home);
  const went = (await inTurn(place.run, () => clearLeft(place))) ?? { ok: false, why: UNDER_WAY };
  if (!went.ok && before && !before.told && !asked && went.why !== UNDER_WAY)
    messageOperator(
      place.run,
      `rehearsal:${before.place}:stays`,
      `# A copy of your data is still there\n\n${went.why}\n\nIt's tried again each hour. Once you've taken it away yourself: a6g release down ${before.place} --gone.\n`
    );
  return went;
}

const spent = (ms: number): string => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);
const sized = (bytes: number): string => (bytes < 1024 ** 2 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`);

export type Rehearsed = Went & {
  // For the app checklist: whether what was practised worked, whatever else went wrong. None when it was never tried.
  evidence?: { ok: boolean; what: string };
};

export const rehearseRestore = async (place: Place): Promise<Rehearsed> =>
  (await inTurn(place.run, () => restoreOne(place))) ?? { ok: false, why: UNDER_WAY };
async function restoreOne(at: Place): Promise<Rehearsed> {
  const { home, run, team } = at;
  const agreed = agreedPart({ home, run, team }, "backup");
  if ("why" in agreed) return { ok: false, why: agreed.why };
  const { rules } = agreed;
  const { values, missing } = await openSecrets(run, team.name, rules.secrets);
  if (missing.length) return { ok: false, why: missingWords(team.name, missing) };
  const cleared = await clearLeft(at);
  if (!cleared.ok) return { ok: false, why: cleared.why };
  return withCopy(home, { sha: agreed.commit, trusted: null, programs: [] }, async (copy): Promise<Rehearsed> => {
    if (typeof copy !== "string") return { ok: false, why: copy.why };
    const does = (command: string, place: string, backup = "") =>
      runHeld(home, copy, command, { limits: rules, env: { A6G_PLACE: place, A6G_SHA: agreed.commit, A6G_BACKUP: backup }, values, real: true });
    const started = Date.now();
    const place = `${REHEARSAL}-${new Date(started).toISOString().slice(0, 16).replace(/\D/g, "")}`;
    const backup = join(copy, ".tmp", "backup");
    const owner = { pid: process.pid, started: startOf(process.pid) };
    const mine: Left = { place, there: false, folder: copy, at: new Date(started).toISOString(), owner };
    keepLeft(home, team, mine);
    const wrong = await (async (): Promise<string | null> => {
      const made = await does(rules.make, "production", backup);
      if (!made.ok) return `backup.make: ${made.said}`;
      if (!existsSync(backup) || statSync(backup).size === 0) return "backup.make said it was done, and $A6G_BACKUP is empty";
      return null;
    })();
    if (wrong) {
      // Nothing was restored, so there's no place to throw away.
      keepLeft(home, team, null);
      return { ok: false, why: wrong, evidence: { ok: false, what: `no backup to restore: ${wrong}` } };
    }
    const size = sized(statSync(backup).size);
    keepLeft(home, team, { ...mine, there: true });
    const restored = await does(rules.restore, place, backup);
    const whole = restored.ok ? await does(rules.check, place) : null;
    const took = spent(Date.now() - started);
    const gone = await does(rules.remove, place);
    // The folder goes with this job; the place stays known until it's gone too.
    keepLeft(home, team, gone.ok ? null : { ...mine, there: true, tried: new Date().toISOString(), told: true });
    const problem = !restored.ok ? `backup.restore: ${restored.said}` : !whole?.ok ? `backup.check: ${whole?.said ?? ""}` : null;
    const evidence = problem
      ? { ok: false, what: `a backup of ${size} was made and couldn't be used: ${problem}` }
      : {
          ok: true,
          what: `a backup of ${size} was made and restored into a throwaway place in ${took}, by the scripts of ${agreed.commit.slice(0, 9)}: ${whole?.said || "it's whole"}`,
        };
    const stays = gone.ok ? "" : `${place} couldn't be thrown away, and has a copy of your data in it: backup.remove: ${gone.said}`;
    const why = [problem, stays].filter(Boolean).join(". And ");
    return why ? { ok: false, why, evidence } : { ok: true, said: evidence.what, evidence };
  });
}

export async function rehearseRollback(
  place: Place,
  rules: PreviewRules,
  production: ReleaseRules["production"],
  { answerMin = 3 }: { answerMin?: number } = {}
): Promise<Rehearsed> {
  const { home, team } = place;
  if (!rules.rollback || !rules.shows) return { ok: false, why: "there's no preview.rollback, or no preview.shows to see it by" };
  const newest = git(home, "rev-parse", team.branch);
  const live = knownLive(home, team)?.commit;
  // From what's next to what's live, as the real one would go; with nothing new, or nothing known, one commit back.
  let before = live && live !== newest ? live : "";
  try {
    before ||= git(home, "rev-parse", "--verify", "-q", `${newest}^1`);
  } catch {
    return { ok: false, why: `${team.branch} has one commit, so there's nothing to go back to` };
  }
  const [from, to] = [newest.slice(0, 9), before.slice(0, 9)];
  const started = Date.now();
  const wrong = await (async (): Promise<string | null> => {
    for (const sha of [before, newest]) {
      const up = await putUp(place, rules, production, { name: REHEARSAL, branch: null, task: null, cycle: null, sha }, { answerMin });
      if (!up.ok) return `${sha === before ? "the version before" : "the newest"} didn't come up: ${up.why}`;
    }
    const preview = readPreview(home, REHEARSAL);
    if (!preview?.url) return "the preview went away while it was being used";
    const ran = await runFor(place, preview, rules, rules.rollback as string, { A6G_TO_SHA: before });
    if (!ran.ok) return `preview.rollback: ${ran.said}`;
    return untilAnswers(at(preview.url, rules.health), { url: at(preview.url, rules.shows as string), sha: before }, answerMin);
  })();
  const took = spent(Date.now() - started);
  const gone = await takeDown(place, rules, REHEARSAL);
  // One that never came up says nothing of going back.
  const tried = !wrong || !wrong.includes("didn't come up");
  const evidence = wrong
    ? { ok: false, what: `a preview couldn't be taken back from ${from} to ${to}: ${wrong}` }
    : { ok: true, what: `a preview was taken from ${from} back to ${to} in ${took}, and answered well there` };
  const why = [wrong, gone.ok ? "" : `the preview it used is still up: ${gone.why}`].filter(Boolean).join(". And ");
  return why ? { ok: false, why, ...(tried ? { evidence } : {}) } : { ok: true, said: evidence.what, evidence };
}
