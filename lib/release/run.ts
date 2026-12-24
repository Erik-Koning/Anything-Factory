// Running the commands of .a6g/release.json, and the secrets they're given.
//
// What code runs by itself (a preview, a rehearsal, what comes back) runs in a throwaway copy of a commit, held as a
// team's step is (lib/steps.ts): it reads nothing of the person's home and writes only in its copy. It may reach the
// network, which is what it's for. Its environment is made for it: nothing of whoever set it off, a member's shell or
// the operator's, is in it, and the only secrets are the ones its part of the file names, from the factory's sealed
// ones. Production's own commands run only from the operator's terminal (promote.ts), with their shell's environment.
//
// A preview runs a branch's code, so its script is taken from the integration branch and its secrets should open
// nothing but previews; and it never runs while production's keys are in use on this machine (keys.ts). What gets the
// real thing's secrets by itself (backup, collect) runs from the commit the operator last agreed to, by a release they
// promoted or with a6g release trust, and as release.json was then: a member who changes either after that changes
// nothing until they agree again.
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { machineSealKey, keyIdOf, keychainVault, sealPrivateKey, type Vault } from "../seal-key.ts";
import { trustedPath, withoutValue } from "../secret-set.ts";
import { keysOut, withoutSecrets } from "../secrets.ts";
import { runIn, type StepRun } from "../steps.ts";
import { attested, genuine, type Signed } from "../attest.ts";
import type { Team } from "../config.ts";
import { bindingProblem, type SealBinding, seal, type Sealed, unseal, valueProblem } from "../tasks/sealed.ts";
import { readJson, writeJson } from "../util.ts";
import { committedRelease, type HeldLimits, parseRelease, type ReleaseRules } from "./config.ts";
import { keysInTurn, withoutKeys } from "./keys.ts";

// --- Secrets ---------------------------------------------------------------------------------------------------------

// Sealed to this machine's own key, which only its Keychain holds, in the run folder no member writes in.
interface Kept {
  at: string;
  kid: string;
  sealed: Sealed;
}
const secretsFile = (run: string): string => join(run, "release-secrets.json");
const keptSecrets = (run: string): Record<string, Kept> => readJson<Record<string, Kept>>(secretsFile(run), {});
export const secretNames = (run: string): string[] => Object.keys(keptSecrets(run)).sort();
// When each was last given, so that one given again counts as a change.
export const secretsAt = (run: string, names: string[]): string[] => names.map((name) => keptSecrets(run)[name]?.at ?? "");
const bindingOf = (team: string, name: string, at: string, kid: string): SealBinding => ({ team, task: "1", destination: `release ${name}`, at, kid });

export async function keepSecret(run: string, team: string, name: string, value: string, vault: Vault = keychainVault): Promise<string | null> {
  const wrong = valueProblem(value);
  if (wrong) return wrong;
  const key = machineSealKey(vault);
  if (!key) return "this machine's Keychain didn't keep the key that seals it, so nothing was stored";
  const [at, kid] = [new Date().toISOString(), keyIdOf(key)];
  const binding = bindingOf(team, name, at, kid);
  const problem = bindingProblem(binding);
  if (problem) return problem;
  writeJson(secretsFile(run), { ...keptSecrets(run), [name]: { at, kid, sealed: await seal(key, value, binding) } satisfies Kept });
  return null;
}
export function forgetSecret(run: string, name: string): boolean {
  const { [name]: gone, ...rest } = keptSecrets(run);
  if (gone) writeJson(secretsFile(run), rest);
  return Boolean(gone);
}

// The values of the named secrets, and the names nobody has given. `shell`: the operator's own environment, looked in
// first, only ever passed by a command they run themselves.
export async function openSecrets(
  run: string,
  team: string,
  names: string[],
  { shell = null, vault = keychainVault }: { shell?: NodeJS.ProcessEnv | null; vault?: Vault } = {}
): Promise<{ values: Record<string, string>; missing: string[] }> {
  const values: Record<string, string> = {};
  const missing: string[] = [];
  const kept = keptSecrets(run);
  let key: ReturnType<typeof sealPrivateKey> | undefined;
  for (const name of names) {
    const own = shell?.[name];
    if (own) values[name] = own;
    else {
      const entry = kept[name];
      if (entry) key ??= sealPrivateKey(vault);
      try {
        if (!entry || !key) throw new Error("not kept");
        values[name] = await unseal(key, entry.sealed, bindingOf(team, name, entry.at, entry.kid));
      } catch {
        missing.push(name);
      }
    }
  }
  return { values, missing };
}
export const missingWords = (team: string, names: string[]): string =>
  `${names.join(", ")} ${names.length === 1 ? "isn't" : "aren't"} kept here: a6g release secret ${names[0]} --team ${team} (the value on standard input)`;

// What a command printed, fit to keep: with every secret it was given taken out, and whatever else looks like one.
const withoutValues = (out: string, values: Record<string, string>): string =>
  Object.values(values).reduce((text, value) => withoutValue(text, value), out);
export const cleaned = (out: string, values: Record<string, string>): string => withoutSecrets(withoutValues(out, values));

// --- What the operator agreed to -------------------------------------------------------------------------------------

type Whose = Pick<Team, "name" | "sandbox">;
export interface Agreed {
  commit: string;
  at: string;
  // release.json as it was then, whole: the commands and the secrets that go with that commit's scripts.
  file: string;
  // Whether the way back from what's live was among what they were shown, too.
  back?: boolean;
}
const agreedFile = (run: string): string => join(run, "release-agreed.json");
export function agreedTo(run: string, team: Whose): Agreed | null {
  const agreed = readJson<Signed<Partial<Agreed>> | null>(agreedFile(run), null);
  return agreed?.commit && agreed.file && genuine(team, "release", "agreed", agreed) ? (agreed as Agreed) : null;
}
export const agree = (run: string, team: Whose, commit: string, file: string, back = false): void =>
  writeJson(
    agreedFile(run),
    attested(team, "release", "agreed", { commit, at: new Date().toISOString(), file, ...(back ? { back } : {}) } satisfies Agreed)
  );

// What code runs by itself with real keys, as the operator agreed to it; or why it doesn't run.
export function agreedPart<K extends "backup" | "collect" | "production">(
  { home, run, team }: { home: string; run: string; team: Whose & Pick<Team, "branch"> },
  part: K
): { commit: string; rules: NonNullable<ReleaseRules[K]> } | { why: string } {
  const how = `a6g release trust --team ${team.name}`;
  const agreed = agreedTo(run, team);
  if (!agreed || (part === "production" && !agreed.back)) return { why: `it runs with real keys, so it waits for you to agree to its scripts: ${how}` };
  const now = committedRelease(home, team.branch)?.[part];
  const then = parseRelease(agreed.file, "what you agreed to")[part];
  if (!now) return { why: `release.json has no ${part} on ${team.branch}` };
  if (!then || JSON.stringify(now) !== JSON.stringify(then))
    return { why: `release.json's ${part} isn't what you agreed to on ${agreed.at.slice(0, 10)}, so it waits for you: ${how}` };
  return { commit: agreed.commit, rules: then };
}
// What keeps a part of the file from its turn until the operator has done something about it: their word on its scripts,
// or a secret it names. By the job that runs it (lib/handoffs.ts), with why.
export const JOB = { collect: "reading what came back", restore: "restoring a backup, for practice", rollback: "going back a version, for practice" };
export const WAITS = { collect: JOB.collect, "rehearse restore": JOB.restore } as const;
type Where = { home: string; run: string; team: Whose & Pick<Team, "branch"> };
export function needsYou(place: Where, part: "backup" | "collect"): string | null {
  const agreed = agreedPart(place, part);
  if ("why" in agreed) return agreed.why;
  const kept = secretNames(place.run);
  const missing = agreed.rules.secrets.filter((name) => !kept.includes(name));
  return missing.length ? missingWords(place.team.name, missing) : null;
}
export function waitsForYou(place: Where): Partial<Record<keyof typeof WAITS, string>> {
  let rules: ReleaseRules | null;
  try {
    rules = committedRelease(place.home, place.team.branch);
  } catch {
    // A file that doesn't hold up is said on its own (layer.ts releaseProblem).
    return {};
  }
  const why = (part: "backup" | "collect", asked: unknown): string | null => (asked ? needsYou(place, part) : null);
  const waits = { collect: why("collect", rules?.collect), "rehearse restore": why("backup", rules?.rehearse.restore) };
  return Object.fromEntries(Object.entries(waits).flatMap(([job, says]) => (says ? [[job, says]] : [])));
}
// Both, for a question that agrees to them.
export const byItself = (rules: ReleaseRules): string[] =>
  [rules.collect?.run, rules.backup?.make, rules.backup?.restore, rules.backup?.check, rules.backup?.remove].filter((c): c is string => Boolean(c));

// What the operator said yes to for the release that's under way: the job that carries it does that and nothing else,
// whatever its record or the repository says by then.
export interface Yes {
  release: string;
  commit: string;
  from: string | null;
  at: string;
  file: string;
  // The commit its commands run from, where that's one the operator trusted on this machine and not the release's own.
  scripts?: string;
}
const yesFile = (run: string): string => join(run, "release-yes.json");
export const saidYes = (run: string, team: Whose, yes: Omit<Yes, "at">): void =>
  writeJson(yesFile(run), attested(team, "release", "yes", { ...yes, at: new Date().toISOString() } satisfies Yes));
export function yesTo(run: string, team: Whose, r: { id: string; commit: string; from: string | null }): Yes | null {
  const yes = readJson<Signed<Yes> | null>(yesFile(run), null);
  return yes && genuine(team, "release", "yes", yes) && yes.release === r.id && yes.commit === r.commit && yes.from === r.from ? yes : null;
}

// --- Running ---------------------------------------------------------------------------------------------------------

// Where a held command's programs are found: this machine's own folders, never the team's checkout, nor a scratch folder
// a member could have put first (what sets code off may be a member's own command).
const SCRATCH = ["/tmp", "/private/tmp", "/var/folders", "/private/var/folders", tmpdir()];
export const heldPath = (home: string): string =>
  trustedPath(home)
    .filter((dir) => !SCRATCH.some((scratch) => dir === scratch || dir.startsWith(`${scratch}/`)) && existsSync(dir))
    .join(":") || "/usr/bin:/bin:/usr/sbin:/sbin";

export interface Held extends StepRun {
  ok: boolean;
  // What went wrong, in words, when it did.
  said: string;
}
// How long one waits for its turn (keys.ts).
const TURN_MIN = 30;
// One of the file's commands in a copy, held, with its output already cleaned. `real`: its keys are the live app's
// (backup, collect), so it waits until no preview's code runs; without it, it's a preview's, which waits for those.
export async function runHeld(
  home: string,
  copy: string,
  command: string,
  {
    limits,
    env,
    values,
    real = false,
    most,
  }: {
    limits: Pick<HeldLimits, "timeLimitMin" | "ports">;
    env: Record<string, string>;
    values: Record<string, string>;
    real?: boolean;
    most?: number;
  }
): Promise<Held> {
  const go = (turn: { stop?: AbortSignal; began?: (pid: number) => void } = {}): Promise<StepRun> =>
    runIn(
      home,
      copy,
      { run: command, network: [], timeLimitMin: limits.timeLimitMin },
      { env: { ...values, ...env }, open: true, ports: limits.ports, path: heldPath(home), ...(most ? { most } : {}), ...turn }
    );
  const none = (why: string): StepRun => ({ code: null, out: "", timedOut: false, why });
  const waited = `all the ${TURN_MIN} minutes it could wait`;
  let ran: StepRun;
  if (real) ran = (await keysInTurn(TURN_MIN, go)) ?? none(`a preview was running ${waited}`);
  else
    // One a release stopped is done over, once the release is through.
    for (const end = Date.now() + TURN_MIN * 60_000; ;) {
      let stopped = false;
      ran =
        (await withoutKeys(Math.max(0, (end - Date.now()) / 60_000), async (stop, began) => {
          const done = await go({ stop, began });
          stopped = stop.aborted;
          return done;
        })) ?? none(`production's keys were in use on this machine ${waited}`);
      if (!stopped) break;
    }
  const out = cleaned(ran.out, values);
  const last = out.trim().split("\n").slice(-3).join(" · ").slice(-400);
  const said = ran.why
    ? ran.why
    : ran.timedOut
      ? `it ran past its ${limits.timeLimitMin} minutes and was stopped`
      : ran.code === 0
        ? last
        : `exit ${ran.code}${last ? `: ${last}` : ""}`;
  // This one may be data, a thing a line: a key is taken out of its line, not the line with it.
  const own = ran.stdout === undefined ? {} : { stdout: keysOut(withoutValues(ran.stdout, values)) };
  return { ...ran, out, ...own, ok: !ran.why && !ran.timedOut && ran.code === 0, said };
}

export interface Look {
  wrong: string | null;
  // Nothing answered at all, as when this machine has no connection.
  silent: boolean;
}
// Whether an address answers well and, where `shows` is given, says it's this commit; or what's wrong. A redirect is an
// answer, as everywhere else in the factory (lib/util.ts answers).
export async function look(url: string, shows: { url: string; sha: string } | null, waitMs = 10_000): Promise<Look> {
  const ask = async (address: string): Promise<Response | string> => {
    try {
      return await fetch(address, { signal: AbortSignal.timeout(waitMs), redirect: "manual", headers: { "cache-control": "no-cache" } });
    } catch (error) {
      const cause = (error as { cause?: { code?: string } }).cause?.code;
      return `${address} ${(error as Error).name === "TimeoutError" ? `gave no answer in ${waitMs / 1000} s` : `didn't answer${cause ? ` (${cause})` : ""}`}`;
    }
  };
  const is = (wrong: string | null, silent = false): Look => ({ wrong, silent });
  const answer = await ask(url);
  if (typeof answer === "string") return is(answer, true);
  await answer.body?.cancel();
  if (answer.status >= 400) return is(`${url} answered ${answer.status}`);
  if (!shows) return is(null);
  const version = await ask(shows.url);
  if (typeof version === "string") return is(version, true);
  let words: string;
  try {
    words = (await version.text()).slice(0, 100_000);
  } catch {
    return is(`${shows.url} began to answer and stopped`, true);
  }
  return is(
    version.status < 400 && words.includes(shows.sha.slice(0, 7))
      ? null
      : `${shows.url} doesn't say it's ${shows.sha.slice(0, 9)}${version.status < 400 ? `: ${words.trim().slice(0, 60)}` : ` (${version.status})`}`
  );
}
export const answering = async (url: string, shows: { url: string; sha: string } | null, waitMs?: number): Promise<string | null> =>
  (await look(url, shows, waitMs)).wrong;
