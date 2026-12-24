// The connections between a team and the tools its operator uses already (a6g connect <kind> --team <team>). One shape
// for all of them: what each may read and write, the settings it takes, and the one key it holds. Every one is off
// until it's connected, and only the operator connects one.
//
// Settings are this machine's, in ~/.a6g/connections/<team>.json, and never in the team's repository. A key is in the
// machine's secret store and nowhere else. a6g disconnect <kind> --team <team> takes both away.
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { forgetSecret, hasSecret, readSecret, storeSecret } from "../keychain.ts";
import { A6G_HOME } from "../paths.ts";
import { readJson, writeJson } from "../util.ts";

export const KIND_IDS = ["webhooks", "events", "github", "gitlab", "jira", "linear", "issues", "slack", "teams", "otel"] as const;
export type KindId = (typeof KIND_IDS)[number];
export const isKind = (value: unknown): value is KindId => typeof value === "string" && (KIND_IDS as readonly string[]).includes(value);

export interface Field {
  says: string;
  // Asked for when it isn't given, and refused without it.
  needed?: true;
  // Several values, comma-separated.
  many?: true;
  fits?: RegExp;
}
export interface Kind {
  title: string;
  reads: string;
  writes: string;
  fields: Record<string, Field>;
  // The key it holds: typed at a prompt or piped in, never an argument. "made": the factory makes it, and shows it once.
  // null: none of its own.
  // `with`: only when that setting is given.
  key: { says: string; fits: RegExp; with?: string } | "made" | null;
}

const HTTPS = /^https:\/\/\S+$|^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/\S*)?$/;

// What every tracker takes: which issues are the team's, and what its own statuses are called, where there's more than one
// a request could go to.
const LABEL = { says: 'the label that makes an issue the team\'s ("a6g" unless you say)' };
const MOVES = {
  started: { says: "the status an issue goes to when its work starts", fits: /^[^"\\]{1,60}$/ },
  done: { says: "the status it goes to when that's done", fits: /^[^"\\]{1,60}$/ },
  declined: { says: "the status it goes to when the team won't do it", fits: /^[^"\\]{1,60}$/ },
};
const TRACKED = "issues with the label: their words, and whether they're open";
const TOLD = "comments on those issues, and their status as the work moves";

export const KINDS: Record<KindId, Kind> = {
  webhooks: {
    title: "Webhooks",
    reads: "the team's tasks, reviews, merges, cycles, releases and budget",
    writes: "a signed message to your address for each of them, with the task's title",
    fields: {
      url: { says: "the address that takes the events (https)", needed: true, fits: HTTPS },
      only: { says: "only these events, comma-separated (all of them unless you say)", many: true },
    },
    key: "made",
  },
  events: {
    title: "Signed events",
    reads: "signed events sent to this machine, on 127.0.0.1 only: put your own tunnel or proxy in front",
    writes: "requests to the team, and a look at once at what the event is about",
    fields: {
      from: { says: "who sends them", needed: true },
      port: { says: "the port on 127.0.0.1 (4750 unless you say)", fits: /^\d{4,5}$/ },
    },
    key: "made",
  },
  github: {
    title: "GitHub App",
    reads: "the repository's branches, pull requests, reviews and checks, and its issues where they're connected",
    writes: "branches under land/, pull requests, their reviews and statuses, and the merge",
    fields: {
      app: { says: "the App's client id, from its settings page", needed: true, fits: /^[\w.-]{4,60}$/ },
      repo: { says: "the repository, owner/name, where the team's remote doesn't say", fits: /^[\w.-]+\/[\w.-]+$/ },
      url: { says: "the site, for GitHub Enterprise Server (https)", fits: HTTPS },
    },
    key: { says: "the App's private key, the .pem file GitHub downloads", fits: /^[\w-]{200,}$/ },
  },
  gitlab: {
    title: "GitLab",
    reads: "the project's branches, merge requests, reviews, pipelines and job logs",
    writes: "branches under land/, merge requests, their notes and statuses, and the merge",
    fields: {
      repo: { says: "the project's path, group/name, where the team's remote doesn't say", fits: /^[\w.-]+(?:\/[\w.-]+)+$/ },
      url: { says: "the site, for one of your own (https)", fits: HTTPS },
    },
    key: { says: "a project access token with the api and write_repository scopes", fits: /^[\w.-]{10,200}$/ },
  },
  jira: {
    title: "Jira",
    reads: TRACKED,
    writes: TOLD,
    fields: {
      url: { says: "your Jira site, such as https://yours.atlassian.net", needed: true, fits: HTTPS },
      email: { says: "the email of the account the API token is of", needed: true, fits: /^[^@\s:]+@[^@\s:]+$/ },
      project: { says: "the project's key, as in SHOP-12", needed: true, fits: /^[A-Z][A-Z0-9_]{1,19}$/ },
      label: { ...LABEL, fits: /^[\w.-]{1,50}$/ },
      ...MOVES,
    },
    key: { says: "an Atlassian API token of that account", fits: /^[\w=.-]{20,1000}$/ },
  },
  linear: {
    title: "Linear",
    reads: TRACKED,
    writes: TOLD,
    fields: {
      key: { says: "the Linear team's key, as in SHOP-12", needed: true, fits: /^[A-Z][A-Z0-9]{0,9}$/ },
      label: { ...LABEL, fits: /^[^"\\]{1,50}$/ },
      ...MOVES,
    },
    key: { says: "a personal API key", fits: /^[\w.-]{20,200}$/ },
  },
  issues: {
    title: "GitHub Issues",
    reads: TRACKED,
    writes: "comments on those issues, and closing them",
    fields: {
      repo: { says: "the repository, owner/name, where it isn't the team's remote", fits: /^[\w.-]+\/[\w.-]+$/ },
      label: { ...LABEL, fits: /^[^,"\\]{1,50}$/ },
    },
    key: null,
  },
  slack: {
    title: "Slack",
    reads: "the threads under its own posts, in one channel",
    writes: "what waits on you, and the planner's reports, in that channel",
    fields: {
      channel: { says: "the channel's id, as in C0123ABCD (its details show it), with the bot invited there", needed: true, fits: /^[CG][A-Z0-9]{5,20}$/ },
      people: {
        says: "whose answers count: their Slack member ids, comma-separated, as in U0123ABCD",
        needed: true,
        many: true,
        fits: /^[UW][A-Z0-9]{5,20}$/,
      },
    },
    key: { says: "the bot's token, xoxb-…", fits: /^xoxb-[\w-]{10,200}$/ },
  },
  teams: {
    title: "Microsoft Teams",
    reads: "messages to your outgoing webhook, once events --from teams is connected",
    writes: "what waits on you, and the planner's reports, in the webhook's channel",
    fields: {
      people: {
        says: "whose answers count: their Entra object ids, comma-separated",
        needed: true,
        many: true,
        fits: /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
      },
      bot: { says: 'the outgoing webhook\'s name there ("a6g" unless you say)', fits: /^[\w .-]{1,40}$/ },
    },
    key: { says: "the address of the channel's Workflows webhook (https)", fits: HTTPS },
  },
  otel: {
    title: "OpenTelemetry",
    reads: "the numbers of the team's tasks, members, merges and cost",
    writes: "metrics each minute, and a trace for each task that finishes, with no words of a task or a person",
    fields: {
      url: { says: "the OTLP/HTTP address, without /v1/metrics (https)", needed: true, fits: HTTPS },
      header: {
        says: "the header your service takes its key in, such as Authorization or api-key; none for a collector that asks for none",
        fits: /^[A-Za-z][\w-]{0,60}$/,
      },
    },
    key: { says: "that header's value, as in Bearer …", fits: /^[\x21-\x7e][\x20-\x7e]{3,2000}$/, with: "header" },
  },
};

// Whether a connection holds a key of its own, made or typed.
export const keyed = (kind: KindId, settings: Record<string, unknown> | null): boolean => {
  const { key } = KINDS[kind];
  return key === "made" || (key !== null && (!key.with || settings?.[key.with] !== undefined));
};

// A connection's settings, by its fields' names.
export type Settings = Record<string, string | string[]> & { connectedAt: string };
export type Connections = Partial<Record<KindId, Settings>>;

const DIR = join(A6G_HOME, "connections");
const TEAM = /^[a-z][a-z0-9-]*$/;
const fileOf = (team: string): string => join(DIR, `${team}.json`);

// Every connection of a team on this machine; {} for a team with none, and for a file that doesn't read (its jobs then
// do nothing: a6g connect says why).
export function connectionsOf(team: string): Connections {
  if (!TEAM.test(team) || !existsSync(fileOf(team))) return {};
  try {
    return readJson<Connections>(fileOf(team), {});
  } catch {
    return {};
  }
}
// Every team with a connection on this machine, registered here still or not.
export const connectedTeams = (): string[] =>
  (existsSync(DIR) ? readdirSync(DIR) : [])
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -5))
    .sort();
export const connectionOf = (team: string, kind: KindId): Settings | null => connectionsOf(team)[kind] ?? null;
export const settingOf = (settings: Settings | null, name: string): string | undefined => {
  const value = settings?.[name];
  return typeof value === "string" ? value : undefined;
};
export const listOf = (settings: Settings | null, name: string): string[] => {
  const value = settings?.[name];
  return Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
};

export function saveConnection(team: string, kind: KindId, settings: Settings): void {
  writeJson(fileOf(team), { ...readJson<Connections>(fileOf(team), {}), [kind]: settings });
}

// Where a connection keeps what it has done so far: what it sent, what waits to go, what it has seen.
export function workOf(team: string, ...parts: string[]): string {
  const dir = join(DIR, team, ...parts);
  mkdirSync(dir, { recursive: true });
  return dir;
}

// The secret store's own command takes letters, digits, _, . and - only (lib/keychain.ts): a key of those goes in as it
// is, marked so, and any other as base64url.
const PLAIN = /^[\w.-]+$/;
const kept = (key: string): string => (PLAIN.test(key) ? `t.${key}` : `b.${Buffer.from(key, "utf8").toString("base64url")}`);
const service = (team: string, name: string): string => `ca.a6g.${team}.${name}`;
export const readKeyOf = (team: string, name: string): string | null => {
  const found = readSecret(service(team, name), "a6g");
  return found === null ? null : found.startsWith("b.") ? Buffer.from(found.slice(2), "base64url").toString("utf8") : found.slice(2);
};
export const hasKeyOf = (team: string, name: string): boolean => hasSecret(service(team, name), "a6g");
export const storeKeyOf = (team: string, name: string, key: string): boolean =>
  storeSecret(service(team, name), "a6g", `Anything Factory ${name} (${team})`, kept(key));
export const forgetKeyOf = (team: string, name: string): void => forgetSecret(service(team, name), "a6g");

// Off: its settings, its key and what it kept.
export function removeConnection(team: string, kind: KindId): boolean {
  const all = connectionsOf(team);
  const was = all[kind];
  changeHealth(team, kind, () => null);
  if (kind === "events") for (const source of listOf(was ?? null, "from")) forgetKeyOf(team, `in-${source}`);
  else forgetKeyOf(team, kind);
  rmSync(join(DIR, team, kind), { recursive: true, force: true });
  if (!was) return false;
  const { [kind]: _gone, ...rest } = all;
  if (Object.keys(rest).length) writeJson(fileOf(team), rest);
  else {
    rmSync(fileOf(team), { force: true });
    rmSync(join(DIR, team), { recursive: true, force: true });
  }
  return true;
}

// How each connection's last run went, for a6g connect, a6g status --json and the watchdog's log.
export interface Health {
  at: string;
  problem?: string;
  // When it first went wrong, while it still is.
  since?: string;
  // The operator was told of it (./trouble.ts): when that was last tried, and whether it reached them.
  tried?: string;
  told?: true;
  // It works again and they aren't told yet: since when it hadn't.
  again?: string;
}
const healthFile = (team: string): string => join(DIR, team, "health.json");
export const healthOf = (team: string): Partial<Record<KindId, Health>> => {
  try {
    return readJson<Partial<Record<KindId, Health>>>(healthFile(team), {});
  } catch {
    return {};
  }
};
export function changeHealth(team: string, kind: KindId, change: (before: Health | undefined) => Health | null): void {
  const { [kind]: before, ...rest } = healthOf(team);
  const now = change(before);
  if (now || before) writeJson(healthFile(team), now ? { ...rest, [kind]: now } : rest);
}
export function recordHealth(team: string, kind: KindId, problem: string | null, at = new Date().toISOString()): void {
  changeHealth(team, kind, (before) => {
    if (!problem) {
      const again = before?.told ? before.since : before?.again;
      return { at, ...(again ? { again } : {}) };
    }
    if (!before?.problem) return { at, problem, since: at };
    return { ...before, at, problem, since: before.since ?? before.at };
  });
}
