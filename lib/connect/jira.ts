// Jira Cloud, as a team's tracker (./trackers.ts): the issues of one project with the agreed label. It signs in as the
// person whose API token it is (a6g connect jira), so what it writes there is theirs.
//
// REST API v3: https://developer.atlassian.com/cloud/jira/platform/rest/v3/
import type { RequestIssue } from "../tasks/model.ts";
import { type Settings, settingOf } from "./connections.ts";
import { type Answer, call, json, saidBy } from "./http.ts";
import { whoseOf } from "./problem.ts";
import { type Issue, type Move, type Tracker, TrackerProblem } from "./trackers.ts";

// Jira's documents (Atlassian Document Format), as words and back.
interface Node {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: { href?: string } }[];
  content?: Node[];
}
const BLOCKS = new Set(["paragraph", "heading", "codeBlock", "blockquote", "panel", "tableRow", "expand"]);
export function plainOf(node: Node | string | null | undefined): string {
  if (!node) return "";
  if (typeof node === "string") return node;
  const inside = (node.content ?? []).map(plainOf).join("");
  const attr = (name: string): string => (typeof node.attrs?.[name] === "string" ? (node.attrs[name] as string) : "");
  switch (node.type) {
    case "doc":
      return inside.replace(/\n{3,}/g, "\n\n").trim();
    case "text": {
      const href = node.marks?.find((mark) => mark.type === "link")?.attrs?.href;
      return `${node.text ?? ""}${href && href !== node.text ? ` (${href})` : ""}`;
    }
    case "hardBreak":
      return "\n";
    case "rule":
      return "---\n";
    case "mention":
    case "emoji":
    case "status":
      return attr("text") || attr("shortName");
    case "inlineCard":
    case "blockCard":
    case "embedCard":
      return attr("url");
    case "media":
    case "mediaInline":
      return "(a file on the issue)\n";
    case "listItem":
      return `- ${inside.trim()}\n`;
    case "taskItem":
      return `- [${node.attrs?.["state"] === "DONE" ? "x" : " "}] ${inside.trim()}\n`;
    case "tableCell":
    case "tableHeader":
      return `| ${inside.trim()} `;
    case "bulletList":
    case "orderedList":
      return `${inside}\n`;
    default:
      return BLOCKS.has(node.type ?? "") ? `${inside}\n\n` : inside;
  }
}
export const documentOf = (text: string): Node => ({
  type: "doc",
  ...{ version: 1 },
  content: text.split(/\n{2,}/).map((paragraph) => ({
    type: "paragraph",
    content: paragraph
      .split(/(https?:\/\/[^\s<>"]+)/)
      .filter(Boolean)
      .map((part) =>
        /^https?:\/\//.test(part) ? { type: "text", text: part, marks: [{ type: "link", attrs: { href: part } }] } : { type: "text", text: part }
      ),
  })),
});

interface Row {
  id: string;
  key: string;
  fields: { summary?: string | null; description?: Node | null; status?: { name: string; statusCategory?: { key?: string } } };
}
interface Transition {
  id: string;
  to: { name: string; statusCategory?: { key?: string } };
}

export function jira(settings: Settings, key: string): Tracker {
  const site = (settingOf(settings, "url") ?? "").replace(/\/$/, "");
  const project = settingOf(settings, "project") ?? "";
  const label = settingOf(settings, "label") ?? "a6g";
  const auth = `Basic ${Buffer.from(`${settingOf(settings, "email")}:${key}`).toString("base64")}`;
  const ask = async (method: string, path: string, body?: unknown): Promise<Answer> => {
    const answer = await call(`${site}/rest/api/3${path}`, {
      method,
      headers: { Accept: "application/json", Authorization: auth, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      timeoutMs: 30_000,
    });
    if (answer.status === 401) throw new TrackerProblem("Jira refused the API token: it may have ended, or the email isn't its owner's", "service");
    if (!answer.ok) throw new TrackerProblem(saidBy(answer), whoseOf(answer));
    return answer;
  };
  const wanted = (to: Move): string | undefined => settingOf(settings, to)?.toLowerCase();
  const issueAt = (issue: Pick<RequestIssue, "id">): string => `/issue/${encodeURIComponent(issue.id)}`;

  return {
    title: "Jira",
    reach: async () => {
      const found = json<{ name?: string }>(await ask("GET", `/project/${project}`));
      const kinds = json<{ statuses: { name: string }[] }[]>(await ask("GET", `/project/${project}/statuses`)) ?? [];
      const names = [...new Set(kinds.flatMap((one) => one.statuses.map((status) => status.name)))];
      for (const to of ["started", "done", "declined"] as const) {
        const name = wanted(to);
        if (name && !names.some((one) => one.toLowerCase() === name))
          throw new TrackerProblem(`${project} has no status ${settingOf(settings, to)}; it has ${names.join(", ")}`);
      }
      return `project ${project} (${found?.name ?? ""})`;
    },
    changed: async (since) => {
      // Relative, since Jira reads a date in the person's own time zone.
      const minutes = since === null ? null : Math.max(1, Math.ceil((Date.now() - since) / 60_000));
      const jql = `project = "${project}" AND labels = "${label}" AND ${minutes === null ? "statusCategory != Done" : `updated >= "-${minutes}m"`} ORDER BY updated ASC`;
      const out: Issue[] = [];
      let page: string | undefined;
      for (let i = 0; i < 20; i++) {
        const body = json<{ issues?: Row[]; isLast?: boolean; nextPageToken?: string }>(
          await ask("POST", "/search/jql", {
            jql,
            fields: ["summary", "description", "status"],
            maxResults: 100,
            ...(page ? { nextPageToken: page } : {}),
          })
        );
        for (const row of body?.issues ?? [])
          out.push({
            id: row.id,
            key: row.key,
            url: `${site}/browse/${row.key}`,
            title: row.fields.summary ?? row.key,
            body: plainOf(row.fields.description),
            open: row.fields.status?.statusCategory?.key !== "done",
          });
        // A page that names itself as the next one would go round for ever.
        if (body?.isLast !== false || !body.nextPageToken || body.nextPageToken === page) break;
        page = body.nextPageToken;
      }
      return out;
    },
    move: async (issue, to) => {
      const now = json<Row>(await ask("GET", `${issueAt(issue)}?fields=status`))?.fields.status;
      const name = wanted(to);
      const category = to === "started" ? "indeterminate" : "done";
      if (now?.statusCategory?.key === "done" || now?.name.toLowerCase() === name || (!name && now?.statusCategory?.key === category)) return true;
      const ways = json<{ transitions?: Transition[] }>(await ask("GET", `${issueAt(issue)}/transitions`))?.transitions ?? [];
      const fits = ways.filter((way) => (name ? way.to.name.toLowerCase() === name : way.to.statusCategory?.key === category));
      // Closing one that won't be done as "Done" would say the wrong thing: only a status that says so will do.
      const no = /won.?t|declin|reject|cancel|abandon/i;
      const way = name ? fits[0] : to === "declined" ? fits.find((one) => no.test(one.to.name)) : (fits.find((one) => !no.test(one.to.name)) ?? undefined);
      if (!way) return false;
      await ask("POST", `${issueAt(issue)}/transitions`, { transition: { id: way.id } });
      return true;
    },
    comment: async (issue, text, mark) => {
      const said = json<{ comments?: { body?: Node }[] }>(await ask("GET", `${issueAt(issue)}/comment?orderBy=-created&maxResults=100`));
      if (said?.comments?.some((one) => plainOf(one.body).includes(mark))) return;
      await ask("POST", `${issueAt(issue)}/comment`, { body: documentOf(text) });
    },
  };
}
