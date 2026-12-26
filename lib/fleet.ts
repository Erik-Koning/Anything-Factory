// The machines that run teams, as the web app shows them, and how a machine is linked to a person's account there.
//
// A person links a machine from its terminal (a6g connect app, lib/app.ts) with OAuth's device authorization grant
// (RFC 8628): the CLI asks the app for a code, the person signs in to the app in their browser, checks the code and
// the machine, and approves; the CLI, polling meanwhile, then gets a token that does one thing, report this machine.
// It isn't a session: it can't read anything, act as the person, or reach any other page. Every ROTATE_DAYS the app
// answers a report with a new token, and an old one used after its successor ends the link (RFC 9700 section 4.14).
// Nothing the app answers is ever an instruction: the link carries reports one way, from the machine. The watchdog
// reports at the end of every full run (every five minutes): the machine's name, the factory it runs, every team registered on
// it, those whose tasks are in files too, and how well it is (lib/machine-health.ts). The app keeps the latest report
// with the link (web/server/machines.ts) and shows it to the person who linked the machine; an admin sees every machine.
//
// Shared by the CLI and the web app: pure.
import { isSealKey, type SealKey } from "./tasks/sealed.ts";
import type { TeamState } from "./tasks/teams.ts";
import { UNSHOWN } from "./untrusted.ts";

// A machine's name, as the task graph knows it too (lib/machine.ts).
export const MACHINE_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;
// Its id, which never changes, as that file makes one, and as a store or the web app may hold it. It says which machine
// this is, and proves nothing: a team's other machines may read it.
export const MACHINE_UID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// --- The link (RFC 8628) ------------------------------------------------------------------------------------------

// Where the app answers: the CLI asks for a code, polls for its token, reports, and unlinks itself; the person
// approves on the page.
export const APP_PATHS = {
  link: "/api/machines/link",
  token: "/api/machines/token",
  report: "/api/machines/report",
  self: "/api/machines/self",
  approve: "/machines/link",
} as const;
export const CLIENT_ID = "a6g-cli";
export const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

// What the person types or checks: eight letters with no vowels and no look-alikes (RFC 8628 section 6.1), shown as
// BCDF-GHJK, typed in either case with or without the dash. 20^8 codes; each person and each address gets a few looks
// in 15 minutes (web/server/machines.ts).
export const USER_CODE_LETTERS = "BCDFGHJKLMNPQRSTVWXZ";
export const USER_CODE_LENGTH = 8;
export function normalUserCode(typed: string): string | null {
  const code = typed.toUpperCase().replace(/[\s-]+/g, "");
  return code.length === USER_CODE_LENGTH && [...code].every((c) => USER_CODE_LETTERS.includes(c)) ? code : null;
}
export const shownUserCode = (code: string): string => `${code.slice(0, 4)}-${code.slice(4)}`;

// The machine's token: 32 random bytes, base64url, after a prefix that says what it is (so a scanner can spot one).
export const MACHINE_TOKEN = /^a6gm_[A-Za-z0-9_-]{43}$/;

// How long a code waits for the person, how often the CLI may ask whether it's been approved, how long a linked
// machine that hasn't reported keeps its link, how often its token is replaced and how long the one before keeps
// working for a CLI that missed the new one, and how many machines one person may link.
export const LINK_MINUTES = 10;
export const POLL_SECONDS = 5;
export const IDLE_DAYS = 30;
export const ROTATE_DAYS = 7;
export const ROTATE_GRACE_HOURS = 24;
export const MAX_MACHINES = 10;

export interface LinkStart {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
}
export interface LinkToken {
  access_token: string;
  token_type: "Bearer";
  // Seconds it lasts without a report (it lasts as long as the machine keeps reporting).
  expires_in: number;
  // The machine as the app keeps it, and the account it's linked to, masked (m•••@example.com): shown once in the
  // terminal, never saved.
  machine: { id: string; name: string };
  account: string;
}
// A report's answer: nothing (204), or the machine's next token (200) when the one it used is due to be replaced.
export interface ReportAnswer {
  access_token?: string;
  // The public half of the key the web app signs the operator's asks with (lib/tasks/signed.ts), which the Mac keeps.
  control_key?: string;
  // That it signs every ask it makes, not only those that always were: absent from a version of it that doesn't.
  signs?: "all";
}
// RFC 8628 section 3.5: still waiting, asking too often, refused by the person, expired, or never issued (or gone).
export type LinkError = "authorization_pending" | "slow_down" | "access_denied" | "expired_token" | "invalid_request" | "invalid_grant";

// --- The report -----------------------------------------------------------------------------------------------------

export interface MachineTeam {
  name: string;
  title: string;
  // The lead runs the planner, the reviews and the merge queue (a team on one machine has it as its lead); a worker
  // runs builders that claim from the shared task graph.
  part: "lead" | "worker";
  // Where its task graph is: only a team in Mongo has pages on the web app. Null for a board on GitHub.
  store: "files" | "mongo" | null;
  // The team's checkout on this machine, under ~/ when it's in the home folder (whose path names its user).
  home: string;
  // The factory version the team runs.
  factory: string;
  state: TeamState["state"];
  // The planner's thread as T3 Code reports it, on the lead; null on a worker, or when there's none.
  planner: string | null;
  // Members at work on this machine, by role.
  members: Record<string, number>;
}

// What a machine offers to start for the web app, once its operator said so at its terminal (a6g connect app
// --projects <dir>, lib/orders.ts): the folder, the repositories in it that no team uses yet, and its subscriptions, for
// the form that asks. A machine that starts none sends nothing.
export interface MachineProjects {
  // The folder, under ~/ when it's in the home folder.
  dir: string;
  // Each repository directly inside it, by its folder's name.
  repos: string[];
  // The Claude subscriptions here, by name, with how much of each one's week is used as last read (null before).
  subscriptions: { name: string; percent: number | null }[];
  // The GitHub account its gh is signed in as (null: none), which clones, forks and makes repositories for an ask. A
  // report from a version that can't do those, or read the settings an ask may carry since, has no such key.
  github?: string | null;
  // What else of the app's this version acts on, by name (lib/tasks/start.ts READS). One it doesn't name, it would pass
  // over without a word, so the app doesn't send it.
  reads?: string[];
}

// A window of a subscription's limits: how much of it is used, 0 to 100, and when it resets.
export interface LimitWindow {
  percent: number;
  resetsAt: string | null;
}

// What a subscription used in one hour or day, on one model: [when, model, ...USAGE_FIELDS], when being the UTC hour
// ("2026-11-15T14") or the machine's own day ("2026-11-15"). A tuple, as a report carries many.
export const USAGE_FIELDS = [
  "requests",
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
  "cost",
  "costInput",
  "costOutput",
  "costCacheRead",
  "costCacheWrite",
  "fast",
  "saved",
  "unpriced",
] as const;
export type UsageField = (typeof USAGE_FIELDS)[number];
export type UsageBucket = [string, string, ...number[]];

// A Claude subscription on a machine, for the web app's Subscriptions page: its limits as last read, the operator's
// limits for the factory's teams on it, the teams on it now, and what it used on this machine, every session's (the
// operator's own too), in the API-equivalent dollars of lib/prices.ts.
export interface MachineSubscription {
  name: string;
  // Its login, as a hash: the same login on two machines is one subscription on the page. Null when it's signed out.
  login: string | null;
  // The address the login signs in with, which names it on the page: null when it's signed out or Claude Code's
  // config doesn't say; absent from a version that doesn't report it.
  email?: string | null;
  plan: string | null;
  // When its limits were last read (null: never), and those that haven't reset since.
  at: string | null;
  // Since when they couldn't be read, and why: null while they can, absent from a version that doesn't say.
  unread?: { since: string; why: string } | null;
  weekly: LimitWindow | null;
  session: LimitWindow | null;
  models: (LimitWindow & { model: string })[];
  // Extra usage, paid by the month beyond the plan's limits: whether it's on, its cap and what's used of it.
  extra: { enabled: boolean; limit: number | null; used: number | null; currency: string | null } | null;
  // One week of it in API-equivalent dollars, as estimated from its readings (null before there's one).
  week: number | null;
  // The share of its windows the factory's teams may take here (a6g subscriptions limit), and why it's closed to them
  // now, until when, and whether because it's used up.
  limits: { weekly: number | null; session: number | null };
  closed: { why: string; until: string | null; exhausted: boolean } | null;
  // The roles of each team on this machine that run on it now.
  teams: { team: string; roles: string[] }[];
  // What it used: each of the last USAGE_DAYS days (`today` is the machine's own day as it reported), the last
  // USAGE_HOURS hours, and how many sessions ran in the last day, 7, 30 and 90; when that was last counted.
  today: string;
  days: UsageBucket[];
  hours: UsageBucket[];
  sessions: [number, number, number, number];
  counted: string | null;
}
export const USAGE_DAYS = 90;
export const USAGE_HOURS = 25;

// How a machine is, as it says itself (lib/machine-health.ts gathers it): what the factory needs from it, and what
// a6g doctor last found there. Every part is what the machine saw at the time of its report.
export interface MachineHealth {
  // T3 Code: its version (null: the watchdog finds no t3), the range this factory supports, and since when it hasn't
  // answered the watchdog (null while it answers). While it doesn't, no team on the machine runs.
  t3: { version: string | null; range: string; down: string | null };
  // Claude Code: its version (null: the watchdog finds no claude), and the range this factory is tested with.
  claude: { version: string | null; range: string };
  // The watchdog: whether launchd has its job, and when its last full run began (null: never).
  watchdog: { installed: boolean; lastRun: string | null };
  // The Docker engine of each team here that needs one and isn't paused: its name (a context, or an address; null for
  // whichever a plain `docker` reaches), whether it answers, and what starts it (a Docker app, or a Colima profile;
  // null when the factory doesn't know).
  docker: MachineEngine[];
  // What a6g doctor found when it last ran here, and with which factory version: its failures and its warnings, a
  // short line each. Null before it has run.
  doctor: { at: string; version: string; fails: string[]; warns: string[] } | null;
  // What it needs before it can start a project, one by one (lib/readiness.ts); absent from a version that doesn't say.
  needs?: MachineNeed[];
}

// What a machine needs to start projects for the web app, in the order a6g setup sees to it. A report says how each
// stands, in a line of its own; what puts one right is said here, by both sides: a command never comes from a report.
// `command` is for one that's there and isn't right; `install` and `update` for one that isn't there, or is too old.
export const NEEDS = {
  factory: { label: "Factory", command: "a6g self-install" },
  claude: { label: "Claude Code", command: "claude update", install: "npm install -g @anthropic-ai/claude-code" },
  t3: { label: "T3 Code", command: "t3 service restart", install: "npm install -g t3", update: "t3 update" },
  name: { label: "Name", command: "a6g setup" },
  database: { label: "Task database", command: "a6g connect mongo" },
  link: { label: "Your account", command: "a6g connect app" },
  folder: { label: "Projects folder", command: "a6g setup" },
  watchdog: { label: "Watchdog", command: "a6g watchdog install" },
  subscription: { label: "Subscription", command: "a6g subscriptions" },
  git: { label: "Git", command: "a6g setup", install: "xcode-select --install" },
  github: { label: "GitHub", command: "gh auth login" },
  docker: { label: "Docker", command: null },
  disk: { label: "Disk", command: null },
} as const satisfies Record<string, { label: string; command: string | null } & { [fix in "install" | "update"]?: string }>;
export type NeedId = keyof typeof NEEDS;
export const NEED_IDS = Object.keys(NEEDS) as NeedId[];
// "stop": no project can start while it's so. "look": one can, and may miss it.
export interface MachineNeed {
  id: NeedId;
  level: "ready" | "look" | "stop";
  says: string;
  // What it takes, where that isn't the need's own command: to install it, to update it, or nothing that's run here.
  fix?: NeedFix;
}
const NEED_FIXES = ["install", "update", "none"] as const;
export type NeedFix = (typeof NEED_FIXES)[number];
// What's run to put one right; null when nothing is, or it's right already.
export function commandFor({ id, level, fix }: Pick<MachineNeed, "id" | "level" | "fix">): string | null {
  const need: { command: string | null; install?: string; update?: string } = NEEDS[id];
  if (level === "ready" || fix === "none") return null;
  return fix ? (need[fix] ?? null) : need.command;
}
export const inTheWay = (needs: readonly MachineNeed[] | undefined): MachineNeed[] => (needs ?? []).filter((need) => need.level === "stop");

export interface MachineEngine {
  team: string;
  engine: string | null;
  answers: boolean;
  starts: { app: string } | { colima: string } | null;
}
// The Docker apps the factory starts an engine with (lib/docker.ts DOCKER_APPS): the only ones a report may name.
export const DOCKER_APP_NAMES = ["Docker", "Rancher Desktop", "OrbStack"] as const;

// What a machine sends: the app adds when it came, and from which account's link.
export interface MachineReport {
  name: string;
  // The factory version a person runs here (a6g self-install).
  factory: string;
  teams: MachineTeam[];
  // Null from a machine whose factory version starts projects but whose operator hasn't said it may; absent from one
  // whose version doesn't know how.
  projects?: MachineProjects | null;
  // Its Claude subscriptions; absent from a version that doesn't report them.
  subscriptions?: MachineSubscription[];
  // How it is; absent from a version that doesn't say.
  health?: MachineHealth;
  // The public half of its key for the secrets the operator sets on the web app (lib/tasks/sealed.ts, lib/seal-key.ts):
  // sent by a Mac that leads a team the app shows. Null from one that leads none, or whose Keychain wouldn't keep one;
  // absent from a version that can't take secrets.
  sealKey?: SealKey | null;
}

// The most a report may hold; the app refuses a bigger one whole. `usage`: buckets across all its subscriptions;
// `findings`: doctor's lines of each kind, and `finding` the length of one.
export const REPORT_LIMITS = {
  bytes: 768 * 1024,
  teams: 100,
  members: 30,
  text: 200,
  home: 1024,
  repos: 200,
  subscriptions: 20,
  usage: 4000,
  findings: 20,
  finding: 300,
} as const;

const STATES: readonly TeamState["state"][] = ["active", "pausing", "paused", "idle", "complete"];
// A team's name as a report may give it: the shape of one in the app's URLs, which every name team.json allows fits.
const TEAM = /^[a-z][a-z0-9-]{0,62}$/;
const ROLE = /^[a-z][a-z0-9-]{0,40}$/;
const VERSION = /^[\w.+-]{1,40}$/;
const PLANNER = /^[\w-]{1,40}$/;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
// No control or format characters (bidirectional overrides, zero-width ones) or line separators (lib/untrusted.ts): a
// log could be split on them, or a page made to show text other than what it holds.
export { UNSHOWN };
// Printable text of at most `max` characters, with none of those.
const isText = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max && !UNSHOWN.test(value);

function parseTeam(value: unknown): MachineTeam | null {
  if (!isObject(value)) return null;
  const { name, title, part, store, home, factory, state, planner, members } = value;
  if (typeof name !== "string" || !TEAM.test(name)) return null;
  if (!isText(title, REPORT_LIMITS.text)) return null;
  if (part !== "lead" && part !== "worker") return null;
  if (store !== "files" && store !== "mongo" && store !== null) return null;
  if (!isText(home, REPORT_LIMITS.home) || !(home.startsWith("/") || home.startsWith("~/"))) return null;
  if (typeof factory !== "string" || !VERSION.test(factory)) return null;
  if (!STATES.includes(state as TeamState["state"])) return null;
  if (planner !== null && (typeof planner !== "string" || !PLANNER.test(planner))) return null;
  if (!isObject(members) || Object.keys(members).length > REPORT_LIMITS.members) return null;
  const counted: Record<string, number> = {};
  for (const [role, n] of Object.entries(members)) {
    if (!ROLE.test(role) || !Number.isInteger(n) || (n as number) < 0 || (n as number) > 999) return null;
    counted[role] = n as number;
  }
  return { name, title, part, store, home, factory, state: state as TeamState["state"], planner, members: counted };
}

// A repository's folder (lib/tasks/start.ts REPO_NAME) and a subscription's name (lib/subscriptions.ts).
const REPO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SUBSCRIPTION = /^[a-z0-9][a-z0-9-]{0,39}$/;
// A GitHub account's name (lib/tasks/start.ts GITHUB_LOGIN): kept here too, as SUBSCRIPTION is.
const GITHUB_ACCOUNT = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

// What a machine offers to start: undefined when it's wrong.
function parseProjects(value: unknown): MachineProjects | undefined {
  if (!isObject(value)) return undefined;
  const { dir, repos, subscriptions, github, reads } = value;
  if (!isText(dir, REPORT_LIMITS.home) || !(dir.startsWith("/") || dir.startsWith("~/"))) return undefined;
  if (!Array.isArray(repos) || repos.length > REPORT_LIMITS.repos || repos.some((repo) => typeof repo !== "string" || !REPO.test(repo))) return undefined;
  if (!Array.isArray(subscriptions) || subscriptions.length > REPORT_LIMITS.subscriptions) return undefined;
  const listed: MachineProjects["subscriptions"] = [];
  for (const sub of subscriptions) {
    if (!isObject(sub) || typeof sub["name"] !== "string" || !SUBSCRIPTION.test(sub["name"])) return undefined;
    const percent = sub["percent"];
    if (percent !== null && (typeof percent !== "number" || !Number.isFinite(percent) || percent < 0 || percent > 1000)) return undefined;
    listed.push({ name: sub["name"], percent });
  }
  if (github !== undefined && github !== null && (typeof github !== "string" || !GITHUB_ACCOUNT.test(github))) return undefined;
  // Names this app doesn't know yet are kept: only those it looks for matter to it.
  if (reads !== undefined && (!Array.isArray(reads) || reads.length > 20 || reads.some((name) => typeof name !== "string" || !SUBSCRIPTION.test(name))))
    return undefined;
  return {
    dir,
    repos: repos as string[],
    subscriptions: listed,
    ...(github === undefined ? {} : { github }),
    ...(reads === undefined ? {} : { reads: reads as string[] }),
  };
}

// A model's id as a transcript names it (lib/prices.ts modelKey), a login's hash, a plan's name and a currency.
const MODEL = /^[A-Za-z0-9][\w.:-]{0,79}$/;
const LOGIN = /^[a-f0-9]{16}$/;
// An address a login signs in with, as Claude Code's config has it: one @, nothing blank, nothing unshown.
export const isEmail = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 254 && /^[^\s@]{1,64}@[^\s@]{1,189}$/.test(value) && !UNSHOWN.test(value);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HOUR = /^\d{4}-\d{2}-\d{2}T\d{2}$/;
const isTime = (value: unknown): value is string => typeof value === "string" && value.length <= 40 && !Number.isNaN(Date.parse(value));
const isAmount = (value: unknown, max = 1e12): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max;
const orNull = <T>(value: unknown, check: (v: unknown) => v is T): T | null | undefined => (value === null ? null : check(value) ? value : undefined);

function parseWindow(value: unknown): LimitWindow | null | undefined {
  if (value === null) return null;
  if (!isObject(value) || !isAmount(value["percent"], 1000)) return undefined;
  const resetsAt = orNull(value["resetsAt"], isTime);
  return resetsAt === undefined ? undefined : { percent: value["percent"], resetsAt };
}

function parseBuckets(value: unknown, when: RegExp): UsageBucket[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const buckets: UsageBucket[] = [];
  for (const row of value) {
    if (!Array.isArray(row) || row.length !== USAGE_FIELDS.length + 2) return undefined;
    const [at, model, ...figures] = row as unknown[];
    if (typeof at !== "string" || !when.test(at) || typeof model !== "string" || !MODEL.test(model)) return undefined;
    if (!figures.every((n) => isAmount(n))) return undefined;
    buckets.push([at, model, ...(figures as number[])]);
  }
  return buckets;
}

// A machine's subscriptions: undefined when any is wrong.
function parseSubscriptions(value: unknown): MachineSubscription[] | undefined {
  if (!Array.isArray(value) || value.length > REPORT_LIMITS.subscriptions) return undefined;
  const parsed: MachineSubscription[] = [];
  let usage = 0;
  for (const sub of value) {
    if (!isObject(sub)) return undefined;
    const { name, login, email, plan, at, unread, weekly, session, models, extra, week, limits, closed, teams, today, days, hours, sessions, counted } =
      sub;
    if (typeof name !== "string" || !SUBSCRIPTION.test(name)) return undefined;
    const ownLogin = orNull(login, (v): v is string => typeof v === "string" && LOGIN.test(v));
    // An address that isn't one is left out, and the subscription still counts under its name: the address is one
    // label on the page, and a version that sends a form this one doesn't take shouldn't hide a machine's limits.
    const address = isEmail(email) ? email : null;
    // And so is why its limits couldn't be read.
    const lost = isObject(unread) && isTime(unread["since"]) && isText(unread["why"], 300) ? { since: unread["since"], why: unread["why"] } : null;
    const ownPlan = orNull(plan, (v): v is string => isText(v, 40));
    const readAt = orNull(at, isTime);
    const week7 = parseWindow(weekly);
    const five = parseWindow(session);
    if (ownLogin === undefined || ownPlan === undefined || readAt === undefined || week7 === undefined || five === undefined) return undefined;
    if (!Array.isArray(models) || models.length > 10) return undefined;
    const scoped: MachineSubscription["models"] = [];
    for (const m of models) {
      const window = isObject(m) ? parseWindow(m) : undefined;
      if (!window || !isObject(m) || !isText(m["model"], 60)) return undefined;
      scoped.push({ model: m["model"], ...window });
    }
    let paid: MachineSubscription["extra"] = null;
    if (extra !== null) {
      if (!isObject(extra) || typeof extra["enabled"] !== "boolean") return undefined;
      const limit = orNull(extra["limit"], isAmount);
      const used = orNull(extra["used"], isAmount);
      const currency = orNull(extra["currency"], (v): v is string => typeof v === "string" && /^[A-Z]{3}$/.test(v));
      if (limit === undefined || used === undefined || currency === undefined) return undefined;
      paid = { enabled: extra["enabled"], limit, used, currency };
    }
    const dollars = orNull(week, isAmount);
    if (dollars === undefined || !isObject(limits)) return undefined;
    const capWeekly = orNull(limits["weekly"], (v): v is number => isAmount(v, 100));
    const capSession = orNull(limits["session"], (v): v is number => isAmount(v, 100));
    if (capWeekly === undefined || capSession === undefined) return undefined;
    let shut: MachineSubscription["closed"] = null;
    if (closed !== null) {
      if (!isObject(closed) || !isText(closed["why"], 300) || typeof closed["exhausted"] !== "boolean") return undefined;
      const until = orNull(closed["until"], isTime);
      if (until === undefined) return undefined;
      shut = { why: closed["why"], until, exhausted: closed["exhausted"] };
    }
    if (!Array.isArray(teams) || teams.length > REPORT_LIMITS.teams) return undefined;
    const on: MachineSubscription["teams"] = [];
    for (const t of teams) {
      if (
        !isObject(t) ||
        typeof t["team"] !== "string" ||
        !TEAM.test(t["team"]) ||
        !Array.isArray(t["roles"]) ||
        t["roles"].length > REPORT_LIMITS.members
      )
        return undefined;
      if (!t["roles"].every((role) => typeof role === "string" && ROLE.test(role))) return undefined;
      on.push({ team: t["team"], roles: t["roles"] as string[] });
    }
    if (typeof today !== "string" || !DAY.test(today)) return undefined;
    const byDay = parseBuckets(days, DAY);
    const byHour = parseBuckets(hours, HOUR);
    if (!byDay || !byHour) return undefined;
    usage += byDay.length + byHour.length;
    if (usage > REPORT_LIMITS.usage) return undefined;
    if (!Array.isArray(sessions) || sessions.length !== 4 || !sessions.every((n) => Number.isInteger(n) && isAmount(n, 1e7))) return undefined;
    const countedAt = orNull(counted, isTime);
    if (countedAt === undefined) return undefined;
    parsed.push({
      name,
      login: ownLogin,
      email: address,
      plan: ownPlan,
      at: readAt,
      ...(unread === undefined ? {} : { unread: lost }),
      weekly: week7,
      session: five,
      models: scoped,
      extra: paid,
      week: dollars,
      limits: { weekly: capWeekly, session: capSession },
      closed: shut,
      teams: on,
      today,
      days: byDay,
      hours: byHour,
      sessions: sessions as MachineSubscription["sessions"],
      counted: countedAt,
    });
  }
  return parsed;
}

// A version as T3 Code and Claude Code print theirs, and a range of them as package.json's a6g settings have it
// (">=0.1.4 <0.2.0"): up to four comparators.
const SEMVER = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const RANGE = /^(?:>=|<=|>|<|=)?\d{1,6}\.\d{1,6}\.\d{1,6}(?: (?:>=|<=|>|<|=)?\d{1,6}\.\d{1,6}\.\d{1,6}){0,3}$/;
const COLIMA_PROFILE = /^[A-Za-z0-9._-]{1,40}$/;
const isFindings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length <= REPORT_LIMITS.findings && value.every((line) => isText(line, REPORT_LIMITS.finding));

// How the machine is: undefined when any part is wrong.
function parseHealth(value: unknown): MachineHealth | undefined {
  if (!isObject(value)) return undefined;
  const { t3, claude, watchdog, docker, doctor } = value;
  if (!isObject(t3) || !isObject(claude) || !isObject(watchdog)) return undefined;
  const version = (v: unknown): string | null | undefined => orNull(v, (s): s is string => typeof s === "string" && SEMVER.test(s));
  const range = (v: unknown): v is string => typeof v === "string" && RANGE.test(v);
  const t3Version = version(t3["version"]);
  const down = orNull(t3["down"], isTime);
  const claudeVersion = version(claude["version"]);
  const lastRun = orNull(watchdog["lastRun"], isTime);
  if (t3Version === undefined || down === undefined || !range(t3["range"])) return undefined;
  if (claudeVersion === undefined || !range(claude["range"])) return undefined;
  if (typeof watchdog["installed"] !== "boolean" || lastRun === undefined) return undefined;
  if (!Array.isArray(docker) || docker.length > REPORT_LIMITS.teams) return undefined;
  const engines: MachineEngine[] = [];
  for (const each of docker) {
    if (!isObject(each) || typeof each["team"] !== "string" || !TEAM.test(each["team"]) || typeof each["answers"] !== "boolean") return undefined;
    // A context's name or an engine's address: no spaces, nothing an email could make a sentence or a link of.
    const engine = orNull(each["engine"], (v): v is string => isText(v, REPORT_LIMITS.text) && /^[\w.:/@+-]{1,200}$/.test(v) && !/^https?:/i.test(v));
    if (engine === undefined) return undefined;
    const starts = each["starts"];
    let how: MachineEngine["starts"] = null;
    if (starts !== null) {
      if (!isObject(starts)) return undefined;
      if (typeof starts["app"] === "string" && (DOCKER_APP_NAMES as readonly string[]).includes(starts["app"])) how = { app: starts["app"] };
      else if (typeof starts["colima"] === "string" && COLIMA_PROFILE.test(starts["colima"])) how = { colima: starts["colima"] };
      else return undefined;
    }
    engines.push({ team: each["team"], engine, answers: each["answers"], starts: how });
  }
  let found: MachineHealth["doctor"] = null;
  if (doctor !== null) {
    if (!isObject(doctor) || !isTime(doctor["at"]) || typeof doctor["version"] !== "string" || !VERSION.test(doctor["version"])) return undefined;
    if (!isFindings(doctor["fails"]) || !isFindings(doctor["warns"])) return undefined;
    found = { at: doctor["at"], version: doctor["version"], fails: doctor["fails"], warns: doctor["warns"] };
  }
  const needs = value["needs"] === undefined ? undefined : parseNeeds(value["needs"]);
  return {
    t3: { version: t3Version, range: t3["range"] as string, down },
    claude: { version: claudeVersion, range: claude["range"] as string },
    watchdog: { installed: watchdog["installed"], lastRun },
    docker: engines,
    doctor: found,
    ...(needs ? { needs } : {}),
  };
}

// Each need it says, once. One this version doesn't know (a newer factory's) is passed over; a list that's wrong in any
// other way is no list, and the rest of the health still counts.
function parseNeeds(value: unknown): MachineNeed[] | undefined {
  if (!Array.isArray(value) || value.length > 50) return undefined;
  const needs: MachineNeed[] = [];
  for (const each of value) {
    if (!isObject(each) || typeof each["id"] !== "string") return undefined;
    const { id, level, says, fix } = each;
    if (!isText(says, REPORT_LIMITS.finding) || (level !== "ready" && level !== "look" && level !== "stop")) return undefined;
    if (!Object.hasOwn(NEEDS, id as string)) continue;
    if (needs.some((need) => need.id === id)) return undefined;
    needs.push({ id: id as NeedId, level, says, ...(NEED_FIXES.includes(fix as NeedFix) ? { fix: fix as NeedFix } : {}) });
  }
  return needs;
}

// The report in `body`, rebuilt from the fields it may have (anything else is dropped), or null when any is wrong. Its
// subscriptions only are dropped when they're wrong: they're for one page, and the rest still says the machine is up.
// So is its health: a machine whose word on that can't be read is still up, and says so. So is a key for secrets that
// isn't exactly one (sealed.ts isSealKey): the web app then seals nothing to the machine.
export function parseReport(body: unknown): MachineReport | null {
  if (!isObject(body)) return null;
  const { name, factory, teams, projects, subscriptions, health, sealKey } = body;
  if (typeof name !== "string" || !MACHINE_NAME.test(name)) return null;
  if (typeof factory !== "string" || !VERSION.test(factory)) return null;
  if (!Array.isArray(teams) || teams.length > REPORT_LIMITS.teams) return null;
  const parsed = teams.map(parseTeam);
  if (parsed.some((team) => team === null)) return null;
  const offered = projects === undefined || projects === null ? null : parseProjects(projects);
  if (offered === undefined) return null;
  const subs = subscriptions === undefined ? undefined : parseSubscriptions(subscriptions);
  const well = health === undefined ? undefined : parseHealth(health);
  return {
    name,
    factory,
    teams: parsed as MachineTeam[],
    ...(projects === undefined ? {} : { projects: offered }),
    ...(subs === undefined ? {} : { subscriptions: subs }),
    ...(well === undefined ? {} : { health: well }),
    ...(sealKey === undefined ? {} : { sealKey: isSealKey(sealKey) ? { kty: sealKey.kty, crv: sealKey.crv, x: sealKey.x, y: sealKey.y } : null }),
  };
}

// --- Reading reports ------------------------------------------------------------------------------------------------

// A machine reports every five minutes; one not heard from for three of them is offline (asleep, off, or its
// watchdog stopped).
export const ONLINE_MIN = 15;
export const online = (machine: { at: string | null }, now = Date.now()): boolean =>
  machine.at !== null && now - Date.parse(machine.at) < ONLINE_MIN * 60_000;

// Where a version stands against a range the factory supports (">=0.1.4 <0.2.0"): "older" when it fails a lower
// bound, "newer" when it fails an upper one, null when every comparator holds (or the range can't be read).
export function outOfRange(version: string, range: string): "older" | "newer" | null {
  const parts = (v: string) => v.split(".").map(Number);
  const compare = (a: number[], b: number[]): number => {
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (a[i] ?? 0) - (b[i] ?? 0);
    return 0;
  };
  for (const comparator of range.split(/\s+/)) {
    const [, op = "=", bound] = /^(>=|<=|>|<|=)?(\d+\.\d+\.\d+)$/.exec(comparator) ?? [];
    if (!bound) return null;
    const c = compare(parts(version), parts(bound));
    if ((op === ">=" && c < 0) || (op === ">" && c <= 0) || (op === "=" && c < 0)) return "older";
    if ((op === "<" && c >= 0) || (op === "<=" && c > 0) || (op === "=" && c > 0)) return "newer";
  }
  return null;
}

// The machines `team` runs on, its lead first.
export const machinesRunning = <M extends { name: string; teams: readonly MachineTeam[] }>(
  machines: readonly M[],
  team: string
): { machine: M; part: MachineTeam["part"] }[] =>
  machines
    .flatMap((machine) => machine.teams.filter((t) => t.name === team).map(({ part }) => ({ machine, part })))
    .sort((a, b) => Number(a.part === "worker") - Number(b.part === "worker") || a.machine.name.localeCompare(b.machine.name));
