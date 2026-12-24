// GitHub, for merging through pull requests (./land.ts) and for issues (./trackers.ts). It signs in as a GitHub App the
// operator installed on the repository (a6g connect github --app <client id>, its private key in this machine's secret
// store): each run gets a token for that one repository and only what it does there, which GitHub ends within the hour.
// Without an App it borrows gh's own sign-in, which can do whatever the operator can.
//
// REST API version 2026-03-10: https://docs.github.com/rest
import { createPrivateKey, createSign } from "node:crypto";
import { spawnSync } from "node:child_process";
import type { Team } from "../config.ts";
import { type At, type Check, type CheckState, type Host, HostProblem, type Landed, type Objection, type Pull, signIn, whereOf } from "./hosts.ts";
import { whoseOf } from "./problem.ts";
import { type Answer, call, json, saidBy, wordsOf } from "./http.ts";
import { quoted } from "../untrusted.ts";
import { connectionOf, readKeyOf, settingOf } from "./connections.ts";

const VERSION = "2026-03-10";
const MERGING = { contents: "write", pull_requests: "write", statuses: "write", checks: "read", actions: "read" };

// The App's own proof of who it is: a JWT, good for ten minutes at most, started a minute ago for clocks that differ.
export function appToken(app: string, key: string, now = Date.now()): string {
  const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");
  const at = Math.floor(now / 1000);
  const text = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iat: at - 60, exp: at + 540, iss: app })}`;
  const signed = createSign("RSA-SHA256")
    .update(text)
    .sign(createPrivateKey({ key: Buffer.from(key, "base64url"), format: "der", type: "pkcs8" }));
  return `${text}.${signed.toString("base64url")}`;
}
// The key file GitHub downloads (PEM), as the secret store keeps it: one line of base64url.
export function appKey(pem: string): string | null {
  try {
    const key = createPrivateKey(pem);
    return key.asymmetricKeyType === "rsa" ? key.export({ format: "der", type: "pkcs8" }).toString("base64url") : null;
  } catch {
    return null;
  }
}

export interface GitHub {
  repo: string;
  // One request, signed in; throws a HostProblem in words when nothing answers or the sign-in is refused.
  ask(method: string, path: string, body?: unknown): Promise<Answer>;
  // Every page of a list, up to `pages`.
  all<T>(path: string, of: (body: any) => T[], pages?: number): Promise<T[]>;
  token(): Promise<string>;
}

const headers = (token: string): Record<string, string> => ({
  Accept: "application/vnd.github+json",
  Authorization: `Bearer ${token}`,
  "X-GitHub-Api-Version": VERSION,
});

// Tokens this process has, by what they're for: a merge that waits an hour gets a new one before the last runs out.
const kept = new Map<string, { token: string; until: number }>();

async function installationToken(api: string, app: string, key: string, repo: string, permissions: Record<string, string>): Promise<string> {
  const id = `${api} ${app} ${repo} ${JSON.stringify(permissions)}`;
  const had = kept.get(id);
  if (had && had.until - 5 * 60_000 > Date.now()) return had.token;
  const proof = headers(appToken(app, key));
  const found = await call(`${api}/repos/${repo}/installation`, { headers: proof });
  if (found.status === 404) throw new HostProblem(`the GitHub App isn't installed on ${repo}: install it there, for that repository`);
  if (!found.ok) throw new HostProblem(`GitHub refused the App (${saidBy(found)}): check its client id and its key`);
  const installed = json<{ id: number; permissions?: Record<string, string> }>(found);
  // A branch that changes a workflow, once the operator allows it, is pushed only by an App that may.
  const wanted = permissions === MERGING && installed?.permissions?.["workflows"] === "write" ? { ...permissions, workflows: "write" } : permissions;
  const made = await call(`${api}/app/installations/${installed?.id}/access_tokens`, {
    method: "POST",
    headers: { ...proof, "Content-Type": "application/json" },
    body: JSON.stringify({ repositories: [repo.split("/").at(-1)], permissions: wanted }),
  });
  const { token, expires_at: until } = json<{ token?: string; expires_at?: string }>(made) ?? {};
  if (made.status === 422) throw new HostProblem(`the GitHub App may not do all this on ${repo} (${Object.entries(permissions).map(([what, how]) => `${what}: ${how}`).join(", ")}): give it those permissions, then accept them where it's installed`); // prettier-ignore
  if (!made.ok || !token) throw new HostProblem(`GitHub gave the App no token (${saidBy(made)})`);
  kept.set(id, { token, until: Date.parse(until ?? "") || Date.now() + 30 * 60_000 });
  return token;
}

function ghToken(host: string): string {
  const said = spawnSync("gh", ["auth", "token", "--hostname", host], { encoding: "utf8", timeout: 30_000 });
  if (said.status === 0 && said.stdout.trim()) return said.stdout.trim();
  throw new HostProblem(`nobody is signed in to ${host}: connect an App (a6g connect github --team <team> --app <client id>), or gh auth login`);
}

// GitHub for one repository: as the team's App where one is connected, as gh is signed in otherwise.
export function githubFor(
  { team, trying }: Pick<At, "team" | "trying">,
  repo: string,
  host: string,
  permissions: Record<string, string> = MERGING
): GitHub & { app: boolean; site: string } {
  const settings = trying?.settings ?? connectionOf(team, "github");
  const app = settingOf(settings, "app");
  // Enterprise Server has its API under its own address; the setting is for one that answers elsewhere.
  const site = settingOf(settings, "url") ?? `https://${host || "github.com"}`;
  const api = settingOf(settings, "url") ? `${site}/api/v3` : !host || host === "github.com" ? "https://api.github.com" : `${site}/api/v3`;
  const token = async (): Promise<string> => {
    if (!app) return ghToken(host || "github.com");
    const key = trying?.key ?? readKeyOf(team, "github");
    if (!key) throw new HostProblem(`the App's key isn't in this machine's secret store: a6g connect github --team ${team} --app ${app}`);
    return installationToken(api, app, key, repo, permissions);
  };
  const ask = async (method: string, path: string, body?: unknown): Promise<Answer> => {
    const answer = await call(`${api}${path}`, {
      method,
      headers: { ...headers(await token()), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      timeoutMs: 30_000,
    });
    if (answer.status === 0) throw new HostProblem(answer.problem);
    if (answer.status === 401) throw new HostProblem(`GitHub refused the sign-in: ${saidBy(answer)}`, "service");
    if (answer.status === 429 || (answer.status === 403 && answer.headers.get("x-ratelimit-remaining") === "0"))
      throw new HostProblem("GitHub's limit on calls is used up for now; it opens again within the hour", "service");
    return answer;
  };
  const all = async <T>(path: string, of: (body: any) => T[], pages = 10): Promise<T[]> => {
    const out: T[] = [];
    for (let page = 1; page <= pages; page++) {
      const answer = await ask("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      if (!answer.ok) throw new HostProblem(`${path.split("?")[0]}: ${saidBy(answer)}`, whoseOf(answer));
      const rows = of(json(answer) ?? {});
      out.push(...rows);
      if (rows.length < 100) return out;
    }
    return out;
  };
  return { repo, ask, all, token, app: Boolean(app), site };
}

// For a command of gh's, where the team is connected as an App: gh signs in as it. Null leaves gh as it is.
export async function ghEnv(home: string, team: Pick<Team, "name" | "merge" | "push">): Promise<Record<string, string> | null> {
  const at = settingOf(connectionOf(team.name, "github"), "app") ? whereOf(home, team) : null;
  if (!at) return null;
  const { repo, host } = onGithub(at);
  const token = await githubFor(at, repo, host).token();
  return { GH_TOKEN: token, GH_ENTERPRISE_TOKEN: token };
}

const STATE: Record<string, CheckState> = {
  success: "passed",
  failure: "failed",
  timed_out: "failed",
  action_required: "running",
  startup_failure: "failed",
};
interface Run {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string | null;
  details_url: string | null;
  app: { slug?: string } | null;
}
const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

// The repository and its site, from the settings, the connection and the remote's address.
export function onGithub({ remote, place, repo: named, team, trying }: At): { repo: string; host: string } {
  const settings = trying?.settings ?? connectionOf(team, "github");
  const repo = named ?? settingOf(settings, "repo") ?? place?.repo;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo))
    throw new HostProblem(`${remote} doesn't say which GitHub repository it is: set merge.repo to owner/name`);
  // An ssh alias (github-bot) has no dot, and is github.com.
  const host = place && !place.local && place.host.includes(".") && !/^(?:www\.|ssh\.)?github\.com$/.test(place.host) ? place.host : "github.com";
  return { repo, host };
}

export async function githubHost(where: At): Promise<Host> {
  const { remote, place } = where;
  const { repo, host } = onGithub(where);
  const hub = githubFor(where, repo, host);
  const at = `/repos/${repo}`;
  // As the App, over https at the repository's own address; as gh, by the remote and the sign-in it has already.
  const address = `${hub.site}/${repo}.git`;
  const git = async () =>
    place?.local || !hub.app ? { remote, env: {} } : { remote: address, env: signIn(address, "x-access-token", await hub.token()) };
  const failed = (what: string, answer: Answer): HostProblem => new HostProblem(`GitHub ${what}: ${saidBy(answer)}`);

  return {
    title: "GitHub",
    ci: "github-actions",
    repo,
    git,
    link: (sha) => `${hub.site}/${repo}/commit/${sha}`,
    reach: async () => {
      const answer = await hub.ask("GET", at);
      return answer.ok ? null : `${repo}: ${saidBy(answer)}`;
    },
    ciConfig: async () => null,
    pull: async ({ head, base, title, body }) => {
      const query = `state=open&base=${encodeURIComponent(base)}&head=${encodeURIComponent(`${repo.split("/")[0]}:${head}`)}`;
      type Row = { number: number; html_url: string; head: { sha: string; repo: { full_name: string } | null } };
      const pullOf = (row: Row): Pull => ({ number: row.number, url: row.html_url, head: row.head.sha });
      // The owner may have a fork of it too: only a branch of this repository's is ours.
      const open = (await hub.all<Row>(`${at}/pulls?${query}`, (rows) => rows)).find(
        (row) => row.head.repo?.full_name.toLowerCase() === repo.toLowerCase()
      );
      const answer = open
        ? await hub.ask("PATCH", `${at}/pulls/${open.number}`, { title, body })
        : await hub.ask("POST", `${at}/pulls`, { title, head, base, body });
      const row = json<Row>(answer);
      if (!answer.ok || !row) throw failed("couldn't open the pull request", answer);
      return pullOf(row);
    },
    checks: async (sha) => {
      const runs = await hub.all<Run>(`${at}/commits/${sha}/check-runs?filter=latest`, (body) => body.check_runs ?? []);
      const statuses = await hub.all<{ context: string; state: string; target_url: string | null; description: string | null }>(
        `${at}/commits/${sha}/status`,
        (body) => body.statuses ?? []
      );
      return [
        ...runs.map((r): Check => ({
          name: r.name,
          state: r.status !== "completed" ? "running" : (STATE[r.conclusion ?? ""] ?? "nothing"),
          said: r.status !== "completed" ? r.status.replaceAll("_", " ") : (r.conclusion ?? "ended without a result").replaceAll("_", " "),
          by: r.app?.slug ?? "an app that doesn't say its name",
          words: null,
          url: r.html_url,
          ref: `${r.id} ${/\/actions\/runs\/\d+\/job\/(\d+)/.exec(r.details_url ?? "")?.[1] ?? ""}`,
        })),
        ...statuses.map((s): Check => ({
          name: s.context,
          state: s.state === "success" ? "passed" : s.state === "pending" ? "running" : "failed",
          said: s.state,
          by: null,
          words: [s.description, s.target_url].filter(Boolean).join("\n") || null,
          url: null,
          ref: null,
        })),
      ];
    },
    why: async (check) => {
      const [run, job] = (check.ref ?? "").split(" ");
      if (!run) return check.words ?? check.said;
      const parts: string[] = [];
      const detail = json<{ output?: { title?: string | null; summary?: string | null; text?: string | null } }>(
        await hub.ask("GET", `${at}/check-runs/${run}`)
      );
      for (const text of [detail?.output?.title, detail?.output?.summary, detail?.output?.text]) if (text) parts.push(clip(text, 1500));
      const notes = await hub.all<{ path: string; start_line: number; message: string }>(`${at}/check-runs/${run}/annotations`, (rows) => rows, 1);
      for (const note of notes.slice(0, 10)) parts.push(`${note.path}:${note.start_line}: ${clip(note.message, 300)}`);
      // An Actions job says little there: the end of its log is what a person would read. GitHub answers with a link to it.
      if (job) {
        const link = (await hub.ask("GET", `${at}/actions/jobs/${job}/logs`)).headers.get("location");
        const log = link ? await call(link) : null;
        if (log?.ok) parts.push(tailOf(log.text));
      }
      return clip(parts.join("\n"), 6000) || check.said;
    },
    mark: async (sha, name, says) => {
      const answer = await hub.ask("POST", `${at}/statuses/${sha}`, { state: "success", context: name, description: clip(says, 139) });
      if (!answer.ok) throw failed(`didn't take ${name}`, answer);
    },
    // The last status of a name is the one that stands.
    unmark: async (sha, name, says) =>
      (await hub.ask("POST", `${at}/statuses/${sha}`, { state: "failure", context: name, description: clip(says, 139) })).ok,
    comment: async (pull, sha, key, body) => {
      const mark = `<!-- a6g ${key} ${sha} -->`;
      const said = await hub.all<{ body: string | null }>(`${at}/pulls/${pull.number}/reviews`, (rows) => rows);
      if (said.some((one) => one.body?.includes(mark))) return;
      // A comment, never an approval: an App's approval could stand in for the person the repository's rules ask for.
      const answer = await hub.ask("POST", `${at}/pulls/${pull.number}/reviews`, { commit_id: sha, event: "COMMENT", body: `${body}\n\n${mark}` });
      if (!answer.ok) throw failed("didn't take the review", answer);
    },
    objections: async (pull) => {
      type Row = { id: number; state: string; body: string | null; commit_id: string | null; user: { login: string } | null };
      const latest = new Map<string, Row>();
      for (const one of await hub.all<Row>(`${at}/pulls/${pull.number}/reviews`, (rows) => rows))
        // Oldest first; a comment after an objection doesn't take it back.
        if (one.user && one.state !== "COMMENTED" && one.state !== "PENDING") latest.set(one.user.login, one);
      const out: Objection[] = [];
      for (const [who, one] of latest) {
        if (one.state !== "CHANGES_REQUESTED") continue;
        // Anyone may review a public repository's pull requests: only those who may write to it count.
        const may = json<{ permission?: string }>(await hub.ask("GET", `${at}/collaborators/${encodeURIComponent(who)}/permission`))?.permission;
        if (may === "admin" || may === "write")
          out.push({ who, id: String(one.id), says: clip(one.body?.trim() || "changes requested", 1000), about: one.commit_id });
      }
      return out;
    },
    merge: async (pull, { sha, title, message }): Promise<Landed> => {
      const answer = await hub.ask("PUT", `${at}/pulls/${pull.number}/merge`, {
        sha,
        merge_method: "merge",
        commit_title: title,
        commit_message: message,
      });
      const done = json<{ sha?: string; merged?: boolean }>(answer);
      if (answer.ok && done?.merged && done.sha) return { sha: done.sha };
      const words = wordsOf(answer);
      const said = words ? quoted(words, 300) : `it answered ${answer.status}`;
      // It may have merged and not said so: the integration branch tells (land.ts).
      if (answer.status >= 500) return { wait: said };
      // A repository that takes no merge commits never will; the rest of its rules may be met yet.
      if (answer.status === 405 && !/merge commits are not allowed/i.test(words)) return { wait: said };
      return { refused: /merge commits/i.test(words) ? `${said}: allow merge commits on ${repo}, since what lands is the commit that was checked` : said };
    },
  };
}

// The end of a log, without its timestamps and colours: from the first line near it that says something failed.
export function tailOf(log: string, lines = 40): string {
  const all = log
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z /, "").trimEnd())
    .filter((line) => line && !/^##\[(?:group|endgroup|debug)\]|^section_(?:start|end):/.test(line));
  const near = all.slice(-lines * 4);
  const first = near.findIndex((line) => /\b(?:error|fail(?:ed|ure|s)?|not ok|✖|✗|assert)/i.test(line));
  const from = near.slice(Math.max(0, first - 2));
  // Where it first went wrong, and how it ended.
  const shown = first < 0 || from.length <= lines ? (first < 0 ? all.slice(-lines) : from) : [...from.slice(0, lines - 15), "…", ...from.slice(-15)];
  return clip(shown.join("\n"), 4000);
}
