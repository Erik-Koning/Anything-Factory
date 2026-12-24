// Jira and Linear as the factory calls them (lib/connect/jira.ts, linear.ts): the fields and refusals of their published
// APIs, kept in memory. GitHub Issues is part of test/fake-hosts.ts. None is the real service.
import "./helpers.ts";
import { documentOf, plainOf } from "../lib/connect/jira.ts";
import { fakeService, type Service } from "./connected.ts";

export interface FakeIssue {
  id: string;
  key: string;
  title: string;
  body: string;
  labels: string[];
  status: string;
  updated: number;
  comments: string[];
}
export interface FakeTracker extends Service {
  issues: FakeIssue[];
  // A person's change: it's updated now.
  change(issue: FakeIssue, fields: Partial<FakeIssue>): void;
  add(fields: Partial<FakeIssue>): FakeIssue;
  open: string;
  closed: string;
  // Fails the next call whose path or query has this in it.
  fail: string | null;
}

export function kept(open: string, closed: string, prefix: string) {
  const issues: FakeIssue[] = [];
  const change = (issue: FakeIssue, fields: Partial<FakeIssue>): void => void Object.assign(issue, fields, { updated: Date.now() });
  const add = (fields: Partial<FakeIssue>): FakeIssue => {
    const n = issues.length + 1;
    const issue: FakeIssue = {
      id: prefix === "#" ? String(n) : `${10_000 + n}`,
      key: prefix === "#" ? `#${n}` : `${prefix}-${n}`,
      title: "Export as CSV",
      body: "",
      labels: ["a6g"],
      status: open,
      updated: Date.now(),
      comments: [],
      ...fields,
    };
    issues.push(issue);
    return issue;
  };
  return { issues, change, add, open, closed, fail: null as string | null };
}

const CATEGORY: Record<string, string> = {
  "To Do": "new",
  "In Progress": "indeterminate",
  "In Review": "indeterminate",
  Done: "done",
  "Won't do": "done",
};
export const JIRA_KEY = "ATATT3xTEST_token=0123456789";
export async function fakeJira(): Promise<FakeTracker> {
  const state = kept("To Do", "Done", "SHOP");
  const service = await fakeService((call) => {
    const url = new URL(call.path, "http://x");
    if (call.headers.authorization !== `Basic ${Buffer.from(`op@example.com:${JIRA_KEY}`).toString("base64")}`)
      return { status: 401, body: { errorMessages: ["Client must be authenticated to access this resource."] } };
    if (tracker.fail && call.path.includes(tracker.fail)) {
      tracker.fail = null;
      return { status: 503, body: { errorMessages: ["Jira is resting"] } };
    }
    const path = url.pathname.replace("/rest/api/3", "");
    const body = call.body ? JSON.parse(call.body) : {};
    if (path === "/project/SHOP") return { body: { key: "SHOP", name: "Shop" } };
    if (path === "/project/SHOP/statuses") return { body: [{ name: "Task", statuses: Object.keys(CATEGORY).map((name) => ({ name })) }] };
    if (path.startsWith("/project/")) return { status: 404, body: { errorMessages: ["No project could be found with key 'NOPE'."] } };
    if (path === "/search/jql") {
      const asked = /^project = "SHOP" AND labels = "([^"]+)" AND (?:statusCategory != Done|updated >= "-(\d+)m") ORDER BY updated ASC$/.exec(body.jql);
      if (!asked) return { status: 400, body: { errorMessages: [`Error in the JQL Query: ${body.jql}`] } };
      const found = state.issues
        .filter((i) => i.labels.includes(asked[1] ?? ""))
        .filter((i) => (asked[2] ? i.updated >= Date.now() - Number(asked[2]) * 60_000 : CATEGORY[i.status] !== "done"))
        .sort((a, b) => a.updated - b.updated);
      // A page holds one, so the next is always asked for.
      const at = Number(body.nextPageToken ?? 0);
      const row = (i: FakeIssue) => ({
        id: i.id,
        key: i.key,
        fields: {
          summary: i.title,
          description: i.body ? documentOf(i.body) : null,
          status: { name: i.status, statusCategory: { key: CATEGORY[i.status] } },
        },
      });
      const last = at + 1 >= found.length;
      return { body: { issues: found.slice(at, at + 1).map(row), isLast: last, ...(last ? {} : { nextPageToken: String(at + 1) }) } };
    }
    const [, id, what] = /^\/issue\/(\d+)(?:\/(\w+))?$/.exec(path) ?? [];
    const issue = state.issues.find((i) => i.id === id);
    if (!issue) return { status: 404, body: { errorMessages: ["Issue does not exist or you do not have permission to see it."] } };
    if (!what) return { body: { id, key: issue.key, fields: { status: { name: issue.status, statusCategory: { key: CATEGORY[issue.status] } } } } };
    if (what === "transitions") {
      const ways = Object.keys(CATEGORY).map((name, n) => ({
        id: String(n + 1),
        name: `To ${name}`,
        to: { name, statusCategory: { key: CATEGORY[name] } },
      }));
      if (call.method === "GET") return { body: { transitions: ways } };
      const way = ways.find((one) => one.id === body.transition.id);
      if (!way) return { status: 400, body: { errorMessages: ["Transition id is not valid for this issue."] } };
      state.change(issue, { status: way.to.name });
      return { status: 204 };
    }
    if (call.method === "GET") return { body: { comments: issue.comments.map((text) => ({ body: documentOf(text) })) } };
    if (body.body?.type !== "doc" || body.body.version !== 1) return { status: 400, body: { errorMessages: ["Comment body is not valid!"] } };
    state.change(issue, { comments: [...issue.comments, plainOf(body.body)] });
    return { status: 201, body: {} };
  });
  const tracker: FakeTracker = Object.assign(state, service);
  return tracker;
}

const STATES = [
  { id: "s1", name: "Todo", type: "unstarted", position: 1 },
  { id: "s3", name: "In Review", type: "started", position: 3 },
  { id: "s2", name: "In Progress", type: "started", position: 2 },
  { id: "s4", name: "Done", type: "completed", position: 4 },
  { id: "s5", name: "Canceled", type: "canceled", position: 5 },
];
export const LINEAR_KEY = "lin_api_0123456789abcdefghij";
export async function fakeLinear(): Promise<FakeTracker> {
  const state = kept("Todo", "Done", "SHOP");
  const service = await fakeService((call) => {
    if (call.headers.authorization !== LINEAR_KEY) return { status: 401, body: { errors: [{ message: "Authentication required, not authenticated" }] } };
    const { query, variables: v } = JSON.parse(call.body) as { query: string; variables: any };
    if (tracker.fail && query.includes(tracker.fail)) {
      tracker.fail = null;
      return { body: { errors: [{ message: "Linear is resting" }] } };
    }
    const stateOf = (i: FakeIssue) => STATES.find((s) => s.name === i.status);
    const issue = state.issues.find((i) => i.id === v.id);
    if (query.includes("teams(")) return { body: { data: { teams: { nodes: v.team === "SHOP" ? [{ name: "Shop" }] : [] } } } };
    if (query.includes("workflowStates(")) return { body: { data: { workflowStates: { nodes: STATES } } } };
    if (query.includes("issues(")) {
      const { labels, updatedAt, state: open } = v.filter;
      const found = state.issues
        .filter(
          (i) =>
            i.labels.includes(labels.some.name.eq) &&
            (!updatedAt || i.updated >= Date.parse(updatedAt.gte)) &&
            (!open || !open.type.nin.includes(stateOf(i)?.type))
        )
        .sort((a, b) => b.updated - a.updated);
      const at = Number(v.after ?? 0);
      const nodes = found.slice(at, at + 1).map((i) => ({
        id: i.id,
        identifier: i.key,
        title: i.title,
        description: i.body || null,
        url: `https://linear.app/acme/issue/${i.key}`,
        state: stateOf(i),
      }));
      return { body: { data: { issues: { nodes, pageInfo: { hasNextPage: at + 1 < found.length, endCursor: String(at + 1) } } } } };
    }
    if (!issue) return { body: { errors: [{ message: "Entity not found: Issue" }] } };
    if (query.includes("issueUpdate(")) state.change(issue, { status: STATES.find((s) => s.id === v.state)?.name ?? "?" });
    else if (query.includes("commentCreate(")) state.change(issue, { comments: [...issue.comments, v.body] });
    else return { body: { data: { issue: { state: stateOf(issue), comments: { nodes: issue.comments.map((body) => ({ body })) } } } } };
    return { body: { data: { issueUpdate: { success: true }, commentCreate: { success: true } } } };
  });
  const tracker: FakeTracker = Object.assign(state, service);
  return tracker;
}
