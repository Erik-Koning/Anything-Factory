// OpenTelemetry out: a team's numbers to the collector or service its operator watches everything else in, over
// OTLP/HTTP as JSON (https://opentelemetry.io/docs/specs/otlp/). Each look sends the metrics as they stand, and a trace
// for each task that finished since: one span for the task, and one for each status it was in, so where the time went
// shows. It carries no words of a task or a person: numbers, statuses, kinds, roles, models and a task's number only.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { instancesOf, loadTeam } from "../config.ts";
import { runningByInstance } from "../members.ts";
import { PACKAGE } from "../paths.ts";
import { MERGE, type Task } from "../tasks/model.ts";
import { dayOf, type UsageDay } from "../tasks/spend.ts";
import { readJson, writeJson } from "../util.ts";
import { type Settings, settingOf, workOf } from "./connections.ts";
import { call, json, retryAfter, saidBy } from "./http.ts";
import type { Run } from "./run.ts";

type Value = string | number;
const nano = (at: number): string => `${BigInt(Math.max(0, Math.round(at))) * 1_000_000n}`;
const attributes = (all: Record<string, Value>) =>
  Object.entries(all).map(([key, value]) => ({ key, value: typeof value === "number" ? { intValue: String(value) } : { stringValue: value } }));
const resource = (team: string) => ({
  attributes: attributes({ "service.name": "anything-factory", "service.version": PACKAGE.version, "service.instance.id": team, "a6g.team": team }),
});
const scope = { name: "anything-factory", version: PACKAGE.version };

interface Point {
  value: number;
  of: Record<string, Value>;
}
export interface Numbers {
  tasks: Task[];
  // Members at work by role; null when T3 Code couldn't say.
  members: Record<string, number> | null;
  usage: UsageDay[];
  merges: number;
}
// Counts add up from `since` (when it was connected), as OTLP's cumulative sums do, so one that's lost costs nothing.
export function metricsOf(team: string, { tasks, members, usage, merges }: Numbers, since: number, now: number) {
  const grouped = (rows: Point[]): Point[] => {
    const sums = new Map<string, Point>();
    for (const { value, of } of rows) {
      const key = JSON.stringify(of);
      sums.set(key, { value: (sums.get(key)?.value ?? 0) + value, of });
    }
    return [...sums.values()];
  };
  const pointsOf = (points: Point[], whole: boolean, from?: number) =>
    points.map(({ value, of }) => ({
      attributes: attributes(of),
      ...(from === undefined ? {} : { startTimeUnixNano: nano(from) }),
      timeUnixNano: nano(now),
      ...(whole ? { asInt: String(Math.round(value)) } : { asDouble: value }),
    }));
  const gauge = (name: string, unit: string, description: string, points: Point[]) => ({
    name,
    unit,
    description,
    gauge: { dataPoints: pointsOf(points, true) },
  });
  const sum = (name: string, unit: string, description: string, points: Point[], whole = true) => ({
    name,
    unit,
    description,
    sum: { aggregationTemporality: 2, isMonotonic: true, dataPoints: pointsOf(points, whole, since) },
  });
  const rows = usage.flatMap((day) => day.rows);
  const by = (r: { role: string; model: string }): Record<string, Value> => ({ "a6g.role": r.role, "a6g.model": r.model });
  const all = [
    gauge(
      "a6g.tasks",
      "{task}",
      "Tasks by status and kind",
      grouped(tasks.map((t) => ({ value: 1, of: { "a6g.task.status": t.status, "a6g.task.kind": t.kind } })))
    ),
    ...(members
      ? [
          gauge(
            "a6g.members",
            "{member}",
            "Members at work by role",
            Object.entries(members).map(([role, value]) => ({ value, of: { "a6g.role": role } }))
          ),
        ]
      : []),
    sum("a6g.merges", "{merge}", "Tasks whose branch landed", [{ value: merges, of: {} }]),
    sum("a6g.cost", "USD", "API-equivalent cost by role and model", grouped(rows.map((r) => ({ value: r.cost, of: by(r) }))), false),
    sum(
      "a6g.tokens",
      "{token}",
      "Tokens by role, model and type",
      grouped(
        rows.flatMap((r) =>
          (["input", "output", "cacheRead", "cacheWrite"] as const).map((type) => ({
            value: r[type],
            of: { ...by(r), "a6g.token.type": { input: "input", output: "output", cacheRead: "cache_read", cacheWrite: "cache_write" }[type] },
          }))
        )
      )
    ),
  ];
  // A metric with no points says nothing.
  const metrics = all.filter((one) => ("gauge" in one ? one.gauge : one.sum).dataPoints.length);
  return { resourceMetrics: [{ resource: resource(team), scopeMetrics: [{ scope, metrics }] }] };
}

// When a finished task finished; null while it's open.
export function finishedAt(t: Task): string | null {
  if (t.status !== "done" && t.status !== "rejected") return null;
  return t.history.findLast((e) => e.to === t.status)?.at ?? t.updatedAt;
}
const idOf = (text: string, bytes: number): string =>
  createHash("sha256")
    .update(text)
    .digest("hex")
    .slice(0, bytes * 2);
export function traceOf(team: string, t: Task, end: string, cost: number) {
  // The same finish has the same ids whenever it's sent; a task opened again and finished again is another trace.
  const trace = idOf(`${team}/${t.id}/${t.createdAt}/${end}`, 16);
  const root = idOf(`${trace}/task`, 8);
  const moves = t.history.filter((e) => e.to && e.to !== e.from);
  const stays: { status: string; from: string; to: string }[] = [];
  let status: string | undefined = moves[0]?.from;
  let from = t.createdAt;
  for (const move of moves) {
    if (status && move.at >= from) stays.push({ status, from, to: move.at });
    status = move.to;
    from = move.at;
  }
  const span = (id: string, name: string, start: string, stop: string, of: Record<string, Value>) => ({
    traceId: trace,
    spanId: id,
    ...(id === root ? {} : { parentSpanId: root }),
    name,
    kind: 1,
    startTimeUnixNano: nano(Date.parse(start)),
    endTimeUnixNano: nano(Math.max(Date.parse(start), Date.parse(stop))),
    attributes: attributes(of),
    status: {},
  });
  return [
    {
      ...span(root, "task", t.createdAt, end, { "a6g.task.id": t.id, "a6g.task.kind": t.kind, "a6g.task.outcome": t.status, "a6g.task.rounds": t.rounds }),
      attributes: [
        ...attributes({ "a6g.task.id": t.id, "a6g.task.kind": t.kind, "a6g.task.outcome": t.status, "a6g.task.rounds": t.rounds }),
        { key: "a6g.cost", value: { doubleValue: cost } },
      ],
    },
    ...stays.map((stay, i) => span(idOf(`${trace}/${i}`, 8), stay.status, stay.from, stay.to, { "a6g.task.status": stay.status })),
  ];
}

interface State {
  merges: number;
  // The finish of each task whose trace went, while it's recent enough to be looked at again.
  sent: Record<string, string>;
  // The service asked us to wait.
  until?: number;
}
const RETRY = [408, 429, 502, 503, 504];
const MOST = 50;

export async function runOtel(run: Run, settings: Settings, key: string | null): Promise<void> {
  const base = (settingOf(settings, "url") ?? "").replace(/\/$/, "");
  const header = settingOf(settings, "header");
  const file = join(workOf(run.team, "otel"), "state.json");
  const state = readJson<State>(file, { merges: 0, sent: {} });
  if (state.until && run.now < state.until) throw new Error(`the service asked us to wait until ${new Date(state.until).toISOString().slice(11, 16)} UTC`);
  delete state.until;
  // What came of a send: null when it was taken.
  const send = async (what: "metrics" | "traces", body: unknown): Promise<{ problem: string; bad: boolean } | null> => {
    const answer = await call(`${base}/v1/${what}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(header && key ? { [header]: key } : {}) },
      body: JSON.stringify(body),
    });
    if (answer.ok) {
      // Some of it was turned down: that part isn't sent again, and it's said.
      const part = json<{ partialSuccess?: { errorMessage?: string; rejectedSpans?: string | number; rejectedDataPoints?: string | number } }>(
        answer
      )?.partialSuccess;
      const lost = Number(part?.rejectedSpans ?? part?.rejectedDataPoints ?? 0);
      if (lost > 0) run.log(`otel: ${lost} of the ${what} were turned down${part?.errorMessage ? `: ${part.errorMessage.slice(0, 200)}` : ""}`);
      return null;
    }
    if (RETRY.includes(answer.status)) {
      const wait = retryAfter(answer, run.now);
      if (wait) state.until = run.now + wait;
    }
    return { problem: `${what}: ${saidBy(answer)}`, bad: answer.status === 400 };
  };

  const since = Date.parse(settings.connectedAt);
  const tasks = await run.tasks();
  const merged = tasks.reduce((n, t) => n + t.history.filter((e) => e.to === "done" && e.by === MERGE && e.at >= settings.connectedAt).length, 0);
  // A task's history keeps its latest events only, and a count that adds up never goes back.
  state.merges = Math.max(state.merges, merged);
  // Whole days are what the store keeps, so the first is counted from its start.
  const day = dayOf(new Date(since));
  const usage = await run.store.usage.since(day);
  const numbers = { tasks, members: membersNow(run), usage, merges: state.merges };
  const failed = await send("metrics", metricsOf(run.team, numbers, Math.min(since, Date.parse(`${day}T00:00:00`)), run.now));

  const due = tasks
    .flatMap((t) => {
      const end = finishedAt(t);
      return end && end >= settings.connectedAt && state.sent[t.id] !== end ? [{ t, end }] : [];
    })
    .sort((a, b) => a.end.localeCompare(b.end))
    .slice(0, MOST);
  let wrong: { problem: string; bad: boolean } | null = null;
  if (due.length && !failed) {
    // What each cost since the start: read only when there's a trace to send.
    const costs = new Map<string, number>();
    for (const row of (await run.store.usage.since("0000-00-00")).flatMap((one) => one.rows))
      if (row.task) costs.set(row.task, (costs.get(row.task) ?? 0) + row.cost);
    const spans = due.flatMap(({ t, end }) => traceOf(run.team, t, end, costs.get(t.id) ?? 0));
    wrong = await send("traces", { resourceSpans: [{ resource: resource(run.team), scopeSpans: [{ scope, spans }] }] });
    // What it can't read it won't read the next time either.
    if (wrong?.bad) run.log(`otel: gave up on the traces of ${due.length} task(s): ${wrong.problem}`);
    if (!wrong || wrong.bad) for (const { t, end } of due) state.sent[t.id] = end;
  }
  writeJson(file, state);
  const problem = failed ?? wrong;
  if (problem) throw new Error(problem.problem);
}

function membersNow(run: Run): Record<string, number> | null {
  const team = loadTeam(run.home, { strict: false });
  const roles = Object.keys(team.roles).filter((role) => role !== "planner");
  const ids = new Map(roles.map((role) => [role, instancesOf(team, role)]));
  const counts = runningByInstance(run.dir, [...ids.values()].flat());
  return counts && Object.fromEntries(roles.map((role) => [role, (ids.get(role) ?? []).reduce((n, id) => n + (counts[id] ?? 0), 0)]));
}
