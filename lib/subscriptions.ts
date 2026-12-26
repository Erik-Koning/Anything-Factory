// The Claude subscriptions the factory's teams run on, how much of each one's limits is used, and which one each of a
// team's roles runs on.
//
// Usage: `claude -p /usage`, whose stream-json output carries Claude Code's documented usage report (a local command:
// no model, nothing used). With what this machine used in the same week, every session's (lib/usage.ts collectHours:
// the operator's own count against the same limit), that says what a subscription's week comes to in API-equivalent
// dollars, so a budget can be a share of one (tasks/controls.ts Limits, unit "subscription"): over 100% for a team that
// runs on more than one. The weekly limit across all models is the one measured; a model's own weekly limit (Fable's,
// on some plans) is reported, not budgeted, and once it's used up the roles on that model run on Opus there until it
// resets (fallbackFor); the five-hour window counts when the report has one.
//
// Accounts: ~/.a6g/subscriptions.json, [{ name, configDir, login, email }]; with none listed, this Mac's own Claude Code
// login (~/.claude). Another account has a Claude Code config folder of its own (CLAUDE_CONFIG_DIR), as Claude Code's
// docs say to run several: one a6g adds is in ~/.a6g/logins/<name>, which no Claude Code session of the operator's signs
// in to, as any of them does to this Mac's own. A team's T3 instances run on it through T3 Code's own setting for that
// (homePath, lib/t3.ts). Each subscription keeps the Claude account it was added with (or first read on): a folder
// signed in to another since is held, closed to the teams and not read, until it's signed in to its own again or the
// operator makes the other its own (a6g subscriptions signin), so a sign-in elsewhere can't move a team's work, or its
// usage, onto another account unnoticed.
//
// Choosing: the operator's limits per subscription and across all of them (subscriptions/limits.json) close a
// subscription; one whose week or five-hour window is used up is closed until it resets, as T3 Code treats a used-up
// window. Each team's roles run on the subscriptions the operator listed for them (subscriptions/use.json), in order:
// the watchdog keeps each role on an open one (lib/steer.ts). Readings and estimates: subscriptions/state.json.
import { platform } from "./platform/index.ts";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { loadTeam } from "./config.ts";
import { isEmail, type MachineSubscription, REPORT_LIMITS, USAGE_DAYS, USAGE_FIELDS, USAGE_HOURS, type UsageBucket } from "./fleet.ts";
import { fallbackModel, familyOf, MODEL_ALIASES, modelName, modelTitle, newerThan, newerThanShortNames, onShortName, versionOf } from "./models.ts";
import { A6G_HOME, PACKAGE, readRegistry, teamsDir } from "./paths.ts";
import { modelKey } from "./prices.ts";
import { dayOf, OWN_LOGIN, round, type SubscriptionThere } from "./tasks/spend.ts";
import { modelBarred, type Route } from "./routes.ts";
import { keysOut } from "./secrets.ts";
import { modelAllowed } from "./layers.ts";
import { type AccountUsage, allTranscriptDirs, collectHours, emptyTally, type Tally, TALLY_FIELDS } from "./usage.ts";
import { inShort, readJson, writeJson } from "./util.ts";

export interface Account {
  name: string;
  // Its Claude Code config folder, or null for this Mac's own login.
  configDir: string | null;
  // Its own Claude account (its id) and the address it signs in with: the one it was added with, or its first reading's.
  login?: string | null;
  email?: string | null;
  // Claude by another way than a subscription's login (lib/routes.ts): paid by use, with no limits to read.
  route?: Route;
}

// A window of a subscription's usage: how much is used, 0 to 100, and when it resets.
export interface Window {
  percent: number;
  resetsAt: string;
}

// What an account's usage report said, and what this machine used since its week began.
export interface Reading {
  account: string;
  at: string;
  // Of the weekly limit across all models, 0 to 100.
  percent: number;
  resetsAt: string;
  // The five-hour window, when the report has one.
  session?: Window | null;
  // Limits of one model's own (Fable's), for the record, with when each resets (from readings that said).
  scoped: { model: string; percent: number; resetsAt?: string }[];
  // Extra usage, paid by the month beyond the plan's limits, when the report says.
  extra?: { enabled: boolean; limit: number | null; used: number | null; currency: string | null } | null;
  // API-equivalent dollars this machine used since the week began.
  spent: number;
  // The login the folder held (its account id) and its plan, when Claude Code's config said.
  login?: string | null;
  plan?: string | null;
}

export interface Estimate {
  at: string;
  account: string;
  dollars: number;
  plan?: string | null;
}

export interface SubscriptionState {
  readings: Record<string, Reading>;
  // One subscription's week in API-equivalent dollars, estimated from each reading that said enough.
  estimates: Estimate[];
  // The estimate in use across all of them: the median of the newest, or null before there's one. Each
  // subscription's own is weekFor's.
  week: number | null;
  // Subscriptions whose folder is signed in to another account than their own, or signed out, and since when: closed to
  // the teams. `out` names those signed out.
  held?: Record<string, string>;
  out?: string[];
  // A model's own limit Claude turned a request away at, by subscription, as its transcripts said (noteLimitHits):
  // the family, when it resets, and when it was seen. Kept beside the readings, which a later /usage report replaces
  // whole: a report that doesn't name the limit yet mustn't put a role back on a model it can't use. One that names
  // it with room to spare, well after the hit, does (overtaken).
  hits?: Record<string, LimitHitNote[]>;
  // The same of the limit across all models, by subscription: it's closed until then (gate), or until a reading taken
  // well after the hit shows room.
  usedUp?: Record<string, UsedUpNote>;
  // Subscriptions whose usage can't be read now: since when, why, and whether the operator was told.
  unread?: Record<string, { since: string; why: string; told?: boolean }>;
  // About how much of its week each of those has used, by this machine's own count (withGuess).
  guesses?: Record<string, Guess>;
}
export interface Guess extends Window {
  at: string;
}
export interface UsedUpNote {
  resetsAt: string;
  at: string;
}
export interface LimitHitNote extends UsedUpNote {
  family: string;
}
// When a hit that doesn't say when its limit resets is taken to end: Claude says again on the next turn if it hasn't.
const HIT_UNDATED_MS = 60 * 60_000;
// A hit a later reading has overtaken: the limit was reset or raised before the date the refusal gave (one was, six
// days early), and the roles would otherwise stay off their model until that date. Only a reading that names that
// model's limit, with more room than NEAR, taken this long after the hit: a report can lag a refusal, and one that
// doesn't name the limit says nothing.
const HIT_OVERTAKEN_AFTER_MS = 15 * 60_000;
const wellAfter = (hit: UsedUpNote, reading: Reading | undefined): reading is Reading =>
  !!reading && Date.parse(reading.at) - Date.parse(hit.at) >= HIT_OVERTAKEN_AFTER_MS;
const overtaken = (hit: LimitHitNote, reading: Reading | undefined): boolean =>
  wellAfter(hit, reading) && reading.scoped.some((limit) => familyOf(limit.model) === hit.family && limit.percent < 100 - NEAR);
// Whether a hit at the limit across all models still closes its subscription. The refusal doesn't say whether it was the
// week's limit or the five hours', so a reading must show room in both.
const stillUsedUp = (hit: UsedUpNote | undefined, reading: Reading | undefined, now: Date): hit is UsedUpNote =>
  !!hit && Date.parse(hit.resetsAt) > now.getTime() && !(wellAfter(hit, reading) && Math.max(reading.percent, reading.session?.percent ?? 0) < 100 - NEAR);

const usedUpWhy = (name: string): string => `${name} has used up its limit (Claude turned a request away)`;

// A subscription's limits, each in percent of its window: the share of it the factory's teams may take.
export interface SubscriptionLimit {
  weekly?: number | null;
  session?: number | null;
}

// The subscriptions a team's roles run on, in order of preference: "*" for every role, or a role's own list.
export type TeamUse = Record<string, string[]>;

// Why a role waits (with the figures of the last reading), until when, and `key`: which subscriptions are closed and
// what closed them, without the figures, so a wait that only changed by a reading isn't news.
export interface Wait {
  why: string;
  until: string | null;
  key?: string;
}

const SUBS = join(A6G_HOME, "subscriptions");
const accountsFile = join(A6G_HOME, "subscriptions.json");
const stateFile = join(SUBS, "state.json");
const limitsFile = join(SUBS, "limits.json");
const useFile = join(SUBS, "use.json");
// The folders of the subscriptions a6g adds without one of the operator's.
export const loginsDir = join(A6G_HOME, "logins");
// A reading needs this much of the week used, and this much spent, to say what a week comes to: the report gives
// whole percents, and a little use says little.
const MIN_PERCENT = 5;
const MIN_SPENT = 1;
const KEEP = 12;
// How far under its limits a subscription must be for a role to move back to it, so a reading near a limit doesn't
// move the team back and forth.
export const ROOM = 5;
// The limit across every subscription, in limits.json.
export const ALL = "all";
export const SUBSCRIPTION_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

export const accounts = (): Account[] => {
  const listed = readJson<Account[]>(accountsFile, []);
  return listed.length ? listed : [{ name: "default", configDir: null }];
};
export const setAccounts = (list: Account[]): void => writeJson(accountsFile, list);
export const subscriptionState = (): SubscriptionState => readJson<SubscriptionState>(stateFile, { readings: {}, estimates: [], week: null });
export const subscriptionLimits = (): Record<string, SubscriptionLimit> => readJson<Record<string, SubscriptionLimit>>(limitsFile, {});
export const setSubscriptionLimits = (limits: Record<string, SubscriptionLimit>): void => writeJson(limitsFile, limits);
export const teamUses = (): Record<string, TeamUse> => readJson<Record<string, TeamUse>>(useFile, {});
export const setTeamUses = (uses: Record<string, TeamUse>): void => writeJson(useFile, uses);

// Whether everything a team may run on is paid by use (lib/routes.ts): there's no subscription's week then for a budget
// to be a share of.
export function paidByUse(team: string, list = accounts()): boolean {
  const names = Object.values(teamUses()[team] ?? {}).flat();
  return names.length > 0 && names.every((name) => list.find((a) => a.name === name)?.route);
}

// An account's Claude Code config folder: its own, or this Mac's (~/.claude).
export const configDirOf = (account: Account): string => account.configDir ?? join(homedir(), ".claude");

// Every login whose transcripts a team's spend is read from, by name: each subscription listed here, and this Mac's
// own login whether or not it's listed, since a team with no list of its own runs on it.
export function loginDirs(list = accounts()): Record<string, string> {
  const dirs: Record<string, string> = Object.fromEntries(list.map((a) => [a.name, configDirOf(a)]));
  const own = join(homedir(), ".claude");
  if (!Object.values(dirs).includes(own)) dirs[Object.hasOwn(dirs, OWN_LOGIN) ? "this-mac" : OWN_LOGIN] = own;
  return dirs;
}
// The account a T3 instance's homePath runs on (none: this Mac's own login), or null when it's no account listed here.
export function accountAt(homePath: string | null | undefined, list = accounts()): string | null {
  const path = homePath?.trim() ? homePath.trim() : null;
  return list.find((a) => (path ? a.configDir === path : a.configDir === null))?.name ?? null;
}

// The login in a Claude Code config folder: its account id, plan and the address it signs in with, from Claude Code's
// own config (.claude.json, beside the folder for this Mac's own login, inside it for another). Null when it holds
// none (signed out, or an API key).
export function loginOf(account: Account): { login: string; plan: string | null; email: string | null } | null {
  const file = account.configDir ? join(account.configDir, ".claude.json") : join(homedir(), ".claude.json");
  try {
    const oauth = readJson<{ oauthAccount?: Record<string, unknown> }>(file, {}).oauthAccount;
    const login = oauth?.["accountUuid"];
    if (typeof login !== "string" || !login) return null;
    const plan = oauth?.["planDisplayName"] ?? oauth?.["organizationType"];
    const email = oauth?.["emailAddress"];
    return { login, plan: typeof plan === "string" && plan ? plan : null, email: isEmail(email) ? email : null };
  } catch {
    return null;
  }
}

// Which Claude account a subscription is: its own, or the one last read there, or the one its folder is signed in to. Null
// when none of them says.
export const accountLogin = (account: Account, state = subscriptionState(), folder = loginOf(account)): string | null =>
  account.login ?? state.readings[account.name]?.login ?? folder?.login ?? null;
// The same, as it leaves this machine: a hash, by which one subscription on two machines is known to be one.
export const loginHash = (login: string): string => createHash("sha256").update(`a6g-login:${login}`).digest("hex").slice(0, 16);

// Whether a subscription's folder is signed in to its own account, from the login there now: yes for one that has none
// kept yet.
export const onOwn = (account: Account, login: { login: string } | null): boolean => !account.login || login?.login === account.login;

// The list with each subscription's own account kept: one with none yet takes the account its folder is signed in to,
// and one signed in to its own takes the address it signs in with now. Null when nothing changed.
export function keptLogins(list: Account[], login = loginOf): Account[] | null {
  let changed = false;
  const kept = list.map((account) => {
    const found = login(account);
    if (!found || !onOwn(account, found)) return account;
    const email = found.email ?? account.email ?? null;
    if (account.login === found.login && (account.email ?? null) === email) return account;
    changed = true;
    return { ...account, login: found.login, email };
  });
  return changed ? kept : null;
}

interface ReportLimit {
  kind?: string;
  group?: string;
  percent?: number;
  resets_at?: string;
  scope?: { model?: { display_name?: string } } | null;
}
interface ReportExtra {
  is_enabled?: boolean;
  monthly_limit?: number | null;
  used_credits?: number | null;
  currency?: string | null;
}
const amount = (n: unknown): number | null => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null);

// The limits in `claude -p /usage --output-format stream-json` output: null when there's no usage report, or it has no
// rate limits (an API key, or a token without the scope to read them).
export function parseUsageReport(output: string): Pick<Reading, "percent" | "resetsAt" | "scoped" | "session" | "extra"> | null {
  for (const raw of output.split("\n")) {
    let line: { usage_report?: { rate_limits?: { limits?: ReportLimit[]; extra_usage?: ReportExtra | null } | null } };
    try {
      line = JSON.parse(raw);
    } catch {
      continue;
    }
    const limits = line.usage_report?.rate_limits?.limits;
    if (!limits) continue;
    const extra = line.usage_report?.rate_limits?.extra_usage;
    const all = limits.find((l) => l.kind === "weekly_all");
    if (typeof all?.percent !== "number" || !all.resets_at) return null;
    const session = limits.find((l) => /^(session|five_hour)$/.test(l.kind ?? "") || l.group === "session");
    return {
      percent: all.percent,
      resetsAt: new Date(all.resets_at).toISOString(),
      session:
        typeof session?.percent === "number" && session.resets_at
          ? { percent: session.percent, resetsAt: new Date(session.resets_at).toISOString() }
          : null,
      scoped: limits
        .filter((l) => l.kind === "weekly_scoped" && typeof l.percent === "number")
        .map((l) => ({
          model: l.scope?.model?.display_name ?? "a model",
          percent: l.percent ?? 0,
          ...(l.resets_at && !Number.isNaN(Date.parse(l.resets_at)) ? { resetsAt: new Date(l.resets_at).toISOString() } : {}),
        })),
      extra:
        extra && typeof extra.is_enabled === "boolean"
          ? {
              enabled: extra.is_enabled,
              limit: amount(extra.monthly_limit),
              used: amount(extra.used_credits),
              currency: typeof extra.currency === "string" && /^[A-Z]{3}$/.test(extra.currency) ? extra.currency : null,
            }
          : null,
    };
  }
  return null;
}

// Why a run of `claude -p /usage` gave no report, in a line for the log and the operator: with what it printed, less
// anything that may be a key.
const USAGE_SECONDS = 90;
export function whyUnread(run: {
  status: number | null;
  stdout: string | null;
  stderr: string | null;
  signal?: NodeJS.Signals | null;
  error?: NodeJS.ErrnoException | undefined;
}): string {
  if (run.error?.code === "ETIMEDOUT") return `claude -p /usage didn't answer within ${USAGE_SECONDS} seconds`;
  if (run.error?.code === "ENOENT") return "there's no claude on the PATH";
  if (run.error) return `claude -p /usage couldn't be run (${run.error.code ?? inShort(run.error)})`;
  const lines = (text: string | null): string[] => (text ?? "").split("\n").flatMap((line) => (line.trim() ? [line.trim()] : []));
  const results = lines(run.stdout).map((line) => {
    try {
      const { result } = JSON.parse(line) as { result?: unknown };
      return typeof result === "string" ? result.trim().replace(/\s+/g, " ") : "";
    } catch {
      return line;
    }
  });
  const last = lines(run.stderr).at(-1) ?? results.filter(Boolean).at(-1) ?? "";
  const words = keysOut(last).replace(/[\w.+=-]{16,}/g, (run) => (/\d/.test(run) && /[a-z]/i.test(run) ? "[left out]" : run));
  const ended =
    run.status === 0
      ? "gave no usage report"
      : run.status === null
        ? `was stopped${run.signal ? ` (${run.signal})` : ""}`
        : `ended with exit status ${run.status}`;
  return `claude -p /usage ${ended}, and printed ${words ? `"${words.length > 160 ? `${words.slice(0, 160)}…` : words}"` : "nothing"}`;
}

// Asks the account's Claude Code for its usage report, from a folder of the factory's own (its transcript there costs
// nothing, and belongs to no team); or why it couldn't say.
type UsageReport = Pick<Reading, "percent" | "resetsAt" | "scoped" | "session" | "extra">;
export function readUsage(account: Account): UsageReport | { why: string } {
  const run = spawnSync("claude", ["-p", "/usage", "--output-format", "stream-json", "--verbose"], {
    cwd: probeDir(),
    env: envFor(account),
    encoding: "utf8",
    timeout: USAGE_SECONDS * 1000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return (run.status === 0 && parseUsageReport(run.stdout)) || { why: whyUnread(run) };
}
const probeDir = (): string => {
  const cwd = join(SUBS, "probe");
  mkdirSync(cwd, { recursive: true });
  return cwd;
};
const envFor = (account: Account): NodeJS.ProcessEnv =>
  account.configDir ? { ...process.env, CLAUDE_CONFIG_DIR: account.configDir } : { ...process.env };

// The account's sign-in, as its Claude Code says (claude auth status): whether it's signed in, and when a sign-in to
// claude.ai ends (it can't be renewed in place, so its teams stop then unless it's signed in again). Null when it can't
// say: a login made another way (a key) is never taken for none.
export interface SignIn {
  loggedIn: boolean;
  endsAt: string | null;
}
export function signInOf(account: Account): SignIn | null {
  const run = spawnSync("claude", ["auth", "status"], {
    cwd: probeDir(),
    env: envFor(account),
    encoding: "utf8",
    timeout: 30_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const status = JSON.parse(run.stdout ?? "") as { loggedIn?: unknown; loginExpiresAt?: unknown };
    if (typeof status.loggedIn !== "boolean") return null;
    const ends = typeof status.loginExpiresAt === "string" && !Number.isNaN(Date.parse(status.loginExpiresAt)) ? status.loginExpiresAt : null;
    return { loggedIn: status.loggedIn, endsAt: ends };
  } catch {
    return null;
  }
}
// How far ahead an ending sign-in is said.
const ENDS_WARN_DAYS = 7;

// What the operator should know about a subscription, each said to them once (the watchdog sends them): that it must be
// signed in, that its usage can't be read, or that it's read again.
export interface SubscriptionAlert {
  about: "signin" | "unread" | "read";
  key: string;
  text: string;
}
// How long its usage can't be read before they hear of it: Claude Code or its service failing for a moment isn't news.
const UNREAD_MS = 60 * 60_000;

const median = (values: number[]): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? (sorted[mid] ?? null) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
};

// Folds a reading into the state: what this machine spent since that week began, and, when the reading says enough,
// an estimate of one subscription's week; the estimate in use is the median of the newest. A login other than the one
// the name was read on before drops that name's estimates: they were another account's.
export function withReading(
  state: SubscriptionState,
  account: string,
  report: Pick<Reading, "percent" | "resetsAt" | "scoped"> & Partial<Pick<Reading, "session" | "extra" | "login" | "plan">>,
  hours: Record<string, number>,
  now = new Date()
): SubscriptionState {
  const weekBegan = new Date(Date.parse(report.resetsAt) - 7 * 86_400_000).toISOString().slice(0, 13);
  const spent = round(Object.entries(hours).reduce((sum, [hour, dollars]) => (hour >= weekBegan ? sum + dollars : sum), 0));
  const reading: Reading = { account, at: now.toISOString(), ...report, spent };
  const before = state.readings[account]?.login;
  const kept = before && report.login && before !== report.login ? state.estimates.filter((e) => e.account !== account) : state.estimates;
  const estimates =
    report.percent >= MIN_PERCENT && spent >= MIN_SPENT
      ? [...kept, { at: reading.at, account, dollars: round(spent / (report.percent / 100)), plan: report.plan ?? null }].slice(-KEEP)
      : kept;
  const week = median(estimates.map((e) => e.dollars)) ?? state.week;
  return readAgain({ ...state, readings: { ...state.readings, [account]: reading }, estimates, week }, account);
}

// For a subscription whose usage can't be read: about how much of its week is used, from what this machine's sessions used
// on it (`hours`, as withReading has them) and what its week comes to. In the week it was last read in that's on top of
// the reading; once that week has reset, it's all there is. What it used elsewhere isn't in it. Nothing when it was never
// read, or nobody knows yet what its week comes to.
export function withGuess(state: SubscriptionState, account: string, hours: Record<string, number>, now = new Date()): SubscriptionState {
  const reading = state.readings[account];
  const week = weekFor(state, account);
  if (!reading || !week) return state;
  const WEEK = 7 * 86_400_000;
  let resets = Date.parse(reading.resetsAt);
  while (resets <= now.getTime()) resets += WEEK;
  const resetsAt = new Date(resets).toISOString();
  const began = new Date(resets - WEEK).toISOString().slice(0, 13);
  const spent = Object.entries(hours).reduce((sum, [hour, dollars]) => (hour >= began ? sum + dollars : sum), 0);
  const sameWeek = resets === Date.parse(reading.resetsAt);
  const percent = Math.round(sameWeek ? reading.percent + (Math.max(0, spent - reading.spent) / week) * 100 : (spent / week) * 100);
  return { ...state, guesses: { ...state.guesses, [account]: { at: now.toISOString(), percent, resetsAt } } };
}
// Without what was noted of it while it couldn't be read.
function readAgain(state: SubscriptionState, account: string): SubscriptionState {
  const { unread, guesses, ...rest } = state;
  const { [account]: _unread, ...others } = unread ?? {};
  const { [account]: _guess, ...guessed } = guesses ?? {};
  return { ...rest, ...(Object.keys(others).length ? { unread: others } : {}), ...(Object.keys(guessed).length ? { guesses: guessed } : {}) };
}

// One subscription's week in API-equivalent dollars: the median of its own estimates; else of those of subscriptions
// on the same plan; else of all of them. Null before there's one.
export function weekFor(state: SubscriptionState, account: string): number | null {
  const own = median(state.estimates.filter((e) => e.account === account).map((e) => e.dollars));
  if (own !== null) return own;
  const plan = state.readings[account]?.plan;
  const same = plan ? median(state.estimates.filter((e) => e.plan === plan).map((e) => e.dollars)) : null;
  return same ?? state.week;
}

// Every login a team's spend is read from here (loginDirs), as other machines are told of it (lib/tasks/spend.ts byLogin):
// which Claude account it is, and its week.
export function subscriptionsHere(state = subscriptionState(), list = accounts()): Record<string, SubscriptionThere> {
  return Object.fromEntries(
    Object.keys(loginDirs(list)).map((name) => {
      const login = accountLogin(list.find((a) => a.name === name) ?? { name, configDir: null }, state);
      return [name, { login: login && loginHash(login), week: weekFor(state, name) }];
    })
  );
}

// Names here on the same login, read from their folders: each pair counts the same usage twice.
export function sameLogins(list: Account[], login = loginOf): string[][] {
  const by = new Map<string, string[]>();
  for (const account of list) {
    const found = login(account)?.login;
    if (found) by.set(found, [...(by.get(found) ?? []), account.name]);
  }
  return [...by.values()].filter((names) => names.length > 1);
}

// Reads every account's usage and folds it in (the watchdog, every quarter hour, or five minutes near a limit), holds
// each one signed in to another account than its own, and keeps each one's own account. Resolves to lines for its log.
export function observeSubscriptions(now = new Date(), alerts?: SubscriptionAlert[]): string[] {
  let state = subscriptionState();
  const said: string[] = [];
  const out: string[] = [];
  const list = accounts();
  const held: Record<string, string> = {};
  for (const account of list) {
    if (account.route) continue;
    const configDir = configDirOf(account);
    const was = state.held?.[account.name];
    // No Claude Code here (or not under this home): nothing to read.
    if (!existsSync(configDir)) {
      if (was) held[account.name] = was;
      continue;
    }
    const login = loginOf(account);
    // Signed in to another account (or signed out since): that account's report isn't this one's, and its teams
    // mustn't run on it.
    if (!onOwn(account, login) && (login || was)) {
      held[account.name] = was ?? now.toISOString();
      if (!was)
        said.push(
          `${account.name} is signed in to ${login?.email ?? "another Claude account"}, not ${account.email ?? "its own"}: its teams don't run on it until it's signed in to its own again (a6g subscriptions signin ${account.name})`
        );
      continue;
    }
    if (was) said.push(`${account.name} is signed in to its own account again: its teams run on it`);
    const hours = collectHours(join(SUBS, `${account.name}.hours.json`), allTranscriptDirs(configDir), now);
    const signIn = signInOf(account);
    // Signed out: its teams can't run on it, and the operator is told what signs it in.
    if (signIn && !signIn.loggedIn) {
      held[account.name] = was ?? now.toISOString();
      out.push(account.name);
      const text = `the ${account.name} subscription is signed out of Claude: its teams don't run on it until it's signed in again (a6g subscriptions signin ${account.name})`;
      said.push(text);
      alerts?.push({ about: "signin", key: `signed-out-${account.name}-${held[account.name]}`, text });
      continue;
    }
    // Ending within the week: the operator signs it in again before then.
    if (signIn?.endsAt && Date.parse(signIn.endsAt) - now.getTime() < ENDS_WARN_DAYS * 86_400_000) {
      const when = new Date(signIn.endsAt).toLocaleString("en-CA", {
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
      const text = `the ${account.name} subscription's sign-in ends ${when}, and can't be renewed in place: sign it in again before then (a6g subscriptions signin ${account.name}), or the teams on it stop`;
      said.push(text);
      alerts?.push({ about: "signin", key: `signin-ends-${account.name}-${signIn.endsAt.slice(0, 10)}`, text });
    }
    const report = readUsage(account);
    const unread = state.unread?.[account.name];
    if ("why" in report) {
      const since = unread?.since ?? now.toISOString();
      const last = state.readings[account.name];
      // This Mac's own login may never have had a usage to report (it's on an API key), which isn't news.
      const expected = Boolean(last || account.configDir || account.login);
      const tell = Boolean(alerts) && expected && !unread?.told && now.getTime() - Date.parse(since) >= UNREAD_MS;
      said.push(`couldn't read the ${account.name} subscription's usage: ${report.why}`);
      const note = { since, why: report.why, ...(tell || unread?.told ? { told: true } : {}) };
      state = withGuess({ ...state, unread: { ...state.unread, [account.name]: note } }, account.name, hours, now);
      if (tell)
        alerts?.push({
          about: "unread",
          key: `unread-${account.name}-${since}`,
          text: `the ${account.name} subscription's usage couldn't be read for over an hour: ${report.why}. Until it can, its teams go by ${last ? `its last reading (${last.percent}% of its week, ${when(last.at)}) and what was used on ${platform.here} since` : "no reading at all, so only Claude itself stops them at a limit"}; a6g subscriptions check tries it now`,
        });
      continue;
    }
    if (unread?.told) {
      const text = `the ${account.name} subscription's usage is read again: ${report.percent}% of its week is used`;
      said.push(text);
      alerts?.push({ about: "read", key: `read-${account.name}-${unread.since}`, text });
    }
    const before = state.readings[account.name]?.login;
    if (before && login && before !== login.login)
      said.push(`the ${account.name} subscription is signed in to another account than when it was last read; its estimates start again`);
    state = withReading(state, account.name, { ...report, login: login?.login ?? null, plan: login?.plan ?? null }, hours, now);
  }
  for (const names of sameLogins(list)) said.push(`${names.join(" and ")} are the same Claude account: its usage counts once per name`);
  // One that's held or gone isn't read, which says nothing of whether it could be.
  for (const name of Object.keys({ ...state.unread, ...state.guesses }))
    if (held[name] || !list.some((a) => a.name === name)) state = readAgain(state, name);
  const { held: _held, out: _out, ...rest } = state;
  state = Object.keys(held).length ? { ...rest, held, ...(out.length ? { out } : {}) } : rest;
  mkdirSync(SUBS, { recursive: true });
  writeJson(stateFile, state);
  // Read again: the operator may have changed the list meanwhile.
  const listed = accounts();
  const kept = keptLogins(listed);
  if (kept) {
    setAccounts(kept);
    for (const account of kept)
      if (account.login && !listed.find((a) => a.name === account.name)?.login)
        said.push(`${account.name} keeps ${account.email ?? `account ${account.login.slice(0, 8)}`} as its own: signed in to another, it's held`);
  }
  return said;
}

// One subscription's week in API-equivalent dollars, as last estimated; null before there's an estimate.
export const subscriptionWeek = (): number | null => subscriptionState().week;

// --- Choosing --------------------------------------------------------------------------------------------------

// What a subscription allows now. Closed at the operator's limits for it (or across all of them), and always once its
// week or five-hour window is used up, by a reading or because Claude turned a request away, until it resets; `room` when it's ROOM points or more under every one of them.
// A reading of a window that has since reset says nothing, and no reading yet counts as open. Where its usage can't be
// read, the operator's limits on its week go by an estimate (withGuess); without one of theirs, only Claude closes it.
export interface Gate {
  open: boolean;
  // Used up (100%), not only at the operator's limit.
  exhausted: boolean;
  room: boolean;
  why: string | null;
  // When it opens again, as far as the readings say.
  until: string | null;
  // What closed it, without the figures that change with each reading: "used", "limit", "all", "budget" (the team's
  // own on it), "account" (its folder signed in to another account than its own), "model" (the team may not run the
  // role's model on it: lib/routes.ts) or "unknown" (no subscription of that name here).
  kind?: "used" | "limit" | "all" | "budget" | "account" | "model" | "unknown";
}

const OPEN: Gate = { open: true, exhausted: false, room: true, why: null, until: null };
const when = (iso: string): string => `${iso.slice(0, 16).replace("T", " ")} UTC`;

export function gate(name: string, state: SubscriptionState, limits: Record<string, SubscriptionLimit>, names: string[], now = new Date()): Gate {
  const t = now.getTime();
  const live = (window: Window | null | undefined): window is Window => !!window && Date.parse(window.resetsAt) > t;
  const reading = state.readings[name];
  const week = reading && live(reading) ? reading : null;
  const session = live(reading?.session) ? reading.session : null;
  const guessOf = (n: string): Guess | null => {
    const guess = state.guesses?.[n];
    return guess && live(guess) && guess.at > (state.readings[n]?.at ?? "") ? guess : null;
  };
  const guess = guessOf(name);
  const cap = limits[name] ?? {};
  const weeklyCap = cap.weekly ?? 100;
  const sessionCap = cap.session ?? 100;
  const closed = (why: string, until: string | null, kind: NonNullable<Gate["kind"]>): Gate => ({
    open: false,
    exhausted: kind === "used",
    room: false,
    why,
    until,
    kind,
  });
  if (state.held?.[name])
    return closed(
      state.out?.includes(name)
        ? `${name} is signed out of Claude (a6g subscriptions signin ${name})`
        : `${name} is signed in to another Claude account than its own (a6g subscriptions signin ${name})`,
      null,
      "account"
    );
  if (week && week.percent >= 100) return closed(`${name} has used its week`, week.resetsAt, "used");
  if (session && session.percent >= 100) return closed(`${name} has used its five hours`, session.resetsAt, "used");
  const hit = state.usedUp?.[name];
  if (stillUsedUp(hit, reading, now)) return closed(usedUpWhy(name), hit.resetsAt, "used");
  if (week && week.percent >= weeklyCap) return closed(`${name} is at ${week.percent}% of its week, its limit is ${weeklyCap}%`, week.resetsAt, "limit");
  if (session && session.percent >= sessionCap)
    return closed(`${name} is at ${session.percent}% of its five hours, its limit is ${sessionCap}%`, session.resetsAt, "limit");
  if (guess && cap.weekly && guess.percent >= cap.weekly)
    return closed(
      `${name} is at about ${guess.percent}% of its week, by what was used on ${platform.here} since its usage could last be read, and its limit is ${cap.weekly}%`,
      guess.resetsAt,
      "limit"
    );
  const allCap = limits[ALL]?.weekly ?? null;
  const counted = names.flatMap((n): Window[] => {
    const r = guessOf(n) ?? state.readings[n];
    return r && live(r) ? [r] : [];
  });
  const total = counted.reduce((sum, r) => sum + r.percent, 0);
  if (allCap !== null && total >= allCap)
    return closed(
      `the subscriptions together are at ${total}% of a week, their limit is ${allCap}%`,
      counted.map((r) => r.resetsAt).sort()[0] ?? null,
      "all"
    );
  if (!week && !session && !guess) return OPEN;
  const room =
    (guess?.percent ?? week?.percent ?? 0) <= weeklyCap - ROOM &&
    (session?.percent ?? 0) <= sessionCap - ROOM &&
    (allCap === null || total <= allCap - ROOM);
  return { ...OPEN, room };
}

// The subscriptions a team's role may run on, in order: its own list, else the team's, else this Mac's own login when
// it's a listed subscription. Empty: this Mac's own login, which nothing watches.
export function listFor(use: TeamUse | undefined, role: string, list = accounts()): string[] {
  const own = use?.[role] ?? use?.["*"];
  if (own?.length) return own;
  const mac = list.find((a) => a.configDir === null);
  return mac ? [mac.name] : [];
}

// The subscription a role runs on: the one it's on while that's open; else the first open one in its list. It goes
// back to one earlier in the list only when that one has room, so a reading near a limit doesn't move it back and
// forth. Null when none is open.
export function choose(list: string[], current: string | null, gateOf: (name: string) => Gate): string | null {
  const open = list.filter((name) => gateOf(name).open);
  if (current && open.includes(current)) return list.slice(0, list.indexOf(current)).find((name) => gateOf(name).open && gateOf(name).room) ?? current;
  return open[0] ?? null;
}

// Each role's subscription (null: this Mac's own login, unwatched) and, for a role none is open to, why and until
// when. `current` is what each role's instance runs on now; `closedFor` closes subscriptions for this team alone (its
// budget on one, lib/budget.ts accountClosures).
export interface Choice {
  roles: Record<string, string | null>;
  waiting: Record<string, Wait>;
  // What each subscription it looked at allows, for saying why a role moved.
  gates: Record<string, Gate>;
}
export function chooseFor(
  roles: string[],
  current: Record<string, string | null>,
  ctx: {
    use: TeamUse | undefined;
    accounts: Account[];
    state: SubscriptionState;
    limits: Record<string, SubscriptionLimit>;
    closedFor?: Record<string, string>;
    // Why one role can't run on a subscription, whatever that allows the others, and until when (barredOn).
    barred?: (role: string, name: string) => Barred | null;
    now?: Date;
  }
): Choice {
  const names = ctx.accounts.map((a) => a.name);
  const gates = new Map<string, Gate>();
  const gateOf = (name: string): Gate => {
    let g = gates.get(name);
    if (!g) {
      const closedFor = ctx.closedFor?.[name];
      g = !names.includes(name)
        ? { ...OPEN, open: false, room: false, why: `${name} isn't a subscription on ${platform.here} (a6g subscriptions add)`, kind: "unknown" }
        : closedFor
          ? { ...OPEN, open: false, room: false, why: closedFor, kind: "budget" }
          : gate(name, ctx.state, ctx.limits, names, ctx.now);
      gates.set(name, g);
    }
    return g;
  };
  const choice: Choice = { roles: {}, waiting: {}, gates: {} };
  for (const role of roles) {
    const list = listFor(ctx.use, role, ctx.accounts);
    const now = current[role] ?? null;
    const gateFor = (name: string): Gate => {
      const g = gateOf(name);
      const barred = g.open ? ctx.barred?.(role, name) : null;
      return barred ? { ...OPEN, open: false, room: false, ...barred, kind: "model" } : g;
    };
    if (!list.length) {
      choice.roles[role] = null;
      continue;
    }
    const chosen = choose(list, now, gateFor);
    if (chosen) {
      choice.roles[role] = chosen;
      continue;
    }
    // None open: it stays where it is (nothing of it starts), and waits for the first to open.
    choice.roles[role] = now;
    const shut = list.map((name) => gateFor(name));
    const until = shut.flatMap((g) => (g.until ? [g.until] : [])).sort()[0] ?? null;
    choice.waiting[role] = { why: shut.map((g) => g.why).join("; "), until, key: list.map((name, i) => `${name}:${shut[i]?.kind ?? "closed"}`).join(",") };
  }
  choice.gates = Object.fromEntries(gates);
  return choice;
}

// Which of a team's roles can't run on a subscription for the model they run on: one its route doesn't allow
// (lib/routes.ts modelBarred), or one whose own limit is used up there with nothing to run on instead: no fallback, one
// that's used up as well, or one the team's organisation doesn't allow (`allowed`, when it says).
export interface Barred {
  why: string;
  until: string | null;
}
export const barredOn =
  (
    team: string,
    models: Record<string, string | null | undefined>,
    list = accounts(),
    { state = subscriptionState(), allowed = null, now = new Date() }: { state?: SubscriptionState; allowed?: string[] | null; now?: Date } = {}
  ) =>
  (role: string, name: string): Barred | null => {
    const model = models[role];
    const why = modelBarred(name, list.find((a) => a.name === name)?.route, team, model);
    if (why) return { why, until: null };
    const own = model ? modelLimit(model, name, state, now) : null;
    if (!model || !own) return null;
    const to = fallbackModel(model);
    if (!to || (allowed && !modelAllowed(allowed, to))) return { why: usedUpWords(name, own), until: own.until };
    const other = modelLimit(to, name, state, now);
    // The first of the two to reset lets it run again.
    const until = [own.until, other?.until ?? null].filter((x) => x !== null).sort()[0] ?? null;
    return other && { why: `${usedUpWords(name, own)}, and so is its ${other.name} limit`, until };
  };
export const routeFolders = (list = accounts()): string[] => list.flatMap((a) => (a.route && a.configDir ? [a.configDir] : []));

// A role on another model than its own for now: the subscription it runs on has used up its own model's weekly limit
// (Fable's, on some plans), so it runs on that model's fallback (lib/models.ts FALLBACKS) until the limit resets, or a
// reading says it's under 100% again. The subscription stays open: its limit across all models has room.
export interface Fallback {
  // The role's own model, and the one it runs on meanwhile.
  from: string;
  model: string;
  // The subscription whose limit is used up, and when that limit resets (null: the report didn't say).
  subscription: string;
  until: string | null;
  why: string;
  // "claude-code": this Mac's Claude Code is too old for the role's own model (lib/claude-code.ts), until it's updated;
  // "organisation": the team's organisation doesn't allow the role's own model (lib/layers.ts); left out, the
  // subscription's own limit for that model is used up.
  cause?: "claude-code" | "organisation";
}

// "default's", "sales'".
export const owns = (name: string): string => `${name}'${name.endsWith("s") ? "" : "s"}`;

// A model's own limit that's used up on a subscription, by its name and when it resets (null: the report didn't say), or
// null while there's room, or for a model that has none. A used-up limit is 100%, as a used-up week is (gate); one whose reset has passed says nothing, as a window's doesn't.
// A limit Claude turned a request away at (state.hits) counts as soon as the watchdog reads it in a transcript, without
// waiting for a /usage report to say so, and until its reset or a reading that overtakes it (overtaken).
function modelLimit(model: string, subscription: string, state: SubscriptionState, now: Date): { name: string; until: string | null } | null {
  const family = familyOf(model);
  if (!family) return null;
  const reading = state.readings[subscription];
  const used = reading?.scoped.find(
    (limit) => familyOf(limit.model) === family && limit.percent >= 100 && Date.parse(limit.resetsAt ?? reading.resetsAt) > now.getTime()
  );
  if (used) return { name: used.model, until: used.resetsAt ?? null };
  const hit = (state.hits?.[subscription] ?? [])
    .filter((h) => h.family === family && Date.parse(h.resetsAt) > now.getTime() && !overtaken(h, reading))
    .sort((a, b) => b.resetsAt.localeCompare(a.resetsAt))[0];
  return hit ? { name: modelName(MODEL_ALIASES[family] ?? model), until: hit.resetsAt } : null;
}
const usedUpWords = (subscription: string, { name }: { name: string }): string => `${owns(subscription)} ${name} limit is used up`;

// The fallback for a role on `model` that runs on `subscription`, from its latest reading; null when it runs on its own.
export function fallbackFor(model: string, subscription: string | null, state: SubscriptionState, now = new Date()): Fallback | null {
  const to = fallbackModel(model);
  const limit = to && subscription ? modelLimit(model, subscription, state, now) : null;
  return to && subscription && limit ? { from: model, model: to, subscription, until: limit.until, why: usedUpWords(subscription, limit) } : null;
}

// The limit Claude turns away what runs on `model` at on a subscription now, or null while it takes it: the one across all
// models, or that model's own. For whoever starts a member before the watchdog has next steered the roles by it.
export function limitNow(subscription: string, model: string | null, state = subscriptionState(), now = new Date()): Barred | null {
  const hit = state.usedUp?.[subscription];
  if (stillUsedUp(hit, state.readings[subscription], now)) return { why: usedUpWhy(subscription), until: hit.resetsAt };
  const own = model ? modelLimit(model, subscription, state, now) : null;
  return own && { why: usedUpWords(subscription, own), until: own.until };
}

// Requests Claude turned away at a limit (lib/usage.ts LimitHit), into the subscriptions' state at once, so the roles move
// on the same watchdog run, and not after the next /usage report: at a model's own limit, those on that model to its
// fallback (fallbackFor, lib/steer.ts); at the limit across all models (`family` null), all of them to another
// subscription, or they wait (gate). A hit whose reset has passed, one a reading has overtaken, or one older than the
// newest the state has for that limit, adds nothing; spent and overtaken ones are dropped. Resolves to what was new, in
// words for the watchdog's log.
export function noteLimitHits(hits: { account: string; family: string | null; resetsAt: Date | null; at: Date }[], now = new Date()): string[] {
  if (!hits.length) return [];
  const state = subscriptionState();
  const before = structuredClone(state);
  const usedUp = Object.fromEntries(Object.entries(state.usedUp ?? {}).filter(([account, hit]) => stillUsedUp(hit, state.readings[account], now)));
  const notes: Record<string, LimitHitNote[]> = {};
  for (const [account, list] of Object.entries(state.hits ?? {})) {
    const live = list.filter((h) => Date.parse(h.resetsAt) > now.getTime() && !overtaken(h, state.readings[account]));
    if (live.length) notes[account] = live;
  }
  const said: string[] = [];
  for (const hit of hits) {
    const resetsAt = (hit.resetsAt ?? new Date(hit.at.getTime() + HIT_UNDATED_MS)).toISOString();
    if (Date.parse(resetsAt) <= now.getTime()) continue;
    if (hit.family === null) {
      const note = { resetsAt, at: hit.at.toISOString() };
      if (!stillUsedUp(note, state.readings[hit.account], now)) continue;
      const known = usedUp[hit.account];
      if (known && known.resetsAt >= resetsAt) {
        if (known.at < note.at) usedUp[hit.account] = { ...known, at: note.at };
        continue;
      }
      usedUp[hit.account] = note;
      said.push(`${owns(hit.account)} limit across all models turned a request away at ${note.at}: nothing more starts on it until ${resetsAt}`);
      continue;
    }
    if (overtaken({ family: hit.family, resetsAt, at: hit.at.toISOString() }, state.readings[hit.account])) continue;
    const list = notes[hit.account] ?? [];
    const known = list.find((h) => h.family === hit.family && h.resetsAt >= resetsAt);
    if (known) {
      // The same limit turned another request away: the note is as fresh as the latest (overtaken counts from it).
      if (known.at < hit.at.toISOString()) known.at = hit.at.toISOString();
      continue;
    }
    notes[hit.account] = [...list.filter((h) => h.family !== hit.family), { family: hit.family, resetsAt, at: hit.at.toISOString() }];
    const [own, to] = [MODEL_ALIASES[hit.family] ?? hit.family, fallbackModel(MODEL_ALIASES[hit.family] ?? hit.family)];
    said.push(
      `${owns(hit.account)} ${modelName(own)} limit turned a request away at ${hit.at.toISOString()}: ${to ? `its roles on it run on ${modelName(to)}` : `nothing that runs on ${modelName(own)} starts on it`} until ${resetsAt}`
    );
  }
  const { hits: _hits, usedUp: _usedUp, ...rest } = state;
  const next = { ...rest, ...(Object.keys(notes).length ? { hits: notes } : {}), ...(Object.keys(usedUp).length ? { usedUp } : {}) };
  // The same refusals are read at each look (lib/outages.ts): with nothing new in them, the file is left as it is.
  if (!isDeepStrictEqual(next, before)) {
    mkdirSync(SUBS, { recursive: true });
    writeJson(stateFile, next);
  }
  return said;
}

// Whether a subscription is closed or within NEAR points of one of its limits (or the limit across all), or of a model's
// own, so the watchdog reads them every five minutes rather than every quarter hour.
const NEAR = 10;
export function nearLimit(state: SubscriptionState, limits: Record<string, SubscriptionLimit>, names: string[], now = new Date()): boolean {
  const shifted = (cap: number | null | undefined): number => (cap ?? 100) - NEAR;
  const nearer: Record<string, SubscriptionLimit> = Object.fromEntries(
    [...names, ALL].map((name) => [name, { weekly: shifted(limits[name]?.weekly), session: shifted(limits[name]?.session) }])
  );
  if (limits[ALL]?.weekly == null) delete nearer[ALL];
  const t = now.getTime();
  const ownNear = (name: string): boolean => {
    const reading = state.readings[name];
    return !!reading?.scoped.some((limit) => limit.percent >= 100 - NEAR && Date.parse(limit.resetsAt ?? reading.resetsAt) > t);
  };
  return names.some((name) => !gate(name, state, nearer, names, now).open || ownNear(name));
}

// When the usage limit a team waits on resets, for a pause the operator asked to end then (lib/holds.ts keepReset).
// `waiting` is its roles no subscription is open to (lib/steer.ts): the first of them to open again says when. With
// none waiting, the readings may be behind (a limit reached between two of them), or the operator paused ahead of one,
// so it's the limit nearest its end among the subscriptions the team's roles run on (`names`), a week's or five hours',
// and a guess ("default's week, at 63%"). `at` is null when no reading says.
export function nextReset(
  names: string[],
  waiting: Record<string, Wait>,
  state: SubscriptionState,
  limits: Record<string, SubscriptionLimit>,
  now = new Date()
): { at: string | null; why: string; guess: boolean } {
  const t = now.getTime();
  const first = Object.values(waiting)
    .flatMap((wait) => (wait.until && Date.parse(wait.until) > t ? [{ at: wait.until, why: wait.why }] : []))
    .sort((a, b) => a.at.localeCompare(b.at))[0];
  if (first) return { ...first, guess: false };
  const windows = names.flatMap((name) => {
    const reading = state.readings[name];
    if (!reading) return [];
    const week = { why: `${owns(name)} week, at ${reading.percent}%`, left: (limits[name]?.weekly ?? 100) - reading.percent, at: reading.resetsAt };
    const session = reading.session
      ? [
          {
            why: `${owns(name)} five hours, at ${reading.session.percent}%`,
            left: (limits[name]?.session ?? 100) - reading.session.percent,
            at: reading.session.resetsAt,
          },
        ]
      : [];
    return [week, ...session].filter((window) => Date.parse(window.at) > t);
  });
  const nearest = windows.sort((a, b) => a.left - b.left || a.at.localeCompare(b.at))[0];
  return nearest
    ? { at: nearest.at, why: nearest.why, guess: true }
    : { at: null, why: "no reading of the team's subscriptions says when a limit resets", guess: true };
}

// A role's wait, in words: why, and until when.
export const describeWait = (wait: Wait): string => `${wait.why}${wait.until ? ` (until ${when(wait.until)})` : ""}`;

// How long a fallback lasts, in words: "until 2026-11-22 16:00 UTC", or "for now" when the report didn't say.
export const untilWords = (until: string | null): string => (until ? `until ${when(until)}` : "for now");

// A role's fallback, in words: "on Opus until 2026-11-22 16:00 UTC: sales' Fable limit is used up".
export const describeFallback = (fallback: Fallback): string => `on ${modelName(fallback.model)} ${untilWords(fallback.until)}: ${fallback.why}`;

// --- The web app's Subscriptions page ----------------------------------------------------------------------------

// A model's id as a report may carry it (lib/fleet.ts): any other is "other".
const MODEL_ID = /^[A-Za-z0-9][\w.:-]{0,79}$/;
const DAY_MS = 86_400_000;

// What an account's tallies (lib/usage.ts collectAccountUsage, by UTC hour) come to by this machine's day for the last
// USAGE_DAYS, and by hour for the last USAGE_HOURS, per model, newest first: at most `room` buckets, the oldest days
// left out first.
export function usageBuckets(tallies: Record<string, Record<string, Tally>>, now: Date, room: number): { days: UsageBucket[]; hours: UsageBucket[] } {
  const firstDay = dayOf(new Date(now.getTime() - (USAGE_DAYS - 1) * DAY_MS));
  const firstHour = new Date(now.getTime() - (USAGE_HOURS - 1) * 3_600_000).toISOString().slice(0, 13);
  const days = new Map<string, Tally>();
  const hours = new Map<string, Tally>();
  const add = (into: Map<string, Tally>, key: string, tally: Tally): void => {
    const sum = into.get(key) ?? emptyTally();
    for (const field of TALLY_FIELDS) sum[field] += tally[field];
    into.set(key, sum);
  };
  for (const [hour, models] of Object.entries(tallies)) {
    const day = dayOf(new Date(`${hour}:00:00Z`));
    for (const [model, tally] of Object.entries(models)) {
      const id = MODEL_ID.test(model) ? model : "other";
      if (day >= firstDay) add(days, `${day} ${id}`, tally);
      if (hour >= firstHour) add(hours, `${hour} ${id}`, tally);
    }
  }
  // Tokens are whole; dollars to a hundredth of a cent, which is all a page shows and keeps a report small.
  const bucket = (key: string, tally: Tally): UsageBucket => {
    const [at = "", model = ""] = key.split(" ");
    return [at, model, ...USAGE_FIELDS.map((field) => (/^(cost|fast|saved)/.test(field) ? Math.round(tally[field] * 1e4) / 1e4 : tally[field]))];
  };
  const newest = (into: Map<string, Tally>) => [...into].sort(([a], [b]) => b.localeCompare(a)).map(([key, tally]) => bucket(key, tally));
  const byHour = newest(hours).slice(0, Math.max(0, room));
  return { days: newest(days).slice(0, Math.max(0, room - byHour.length)), hours: byHour };
}

// How many sessions ran in the last day, 7, 30 and 90, from the hour each last ran in.
export function sessionCounts(sessions: Record<string, string>, now: Date): MachineSubscription["sessions"] {
  const last = Object.values(sessions);
  const since = (days: number): number => {
    const from = new Date(now.getTime() - days * DAY_MS).toISOString().slice(0, 13);
    return last.filter((hour) => hour >= from).length;
  };
  return [since(1), since(7), since(30), since(90)];
}

// Every subscription here as the machine's report carries it (lib/fleet.ts): its limits as last read (a window that
// has reset since says nothing), the operator's limits, whether it's closed to the teams, the roles of each team here
// that run on it (`on`, by name), and what it used here. Its login goes as a hash, the same on every machine, with the
// address it signs in with, so the page can say whose it is: its own account's, while its folder is signed in to another.
export function subscriptionsReport(on: Record<string, MachineSubscription["teams"]>, now = new Date()): MachineSubscription[] {
  const state = subscriptionState();
  const limits = subscriptionLimits();
  const list = accounts().slice(0, REPORT_LIMITS.subscriptions);
  const names = list.map((a) => a.name);
  const t = now.getTime();
  const live = (window: Window | null | undefined) =>
    window && Date.parse(window.resetsAt) > t ? { percent: window.percent, resetsAt: window.resetsAt } : null;
  let room: number = REPORT_LIMITS.usage;
  return list.map((account) => {
    const { name } = account;
    const reading = state.readings[name];
    const file = join(SUBS, `${name}.hours.json`);
    let usage: Partial<AccountUsage> = {};
    let counted: string | null = null;
    try {
      usage = readJson<Partial<AccountUsage>>(file, {});
      if (usage.tallies) counted = statSync(file).mtime.toISOString();
    } catch {}
    const { days, hours } = usageBuckets(usage.tallies ?? {}, now, room);
    room -= days.length + hours.length;
    const shut = gate(name, state, limits, names, now);
    const folder = loginOf(account);
    const login = accountLogin(account, state, folder);
    const week = weekFor(state, name);
    const lost = state.unread?.[name];
    return {
      name,
      login: login ? loginHash(login) : null,
      // Its own account's address; else the folder's while it's still signed in to the login last read: another
      // account's isn't sent as its.
      email: account.login ? (isEmail(account.email) ? account.email : null) : login && folder?.login === login ? folder.email : null,
      plan: reading?.plan?.slice(0, 40) ?? null,
      at: reading?.at ?? null,
      unread: lost ? { since: lost.since, why: lost.why.slice(0, 300) } : null,
      weekly: reading ? live(reading) : null,
      session: live(reading?.session),
      models: (reading?.scoped ?? [])
        .filter((m) => !m.resetsAt || Date.parse(m.resetsAt) > t)
        .slice(0, 10)
        .map((m) => ({ model: m.model.slice(0, 60), percent: m.percent, resetsAt: m.resetsAt ?? null })),
      extra: reading?.extra ?? null,
      week: week === null ? null : Math.round(week * 100) / 100,
      limits: { weekly: limits[name]?.weekly ?? null, session: limits[name]?.session ?? null },
      closed: shut.open ? null : { why: (shut.why ?? "closed").slice(0, 300), until: shut.until, exhausted: shut.exhausted },
      teams: on[name] ?? [],
      today: dayOf(now),
      days,
      hours,
      sessions: sessionCounts(usage.sessions ?? {}, now),
      counted,
    };
  });
}

// --- Newer models ------------------------------------------------------------------------------------------------

// The models the subscriptions here used in the last `days`, by id (lib/prices.ts modelKey): on which subscriptions,
// and the first hour each was used in, as far back as the tallies go. From the tallies observeSubscriptions keeps
// (lib/usage.ts collectAccountUsage).
export function modelsInUse(now = new Date(), days = 14): Record<string, { since: string; on: string[] }> {
  const from = new Date(now.getTime() - days * DAY_MS).toISOString().slice(0, 13);
  const first: Record<string, string> = {};
  const used: Record<string, { since: string; on: string[] }> = {};
  for (const { name } of accounts()) {
    let tallies: Record<string, Record<string, Tally>> = {};
    try {
      tallies = readJson<Partial<AccountUsage>>(join(SUBS, `${name}.hours.json`), {}).tallies ?? {};
    } catch {}
    for (const [hour, models] of Object.entries(tallies)) {
      for (const [model, tally] of Object.entries(models)) {
        if (!tally.requests) continue;
        const id = modelKey(model);
        if (!first[id] || hour < first[id]) first[id] = hour;
        if (hour < from) continue;
        const seen = (used[id] ??= { since: hour, on: [] });
        if (!seen.on.includes(name)) seen.on.push(name);
      }
    }
  }
  for (const [id, seen] of Object.entries(used)) seen.since = first[id] ?? seen.since;
  return used;
}

// Something that keeps a role off its family's newest model, in words. `key` says what it's about, so the watchdog
// says each once: "factory claude-fable-5-2" (this version's short name is behind a model in use here), or "team
// <name> claude-fable-5-2" (a team's roles are behind this version's short name).
export interface ModelNotice {
  key: string;
  text: string;
}

// What keeps roles off their family's newest model: a newer one in use on a subscription here than this version's
// short name for it (a release that knows it, then a6g upgrade, moves the teams); and each registered team whose roles
// on a short name run an older one than this version's (a6g upgrade moves them). A team whose team.json can't be read
// says nothing here: a6g doctor says why.
export function modelNotices(now = new Date()): ModelNotice[] {
  const inUse = modelsInUse(now);
  const notices: ModelNotice[] = [];
  for (const [family, id] of Object.entries(newerThanShortNames(Object.keys(inUse)))) {
    const own = MODEL_ALIASES[family] as string;
    const seen = inUse[id];
    notices.push({
      key: `factory ${id}`,
      text: `${modelTitle(id)} (${id}) is in use on ${seen?.on.join(", ") ?? "a subscription here"}${seen ? ` since ${seen.since.slice(0, 10)}` : ""}, but Anything Factory ${PACKAGE.version} runs ${modelName(own)} roles on ${modelTitle(own)} (${own}): a release that knows ${modelTitle(id)} moves them (a6g self-install it, then a6g upgrade <team>)`,
    });
  }
  const names = existsSync(teamsDir) ? readdirSync(teamsDir).flatMap((file) => (file.endsWith(".json") ? [file.slice(0, -5)] : [])) : [];
  for (const name of names) {
    try {
      const entry = readRegistry(name);
      if (!entry) continue;
      const team = loadTeam(entry.home, { strict: false });
      const models = entry.models ?? Object.fromEntries(Object.keys(team.roles).map((role) => [role, entry.model]));
      const behind = new Map<string, string[]>();
      for (const [role, model] of Object.entries(models)) {
        const family = versionOf(model)?.family;
        if (family && newerThan(MODEL_ALIASES[family] as string, model) && onShortName(team.raw, role))
          behind.set(modelKey(model), [...(behind.get(modelKey(model)) ?? []), role]);
      }
      for (const [old, roles] of behind) {
        const newest = MODEL_ALIASES[versionOf(old)?.family ?? ""] as string;
        notices.push({
          key: `team ${name} ${newest}`,
          text: `${name} runs its ${roles.join(", ")} on ${modelTitle(old)} (${old}), but Anything Factory ${PACKAGE.version} runs ${modelName(newest)} roles on ${modelTitle(newest)} (${newest}): a6g upgrade ${name} moves ${roles.length === 1 ? "it" : "them"}`,
        });
      }
    } catch {}
  }
  return notices;
}
