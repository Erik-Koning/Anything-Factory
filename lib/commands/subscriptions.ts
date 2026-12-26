// a6g subscriptions [check | add <name> … | signin <name> … | remove <name> | use <team> … | limit <name|all> …]: the
// Claude subscriptions the teams run on (lib/subscriptions.ts), what each one's usage report last said, what one
// subscription's week comes to in API-equivalent dollars (which a budget in percent is a share of), which teams run on
// each, and the operator's limits. The operator's: an agent never changes them.
//
//   add <name> [--config-dir <dir>]               a subscription, in a folder of a6g's (~/.a6g/logins/<name>) signed
//                                                 in from here, or of the operator's; it keeps the account it's on
//   signin <name> [--switch]                      signs its folder in to its own account again; --switch makes the
//                                                 account it's signed in to its own
//   use <team> <name>[,<name>…] [--role <role>]   the subscriptions the team (or one role) runs on, in order: it moves
//                                                 to the next when one closes (lib/steer.ts); --clear forgets them
//   limit <name|all> [--weekly <n>%] [--session <n>%]
//                                                 how much of a subscription the teams may use; "all" limits the
//                                                 subscriptions' weekly percentages added up; 0 removes a limit
//   token <name>                                  the login members in containers run it on (team.json sandbox), from
//                                                 claude setup-token, on standard input or asked for; --clear forgets it.
//                                                 For another route, its key, given again
//   add <name> --route api|bedrock|google|foundry [--region <r>] [--project <p>] [--resource <r>]
//                                                 Claude another way, paid by use (lib/routes.ts); its key on standard
//                                                 input or asked for
//   models <name> <team> <model>[,<model>…]       the models a team may run on such a route; --clear: any
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { familyOf, MODEL_ALIASES, MODEL_ID, modelName } from "../models.ts";
import { readRegistry, teamsDir } from "../paths.ts";
import { platform } from "../platform/index.ts";
import { forgetRouteKey, keepRouteKey, keyProblem, type Route, ROUTE_NAMES, ROUTE_SETTINGS, ROUTES, takesKey } from "../routes.ts";
import { forgetToken, keepToken, TOKEN } from "../sandbox/login.ts";
import { operatorOnly } from "../session.ts";
import { heldFallbacks, readSteering, steer } from "../steer.ts";
import {
  type Account,
  ALL,
  accounts,
  fallbackFor,
  limitNow,
  gate,
  listFor,
  loginOf,
  loginsDir,
  observeSubscriptions,
  onOwn,
  sameLogins,
  setAccounts,
  setSubscriptionLimits,
  setTeamUses,
  SUBSCRIPTION_NAME,
  type SubscriptionLimit,
  subscriptionLimits,
  subscriptionState,
  teamUses,
  weekFor,
} from "../subscriptions.ts";
import * as t3 from "../t3.ts";
import { die, parseArgs } from "../util.ts";
import { askHidden } from "./connect.ts";
import { describeSteering, teamNames } from "./team.ts";

const USAGE =
  "usage: a6g subscriptions [check | add <name> [--config-dir <dir>] | signin <name> [--switch] | remove <name> | use <team> <name>[,<name>…] [--role <role>] [--clear] | limit <name|all> [--weekly <n>%] [--session <n>%] | token <name> [--clear] | add <name> --route api|bedrock|google|foundry [--region <r>] [--project <p>] [--resource <r>] | models <name> <team> <model>[,<model>…] [--clear]]";
const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
// The watchdog reads each at least every quarter hour: a reading older than this is no longer how things stand.
const STALE_MS = 60 * 60_000;
const money = (n: number): string => `$${Math.round(n).toLocaleString("en-US")}`;

// Which teams' roles run on each subscription now, from each registered team's record (lib/steer.ts).
function teamsOn(): Map<string, string[]> {
  const on = new Map<string, string[]>();
  for (const team of existsSync(teamsDir) ? teamNames() : []) {
    const entry = readRegistry(team);
    const steering = entry ? readSteering(entry.run) : null;
    const by = new Map<string, string[]>();
    for (const [role, name] of Object.entries(steering?.roles ?? {})) if (name) by.set(name, [...(by.get(name) ?? []), role]);
    for (const [name, roles] of by) on.set(name, [...(on.get(name) ?? []), `${team} (${roles.join(", ")})`]);
  }
  return on;
}

// The roles of each registered team on another model than their own for now, by the subscription whose own limit for
// theirs is used up (lib/steer.ts).
function fallenOn(): Map<string, string[]> {
  const on = new Map<string, string[]>();
  for (const team of existsSync(teamsDir) ? teamNames() : []) {
    const entry = readRegistry(team);
    const steering = entry ? readSteering(entry.run) : null;
    const by = new Map<string, string[]>();
    for (const [role, fallback] of Object.entries(heldFallbacks(steering)))
      by.set(fallback.subscription, [...(by.get(fallback.subscription) ?? []), role]);
    for (const [name, roles] of by) on.set(name, [...(on.get(name) ?? []), `${team} (${roles.join(", ")})`]);
  }
  return on;
}

// How a subscription's folder is signed in by hand, to `email` when it's given.
const loginCommand = (account: Account, email?: string | null): string =>
  `${account.configDir ? `CLAUDE_CONFIG_DIR=${account.configDir} ` : ""}claude auth login${email ? ` --email ${email}` : ""}`;

// Signs a subscription's folder in with Claude Code (its browser sign-in, with `email` filled in), when someone's at
// the terminal to.
function signIn(account: Account, email: string | null): void {
  if (!process.stdin.isTTY) return;
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (account.configDir) env["CLAUDE_CONFIG_DIR"] = account.configDir;
  else delete env["CLAUDE_CONFIG_DIR"];
  spawnSync("claude", ["auth", "login", ...(email ? ["--email", email] : [])], { env, stdio: "inherit" });
}

// The subscription already on a Claude account: its own, or its folder's.
const onAccount = (list: Account[], login: string, except?: string): Account | undefined =>
  list.find((a) => a.name !== except && (a.login ?? loginOf(a)?.login) === login);

function limitWords(limit: SubscriptionLimit | undefined): string {
  const parts = [limit?.weekly ? `${limit.weekly}% a week` : "", limit?.session ? `${limit.session}% of five hours` : ""].filter(Boolean);
  return parts.length ? `limit ${parts.join(", ")}` : "no limit of yours (closed only when used up)";
}

function show(): void {
  const state = subscriptionState();
  const limits = subscriptionLimits();
  const list = accounts();
  const names = list.map((a) => a.name);
  const on = teamsOn();
  const fallen = fallenOn();
  console.info("Subscriptions, as Claude Code's usage report says (the watchdog reads them every quarter hour, every five minutes near a limit):");
  for (const account of list) {
    if (account.route) {
      const { kind, region, project, resource, models } = account.route;
      const where = [region, project, resource].filter(Boolean).join(", ");
      console.info(
        `  ${account.name} (${ROUTE_NAMES[kind]}${where ? `, ${where}` : ""}): paid by use, with no limits to read; a team on it is held by its budget in dollars`
      );
      const teams = on.get(account.name);
      if (teams) console.info(`      runs: ${teams.join(", ")}`);
      for (const [team, allowed] of Object.entries(models ?? {})) console.info(`      ${team} may run ${allowed.join(", ")} on it`);
      continue;
    }
    const r = state.readings[account.name];
    const login = loginOf(account);
    const where = account.configDir ? account.configDir : `${platform.here}'s own login`;
    const its = account.email ?? (account.login ? `account ${account.login.slice(0, 8)}` : null);
    const signed = login
      ? `signed in${login.plan ? ` to ${login.plan}` : ""}${login.email ? ` as ${login.email}` : ""} (account ${login.login.slice(0, 8)})${onOwn(account, login) ? "" : `, not ${its}, its own`}`
      : `not signed in${its ? ` (its own account: ${its})` : ""}`;
    const lost = state.unread?.[account.name];
    const old = r ? lost || Date.now() - Date.parse(r.at) > STALE_MS : false;
    const stale =
      r && old
        ? `; stale: last read ${when(r.at)}${lost ? `, and not since (${lost.why})` : ""}${Date.parse(r.resetsAt) <= Date.now() ? `, and its week has reset since` : ""}`
        : "";
    const g = gate(account.name, state, limits, names);
    const week = weekFor(state, account.name);
    console.info(
      r
        ? `  ${account.name} (${where}): ${r.percent}% of this week used, resets ${when(r.resetsAt)}${r.session ? `; ${r.session.percent}% of five hours, resets ${when(r.session.resetsAt)}` : ""}${r.scoped.map((s) => `; ${s.model}'s own limit ${s.percent}%`).join("")}; ${platform.here} used ${money(r.spent)} API-equivalent since the week began (read ${when(r.at)})${stale}`
        : `  ${account.name} (${where}): not read yet${lost ? ` (${lost.why})` : ""}`
    );
    console.info(
      `      ${signed}; ${limitWords(limits[account.name])}; ${g.open ? "open" : `closed: ${g.why}${g.until ? `, until ${when(g.until)}` : ""}`}${week ? `; its week is about ${money(week)} API-equivalent` : ""}`
    );
    const teams = on.get(account.name);
    if (teams) console.info(`      runs: ${teams.join(", ")}`);
    // A model's own limit used up: the roles on it run on its fallback here until it resets (Fable's), or start nothing.
    for (const model of Object.values(MODEL_ALIASES)) {
      const fallback = fallbackFor(model, account.name, state);
      const limit = g.open && !fallback ? limitNow(account.name, model, state) : null;
      if (limit)
        console.info(
          `      ${limit.why}: no role that runs on ${modelName(model)} starts anything on it ${limit.until ? `until ${when(limit.until)}` : "for now"}`
        );
      if (!fallback) continue;
      const now = fallen.get(account.name);
      console.info(
        `      ${fallback.why}: its roles on ${modelName(fallback.from)} run on ${modelName(fallback.model)} ${fallback.until ? `until ${when(fallback.until)}` : "for now"}${now ? `; now ${now.join(", ")}` : ""}`
      );
    }
  }
  const allCap = limits[ALL]?.weekly;
  if (allCap) {
    const total = names.reduce((sum, name) => sum + (state.readings[name]?.percent ?? 0), 0);
    console.info(`Across all of them: ${total}% of a week used, the limit is ${allCap}%.`);
  }
  for (const same of sameLogins(list)) console.info(`Note: ${same.join(" and ")} are the same Claude account; remove one (a6g subscriptions remove).`);
  const mac = list.find((a) => a.configDir === null);
  if (mac && on.get(mac.name))
    console.info(
      `Note: teams run on ${mac.name}, ${platform.here}'s own login, which signing in to Claude Code here moves to that account (they wait until it's back); a subscription in a folder of a6g's isn't moved: a6g subscriptions add <name>.`
    );
  const uses = teamUses();
  const teams = Object.keys(uses);
  if (teams.length) {
    console.info("What each team runs on, in order (a6g subscriptions use):");
    for (const team of teams)
      for (const [role, order] of Object.entries(uses[team] ?? {})) console.info(`  ${team}${role === "*" ? "" : ` ${role}`}: ${order.join(", ")}`);
  }
  console.info(
    state.week
      ? `One subscription's week comes to about ${money(state.week)} API-equivalent (the median of ${state.estimates.length} reading${state.estimates.length === 1 ? "" : "s"}); a budget in percent is a share of that, over 100% for more than one subscription's worth.`
      : "What a subscription's week comes to isn't known yet: it needs a reading with at least 5% of the week used."
  );
}

// Chooses each registered team's subscriptions now (rather than at the watchdog's next run), saying what moved.
function steerNow(only?: string): void {
  for (const team of only ? [only] : existsSync(teamsDir) ? teamNames() : []) {
    const entry = readRegistry(team);
    if (!entry) continue;
    const steered = steer(entry);
    if (!steered) {
      console.warn(`a6g: couldn't read T3 Code's settings; the watchdog chooses ${team}'s subscriptions at its next run`);
      continue;
    }
    for (const line of steered.said) console.info(`a6g: ${team}: ${line}`);
    console.info(`a6g: ${team}: ${describeSteering(steered.steering)}`);
  }
}

function use(team: string | undefined, names: string | undefined, options: Record<string, unknown>): number {
  if (!team) die(USAGE);
  const entry = readRegistry(team) ?? die(`no team named ${team} on ${platform.here} (registered: ${teamNames().join(", ") || "none"})`);
  const role = typeof options["role"] === "string" ? options["role"] : null;
  const roles = Object.keys(t3.teamInstances(entry.name) ?? {});
  if (role && roles.length && !roles.includes(role)) die(`${team} has no ${role} on ${platform.here} (it has ${roles.join(", ")})`);
  const uses = teamUses();
  const mine = { ...(uses[team] ?? {}) };
  const key = role ?? "*";
  if (options["clear"]) {
    delete mine[key];
  } else {
    const order = [
      ...new Set(
        (names ?? "")
          .split(",")
          .map((name) => name.trim())
          .filter(Boolean)
      ),
    ];
    if (!order.length) die(`${USAGE}\n(the subscriptions, in order, separated by commas)`);
    const known = accounts().map((a) => a.name);
    const unknown = order.filter((name) => !known.includes(name));
    if (unknown.length) die(`no subscription named ${unknown.join(", ")} on ${platform.here} (${known.join(", ")}; a6g subscriptions add adds one)`);
    mine[key] = order;
  }
  if (Object.keys(mine).length) uses[team] = mine;
  else delete uses[team];
  setTeamUses(uses);
  const now = role ? listFor(mine, role) : null;
  console.info(
    options["clear"]
      ? `a6g: ${team}${role ? `'s ${role}s` : ""} run on ${role ? `the team's subscriptions (${now?.join(", ") || `${platform.here}'s own login`})` : `${platform.here}'s own login`} now`
      : `a6g: ${team}${role ? `'s ${role}s` : ""} run on ${mine[key]?.join(", then ")}, moving on when one closes (its limits: a6g subscriptions limit; the team's own on one: a6g budget ${team} --account <name>)`
  );
  steerNow(team);
  return 0;
}

function limit(name: string | undefined, options: Record<string, unknown>): number {
  const list = accounts();
  if (!name || (name !== ALL && !list.some((a) => a.name === name)))
    die(`${USAGE}\n(a subscription's name, ${list.map((a) => a.name).join(", ")}, or ${ALL} for their weekly use added up)`);
  if (list.find((a) => a.name === name)?.route)
    die(
      `${name} is paid by use and has no week to take a share of: a budget in dollars holds a team on it (a6g budget <team> --account ${name} --weekly <$>)`
    );
  const limits = subscriptionLimits();
  const mine: SubscriptionLimit = { ...(limits[name] ?? {}) };
  const max = name === ALL ? 100 * list.length : 100;
  const asked = ["weekly", "session"].filter((key) => options[key] !== undefined);
  if (name === ALL && options["session"] !== undefined) die(`--session: ${ALL} limits the weekly use only`);
  for (const key of asked as ("weekly" | "session")[]) {
    const n = Number(String(options[key]).trim().replace(/%$/, ""));
    if (!Number.isFinite(n) || n < 0 || n > max) die(`--${key}: a percentage of the ${key === "weekly" ? "week" : "five hours"}, from 0 (none) to ${max}`);
    if (n === 0) delete mine[key];
    else mine[key] = Math.round(n);
  }
  if (asked.length) {
    if (Object.keys(mine).length) limits[name] = mine;
    else delete limits[name];
    setSubscriptionLimits(limits);
  }
  console.info(
    name === ALL
      ? `a6g: the subscriptions together: ${mine.weekly ? `limit ${mine.weekly}% of a week, their weekly percentages added up` : "no limit"}`
      : `a6g: ${name}: ${limitWords(mine)}`
  );
  if (asked.length) steerNow();
  return 0;
}

// a6g subscriptions token <name>: the login members in containers run this subscription on (lib/sandbox/login.ts).
async function token(name: string | undefined, options: Record<string, unknown>): Promise<number> {
  const account =
    accounts().find((a) => a.name === name) ??
    die(
      `${USAGE}\n(a subscription's name: ${accounts()
        .map((a) => a.name)
        .join(", ")})`
    );
  if (account.route) {
    if (options["clear"]) die(`${account.name} runs on its key: a6g subscriptions remove ${account.name} forgets both`);
    if (!takesKey(account.route)) die(`${account.name} has no key: it runs on this machine's Google sign-in (gcloud auth application-default login)`);
    await askKey(account.name, account.route);
    console.info(`a6g: ${account.name}'s key is in ${platform.vault}; sessions started from now on run on it`);
    return 0;
  }
  if (options["clear"]) {
    forgetToken(account.name);
    console.info(`a6g: forgot ${account.name}'s login for members in containers; Claude still takes it until you end it in that account's settings`);
    return 0;
  }
  const own = account.configDir ? `CLAUDE_CONFIG_DIR=${account.configDir} ` : "";
  if (process.stdin.isTTY)
    console.info(`In another terminal, run ${own}claude setup-token, sign in as ${account.email ?? account.name}, and paste what it prints here.`);
  const given = process.stdin.isTTY ? await askHidden("Token (it isn't shown): ") : readFileSync(0, "utf8").trim();
  if (!TOKEN.test(given)) die("that isn't what claude setup-token prints (sk-ant-oat…); nothing was kept");
  if (!keepToken(account.name, given)) die(platform.vaultFailed);
  console.info(
    `a6g: ${account.name}'s login for members in containers is in ${platform.vault}. It lasts a year, uses this subscription only, and goes into the containers of members that run on it, which could read it there.`
  );
  return 0;
}

// A route's key, asked for or on standard input, and kept: never an argument, which every process here can read.
async function askKey(name: string, route: Route): Promise<void> {
  const key = process.stdin.isTTY ? await askHidden(`The key for ${ROUTE_NAMES[route.kind]} (it isn't shown): `) : readFileSync(0, "utf8").trim();
  const problem = keyProblem(route, key);
  if (problem) die(`${problem}; nothing was kept`);
  if (!keepRouteKey(name, key)) die(platform.vaultFailed);
}
// a6g subscriptions add <name> --route …: Claude by another way than a subscription's login.
async function addRoute(name: string, options: Record<string, unknown>): Promise<number> {
  const kind = ROUTES.find((one) => one === options["route"]) ?? die(`--route: ${ROUTES.join(", ")}`);
  if (options["config-dir"] !== undefined) die("--config-dir is a subscription's: another route has a folder of a6g's");
  const route: Route = { kind };
  for (const key of ["region", "project", "resource"] as const) {
    const form = ROUTE_SETTINGS[kind][key];
    const given = options[key] ?? (kind === "google" && key === "region" ? "global" : undefined);
    if (!form && given !== undefined) die(`--${key} isn't ${ROUTE_NAMES[kind]}'s`);
    if (!form) continue;
    if (typeof given !== "string" || !form.test(given))
      die(`${ROUTE_NAMES[kind]} needs --${key}${given === undefined ? "" : `, and ${String(given)} isn't one`}`);
    route[key] = given;
  }
  if (takesKey(route)) await askKey(name, route);
  const dir = join(loginsDir, name);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  setAccounts([...accounts(), { name, configDir: dir, route }]);
  console.info(
    `a6g: added ${name}, ${ROUTE_NAMES[kind]}${takesKey(route) ? `, its key in ${platform.vault}` : ", on this machine's Google sign-in (gcloud auth application-default login)"}. It's paid by use: give a team a budget in dollars (a6g budget <team> --weekly <$>), then a6g subscriptions use <team> ${name} runs it there.`
  );
  return 0;
}
// a6g subscriptions models <name> <team> <model>[,…]: what a team may run on such a route.
function models(name: string | undefined, team: string | undefined, given: string | undefined, options: Record<string, unknown>): number {
  const list = accounts();
  const account = list.find((a) => a.name === name);
  const route = account?.route ?? die(`${USAGE}\n(${name ?? "a name"}: one added with --route; a subscription's models are its plan's)`);
  if (!team || !readRegistry(team)) die(`no team named ${team ?? ""} on ${platform.here} (registered: ${teamNames().join(", ") || "none"})`);
  const mine = { ...route.models };
  const allowed = [
    ...new Set(
      (given ?? "")
        .split(",")
        .map((one) => one.trim())
        .filter(Boolean)
    ),
  ].map((one) => (Object.hasOwn(MODEL_ALIASES, one.toLowerCase()) ? one.toLowerCase() : one));
  if (options["clear"]) delete mine[team];
  else {
    const odd = allowed.filter((one) => !familyOf(one) || !MODEL_ID.test(one));
    if (!allowed.length || odd.length)
      die(`${USAGE}\n(models: ${Object.keys(MODEL_ALIASES).join(", ")}, or a model's id${odd.length ? `; not ${odd.join(", ")}` : ""})`);
    mine[team] = allowed;
  }
  const { models: _old, ...rest } = route;
  setAccounts(list.map((a) => (a.name === name ? { ...a, route: { ...rest, ...(Object.keys(mine).length ? { models: mine } : {}) } } : a)));
  console.info(`a6g: ${team} may run ${mine[team]?.join(", ") ?? "any model"} on ${name}`);
  steerNow(team);
  return 0;
}

export function subscriptions(argv: string[]): number | Promise<number> {
  const { positional, options } = parseArgs(argv, { booleans: ["clear", "switch"] });
  const [sub, name, more, last] = positional;
  if (!sub) {
    show();
    return 0;
  }
  operatorOnly(`subscriptions ${sub}`);
  const list = accounts();
  if (sub === "check") {
    for (const line of observeSubscriptions()) console.error(`a6g: ${line}`);
    show();
    return 0;
  }
  if (sub === "use") return use(name, more, options);
  if (sub === "limit") return limit(name, options);
  if (sub === "token") return token(name, options);
  if (sub === "models") return models(name, more, last, options);
  if (sub === "add") {
    if (!name || !SUBSCRIPTION_NAME.test(name)) die(`${USAGE}\n(a name: lowercase letters, digits and -)`);
    if (name === ALL) die(`${ALL} names every subscription at once (a6g subscriptions limit ${ALL}); pick another name`);
    if (options["route"] !== undefined) {
      if (list.some((a) => a.name === name)) die(`there's a subscription named ${name} already`);
      return addRoute(name, options);
    }
    // A folder of the operator's, or one of a6g's that nothing else signs in to.
    const given = typeof options["config-dir"] === "string" ? resolve(options["config-dir"]) : null;
    if (given && !existsSync(given))
      die(
        `${given} doesn't exist: sign in to that account with CLAUDE_CONFIG_DIR=${given} claude auth login first, or leave --config-dir out for a folder of a6g's`
      );
    const dir = given ?? join(loginsDir, name);
    if (list.some((a) => a.name === name)) die(`there's a subscription named ${name} already`);
    if (list.some((a) => a.configDir === dir)) die(`${dir} is a subscription already`);
    if (!given) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const account: Account = { name, configDir: dir };
    if (!loginOf(account)) signIn(account, null);
    const login = loginOf(account);
    const same = login ? onAccount(list, login.login) : undefined;
    if (same) die(`${dir} is signed in to the same Claude account as ${same.name}: its usage would count twice. Sign it in to the other account first.`);
    setAccounts([...list, login ? { ...account, login: login.login, email: login.email } : account]);
    console.info(
      `a6g: added ${name}${login ? ` (${login.email ?? login.plan ?? "signed in"}, its own account from now on)` : ` (not signed in yet: ${loginCommand(account)})`}; a6g subscriptions check reads it now, and a6g subscriptions use <team> ${name} runs a team on it`
    );
    return 0;
  }
  if (sub === "signin") {
    const account = list.find((a) => a.name === name) ?? die(`no subscription named ${name ?? ""} (${list.map((a) => a.name).join(", ")})`);
    if (account.route)
      die(`${account.name} is ${ROUTE_NAMES[account.route.kind]}, with no sign-in of Claude's: a6g subscriptions token ${account.name} replaces its key`);
    // --switch: whichever account it's signed in to becomes its own.
    const switching = options["switch"] === true;
    signIn(account, switching ? null : (account.email ?? null));
    const login = loginOf(account) ?? die(`${account.name} isn't signed in: ${loginCommand(account, switching ? null : account.email)}`);
    const that = `${login.email ?? "a Claude account"} (account ${login.login.slice(0, 8)})`;
    if (!switching && !onOwn(account, login))
      die(
        `${account.name} is signed in to ${that}, not ${account.email ?? "its own"}: its teams still don't run on it. Sign it in to its own (${loginCommand(account, account.email)}), or make that one its own: a6g subscriptions signin ${account.name} --switch`
      );
    const same = account.login === login.login ? undefined : onAccount(list, login.login, account.name);
    if (same) die(`${that} is ${same.name}'s already: its usage would count twice`);
    const changed = !!account.login && account.login !== login.login;
    setAccounts(list.map((a) => (a.name === account.name ? { ...a, login: login.login, email: login.email ?? (changed ? null : (a.email ?? null)) } : a)));
    console.info(
      `a6g: ${account.name} is signed in to ${that}, its own account${changed ? " from now on (what its week comes to is estimated again)" : ""}${subscriptionState().held?.[account.name] ? "; its teams run on it again at the watchdog's next reading, within five minutes (a6g subscriptions check reads it now)" : ""}`
    );
    return 0;
  }
  if (sub === "remove") {
    if (!name || !list.some((a) => a.name === name)) die(`no subscription named ${name ?? ""} (${list.map((a) => a.name).join(", ")})`);
    if (list.length === 1) die(`that's the only one: the factory always reads at least ${platform.here}'s own`);
    const listedBy = Object.entries(teamUses()).filter(([, roles]) => Object.values(roles).some((order) => order.includes(name)));
    if (listedBy.length)
      die(`${listedBy.map(([team]) => team).join(", ")} run${listedBy.length === 1 ? "s" : ""} on ${name}: change that first (a6g subscriptions use)`);
    const running = teamsOn().get(name);
    if (running)
      die(
        `${running.join(", ")} still run${running.length === 1 ? "s" : ""} on ${name}; the watchdog moves them off it within minutes once no team lists it`
      );
    setAccounts(list.filter((a) => a.name !== name));
    forgetToken(name);
    if (list.find((a) => a.name === name)?.route) forgetRouteKey(name);
    console.info(`a6g: removed ${name}`);
    return 0;
  }
  die(USAGE);
}
