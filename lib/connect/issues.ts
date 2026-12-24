// GitHub Issues, as a team's tracker (./trackers.ts): the open issues of one repository with the agreed label, which only
// someone who may triage it can put on. It signs in as GitHub's connection does (./github.ts): the operator's App, or
// gh. Not the older board of issues (team.json board "github"), where the issues are the tasks themselves.
import type { RequestIssue } from "../tasks/model.ts";
import { type Settings, settingOf } from "./connections.ts";
import { type GitHub, githubFor, onGithub } from "./github.ts";
import type { At } from "./hosts.ts";
import { json, saidBy } from "./http.ts";
import { whoseOf } from "./problem.ts";
import { type Issue, type Tracker, TrackerProblem } from "./trackers.ts";

interface Row {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  state: "open" | "closed";
  pull_request?: unknown;
}

export function githubIssues(at: At, settings: Settings): Tracker {
  const label = settingOf(settings, "label") ?? "a6g";
  let hub: GitHub | null = null;
  const here = (): GitHub => {
    if (hub) return hub;
    const { repo, host } = onGithub({ ...at, repo: settingOf(settings, "repo") ?? at.repo });
    return (hub = githubFor(at, repo, host, { issues: "write" }));
  };
  const ask = async (method: string, path: string, body?: unknown) => {
    const answer = await here().ask(method, `/repos/${here().repo}${path}`, body);
    if (!answer.ok) throw new TrackerProblem(`${here().repo}${path.split("?")[0]}: ${saidBy(answer)}`, whoseOf(answer));
    return answer;
  };
  // An issue is known by its number, which stays its own.
  const issueAt = (issue: Pick<RequestIssue, "id">): string => `/issues/${issue.id}`;

  return {
    title: "GitHub Issues",
    reach: async () => {
      await ask("GET", "/issues?per_page=1");
      return here().repo;
    },
    changed: async (since) => {
      const which = since === null ? "state=open" : `state=all&since=${encodeURIComponent(new Date(since).toISOString())}`;
      const path = `/repos/${here().repo}/issues?labels=${encodeURIComponent(label)}&${which}&sort=updated&direction=asc`;
      return (await here().all<Row>(path, (rows) => rows, 20))
        .filter((row) => !row.pull_request)
        .map((row): Issue => ({
          id: String(row.number),
          key: `#${row.number}`,
          url: row.html_url,
          title: row.title,
          body: row.body ?? "",
          open: row.state === "open",
        }));
    },
    move: async (issue, to) => {
      // An issue here is open or closed: that the team started is said in a comment.
      if (to === "started") return false;
      if (json<Row>(await ask("GET", issueAt(issue)))?.state === "closed") return true;
      await ask("PATCH", issueAt(issue), { state: "closed", state_reason: to === "done" ? "completed" : "not_planned" });
      return true;
    },
    comment: async (issue, text, mark) => {
      const said = await here().all<{ body: string | null }>(`/repos/${here().repo}${issueAt(issue)}/comments`, (rows) => rows);
      if (said.some((one) => one.body?.includes(mark))) return;
      await ask("POST", `${issueAt(issue)}/comments`, { body: text });
    },
  };
}
