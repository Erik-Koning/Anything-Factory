// How a team's app reaches people: .a6g/release.json, the operator's file. Every way out is a command of the
// repository's own (scripts/preview.sh), so any host works, and one that isn't given is a thing nobody does: nothing
// here is ever guessed. The guard lets no agent write the file (Article 12). A team without one has no previews, no
// releases and nothing coming back, as ever.
//
// What each command is told, in its environment:
//   A6G_PLACE     what it acts on: "production", a preview's name, or the throwaway place of a rehearsal
//   A6G_SHA       the commit it puts there (or that's there, for a removal)
//   A6G_TO_SHA    for a rollback, the commit to go back to
//   A6G_BACKUP    for a backup and its restore, the file the backup is in
//   A6G_BRANCH, A6G_TASK, A6G_RELEASE   what it's for, where there is one
// and the secrets its part of the file names, which no member's environment ever has (lib/release/run.ts).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { TeamError } from "../config.ts";
import { everyMinutes } from "../handoffs.ts";
import { textIn } from "../inside.ts";
import { releaseFile } from "../paths.ts";
import { git, gitOk } from "../util.ts";

export const RELEASE_FILE = ".a6g/release.json";
export { releaseFile };

export interface Limits {
  timeLimitMin: number;
  // Variables the commands need, by name: their values come from the operator's shell or the factory's sealed ones.
  secrets: string[];
}
// What the factory runs by itself is held, and reaches nothing that listens on this machine but these ports.
export interface HeldLimits extends Limits {
  ports: number[];
}
export interface PreviewRules extends HeldLimits {
  make: string;
  remove: string;
  // Where one is, with {preview} for its name; null when the last address the command prints says so.
  url: string | null;
  // The path asked to see that it's up, and the one whose answer holds the commit that's there.
  health: string;
  shows: string | null;
  // How a preview goes back to the commit before (A6G_TO_SHA), which only a rehearsal asks for.
  rollback: string | null;
  most: number;
  // Whether each closed cycle has one too.
  cycle: boolean;
}
export interface Watch {
  forMin: number;
  everySec: number;
  failures: number;
  // An address that isn't the app's, to tell an app that doesn't answer from a machine with no connection.
  online: string;
}
export interface ProductionRules extends Limits {
  // What it's called, for the operator who's about to change it: its address, mostly.
  name: string;
  deploy: string;
  // An address that answers when it's well, or a command that exits 0.
  health: string;
  // An address whose answer holds the commit that's live.
  shows: string | null;
  rollback: string | null;
  // Files that change the database, as regular expressions; null for the factory's own reading of a path.
  migrations: string[] | null;
  watch: Watch;
}
export interface BackupRules extends HeldLimits {
  make: string;
  restore: string;
  // Looks at what was restored: exits 0 when it's whole, its last line saying what's there.
  check: string;
  remove: string;
}
export interface CollectRules extends HeldLimits {
  run: string;
  every: string;
}
export interface ReleaseRules {
  preview: PreviewRules | null;
  production: ProductionRules | null;
  backup: BackupRules | null;
  collect: CollectRules | null;
  // How often each is tried, or null for never.
  rehearse: { restore: string | null; rollback: string | null };
}

const NONE: ReleaseRules = { preview: null, production: null, backup: null, collect: null, rehearse: { restore: null, rollback: null } };
// Every team's members need Anthropic's address already, so asking it whether this machine is online tells nobody new.
export const WATCH: Watch = { forMin: 10, everySec: 15, failures: 3, online: "https://api.anthropic.com" };

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const VAR = /^[A-Z][A-Z0-9_]{1,80}$/;
// What a command is run with already, or what would change how it's run.
const TAKEN = /^(?:A6G_|PATH$|HOME$|TMPDIR$|LANG$|CI$|SHELL$|NODE_OPTIONS$|LD_|DYLD_|BASH_ENV$|ENV$)/;
export const isUrl = (text: string): boolean => {
  try {
    return ["http:", "https:"].includes(new URL(text).protocol);
  } catch {
    return false;
  }
};

export function resolveRelease(raw: unknown): { rules: ReleaseRules; problems: string[] } {
  const problems: string[] = [];
  const rules: ReleaseRules = { ...NONE, rehearse: { ...NONE.rehearse } };
  if (!isObject(raw)) return { rules, problems: ["release.json: an object with preview, production, backup, collect or rehearse"] };
  const known = (value: Fields, keys: string[], at: string): void => {
    for (const key of Object.keys(value))
      if (!keys.includes(key)) problems.push(`${at}${key}: not a setting (${keys.filter((k) => k !== "$schema").join(", ")})`);
  };
  known(raw, ["$schema", "preview", "production", "backup", "collect", "rehearse"], "");
  const part = (name: string, keys: string[]): Fields | null => {
    const value = raw[name];
    if (value === undefined || value === null) return null;
    if (!isObject(value)) {
      problems.push(`${name}: an object (${keys.join(", ")})`);
      return null;
    }
    known(value, keys, `${name}.`);
    return value;
  };
  // Words that must be there, and words that may be.
  const needs = (of: Fields, at: string, key: string, what: string): string => {
    const value = of[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    problems.push(`${at}.${key}: ${what}`);
    return "";
  };
  const may = (of: Fields, at: string, key: string, what: string): string | null =>
    of[key] === undefined || of[key] === null ? null : needs(of, at, key, what) || null;
  const number = (of: Fields, at: string, key: string, usual: number, most: number, whole = true): number => {
    const value = of[key];
    if (value === undefined) return usual;
    if (typeof value === "number" && value > 0 && value <= most && (!whole || Number.isInteger(value))) return value;
    problems.push(`${at}.${key}: a ${whole ? "whole " : ""}number above 0, ${most} at most`);
    return usual;
  };
  const limits = (of: Fields, at: string, usual: number): Limits => {
    const secrets = of["secrets"] ?? [];
    const good = Array.isArray(secrets) && secrets.every((name) => typeof name === "string" && VAR.test(name) && !TAKEN.test(name));
    if (!good) problems.push(`${at}.secrets: a list of variables' names, like "DEPLOY_TOKEN" (never a value)`);
    return { timeLimitMin: number(of, at, "timeLimitMin", usual, 120), secrets: good ? [...new Set(secrets as string[])] : [] };
  };
  const held = (of: Fields, at: string, usual: number): HeldLimits => {
    const ports = of["ports"] ?? [];
    const good = Array.isArray(ports) && ports.every((port) => Number.isInteger(port) && port > 0 && port < 65_536);
    if (!good) problems.push(`${at}.ports: a list of ports of this machine its commands may reach, like 5432`);
    return { ...limits(of, at, usual), ports: good ? [...new Set(ports as number[])] : [] };
  };
  const path = (value: string | null, at: string): string | null => {
    if (value === null || value.startsWith("/")) return value;
    problems.push(`${at}: a path on the preview, like "/health"`);
    return null;
  };

  const preview = part("preview", ["make", "remove", "url", "health", "shows", "rollback", "most", "cycle", "timeLimitMin", "secrets", "ports"]);
  if (preview) {
    const url = may(preview, "preview", "url", "its address, with {preview} for its name");
    if (url && (!url.includes("{preview}") || !isUrl(url.replaceAll("{preview}", "x"))))
      problems.push('preview.url: an address with {preview} in it, like "https://{preview}.example.dev" (left out: the last address the command prints)');
    if (preview["cycle"] !== undefined && typeof preview["cycle"] !== "boolean") problems.push("preview.cycle: true or false");
    rules.preview = {
      make: needs(preview, "preview", "make", "the command that puts a commit up as a preview"),
      remove: needs(preview, "preview", "remove", "the command that takes one down: without it none is made, since it would stay for good"),
      url,
      health: path(may(preview, "preview", "health", 'a path, like "/health"'), "preview.health") ?? "/",
      shows: path(may(preview, "preview", "shows", "a path whose answer holds the commit that's there"), "preview.shows"),
      rollback: may(preview, "preview", "rollback", "the command that puts a preview back to the commit before"),
      most: number(preview, "preview", "most", 3, 50),
      cycle: preview["cycle"] === true,
      ...held(preview, "preview", 15),
    };
  }

  const production = part("production", ["name", "deploy", "health", "shows", "rollback", "migrations", "watch", "timeLimitMin", "secrets"]);
  if (production) {
    const watch = isObject(production["watch"]) ? production["watch"] : {};
    if (production["watch"] !== undefined && !isObject(production["watch"]))
      problems.push("production.watch: an object (forMin, everySec, failures, online)");
    known(watch, ["forMin", "everySec", "failures", "online"], "production.watch.");
    const online = may(watch, "production.watch", "online", "an address that isn't the app's, and answers whenever this machine is online");
    if (online && !isUrl(online)) problems.push('production.watch.online: an address, like "https://example.com"');
    const shows = may(production, "production", "shows", "an address whose answer holds the commit that's live");
    if (shows && !isUrl(shows)) problems.push('production.shows: an address, like "https://app.example.com/version"');
    let migrations: string[] | null = null;
    if (production["migrations"] !== undefined) {
      const given = production["migrations"];
      const good = Array.isArray(given) && given.length > 0 && given.every((rule) => typeof rule === "string" && isPattern(rule));
      if (good) migrations = given as string[];
      else problems.push('production.migrations: a list of regular expressions over paths, like "^db/migrations/"');
    }
    rules.production = {
      name: needs(production, "production", "name", "what people call it, like \"app.example.com\": it's what you're asked about before a release"),
      deploy: needs(production, "production", "deploy", "the command that puts a commit into production"),
      health: needs(
        production,
        "production",
        "health",
        "an address that answers when it's well, or a command that exits 0: without one nothing could tell a bad release"
      ),
      shows,
      rollback: may(production, "production", "rollback", "the command that puts production back to the commit before"),
      migrations,
      watch: {
        forMin: number(watch, "production.watch", "forMin", WATCH.forMin, 1440, false),
        everySec: number(watch, "production.watch", "everySec", WATCH.everySec, 600),
        failures: number(watch, "production.watch", "failures", WATCH.failures, 100),
        online: online ?? WATCH.online,
      },
      ...limits(production, "production", 30),
    };
  }

  const backup = part("backup", ["make", "restore", "check", "remove", "timeLimitMin", "secrets", "ports"]);
  if (backup)
    rules.backup = {
      make: needs(backup, "backup", "make", "the command that writes a backup to the file $A6G_BACKUP names"),
      restore: needs(backup, "backup", "restore", "the command that restores it into the throwaway place $A6G_PLACE names, never into the live one"),
      check: needs(backup, "backup", "check", "the command that looks at what was restored, and exits 0 when it's whole"),
      remove: needs(backup, "backup", "remove", "the command that takes the throwaway place away"),
      ...held(backup, "backup", 30),
    };

  const collect = part("collect", ["run", "every", "timeLimitMin", "secrets", "ports"]);
  if (collect) {
    const every = typeof collect["every"] === "string" ? collect["every"] : "15m";
    if (!schedule(every)) problems.push('collect.every: like "15m", "6h", "day" or "week"');
    rules.collect = {
      run: needs(collect, "collect", "run", "the command that prints what came back, one JSON object a line"),
      every,
      ...held(collect, "collect", 5),
    };
  }

  const rehearse = part("rehearse", ["restore", "rollback"]);
  if (rehearse) {
    for (const what of ["restore", "rollback"] as const) {
      const every = rehearse[what];
      if (every === undefined || every === null) continue;
      if (typeof every !== "string" || !schedule(every)) problems.push(`rehearse.${what}: how often: "day", "week", or like "12h"`);
      else rules.rehearse[what] = every;
    }
    if (rules.rehearse.restore && !rules.backup) problems.push("rehearse.restore: there's no backup to restore (backup.make, restore, check, remove)");
    if (rules.rehearse.rollback && !(rules.preview?.rollback && rules.preview.shows))
      problems.push(
        "rehearse.rollback: it's rehearsed on a preview, so it needs preview.rollback, and preview.shows to see which commit came back: production's own command is never run for practice"
      );
  }
  // Made-up data stays apart from the real: what makes a preview never holds the keys to production.
  const real = new Set([...(rules.production?.secrets ?? []), ...(rules.backup?.secrets ?? [])]);
  const both = (rules.preview?.secrets ?? []).filter((name) => real.has(name));
  if (both.length) problems.push(`preview.secrets: ${both.join(", ")} is production's too: a preview gets a key of its own, for made-up data only`);
  return { rules, problems };
}
const schedule = (every: string): boolean => (everyMinutes(every) ?? 0) >= 15;
const isPattern = (source: string): boolean => {
  try {
    new RegExp(source);
    return source !== "";
  } catch {
    return false;
  }
};

// The team's file, or null without one. Throws a TeamError naming every problem.
export function loadRelease(home: string): ReleaseRules | null {
  const file = releaseFile(home);
  return existsSync(file) ? parseRelease(textIn(home, file), file) : null;
}
// The file as it's committed at `ref`. What reaches production, or runs with a key, goes by the integration branch's:
// the copy in the checkout is one any program on this machine can write over, and nobody sees it change.
export const releaseText = (home: string, ref: string): string | null =>
  gitOk(home, "cat-file", "-e", `${ref}:${RELEASE_FILE}`) ? git(home, "show", `${ref}:${RELEASE_FILE}`) : null;
export function committedRelease(home: string, ref: string): ReleaseRules | null {
  const text = releaseText(home, ref);
  return text === null ? null : parseRelease(text, `${RELEASE_FILE} at ${ref}`);
}
// Why the checkout's copy isn't what counts yet, or null when the two are one.
export function uncommitted(home: string, branch: string): string | null {
  const [here, there] = [existsSync(releaseFile(home)) ? textIn(home, releaseFile(home)).trim() : null, releaseText(home, branch)];
  if (here === there) return null;
  return there === null
    ? `${RELEASE_FILE} isn't committed on ${branch} yet, and what's committed there is what counts: commit it first`
    : `${RELEASE_FILE} in the checkout isn't the one committed on ${branch}, which is what counts: commit your change, or put it back (git diff ${branch} -- ${RELEASE_FILE})`;
}
export function parseRelease(text: string, file: string): ReleaseRules {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new TeamError(file, [`not valid JSON: ${(error as Error).message}`]);
  }
  const { rules, problems } = resolveRelease(raw);
  if (problems.length) throw new TeamError(file, problems);
  return rules;
}
