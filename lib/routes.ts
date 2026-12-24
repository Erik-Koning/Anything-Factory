// Claude by another route than a subscription's login: an API key, Amazon Bedrock, Google Cloud or Microsoft Foundry,
// paid by use. One is an entry in the subscriptions list like the others (lib/subscriptions.ts), with a Claude Code
// config folder of its own that's signed in to nothing, so a team is put on it, and moved off it, the same way. It has
// no week and no five hours: it's always open, and a budget in dollars is what holds a team on it.
//
// Its key is where this machine keeps secrets. T3 Code's settings never hold it: what they start for a role on a
// route is the launcher here, which gives the key to Claude Code alone, as the variables Claude Code documents:
//   https://code.claude.com/docs/en/env-vars, amazon-bedrock, google-vertex-ai, microsoft-foundry
// A member in a container gets it on its Claude Code's standard input (lib/sandbox/login.ts). The programs a session
// starts can read their session's variables, so a key here should be one of its own, with a limit on what it spends.
//
// Which models each team may run on it is the operator's to say (a6g subscriptions models). A role on another one
// isn't started there, and Claude Code is told the list, for what a session starts itself.
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { familyOf } from "./models.ts";
import { platform } from "./platform/index.ts";

export const ROUTES = ["api", "bedrock", "google", "foundry"] as const;
export type RouteKind = (typeof ROUTES)[number];
export interface Route {
  kind: RouteKind;
  // Amazon's and Google's; Google's project; Microsoft's resource.
  region?: string;
  project?: string;
  resource?: string;
  // The models each team may run on it (families such as "sonnet", or model ids); a team left out may run any.
  models?: Record<string, string[]>;
}

export const ROUTE_NAMES: Record<RouteKind, string> = {
  api: "a Claude API key",
  bedrock: "Amazon Bedrock",
  google: "Google Cloud",
  foundry: "Microsoft Foundry",
};
// What each one is told besides its key, and what each of those looks like. They go into host names.
export const ROUTE_SETTINGS: Record<RouteKind, Partial<Record<"region" | "project" | "resource", RegExp>>> = {
  api: {},
  bedrock: { region: /^[a-z]{2}(-[a-z]+)+-\d$/ },
  google: { region: /^(global|[a-z]+(-[a-z]+)*\d*)$/, project: /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/ },
  foundry: { resource: /^[A-Za-z0-9][A-Za-z0-9-]{0,62}[A-Za-z0-9]$/ },
};
// The variable each one's key goes in. Google's has none: Claude Code signs in as this machine does (gcloud auth
// application-default login), which reads a file, and the factory keeps no key in one.
const KEY_VARS: Record<RouteKind, string | null> = {
  api: "ANTHROPIC_API_KEY",
  bedrock: "AWS_BEARER_TOKEN_BEDROCK",
  google: null,
  foundry: "ANTHROPIC_FOUNDRY_API_KEY",
};
export const takesKey = (route: Route): boolean => KEY_VARS[route.kind] !== null;

const SERVICE = "a6g-route-key";
// Kept as letters and digits, whatever is in it (Amazon's have + / =): the stores take nothing a shell could read.
const ENCODED = "b64.";
export const routeKey = (name: string): string | null => {
  const kept = platform.secrets.read(SERVICE, name);
  return kept?.startsWith(ENCODED) ? Buffer.from(kept.slice(ENCODED.length), "base64url").toString("utf8") : kept;
};
export const hasRouteKey = (name: string): boolean => platform.secrets.has(SERVICE, name);
export const keepRouteKey = (name: string, key: string): boolean =>
  platform.secrets.store(SERVICE, name, `Anything Factory: the key ${name} runs on`, `${ENCODED}${Buffer.from(key).toString("base64url")}`);
export const forgetRouteKey = (name: string): void => platform.secrets.forget(SERVICE, name);
// Why this isn't a key for the route, or null. A subscription's token isn't one: it's for that person's own use.
export function keyProblem(route: Route, key: string): string | null {
  if (/^sk-ant-oat/.test(key)) return "that's a subscription's token, not a key";
  if (route.kind === "api" && !/^sk-ant-api/.test(key)) return "that isn't a Claude API key (sk-ant-api…)";
  return /^[\x21-\x7e]{16,4000}$/.test(key) ? null : "that isn't a key: one line, with no spaces";
}

// Claude Code's own variables for each route, without the key, and the hosts a container has to reach for it.
export function routeEnv(route: Route): { env: Record<string, string>; hosts: string[] } {
  const { kind, region = "", project = "", resource = "" } = route;
  if (kind === "bedrock")
    return {
      env: { CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: region },
      hosts: [`bedrock-runtime.${region}.amazonaws.com`, `bedrock.${region}.amazonaws.com`],
    };
  if (kind === "google") return { env: { CLAUDE_CODE_USE_VERTEX: "1", CLOUD_ML_REGION: region, ANTHROPIC_VERTEX_PROJECT_ID: project }, hosts: [] };
  if (kind === "foundry")
    return { env: { CLAUDE_CODE_USE_FOUNDRY: "1", ANTHROPIC_FOUNDRY_RESOURCE: resource }, hosts: [`${resource}.services.ai.azure.com`] };
  return { env: {}, hosts: ["api.anthropic.com"] };
}
export const keySecret = (route: Route, key: string): { name: string; value: string } | null => {
  const name = KEY_VARS[route.kind];
  return name ? { name, value: key } : null;
};
// What would send a session another way than its route: each outranks it, or changes where it goes.
export const OTHER_WAYS =
  /^(ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL|MODEL|PROFILE|(BEDROCK|VERTEX|FOUNDRY)_.*)|CLAUDE_CODE_(USE_\w+|OAUTH_TOKEN)|AWS_BEARER_TOKEN_BEDROCK|AWS_REGION|CLOUD_ML_REGION)$/;

// Why a team's role can't run on a route on this model, or null.
export function modelBarred(name: string, route: Route | null | undefined, team: string, model: string | null | undefined): string | null {
  const allowed = route?.models?.[team];
  if (!allowed || !model) return null;
  const id = model.replace(/\[.*\]$/, "");
  if (allowed.some((entry) => entry === familyOf(id) || entry === id || id.startsWith(`${entry}-`))) return null;
  return `${team} runs only ${allowed.join(", ")} on ${name}, not ${model}`;
}
// The same for a session about to start with these arguments. One that names no model would run on whichever Claude
// Code itself takes, which its list of models doesn't hold back, so it isn't started. (T3 Code also asks a new Claude
// Code what it can do, or its version: nothing is asked of a model then.)
const TALKS = /^(-p|--print|--input-format|--output-format|--resume|-r|--continue|-c|--session-id)(=|$)/;
export function startBarred(name: string, route: Route | null | undefined, team: string, argv: string[]): string | null {
  const allowed = route?.models?.[team];
  if (!allowed) return null;
  const model = modelIn(argv);
  if (model) return modelBarred(name, route, team, model);
  const talks = !argv.length || (argv.some((arg) => TALKS.test(arg)) && !argv.includes("--no-session-persistence"));
  return talks ? `${team} runs only ${allowed.join(", ")} on ${name}, and this start names no model` : null;
}
// Claude Code's arguments with the team's list of models among the settings it's started with.
export function withModels(argv: string[], allowed: string[] | undefined): string[] {
  if (!allowed) return argv;
  const at = argv.findIndex((arg) => arg === "--settings" || arg.startsWith("--settings="));
  if (at === -1) return [...argv, "--settings", JSON.stringify({ availableModels: allowed })];
  const inline = (argv[at] as string).startsWith("--settings=");
  const given = inline ? (argv[at] as string).slice("--settings=".length) : (argv[at + 1] ?? "");
  // A file's path: left as it is, and the start's own check of the model holds.
  if (!given.trimStart().startsWith("{")) return argv;
  const settings = JSON.stringify({ ...(JSON.parse(given) as object), availableModels: allowed });
  return [...argv.slice(0, at), ...(inline ? [`--settings=${settings}`] : ["--settings", settings]), ...argv.slice(at + (inline ? 1 : 2))];
}
export const modelIn = (argv: string[]): string | null => {
  // The last one counts.
  const at = argv.findLastIndex((arg) => arg === "--model" || arg.startsWith("--model="));
  return at === -1 ? null : (argv[at] as string).startsWith("--model=") ? (argv[at] as string).slice("--model=".length) : (argv[at + 1] ?? null);
};

const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;
// What T3 Code starts in place of claude for a role on a route: a file of the team's run folder that starts
// lib/route-launch.ts of the version the team is on. T3 Code takes one path, and may have no node on its PATH.
export function writeRouteLauncher(run: string, factory: string): string {
  const file = join(run, "claude-by-route");
  writeFileSync(file, `#!/bin/sh\nexec ${quoted(process.execPath)} ${quoted(join(factory, "lib", "route-launch.ts"))} "$@"\n`);
  chmodSync(file, 0o755);
  return file;
}
