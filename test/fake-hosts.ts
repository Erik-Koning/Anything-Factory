// GitHub and GitLab as the factory calls them (lib/connect/github.ts, gitlab.ts), over a bare repository on this
// machine: the fields and the refusals are the published APIs', and a merge really merges there. Neither is the real
// service, so what these prove is that the factory does what the documentation says.
import { git } from "./helpers.ts";
import { execFileSync } from "node:child_process";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { type FakeIssue, kept } from "./fake-trackers.ts";
import { type Call, fakeService, type Reply, type Service } from "./connected.ts";

export const appKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const APP_PEM = appKeys.privateKey.export({ format: "pem", type: "pkcs1" }).toString();

export interface FakeCheck {
  name: string;
  // As GitHub says it: null while it runs.
  conclusion: string | null;
  // The app that made it, GitHub Actions unless it says.
  app?: string;
  text?: string;
  log?: string;
}
export interface FakePull {
  number: number;
  title: string;
  body: string;
  head: string;
  base: string;
  open: boolean;
  // Opened from a stranger's fork, at this commit.
  fork?: string;
}
export interface FakeReview {
  user: string;
  state: string;
  body: string;
  commit: string;
}
export interface FakeHost extends Service {
  bare: string;
  pulls: FakePull[];
  reviews: FakeReview[];
  // The factory's own statuses, by commit.
  statuses: { sha: string; context: string; state: string; description: string }[];
  // What the host's CI says of a commit when it's asked.
  ci: (sha: string) => FakeCheck[];
  // Statuses the repository's rules want before a merge.
  required: string[];
  approvals: number;
  writers: string[];
  permissions: Record<string, string>[];
  // Runs just before a merge is made: another push in the same moment.
  beforeMerge: () => void;
  sees: string[];
  // The merge is made, and its answer is lost on the way: a proxy's 502, or the line going dead.
  loseAnswer: "502" | "409" | "drop" | null;
  // Every call to a path that has this in it goes unanswered.
  dead: string | null;
  // Where a GitLab project keeps its CI's configuration.
  ciConfig: string | null;
  // The repository's issues.
  tracker: ReturnType<typeof kept>;
}

const at = (bare: string, ref: string): string | null => {
  try {
    return git(bare, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
  } catch {
    return null;
  }
};
// A merge commit of `head` into `base`, as a host makes one.
export function mergeThere(bare: string, base: string, head: string, message: string): string {
  const tree = execFileSync("git", ["merge-tree", "--write-tree", base, head], { cwd: bare, encoding: "utf8" }).split("\n")[0] ?? "";
  const who = { GIT_AUTHOR_NAME: "host", GIT_AUTHOR_EMAIL: "host@example.com", GIT_COMMITTER_NAME: "host", GIT_COMMITTER_EMAIL: "host@example.com" };
  const sha = execFileSync("git", ["commit-tree", tree, "-p", base, "-p", head, "-m", message], {
    cwd: bare,
    encoding: "utf8",
    env: { ...process.env, ...who },
  }).trim();
  return sha;
}

async function fakeHost(bare: string, answer: (host: FakeHost, call: Call, path: string, query: URLSearchParams, body: any) => Reply): Promise<FakeHost> {
  const service = await fakeService((call) => {
    const url = new URL(call.path, "http://x");
    if (host.dead && call.path.includes(host.dead)) return { drop: true };
    return answer(host, call, decodeURIComponent(url.pathname), url.searchParams, call.body ? JSON.parse(call.body) : {});
  });
  const host: FakeHost = {
    ...service,
    bare,
    pulls: [],
    reviews: [],
    statuses: [],
    ci: () => [],
    required: [],
    approvals: 0,
    writers: ["ana"],
    permissions: [],
    beforeMerge: () => {},
    sees: [],
    loseAnswer: null,
    dead: null,
    ciConfig: null,
    tracker: kept("open", "closed", "#"),
  };
  return host;
}

export const fakeGithub = (bare: string, { repo = "acme/shop", app = "Iv23liTEST" } = {}): Promise<FakeHost> =>
  fakeHost(bare, (host, call, path, query, body) => {
    // The log's own address: signed for a minute, on another host, so the sign-in mustn't go there.
    if (path === "/blob/log") return call.headers.authorization ? { status: 403 } : { body: host.sees.at(-1) ?? "" };
    const bearer = (call.headers.authorization ?? "").replace("Bearer ", "");
    if (call.headers["x-github-api-version"] !== "2026-03-10") return { status: 400, body: { message: "Unsupported API version" } };
    const api = path.replace("/api/v3", "");
    if (api === `/repos/${repo}/installation` || api.startsWith("/app/")) {
      const [head = "", claims = "", signature = ""] = bearer.split(".");
      const ok =
        signature && verify("RSA-SHA256", Buffer.from(`${head}.${claims}`), createPublicKey(appKeys.privateKey), Buffer.from(signature, "base64url"));
      const said = ok ? (JSON.parse(Buffer.from(claims, "base64url").toString()) as { iss: string; iat: number; exp: number }) : null;
      const now = Date.now() / 1000;
      if (!said || said.iss !== app || said.iat > now || said.exp < now || said.exp - said.iat > 600)
        return { status: 401, body: { message: "A JSON web token could not be decoded" } };
      if (api.endsWith("/installation")) return { body: { id: 77 } };
      host.permissions.push(body.permissions);
      return { status: 201, body: { token: "ghs_installation", expires_at: new Date(Date.now() + 3_600_000).toISOString() } };
    }
    if (bearer !== "ghs_installation") return { status: 401, body: { message: "Bad credentials" } };
    const rest = api.replace(`/repos/${repo}`, "");
    if (rest === api) return { status: 404, body: { message: "Not Found" } };
    if (rest === "") return { body: { full_name: repo } };
    if (rest.startsWith("/issues")) return issuesThere(host, repo, call, rest, query, body);
    const row = (p: FakePull) => ({
      number: p.number,
      title: p.title,
      html_url: `https://github.example/${repo}/pull/${p.number}`,
      head: { sha: p.fork ?? at(bare, p.head), ref: p.head, repo: { full_name: p.fork ? `${repo.split("/")[0]}/fork` : repo } },
    });
    const commit = /^\/commits\/(\w+)\/(check-runs|status)$/.exec(rest);
    if (commit) {
      const [, sha = "", what] = commit;
      const runs = host.ci(sha);
      if (what === "status") return { body: { state: "success", statuses: standing(host, sha).map((s) => ({ ...s, target_url: null })) } };
      return {
        body: {
          total_count: runs.length,
          check_runs: runs.map((r, i) => ({
            id: 100 + i,
            name: r.name,
            status: r.conclusion === null ? "in_progress" : "completed",
            conclusion: r.conclusion,
            html_url: `https://github.example/${repo}/runs/${100 + i}`,
            app: { id: 15368, slug: r.app ?? "github-actions" },
            details_url: r.log ? `https://github.example/${repo}/actions/runs/9/job/${100 + i}` : null,
          })),
        },
      };
    }
    const run = /^\/check-runs\/(\d+)(\/annotations)?$/.exec(rest);
    const tested = host.pulls.at(-1);
    const checks = run || /^\/actions\//.test(rest) ? host.ci(tested ? (at(bare, tested.head) ?? "") : "") : [];
    if (run)
      return run[2]
        ? { body: [{ path: "src/a.ts", start_line: 3, message: "Expected 2" }] }
        : { body: { output: { title: null, summary: checks[Number(run[1]) - 100]?.text ?? null, text: null } } };
    const job = /^\/actions\/jobs\/(\d+)\/logs$/.exec(rest);
    if (job) {
      host.sees.push(checks[Number(job[1]) - 100]?.log ?? "");
      return { status: 302, headers: { Location: `${host.url}/blob/log` } };
    }
    if (rest === "/pulls" && call.method === "GET")
      return {
        body: host.pulls.filter((p) => p.open && p.base === query.get("base") && `${repo.split("/")[0]}:${p.head}` === query.get("head")).map(row),
      };
    if (rest === "/pulls") {
      if (!at(bare, body.head)) return { status: 422, body: { message: "Validation Failed" } };
      const pull = { number: host.pulls.length + 1, title: body.title, body: body.body, head: body.head, base: body.base, open: true };
      host.pulls.push(pull);
      return { status: 201, body: row(pull) };
    }
    const status = /^\/statuses\/(\w+)$/.exec(rest);
    if (status) {
      host.statuses.push({ sha: status[1] ?? "", context: body.context, state: body.state, description: body.description });
      return { status: 201, body: {} };
    }
    const who = /^\/collaborators\/([\w-]+)\/permission$/.exec(rest);
    if (who) return { body: { permission: host.writers.includes(who[1] ?? "") ? "write" : "read" } };
    const pulls = /^\/pulls\/(\d+)(?:\/(\w+))?$/.exec(rest);
    const pull = host.pulls[Number(pulls?.[1]) - 1];
    if (!pull) return { status: 404, body: { message: "Not Found" } };
    if (!pulls?.[2]) {
      Object.assign(pull, body);
      return { body: row(pull) };
    }
    if (pulls[2] === "reviews") {
      if (call.method === "GET")
        return { body: host.reviews.map((r, i) => ({ id: 700 + i, state: r.state, body: r.body, commit_id: r.commit, user: { login: r.user } })) };
      host.reviews.push({ user: "a6g[bot]", state: body.event === "COMMENT" ? "COMMENTED" : body.event, body: body.body, commit: body.commit_id });
      return { body: {} };
    }
    return mergePull(
      host,
      pull,
      body.sha,
      `${body.commit_title}\n\n${body.commit_message}`,
      (status, message) => ({ status, body: { message } }),
      (sha) => ({ body: { sha, merged: true, message: "Pull Request successfully merged" } })
    );
  });

function issuesThere(host: FakeHost, repo: string, call: Call, rest: string, query: URLSearchParams, body: any): Reply {
  const { tracker } = host;
  if (tracker.fail && call.path.includes(tracker.fail)) {
    tracker.fail = null;
    return { status: 503, body: { message: "GitHub is resting" } };
  }
  const row = (i: FakeIssue) => ({
    number: Number(i.id),
    title: i.title,
    body: i.body || null,
    html_url: `https://github.example/${repo}/issues/${i.id}`,
    state: i.status,
  });
  const [, id, what] = /^\/issues(?:\/(\d+)(?:\/(\w+))?)?$/.exec(rest) ?? [];
  if (!id) {
    const since = query.get("since");
    const found = tracker.issues
      .filter((i) => !query.get("labels") || i.labels.includes(query.get("labels") ?? ""))
      .filter((i) => (query.get("state") === "all" || i.status === "open") && (!since || i.updated >= Date.parse(since)));
    // A pull request is an issue too, in this list.
    return { body: [...found.map(row), { number: 999, title: "A pull request", body: null, state: "open", pull_request: {} }] };
  }
  const issue = tracker.issues.find((i) => i.id === id);
  if (!issue) return { status: 404, body: { message: "Not Found" } };
  if (what === "comments") {
    if (call.method === "GET") return { body: issue.comments.map((text) => ({ body: text })) };
    tracker.change(issue, { comments: [...issue.comments, body.body] });
    return { status: 201, body: {} };
  }
  if (call.method === "PATCH") tracker.change(issue, { status: body.state === "closed" ? `closed` : body.state });
  return { body: row(issue) };
}

const idOf = (user: string): number => [...user].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 1e6, 7);
// The last status of each name on a commit is the one that stands.
const standing = (host: FakeHost, sha: string) => [...new Map(host.statuses.filter((s) => s.sha === sha).map((s) => [s.context, s])).values()];

function mergePull(
  host: FakeHost,
  pull: FakePull,
  sha: string,
  message: string,
  no: (status: number, message: string) => Reply,
  yes: (sha: string) => Reply
): Reply {
  const head = pull.fork ?? at(host.bare, pull.head);
  if (sha !== head) return no(409, "Head branch was modified. Review and try the merge again.");
  const green = (name: string): boolean =>
    host.ci(sha).some((c) => c.name === name && c.conclusion === "success") ||
    standing(host, sha).some((s) => s.context === name && s.state === "success");
  const missing = host.required.filter((name) => !green(name));
  if (missing.length) return no(405, `Required status check "${missing[0]}" is expected.`);
  if (host.reviews.filter((r) => r.state === "APPROVED" && host.writers.includes(r.user)).length < host.approvals)
    return no(405, `At least ${host.approvals} approving review is required by reviewers with write access.`);
  host.beforeMerge();
  const landed = mergeThere(host.bare, at(host.bare, pull.base) ?? "", head, message);
  git(host.bare, "update-ref", `refs/heads/${pull.base}`, landed);
  pull.open = false;
  return host.loseAnswer === "drop" ? { drop: true } : host.loseAnswer ? no(Number(host.loseAnswer), "Not this time") : yes(landed);
}

export const fakeGitlab = (bare: string, { repo = "acme/web/shop", token = "glpat-test-token" } = {}): Promise<FakeHost> =>
  fakeHost(bare, (host, call, path, query, body) => {
    if (call.headers["private-token"] !== token) return { status: 401, body: { message: "401 Unauthorized" } };
    const root = `/api/v4/projects/${repo}`;
    if (!path.startsWith(root) || !call.path.includes(encodeURIComponent(repo))) return { status: 404, body: { message: "404 Project Not Found" } };
    const rest = path.slice(root.length);
    if (rest === "") return { body: { path_with_namespace: repo, ci_config_path: host.ciConfig } };
    const row = (p: FakePull, extra = {}) => ({
      iid: p.number,
      web_url: `https://gitlab.example/${repo}/-/merge_requests/${p.number}`,
      sha: p.fork ?? at(bare, p.head),
      source_project_id: p.fork ? 99 : 1,
      target_project_id: 1,
      ...extra,
    });
    const commit = /^\/repository\/commits\/(\w+)\/statuses$/.exec(rest);
    // The jobs of its pipelines and the statuses that others put there, in one list; and the jobs alone, by pipeline.
    const jobs = (sha: string) => host.ci(sha).map((c, i) => ({ id: 500 + i, name: c.name, status: c.conclusion ?? "running", web_url: `https://gitlab.example/${repo}/-/jobs/${500 + i}` })); // prettier-ignore
    if (commit)
      return {
        body: [
          ...jobs(commit[1] ?? "").map((job) => ({ ...job, target_url: null, description: null, allow_failure: false })),
          ...standing(host, commit[1] ?? "").map((s, i) => ({
            id: 900 + i,
            name: s.context,
            status: s.state,
            target_url: null,
            description: s.description,
          })),
        ],
      };
    if (rest === "/pipelines") return { body: query.get("source") ? [] : [{ id: 9, sha: query.get("sha"), source: "push" }] };
    const pipeline = /^\/pipelines\/9\/(jobs|bridges)$/.exec(rest);
    if (pipeline) return { body: pipeline[1] === "jobs" ? jobs(at(bare, host.pulls.findLast((p) => !p.fork)?.head ?? "") ?? "") : [] };
    const trace = /^\/jobs\/(\d+)\/trace$/.exec(rest);
    if (trace) {
      const pull = host.pulls.at(-1);
      return { body: host.ci(pull ? (at(bare, pull.head) ?? "") : "")[Number(trace[1]) - 500]?.log ?? "", headers: { "Content-Type": "text/plain" } };
    }
    const status = /^\/statuses\/(\w+)$/.exec(rest);
    if (status) {
      // One that ended stays as it ended.
      if (host.statuses.some((s) => s.sha === status[1] && s.context === body.name))
        return { status: 400, body: { message: `Cannot transition status via :${body.state === "failed" ? "drop" : "succeed"} from :success` } };
      host.statuses.push({ sha: status[1] ?? "", context: body.name, state: body.state, description: body.description });
      return { status: 201, body: {} };
    }
    if (rest === "/merge_requests" && call.method === "GET")
      return {
        body: host.pulls
          .filter((p) => p.open && p.head === query.get("source_branch") && p.base === query.get("target_branch"))
          .reverse()
          .map((p) => row(p)), // the newest first, as GitLab lists them
      };
    if (rest === "/merge_requests") {
      const pull = {
        number: host.pulls.length + 1,
        title: body.title,
        body: body.description,
        head: body.source_branch,
        base: body.target_branch,
        open: true,
      };
      host.pulls.push(pull);
      return { status: 201, body: row(pull) };
    }
    const member = /^\/members\/all\/(\d+)$/.exec(rest);
    if (member) {
      const who = host.reviews.find((r) => idOf(r.user) === Number(member[1]))?.user;
      return who
        ? { body: { id: Number(member[1]), username: who, access_level: host.writers.includes(who) ? 30 : 20 } }
        : { status: 404, body: { message: "404 Not found" } };
    }
    const requests = /^\/merge_requests\/(\d+)(?:\/(\w+))?$/.exec(rest);
    const pull = host.pulls[Number(requests?.[1]) - 1];
    if (!pull) return { status: 404, body: { message: "404 Not found" } };
    if (!requests?.[2]) {
      if (call.method === "PUT") Object.assign(pull, { title: body.title, body: body.description });
      return { body: row(pull, { detailed_merge_status: "ci_must_pass" }) };
    }
    if (requests[2] === "notes") {
      if (call.method === "GET") return { body: host.reviews.map((r) => ({ body: r.body })) };
      host.reviews.push({ user: "a6g", state: "COMMENTED", body: body.body, commit: "" });
      return { status: 201, body: {} };
    }
    if (requests[2] === "reviewers")
      return {
        body: host.reviews.filter((r) => r.state === "requested_changes").map((r) => ({ state: r.state, user: { id: idOf(r.user), username: r.user } })),
      };
    return mergePull(
      host,
      pull,
      body.sha,
      body.merge_commit_message,
      (status, message) => ({ status, body: { message } }),
      (sha) => ({ body: row(pull, { state: "merged", merge_commit_sha: sha }) })
    );
  });
