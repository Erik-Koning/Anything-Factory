// The HTTP API (app/api/v1): a program, with a token of an admin's, reads their teams, adds requests, answers questions,
// pauses and resumes. What it can do is the table in lib/connect/api.ts, which the MCP server shares. Each call is
// checked twice: the token's own scope and teams, then what its person may do on that team now, by the same rules as the
// pages (access.ts can). It takes no cookie, so a browser's session never reaches it, and what the site asks an
// authenticator code for isn't here. Every write is in the audit log with the token's name.
import { inputOf, NotFound, type Operation, type OperationName, OPERATIONS } from "../../lib/connect/api.ts";
import { refusal } from "../../lib/connect/tokens.ts";
import { type Ability, can, canIn, LIMITS, roleIn, TEAM_PARAM } from "./access.ts";
import { auditToken, bearerOfToken } from "./api-tokens.ts";
import { audit, type AuditAction } from "./audit.ts";
import { takeCodeAttempt } from "./code-attempts.ts";
import { config } from "./config.ts";
import { allTeams, Refused, stakeholderOf, storeFor } from "./factory.ts";
import { answer, bearerOf, fromCdn, ipOf, readBody } from "./machine-api.ts";
import { OPERATOR } from "../../lib/tasks/model.ts";
import { organisationOf } from "../../lib/tasks/organisation.ts";
import { openapi } from "./openapi.ts";
import { organisationsNow } from "./organisations.ts";
import { memberships, takeRequestAllowance } from "./people.ts";
import { statusOf } from "./status.ts";
import { reachOf, trailOf } from "./trail.ts";

// What its person needs for each, as the page that does the same asks for (app/t/[team]).
export const ABILITY: Record<OperationName, Ability> = {
  team: "team:overview",
  tasks: "team:board",
  task: "team:board",
  requests: "requests:send",
  request: "requests:send",
  add_request: "requests:send",
  questions: "proposals:decide",
  answer: "proposals:decide",
  pause: "team:control",
  resume: "team:control",
  trail: "audit:read",
};
const AUDITED: Partial<Record<OperationName, AuditAction>> = {
  add_request: "request.sent",
  answer: "task.answered",
  pause: "team.paused",
  resume: "team.resumed",
};
// Calls one token may make in 15 minutes.
export const CALLS = 900;
const MAX_BODY = 64 * 1024;

const problem = (status: number, error: string, headers: Record<string, string> = {}): Response => answer({ error }, status, headers);
const denied = (error: string): Response => problem(401, error, { "WWW-Authenticate": 'Bearer realm="a6g", error="invalid_token"' });

// The operations at a path, by method, and what the path names.
function at(segments: readonly string[]): { named: Record<string, string>; operations: Partial<Record<string, OperationName>> } {
  const operations: Partial<Record<string, OperationName>> = {};
  let named: Record<string, string> = {};
  for (const [name, { path, method }] of Object.entries<Operation>(OPERATIONS)) {
    const wanted = path.split("/").slice(1);
    if (wanted.length !== segments.length || !wanted.every((part, i) => part.startsWith("{") || part === segments[i])) continue;
    operations[method] = name as OperationName;
    named = Object.fromEntries(wanted.flatMap((part, i) => (part.startsWith("{") ? [[part.slice(1, -1), segments[i] ?? ""]] : [])));
  }
  return { named, operations };
}

// What a call gives an operation: the path's names, with the query or the body.
async function givenIn(request: Request, operation: Operation, named: Record<string, string>): Promise<Record<string, unknown> | Response> {
  const { team: _, ...fields } = named;
  if (operation.method === "GET") {
    const query: Record<string, unknown> = {};
    for (const [name, value] of new URL(request.url).searchParams)
      query[name] = operation.input[name]?.type === "integer" && /^\d{1,9}$/.test(value) ? Number(value) : value;
    return { ...query, ...fields };
  }
  const empty = !request.body || request.headers.get("content-length") === "0";
  const body = empty ? {} : await readBody(request, MAX_BODY);
  if (body === "too big") return problem(413, `Send at most ${MAX_BODY / 1024} KB.`);
  if (!body) return problem(400, "Send a JSON object, as application/json.");
  return { ...body, ...fields };
}

export async function handleApi(request: Request, segments: readonly string[]): Promise<Response> {
  if (!fromCdn(request)) return new Response("Not here.", { status: 403 });
  if (segments.length === 1 && segments[0] === "openapi.json")
    return request.method === "GET" ? answer(openapi(config().baseURL)) : problem(405, "Read it with GET.", { Allow: "GET" });
  const ip = ipOf(request);
  const from = { ip, userAgent: request.headers.get("user-agent") };
  const shown = bearerOf(request);
  if (!shown) return denied("Send your token as Authorization: Bearer <token>.");
  const status = segments.length === 1 && segments[0] === "status";
  let bearer: Awaited<ReturnType<typeof bearerOfToken>>;
  try {
    bearer = await bearerOfToken(shown, ip);
  } catch (error) {
    // The one question that has an answer with no database: a monitor hears that it's the database.
    if (status && request.method === "GET") return answer(statusOf({ database: false, teams: [], machines: [] }), 503);
    throw error;
  }
  if (!bearer) {
    // Once per address in 15 minutes, so a flood can't fill the log.
    if (await takeCodeAttempt(`api-refused-token:${ip ?? "unknown"}`, new Date(), 1))
      await audit({ action: "api-token.refused", outcome: "refused", userId: null, email: null, ...from, detail: "a token that's revoked, expired or made up; more from this address in 15 minutes go unrecorded" }); // prettier-ignore
    return denied("This token isn't one of ours, or it was revoked or has expired.");
  }
  const { token, person } = bearer;
  if (!(await takeCodeAttempt(`api:${token.id}`, new Date(), CALLS)))
    return problem(429, `A token may make ${CALLS} calls in 15 minutes.`, { "Retry-After": "900" });
  if (person.signOnDue)
    return problem(
      403,
      `${person.signOnDue} has its people sign in through it, and whoever this token is for hasn't for a day: it works again once they have.`
    );

  const listed = status || (segments.length === 1 && segments[0] === "teams");
  const { named, operations } = at(segments);
  const name = operations[request.method];
  if (!listed && !Object.keys(operations).length) return problem(404, "There's nothing at that address: /api/v1/openapi.json lists what there is.");
  if (listed ? request.method !== "GET" : !name) {
    const allow = listed ? "GET" : Object.keys(operations).join(", ");
    return problem(405, `That address takes ${allow}.`, { Allow: allow });
  }
  const operation: Operation | null = name ? OPERATIONS[name] : null;
  const team = listed ? null : (named["team"] ?? "");
  const refused = refusal(token, { scope: operation?.scope ?? "read", team: null }, Date.now());
  if (refused)
    return problem(403, `${refused.why[0]?.toUpperCase()}${refused.why.slice(1)}.`, {
      "WWW-Authenticate": 'Bearer realm="a6g", error="insufficient_scope"',
    });
  const teams = (await allTeams()).filter((t) => token.teams.includes(t.name) && roleIn(person, t.name) !== null);
  // Of the teams it reaches and no machine: whose those are is their people's (server/status.ts).
  if (status) {
    const said = statusOf({ database: true, teams, machines: [] });
    return answer(said, said.status === "down" ? 503 : 200);
  }
  if (listed || !name || !operation || team === null) return answer({ teams: teams.map((t) => ({ name: t.name, title: t.title })) });
  const doc = TEAM_PARAM.test(team) ? teams.find((t) => t.name === team) : undefined;
  if (!doc) return problem(404, "This token reaches no such team.");

  const action = AUDITED[name];
  const log = (outcome: "ok" | "refused", target: string | null, detail: string): Promise<void> =>
    action
      ? auditToken(person, { action, outcome, team, target, detail: `with the API token “${token.name}”${detail ? `: ${detail}` : ""}` }, from)
      : Promise.resolve();
  // Its audit trail is the organisation's to read, as on the organisation's own page: only the part written there.
  const home = name === "trail" ? organisationOf(await organisationsNow(), team) : null;
  if (!(home ? canIn(person, ABILITY[name], home.id) : can(person, ABILITY[name], team))) {
    await log("refused", null, "its person may not");
    return problem(403, "The person this token is for can't do that on this team.");
  }
  const given = await givenIn(request, operation, named);
  if (given instanceof Response) return given;
  const read = inputOf(operation.input, given);
  if ("problem" in read) return problem(400, `${read.problem[0]?.toUpperCase()}${read.problem.slice(1)}.`);
  if (name === "add_request" && !(await takeRequestAllowance(person.userId, LIMITS.requestsPerDay)))
    return problem(429, `You've sent ${LIMITS.requestsPerDay} requests and suggestions today, the most a day; send this one tomorrow.`, {
      "Retry-After": "3600",
    });
  const stakeholder = async (): Promise<string> =>
    (await stakeholderOf(team, person, person.admin ? "operator" : ((await memberships({ userId: person.userId, team }))[0]?.label ?? "stakeholder"))).id;
  try {
    const result = await operation.act(
      {
        store: storeFor(team),
        team,
        title: doc.title,
        by: async () => `web:${await stakeholder()}`,
        requestedBy: person.admin ? OPERATOR : "stakeholder",
        from: stakeholder,
        own: !can(person, "requests:all", team),
        trail: async () => {
          const reach = home && (await reachOf(home, team));
          if (!reach) return null;
          // Once a day for each: a program that asks every minute would fill the log.
          if (await takeRequestAllowance(`trail:${token.id}:${team}`, 1))
            await auditToken(person, { action: "trail.exported", outcome: "ok", organisation: home.id, target: team, detail: `with the API token “${token.name}”; more that day go unrecorded` }, from); // prettier-ignore
          return { entries: trailOf(reach.chain), start: reach.start?.seq ?? 0 };
        },
      },
      read.input
    );
    const { id, title } = result as { id?: string; title?: string };
    await log("ok", id ? `${name === "answer" ? "#" : ""}${id}${title ? ` ${title}` : ""}` : null, "");
    return answer(result, operation.method === "POST" ? 201 : 200);
  } catch (error) {
    if (error instanceof NotFound) return problem(404, `There's ${error.message}.`);
    if (error instanceof Refused) {
      await log("refused", named["id"] ? `#${named["id"]}` : null, error.message);
      return problem(409, error.message);
    }
    console.error(error);
    return problem(500, "Something went wrong here; try again.");
  }
}
