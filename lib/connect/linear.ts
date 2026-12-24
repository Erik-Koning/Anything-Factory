// Linear, as a team's tracker (./trackers.ts): the issues of one Linear team with the agreed label. It signs in with a
// person's API key (a6g connect linear), so what it writes there is theirs.
//
// GraphQL API: https://linear.app/developers/graphql
import { quoted } from "../untrusted.ts";
import { type Settings, settingOf } from "./connections.ts";
import { call, json, saidBy } from "./http.ts";
import { whoseOf } from "./problem.ts";
import { type Issue, type Tracker, TrackerProblem } from "./trackers.ts";

// Only the tests answer in its place, on this machine.
const API = (): string => {
  const other = process.env.A6G_LINEAR_URL;
  return other && /^http:\/\/127\.0\.0\.1:\d+$/.test(other) ? other : "https://api.linear.app";
};
const CLOSED = ["completed", "canceled", "duplicate"];

interface Row {
  id: string;
  identifier: string;
  title: string;
  description: string | null;
  url: string;
  state: { name: string; type: string };
}
interface StateRow {
  id: string;
  name: string;
  type: string;
  position: number;
}

export function linear(settings: Settings, key: string): Tracker {
  const team = settingOf(settings, "key") ?? "";
  const label = settingOf(settings, "label") ?? "a6g";
  const ask = async <T>(query: string, variables: Record<string, unknown>): Promise<T> => {
    const answer = await call(`${API()}/graphql`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: key },
      body: JSON.stringify({ query, variables }),
      timeoutMs: 30_000,
    });
    // What's wrong is in its `errors`, whatever the status.
    const body = json<{ data?: T; errors?: { message: string; extensions?: { code?: string } }[] }>(answer);
    const [wrong] = body?.errors ?? [];
    if (wrong) {
      const whose = wrong.extensions?.code === "RATELIMITED" ? "service" : answer.ok ? "item" : whoseOf(answer);
      throw new TrackerProblem(`Linear: ${quoted(wrong.message, 300)}`, whose);
    }
    if (!answer.ok || !body?.data) throw new TrackerProblem(saidBy(answer) || "Linear answered with nothing", answer.ok ? "either" : whoseOf(answer));
    return body.data;
  };
  let states: Promise<StateRow[]> | null = null;
  const statesOf = (): Promise<StateRow[]> =>
    (states ??= ask<{ workflowStates: { nodes: StateRow[] } }>(
      "query($team: String!) { workflowStates(filter: { team: { key: { eq: $team } } }, first: 100) { nodes { id name type position } } }",
      { team }
    ).then((found) => found.workflowStates.nodes));

  return {
    title: "Linear",
    reach: async () => {
      const found = await ask<{ teams: { nodes: { name: string }[] } }>(
        "query($team: String!) { teams(filter: { key: { eq: $team } }) { nodes { name } } }",
        {
          team,
        }
      );
      const [one] = found.teams.nodes;
      if (!one) throw new TrackerProblem(`Linear has no team ${team} this key can see`);
      const names = (await statesOf()).map((state) => state.name);
      for (const to of ["started", "done", "declined"]) {
        const name = settingOf(settings, to);
        if (name && !names.some((have) => have.toLowerCase() === name.toLowerCase()))
          throw new TrackerProblem(`${team} has no status ${name}; it has ${names.join(", ")}`);
      }
      return `team ${team} (${one.name})`;
    },
    changed: async (since) => {
      const filter = {
        team: { key: { eq: team } },
        labels: { some: { name: { eq: label } } },
        ...(since === null ? { state: { type: { nin: CLOSED } } } : { updatedAt: { gte: new Date(since).toISOString() } }),
      };
      const out: Issue[] = [];
      let after: string | null = null;
      for (let page = 0; page < 40; page++) {
        const found: { issues: { nodes: Row[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } = await ask(
          "query($filter: IssueFilter, $after: String) { issues(filter: $filter, first: 50, after: $after, orderBy: updatedAt) { nodes { id identifier title description url state { name type } } pageInfo { hasNextPage endCursor } } }",
          { filter, after }
        );
        for (const row of found.issues.nodes)
          out.push({
            id: row.id,
            key: row.identifier,
            url: row.url,
            title: row.title,
            body: row.description ?? "",
            open: !CLOSED.includes(row.state.type),
          });
        if (!found.issues.pageInfo.hasNextPage || found.issues.pageInfo.endCursor === after) break;
        after = found.issues.pageInfo.endCursor;
      }
      // Newest change first, as Linear lists them: oldest first here, so requests are made in the order they were.
      return out.reverse();
    },
    move: async (issue, to) => {
      const { issue: now } = await ask<{ issue: { state: { name: string; type: string } } }>(
        "query($id: String!) { issue(id: $id) { state { name type } } }",
        {
          id: issue.id,
        }
      );
      const type = { started: "started", done: "completed", declined: "canceled" }[to];
      const name = settingOf(settings, to)?.toLowerCase();
      if (CLOSED.includes(now.state.type) || (name ? now.state.name.toLowerCase() === name : now.state.type === type)) return true;
      const fits = (await statesOf()).filter((state) => (name ? state.name.toLowerCase() === name : state.type === type));
      const [first] = fits.sort((a, b) => a.position - b.position);
      if (!first) return false;
      const { issueUpdate } = await ask<{ issueUpdate: { success: boolean } }>(
        "mutation($id: String!, $state: String!) { issueUpdate(id: $id, input: { stateId: $state }) { success } }",
        { id: issue.id, state: first.id }
      );
      return issueUpdate.success;
    },
    comment: async (issue, text, mark) => {
      const said = await ask<{ issue: { comments: { nodes: { body: string }[] } } }>(
        "query($id: String!) { issue(id: $id) { comments(first: 100, orderBy: createdAt) { nodes { body } } } }",
        { id: issue.id }
      );
      if (said.issue.comments.nodes.some((one) => one.body.includes(mark))) return;
      const { commentCreate } = await ask<{ commentCreate: { success: boolean } }>(
        "mutation($id: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } }",
        { id: issue.id, body: text }
      );
      if (!commentCreate.success) throw new TrackerProblem(`Linear didn't take a comment on ${issue.key}`, "item");
    },
  };
}
