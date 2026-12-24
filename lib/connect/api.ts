// What a program with a token may read and do of a team: one table, which the HTTP API (web/app/api/v1, and its OpenAPI
// description) and the MCP server (a6g mcp) are both made from, so neither can do what the other can't. Each writes
// through the factory's own code, as the person who made the token. What's here needs no authenticator code on the
// site either: deciding a proposal, a budget, a secret, allowing a commit or deleting a team isn't here, on purpose.
// Free of the CLI, so the web app runs the same code.
import { createHash } from "node:crypto";
import { answer, waitsOnOperator } from "../tasks/answer.ts";
import { type Control, HOLD_SCOPES, holdOf, isHoldScope, pauseControl, resumeControl } from "../tasks/controls.ts";
import { answersOn, type FeatureRequest, type Note, OPERATOR, Refused, STATUSES, type Task, waitingSince } from "../tasks/model.ts";
import { rightRefusal } from "../tasks/organisation.ts";
import { addRequest } from "../tasks/requests.ts";
import type { Store } from "../tasks/store.ts";
import type { TrailStore } from "../tasks/trail.ts";
import type { Scope } from "./tokens.ts";

// A team, as a caller reaches it. `by` is who its pauses are recorded as, `from` whose its requests are (a
// stakeholder's id), and `own` limits what's read to that person's own requests.
export interface Door {
  store: Store;
  team: string;
  title: string;
  by(): Promise<string>;
  requestedBy: string;
  from(): Promise<string>;
  own?: boolean;
  // The team's audit trail as this caller may read it, from the entry after `start` on, or null where there's none.
  trail(): Promise<{ entries: Pick<TrailStore, "read" | "head">; start: number } | null>;
}

export interface Input {
  says: string;
  type: "string" | "integer" | "strings";
  needed?: boolean;
  max?: number;
  oneOf?: readonly string[];
}
export interface Operation {
  scope: Scope;
  says: string;
  // Where the HTTP API has it, and how a program that calls it by name (MCP) knows it.
  method: "GET" | "POST";
  path: string;
  input: Record<string, Input>;
  act(door: Door, input: Record<string, unknown>): Promise<unknown>;
}

const LIMITS = { title: 200, body: 20_000, note: 2_000 };
const TASK = { says: "The task's number", type: "string", needed: true, max: 10 } as const;

const taskView = (t: Task) => ({
  id: t.id,
  title: t.title,
  kind: t.kind,
  status: t.status,
  severity: t.severity,
  parent: t.parent,
  after: t.after,
  branch: t.branch,
  commit: t.sha,
  createdAt: t.createdAt,
  updatedAt: t.updatedAt,
});
const noteView = (n: Note) => ({ at: n.at, by: n.by, text: n.text, answer: n.kind === "answer" });
const requestView = (r: FeatureRequest) => ({
  id: r.id,
  title: r.title,
  body: r.body,
  from: r.from,
  status: r.status,
  tasks: r.tasks,
  notes: r.notes.map(noteView),
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

// The options as they're offered, each by its letter.
export const optionsOf = (t: Task) => (t.ask?.options ?? []).map((text, i) => ({ option: String.fromCharCode(97 + i), text }));
// The question as it stands: an answer names it, so one the team changed since isn't answered unread.
export const seenOf = (t: Task): string =>
  createHash("sha256")
    .update(JSON.stringify([t.id, t.title, t.body, t.ask ?? null, waitingSince(t)]))
    .digest("hex")
    .slice(0, 16);
const questionView = (t: Task) => ({
  id: t.id,
  title: t.title,
  status: t.status,
  since: waitingSince(t),
  question: t.ask?.headline ?? t.title,
  // What the team wrote where it put no question of its own.
  detail: t.ask?.reason ?? t.notes.findLast((n) => n.kind !== "answer")?.text ?? t.body,
  options: optionsOf(t),
  recommendation: t.ask?.recommendation ?? null,
  answered: answersOn(t).length > 0,
  seen: seenOf(t),
});

const controlView = (c: Control) => ({ id: c.id, kind: c.kind, scope: c.scope, tasks: c.tasks, journeys: c.journeys, at: c.at, note: c.note });
const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

// An answer in the words the site gives it (web/server/inbox.ts answerText).
function said(t: Task, option: string, text: string): { text: string; recommended: boolean } {
  const added = text.trim();
  if (!option) return { text: added, recommended: false };
  if (option === "recommended") {
    if (!t.ask?.recommendation.trim()) throw new Refused(`#${t.id} carries no recommendation to go with`);
    return added
      ? { text: `Go with your recommendation: ${t.ask.recommendation.trim()}\n\n${added}`, recommended: false }
      : { text: "", recommended: true };
  }
  const chosen = optionsOf(t).find((one) => one.option === option);
  if (!chosen) throw new Refused(`#${t.id} has no option "${option}"`);
  return { text: [`(${chosen.option}) ${sentence(chosen.text)}`, added].filter(Boolean).join("\n\n"), recommended: false };
}

// An answer to a question as it was read: an option, the recommendation, or words of the operator's own. Chat answers
// through here too (chat.ts).
export async function answerSeen(store: Store, ask: { id: string; seen: string; option?: string; text: string; since?: number }): Promise<Task> {
  const t = await one(store.tasks.get(ask.id), `task #${ask.id}`);
  if (waitsOnOperator(t) && ask.seen !== seenOf(t)) throw new Refused(`the team changed #${t.id} since you read it: read it again, then answer`);
  const { text, recommended } = said(t, ask.option ?? "", ask.text);
  // The same answer given twice by a run that was cut short after the first is one.
  if (ask.since !== undefined) {
    const words = recommended ? `Go with your recommendation: ${t.ask?.recommendation.trim()}` : text;
    if (t.notes.some((n) => n.kind === "answer" && n.text === words && Date.parse(n.at) >= (ask.since ?? 0))) return t;
  }
  return answer(store, t.id, { who: OPERATOR, text, recommended, seen: recommended ? t.ask?.recommendation : undefined, read: t });
}

const one = async <T>(found: Promise<T | null>, what: string): Promise<T> => {
  const doc = await found;
  if (!doc) throw new NotFound(`no ${what}`);
  return doc;
};
export class NotFound extends Refused {}

export const OPERATIONS = {
  team: {
    scope: "read",
    says: "A team's state: whether it's running, what's in progress and how much waits on you",
    method: "GET",
    path: "/teams/{team}",
    input: {},
    act: async ({ store, team, title }) => {
      const [doc, tasks, controls] = await Promise.all([store.team(), store.tasks.all(), store.controls.all()]);
      const work = tasks.filter((t) => t.kind !== "journey");
      const hold = holdOf(controls);
      const paused = hold ? controls.find((c) => c.id === hold.control) : null;
      return {
        name: team,
        title,
        // As its machine last said, and the pause asked for since, if one is in force.
        state: doc?.status?.state ?? (hold ? "paused" : "active"),
        at: doc?.status?.at ?? null,
        members: doc?.status?.members ?? null,
        pause: paused ? controlView(paused) : null,
        tasks: Object.fromEntries(STATUSES.map((status) => [status, work.filter((t) => t.status === status).length]).filter(([, n]) => n)),
        waiting: tasks.filter((t) => waitsOnOperator(t) && !answersOn(t).length).length,
      };
    },
  },
  tasks: {
    scope: "read",
    says: "A team's tasks, the latest changed first",
    method: "GET",
    path: "/teams/{team}/tasks",
    input: {
      status: { says: "Only those with this status", type: "string", oneOf: STATUSES },
      limit: { says: "At most this many, up to 500; 100 unless said", type: "integer", max: 500 },
    },
    act: async ({ store }, { status, limit }) => {
      const all = (await store.tasks.all()).filter((t) => !status || t.status === status);
      all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || Number(b.id) - Number(a.id));
      return { total: all.length, tasks: all.slice(0, Number(limit ?? 100)).map(taskView) };
    },
  },
  task: {
    scope: "read",
    says: "One task: what it asks for, its notes, and what happened to it",
    method: "GET",
    path: "/teams/{team}/tasks/{id}",
    input: { id: TASK },
    act: async ({ store }, { id }) => {
      const t = await one(store.tasks.get(String(id)), `task #${id}`);
      return { ...taskView(t), body: t.body, notes: t.notes.map(noteView), history: t.history.map(({ at, by, what }) => ({ at, by, what })) };
    },
  },
  requests: {
    scope: "read",
    says: "What the team was asked for, the newest first",
    method: "GET",
    path: "/teams/{team}/requests",
    input: { limit: { says: "At most this many, up to 500; 100 unless said", type: "integer", max: 500 } },
    act: async (door, { limit }) => {
      const from = door.own ? await door.from() : null;
      const all = (await door.store.requests.all()).filter((r) => from === null || r.from === from).reverse();
      return { total: all.length, requests: all.slice(0, Number(limit ?? 100)).map(requestView) };
    },
  },
  request: {
    scope: "read",
    says: "One request, and the tasks it became",
    method: "GET",
    path: "/teams/{team}/requests/{id}",
    input: { id: { says: "The request's id, such as r12", type: "string", needed: true, max: 10 } },
    act: async (door, { id }) => {
      const request = await one(door.store.requests.get(String(id)), `request ${id}`);
      if (door.own && request.from !== (await door.from())) throw new NotFound(`no request ${id}`);
      return requestView(request);
    },
  },
  add_request: {
    scope: "requests",
    says: "Ask the team for something. The planner reads it, and it becomes tasks or an answer",
    method: "POST",
    path: "/teams/{team}/requests",
    input: {
      title: { says: "What you'd like, in a line", type: "string", needed: true, max: LIMITS.title },
      body: { says: "The detail", type: "string", max: LIMITS.body },
    },
    act: async (door, { title, body }) =>
      requestView(
        await addRequest(door.store, door.team, {
          title: String(title).trim(),
          body: String(body ?? "").trim(),
          from: await door.from(),
          by: door.requestedBy,
        })
      ),
  },
  questions: {
    scope: "read",
    says: "What waits on you: the team's questions, and the work it's blocked on",
    method: "GET",
    path: "/teams/{team}/questions",
    input: {},
    act: async ({ store }) => {
      // A direction proposal has verdicts of its own, on its review page.
      const waiting = (await store.tasks.all()).filter((t) => waitsOnOperator(t) && t.kind !== "direction");
      return { questions: waiting.sort((a, b) => waitingSince(a).localeCompare(waitingSince(b))).map(questionView) };
    },
  },
  answer: {
    scope: "answers",
    says: "Answer one of them as yourself: an option, your own words, or both",
    method: "POST",
    path: "/teams/{team}/questions/{id}/answer",
    input: {
      id: TASK,
      seen: { says: "The question's `seen`, as you read it: one the team changed since isn't answered", type: "string", needed: true, max: 16 },
      option: { says: 'The letter of the option you take, or "recommended"', type: "string", max: 11 },
      text: { says: "Your answer in words, or what you add to the option", type: "string", max: LIMITS.note },
    },
    act: async ({ store }, { id, seen, option, text }) => {
      const answered = await answerSeen(store, { id: String(id), seen: String(seen), option: String(option ?? ""), text: String(text ?? "") });
      return { ...taskView(answered), answer: answered.notes.at(-1)?.text ?? "" };
    },
  },
  pause: {
    scope: "control",
    says: "Pause the team: now, once the work under way is done, or once its journeys are",
    method: "POST",
    path: "/teams/{team}/pause",
    input: {
      scope: { says: "When it pauses; now unless said", type: "string", oneOf: HOLD_SCOPES },
      journeys: { says: "With journeys: those to finish first; all under way unless said", type: "strings", max: 50 },
      note: { says: "Why, for the team", type: "string", max: LIMITS.note },
    },
    act: async ({ store, team, by }, { scope = "now", journeys, note }) => {
      if (!isHoldScope(scope)) throw new Refused("say when it pauses");
      const ask = { scope, by: await by(), note: String(note ?? ""), ...(Array.isArray(journeys) ? { journeys: journeys.map(String) } : {}) };
      return controlView(await store.controls.create(pauseControl(await store.tasks.all(), team, ask)));
    },
  },
  resume: {
    scope: "control",
    says: "Resume the team",
    method: "POST",
    path: "/teams/{team}/resume",
    input: { note: { says: "What you'd like it to know, as your feedback to the planner", type: "string", max: LIMITS.note } },
    act: async ({ store, team, by }, { note }) => {
      const ask = resumeControl(team, await by(), String(note ?? ""));
      // Where the organisation says who starts its teams again, that's done on the web app, signed in: the team's lead
      // would refuse this one, so it's said here.
      const withheld = rightRefusal(await store.organisation(), "run", undefined, ask.at, { one: true });
      if (withheld) throw new Refused(withheld);
      return controlView(await store.controls.create(ask));
    },
  },
  trail: {
    scope: "trail",
    says: "The team's audit trail, the oldest first: ask again after the last one you have for what came since",
    method: "GET",
    path: "/teams/{team}/trail",
    input: {
      after: { says: "Only the entries after this one, by its `seq`; from the first there is unless said", type: "integer" },
      limit: { says: "At most this many, up to 1000; 100 unless said", type: "integer", max: 1000 },
    },
    act: async (door, { after, limit }) => {
      const trail = await door.trail();
      const head = await trail?.entries.head();
      if (!trail) throw new NotFound(`no audit trail of ${door.team} to read here`);
      if (!head) return { entries: [], more: false };
      // From the first still kept: what its organisation let go of is a step in the numbers, never an empty answer.
      const from = Math.max(Number(after ?? 0), trail.start, head.from - 1) + 1;
      const entries = await trail.entries.read(from, from + Number(limit ?? 100) - 1);
      return { entries, more: (entries.at(-1)?.seq ?? head.seq) < head.seq };
    },
  },
} as const satisfies Record<string, Operation>;
export type OperationName = keyof typeof OPERATIONS;
export const operation = (name: string): Operation | null => (Object.hasOwn(OPERATIONS, name) ? OPERATIONS[name as OperationName] : null);

// The input as the operation takes it, or what's wrong with it. Anything it doesn't name is refused, so a mistyped
// field is never quietly ignored.
export function inputOf(wanted: Record<string, Input>, given: Record<string, unknown>): { input: Record<string, unknown> } | { problem: string } {
  const unknown = Object.keys(given).find((name) => !Object.hasOwn(wanted, name));
  if (unknown !== undefined) return { problem: `there's no "${unknown.slice(0, 40)}" here` };
  const input: Record<string, unknown> = {};
  for (const [name, { type, needed, max, oneOf }] of Object.entries(wanted)) {
    const value = given[name];
    if (value === undefined || value === null || value === "") {
      if (needed) return { problem: `"${name}" is needed` };
      continue;
    }
    if (type === "integer") {
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > (max ?? Infinity))
        return { problem: `"${name}" is a whole number from 1${max ? ` to ${max}` : ""}` };
    } else if (type === "strings") {
      if (!Array.isArray(value) || value.length > (max ?? Infinity) || !value.every((v) => typeof v === "string" && v.length <= 100))
        return { problem: `"${name}" is a list of up to ${max} words` };
    } else {
      if (typeof value !== "string") return { problem: `"${name}" is text` };
      if (needed && !value.trim()) return { problem: `"${name}" is needed` };
      if (max && value.length > max) return { problem: `"${name}" is at most ${max} characters` };
      if (oneOf && !oneOf.includes(value)) return { problem: `"${name}" is one of ${oneOf.join(", ")}` };
    }
    input[name] = value;
  }
  return { input };
}

// The same, as the JSON Schema an MCP client and an OpenAPI reader take.
export function schemaOf(wanted: Record<string, Input>, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const properties = Object.fromEntries(
    Object.entries(wanted).map(([name, { says, type, max, oneOf }]) => [
      name,
      type === "strings"
        ? { type: "array", items: { type: "string" }, ...(max ? { maxItems: max } : {}), description: says }
        : type === "integer"
          ? { type, minimum: 1, ...(max ? { maximum: max } : {}), description: says }
          : { type, ...(max ? { maxLength: max } : {}), ...(oneOf ? { enum: [...oneOf] } : {}), description: says },
    ])
  );
  const required = [
    ...Object.keys(extra),
    ...Object.entries(wanted)
      .filter(([, { needed }]) => needed)
      .map(([name]) => name),
  ];
  return { type: "object", properties: { ...extra, ...properties }, ...(required.length ? { required } : {}), additionalProperties: false };
}
