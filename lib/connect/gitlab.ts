// GitLab, for merging through merge requests (./land.ts), behind the same interface as GitHub. It signs in with a
// project access token (a6g connect gitlab, with the api and write_repository scopes), kept in this machine's secret
// store; GitLab ends one within a year.
//
// REST API v4: https://docs.gitlab.com/api/
import { type At, type Check, type CheckState, type Host, HostProblem, type Landed, type Objection, type Pull, signIn } from "./hosts.ts";
import { type Answer, call, json, saidBy, wordsOf } from "./http.ts";
import { connectionOf, readKeyOf, settingOf } from "./connections.ts";
import { tailOf } from "./github.ts";
import { quoted } from "../untrusted.ts";

const STATE: Record<string, CheckState> = {
  success: "passed",
  failed: "failed",
  created: "running",
  waiting_for_resource: "running",
  preparing: "running",
  pending: "running",
  running: "running",
  scheduled: "running",
  manual: "running",
};
const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

export async function gitlabHost({ remote, place, repo: named, team, trying }: At): Promise<Host> {
  const settings = trying?.settings ?? connectionOf(team, "gitlab");
  if (!settings) throw new HostProblem(`GitLab isn't connected on this machine: a6g connect gitlab --team ${team}`);
  const repo = named ?? settingOf(settings, "repo") ?? place?.repo;
  if (!repo || !repo.includes("/"))
    throw new HostProblem(`${remote} doesn't say which GitLab project it is: set merge.repo to its path, such as group/name`);
  const site = (
    settingOf(settings, "url") ?? (place && !place.local && place.host.includes(".") ? `https://${place.host}` : "https://gitlab.com")
  ).replace(/\/$/, "");
  const token = trying?.key ?? readKeyOf(team, "gitlab");
  if (!token) throw new HostProblem(`GitLab's token isn't in this machine's secret store: a6g connect gitlab --team ${team}`);
  const at = `${site}/api/v4/projects/${encodeURIComponent(repo)}`;
  const ask = async (method: string, path: string, body?: unknown): Promise<Answer> => {
    const answer = await call(`${at}${path}`, {
      method,
      headers: { "PRIVATE-TOKEN": token, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      timeoutMs: 30_000,
    });
    if (answer.status === 0) throw new HostProblem(answer.problem);
    if (answer.status === 401 && method !== "PUT") throw new HostProblem(`GitLab refused the token (${saidBy(answer)}): it may have expired`);
    if (answer.status === 429) throw new HostProblem("GitLab's limit on calls is used up for now");
    return answer;
  };
  const all = async <T>(path: string, pages = 10): Promise<T[]> => {
    const out: T[] = [];
    for (let page = 1; page <= pages; page++) {
      const answer = await ask("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      if (!answer.ok) throw new HostProblem(`${path.split("?")[0]}: ${saidBy(answer)}`);
      const rows = json<T[]>(answer) ?? [];
      out.push(...rows);
      if (rows.length < 100) break;
    }
    return out;
  };
  const failed = (what: string, answer: Answer): HostProblem => new HostProblem(`GitLab ${what}: ${saidBy(answer)}`);
  const address = `${site}/${repo}.git`;
  type Row = {
    iid: number;
    web_url: string;
    sha: string;
    source_project_id?: number;
    target_project_id?: number;
    merge_commit_sha?: string | null;
    detailed_merge_status?: string;
  };
  const pullOf = (row: Row): Pull => ({ number: row.iid, url: row.web_url, head: row.sha });

  return {
    title: "GitLab",
    ci: "gitlab",
    repo,
    git: async () => (place?.local ? { remote, env: {} } : { remote: address, env: signIn(address, "oauth2", token) }),
    link: (sha) => `${site}/${repo}/-/commit/${sha}`,
    reach: async () => {
      const answer = await ask("GET", "");
      return answer.ok ? null : `${repo}: ${saidBy(answer)}`;
    },
    // "path@group/project" and an address are another project's to change.
    ciConfig: async () => {
      const path = json<{ ci_config_path?: string | null }>(await ask("GET", ""))?.ci_config_path;
      return path && !/@|:\/\//.test(path) ? path.replace(/^\.?\//, "") : null;
    },
    pull: async ({ head, base, title, body }) => {
      // One from a fork has the same branch's name: only one from this project is ours.
      const open = (
        await all<Row>(`/merge_requests?state=opened&source_branch=${encodeURIComponent(head)}&target_branch=${encodeURIComponent(base)}`)
      ).find((row) => row.source_project_id !== undefined && row.source_project_id === row.target_project_id);
      const answer = open
        ? await ask("PUT", `/merge_requests/${open.iid}`, { title, description: body })
        : await ask("POST", "/merge_requests", { source_branch: head, target_branch: base, title, description: body, remove_source_branch: true });
      const row = json<Row>(answer);
      if (!answer.ok || !row) throw failed("couldn't open the merge request", answer);
      return pullOf(row);
    },
    // The jobs of the project's own pipelines on this commit, and beside them the statuses that others put on it.
    checks: async (sha) => {
      type Job = { id: number; name: string; status: string; web_url?: string | null };
      const jobs = new Map<number, Job>();
      for (const source of ["", "&source=parent_pipeline"])
        for (const { id } of await all<{ id: number }>(`/pipelines?sha=${sha}${source}`))
          for (const kind of ["jobs", "bridges"]) for (const job of await all<Job>(`/pipelines/${id}/${kind}`)) jobs.set(job.id, job);
      const statuses = await all<{ id: number; name: string; status: string; target_url: string | null; description: string | null }>(
        `/repository/commits/${sha}/statuses`
      );
      const state = (status: string): CheckState => STATE[status] ?? "nothing";
      return [
        ...[...jobs.values()].map((job): Check => ({
          name: job.name,
          state: state(job.status),
          said: job.status.replaceAll("_", " "),
          by: "gitlab",
          words: null,
          url: job.web_url ?? null,
          ref: String(job.id),
        })),
        ...statuses
          .filter((one) => !jobs.has(one.id))
          .map((one): Check => ({
            name: one.name,
            state: state(one.status),
            said: one.status.replaceAll("_", " "),
            by: null,
            words: [one.description, one.target_url].filter(Boolean).join("\n") || null,
            url: null,
            ref: null,
          })),
      ];
    },
    why: async (check) => {
      // A job's log; a status that someone put there has none, and what it says is its description.
      const log = check.ref ? await ask("GET", `/jobs/${check.ref}/trace`) : null;
      return log?.ok && log.text ? tailOf(log.text) : (check.words ?? check.said);
    },
    mark: async (sha, name, says) => {
      const answer = await ask("POST", `/statuses/${sha}`, { state: "success", name, description: clip(says, 254) });
      // One that's there already with this state is refused, which is what's wanted.
      if (!answer.ok && !/cannot transition status/i.test(wordsOf(answer))) throw failed(`didn't take ${name}`, answer);
    },
    // GitLab lets no status that passed go back to failed, unless it changes that.
    unmark: async (sha, name, says) => (await ask("POST", `/statuses/${sha}`, { state: "failed", name, description: clip(says, 254) })).ok,
    comment: async (pull, sha, key, body) => {
      const mark = `<!-- a6g ${key} ${sha} -->`;
      const said = await all<{ body: string }>(`/merge_requests/${pull.number}/notes?activity_filter=only_comments`);
      if (said.some((one) => one.body.includes(mark))) return;
      const answer = await ask("POST", `/merge_requests/${pull.number}/notes`, { body: `${body}\n\n${mark}` });
      if (!answer.ok) throw failed("didn't take the review", answer);
    },
    // A reviewer's state says neither which commit it's about nor when it was given: land.ts remembers whose it passed on.
    objections: async (pull) => {
      const out: Objection[] = [];
      for (const { state, user } of await all<{ state: string; user: { id: number; username: string } }>(`/merge_requests/${pull.number}/reviewers`)) {
        if (state !== "requested_changes") continue;
        // Developer and up: who may write to the project.
        const member = json<{ access_level?: number }>(await ask("GET", `/members/all/${user.id}`));
        if ((member?.access_level ?? 0) >= 30)
          out.push({ who: user.username, id: `reviewer ${user.id}`, says: `changes requested (${pull.url})`, about: null });
      }
      return out;
    },
    merge: async (pull, { sha, title, message }): Promise<Landed> => {
      const answer = await ask("PUT", `/merge_requests/${pull.number}/merge`, {
        sha,
        squash: false,
        should_remove_source_branch: true,
        merge_commit_message: `${title}\n\n${message}`,
      });
      const row = json<Row>(answer);
      // A project that only fast-forwards makes no merge commit: the commit itself lands.
      if (answer.ok && row) return { sha: row.merge_commit_sha ?? sha };
      // It may have merged and not said so: the integration branch tells (land.ts).
      if (answer.status >= 500) return { wait: saidBy(answer) };
      const now = json<Row>(await ask("GET", `/merge_requests/${pull.number}`))?.detailed_merge_status;
      const words = wordsOf(answer);
      const said = `${words ? quoted(words, 300) : `it answered ${answer.status}`}${now ? ` (${now.replaceAll("_", " ")})` : ""}`;
      if (answer.status === 401 || answer.status === 409) return { refused: said };
      return now === "conflict" || now === "not_open" ? { refused: said } : { wait: said };
    },
  };
}
