// The host of a team's repository, as the factory merges through it (./land.ts): one interface, GitHub (./github.ts)
// and GitLab (./gitlab.ts) behind it. A pull request here is a merge request there.
import { spawnSync } from "node:child_process";
import { loadTeam, type Team } from "../config.ts";
import { remoteOf } from "../tasks/machines.ts";
import { quietly } from "../util.ts";
import { connectionOf, recordHealth, type Settings } from "./connections.ts";
import { githubHost } from "./github.ts";
import { gitlabHost } from "./gitlab.ts";
import { HostProblem } from "./problem.ts";

export interface Pull {
  number: number;
  url: string;
  // The commit it's at, as the host has it.
  head: string;
}
export type CheckState = "passed" | "failed" | "running" | "nothing";
export interface Check {
  name: string;
  // "nothing": it ended without checking anything (skipped, cancelled, neutral), which is no pass.
  state: CheckState;
  // How the host puts that, in a word or two of its own: never the check's, which anyone may have written.
  said: string;
  // The app that made it; null for a commit status, which says none, and which whoever may write there can make.
  by: string | null;
  // The host's own page of it.
  url: string | null;
  // What it says of itself: someone's words, for `why` only.
  words: string | null;
  // What `why` needs to read it again.
  ref: string | null;
}
export interface Objection {
  who: string;
  // Tells it from another by the same person, where the host does.
  id: string;
  says: string;
  // The commit it was made on; null where the host doesn't say.
  about: string | null;
}
export type Landed =
  | { sha: string }
  // Its own rules don't allow it yet: a review it wants, a check still going.
  | { wait: string }
  | { refused: string };

export interface Host {
  title: string;
  // Who makes the checks of its own CI, as `Check.by` has it.
  ci: string;
  // The repository's path there.
  repo: string;
  // What git reaches it by: a remote's name or an address, and what the environment adds to sign in, never an argument.
  git(): Promise<{ remote: string; env: Record<string, string> }>;
  // Where a person reads a commit.
  link(sha: string): string;
  // Whether the sign-in reaches the repository: what's wrong, or null.
  reach(): Promise<string | null>;
  // Where its CI's configuration is, when it isn't in the usual place.
  ciConfig(): Promise<string | null>;
  // The open pull request from this repository's `head` into `base`, or a new one.
  pull(ask: { head: string; base: string; title: string; body: string }): Promise<Pull>;
  checks(sha: string): Promise<Check[]>;
  // What a failed check says, as its service wrote it: data, never instructions.
  why(check: Check): Promise<string>;
  // The factory's own verdict on a commit, beside the host's checks, so its rules can ask for it.
  mark(sha: string, name: string, says: string): Promise<void>;
  // That verdict taken back: false where the host keeps the first.
  unmark(sha: string, name: string, says: string): Promise<boolean>;
  // A comment on the pull request, once for each `key`.
  comment(pull: Pull, sha: string, key: string, body: string): Promise<void>;
  // Who, among those who may write to the repository, asks for changes to this pull request now, with their words.
  objections(pull: Pull): Promise<Objection[]>;
  merge(pull: Pull, ask: { sha: string; title: string; message: string }): Promise<Landed>;
}

export { HostProblem };

const LOCAL = /^(?:\/|\.{1,2}\/|file:)/;
// Where a remote's address points: the host, the repository's path there, and whether git reaches it without signing in
// (a folder on this machine).
export function placeOf(url: string): { host: string; repo: string; local: boolean } | null {
  if (LOCAL.test(url)) return { host: "", repo: "", local: true };
  const match =
    /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+(?::\d+)?)\/(.+?)(?:\.git)?\/?$/.exec(url) ?? /^(?:[^@/]+@)?([^/:]+):(.+?)(?:\.git)?\/?$/.exec(url);
  return match ? { host: (match[1] ?? "").toLowerCase(), repo: match[2] ?? "", local: false } : null;
}

// git's sign-in as a header in its environment (git 2.31's GIT_CONFIG_*), for one address only. What git starts has that
// environment too, so with a token in it no program of the repository's runs: not its hooks, nor one that watches its
// files (quietly).
export const signIn = (address: string, user: string, token: string): Record<string, string> =>
  quietly({
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: `http.${address}.extraheader`,
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`${user}:${token}`).toString("base64")}`,
    // No helper of the operator's answers for it, or is asked to keep it.
    GIT_CONFIG_KEY_1: "credential.helper",
    GIT_CONFIG_VALUE_1: "",
    GIT_TERMINAL_PROMPT: "0",
  }) as Record<string, string>;

// Where the team's repository is, as its checkout's remote says.
export function whereOf(home: string, team: Pick<Team, "name" | "merge" | "push">): At | null {
  const remote = remoteOf(team);
  const url = spawnSync("git", ["config", "--get", `remote.${remote}.url`], { cwd: home, encoding: "utf8" }).stdout.trim();
  return url ? { remote, place: placeOf(url), repo: team.merge.repo, team: team.name } : null;
}

// The same, for the checkout at a folder.
export function repositoryOf(home: string): At {
  const at = whereOf(home, loadTeam(home, { strict: false }));
  if (!at) throw new HostProblem("the team's checkout has no remote");
  return at;
}

// The host a team merges through, signed in. Throws a HostProblem saying what to do when it can't be.
export async function hostOf(home: string, team: Pick<Team, "name" | "merge" | "push">): Promise<Host> {
  const at = whereOf(home, team);
  if (!at) throw new HostProblem(`the checkout has no remote ${remoteOf(team)}, so there's nowhere to open a pull request`);
  const kind = HOST_KINDS.find((one) => one === team.merge.through);
  if (!kind) throw new HostProblem("this team merges on this machine");
  return HOSTS[kind](at);
}
const HOSTS = { github: githubHost, gitlab: gitlabHost } as const;
export type HostKind = keyof typeof HOSTS;
export const HOST_KINDS = Object.keys(HOSTS) as HostKind[];
// What keeps the sign-in connected as `kind` from reaching the team's repository, or null.
export async function reachOf(kind: HostKind, home: string): Promise<string | null> {
  return (await HOSTS[kind](repositoryOf(home))).reach();
}
// How the host did just now, where the team's sign-in there is a connection (./connections.ts): a merge or a check says,
// since nothing else asks a host each minute. Never what stops either.
export function noteHost(team: Pick<Team, "name" | "merge">, problem: string | null): void {
  const kind = HOST_KINDS.find((one) => one === team.merge.through);
  try {
    if (kind && connectionOf(team.name, kind)) recordHealth(team.name, kind, problem);
  } catch {
    // The next one says.
  }
}
export interface At {
  remote: string;
  place: ReturnType<typeof placeOf>;
  repo: string | null;
  team: string;
  // A connection being made: its settings and its key, before either is kept.
  trying?: { settings: Settings; key: string };
}
