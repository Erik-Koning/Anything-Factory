// OpenTelemetry out (lib/connect/otel.ts), against a stand-in for a collector that reads what it's sent as OTLP's JSON.
import { a6g, fakeKeychain } from "./helpers.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { metricsOf } from "../lib/connect/otel.ts";
import { MERGE, newTask, type Task } from "../lib/tasks/model.ts";
import { dayOf } from "../lib/tasks/spend.ts";
import { update } from "../lib/tasks/store.ts";
import { type Connected, connectedTeam, fakeService, type Reply, type Service } from "./connected.ts";

fakeKeychain();
process.env.A6G_NO_LISTEN = "1";
const KEY = "Bearer otel test/key=1";
const SECRET = "Zanzibar";

describe("OpenTelemetry", () => {
  let service: Service;
  let team: Connected;
  // What the next call gets, or the next to one address.
  let next: Reply | null = null;
  let only: string | null = null;
  const bodies = (what: string) => service.calls.filter((c) => c.path === `/otlp/v1/${what}`).map((c) => JSON.parse(c.body));
  before(async () => {
    service = await fakeService((call) => {
      if (call.headers["x-key"] !== KEY) return { status: 401, body: { message: "no key" } };
      if (!next || (only && !call.path.endsWith(only))) return { body: {} };
      const reply = next;
      next = only = null;
      return reply;
    });
    team = await connectedTeam({ name: "otel" });
    const connect = (key: string) => a6g(["connect", "otel", "--team", "otel", "--url", `${service.url}/otlp`, "--header", "x-key"], { input: key });
    assert.match((await connect("Bearer wrong")).out, /answered 401: «no key»\. Nothing was saved/);
    const said = await connect(KEY);
    assert.equal(said.code, 0, said.out);
    assert.match((await a6g(["connect", "otel", "--team", "otel", "--test"])).out, /OpenTelemetry works/);
    service.calls.length = 0;
  });
  after(() => service.close());

  const finish = async (title: string, status: "done" | "rejected"): Promise<Task> => {
    const task = await team.store.tasks.create(
      newTask({ team: "otel", title, kind: "feature", status: "approved", by: "planner", body: `${SECRET} body` })
    );
    // One moment for them all: a millisecond between two would be in the spans' lengths.
    const now = Date.now();
    const at = (min: number): string => new Date(now + min * 60_000).toISOString();
    return update(team.store.tasks, task.id, (t) => ({
      ...t,
      createdAt: at(1),
      status,
      notes: [{ at: at(1), by: "web:s1", text: `${SECRET} note` }],
      history: [
        { at: at(2), by: "builder", what: `${SECRET} claimed`, from: "approved", to: "building" },
        { at: at(5), by: "builder", what: "submitted", from: "building", to: "review" },
        { at: at(9), by: MERGE, what: "merged", from: "review", to: status, sha: "abc" },
      ],
    }));
  };

  test("the metrics each look, and one trace for a finished task, with no words in them", async () => {
    const task = await finish(`${SECRET} title`, "done");
    await team.store.usage.publish([
      {
        team: "otel",
        day: dayOf(new Date()),
        machine: "m1",
        updatedAt: "",
        rows: [
          {
            role: "builder",
            model: "claude-opus",
            task: task.id,
            account: `${SECRET}-login`,
            requests: 3,
            input: 10,
            output: 20,
            cacheRead: 300,
            cacheWrite: 4,
            cost: 1.25,
            unpriced: 0,
          },
          { role: "builder", model: "claude-opus", task: null, requests: 1, input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost: 0.25, unpriced: 0 },
        ],
      },
    ]);
    assert.deepEqual(await team.look(), { otel: null });
    assert.deepEqual(await team.look(), { otel: null });
    assert.equal(bodies("metrics").length, 2);
    const { resource, scopeMetrics } = bodies("metrics")[1].resourceMetrics[0];
    assert.deepEqual(resource.attributes[0], { key: "service.name", value: { stringValue: "anything-factory" } });
    const named = Object.fromEntries(scopeMetrics[0].metrics.map((m: any) => [m.name, m]));
    assert.deepEqual(named["a6g.tasks"].gauge.dataPoints[0].asInt, "1");
    assert.deepEqual(named["a6g.merges"].sum, { aggregationTemporality: 2, isMonotonic: true, dataPoints: [{ ...named["a6g.merges"].sum.dataPoints[0], asInt: "1", attributes: [] }] }); // prettier-ignore
    assert.equal(named["a6g.cost"].sum.dataPoints[0].asDouble, 1.5);
    const cached = named["a6g.tokens"].sum.dataPoints.find((p: any) => p.attributes.some((a: any) => a.value.stringValue === "cache_read"));
    assert.equal(cached.asInt, "303");
    assert.match(cached.startTimeUnixNano, /^\d{19}$/);
    assert.ok(BigInt(cached.startTimeUnixNano) < BigInt(cached.timeUnixNano));

    assert.equal(bodies("traces").length, 1, "a trace goes once");
    const { spans } = bodies("traces")[0].resourceSpans[0].scopeSpans[0];
    assert.deepEqual(
      spans.map((s: any) => s.name),
      ["task", "approved", "building", "review"]
    );
    const [root, ...stays] = spans;
    assert.match(root.traceId, /^[0-9a-f]{32}$/);
    assert.match(root.spanId, /^[0-9a-f]{16}$/);
    assert.ok(stays.every((s: any) => s.parentSpanId === root.spanId && s.traceId === root.traceId));
    const minutes = (s: any): number => Number((BigInt(s.endTimeUnixNano) - BigInt(s.startTimeUnixNano)) / 1_000_000n) / 60_000;
    assert.deepEqual(spans.map(minutes), [8, 1, 3, 4]);
    assert.deepEqual(root.attributes.at(-1), { key: "a6g.cost", value: { doubleValue: 1.25 } });
    assert.ok(!service.calls.some((c) => c.body.includes(SECRET) || c.body.includes("web:s1")), "no title, note, person or login");
  });

  test("one that's turned away waits as asked, then goes; one it can't read is given up and said", async () => {
    service.calls.length = 0;
    await finish("Second", "rejected");
    next = { status: 503, headers: { "Retry-After": "120" } };
    assert.match((await team.look())["otel"] ?? "", /metrics: 127\.0\.0\.1:\d+ answered 503/);
    assert.match((await team.look())["otel"] ?? "", /asked us to wait until \d\d:\d\d UTC/);
    assert.equal(service.calls.length, 1, "nothing goes before then");
    assert.deepEqual(await team.look(Date.now() + 121_000), { otel: null });
    assert.equal(bodies("traces").length, 1);

    await finish("Third", "done");
    // The metrics are taken, and the traces after them aren't.
    next = { status: 400, body: { message: "bad span" } };
    only = "traces";
    const said = await team.look(Date.now() + 130_000);
    assert.match(said["otel"] ?? "", /traces: .*bad span/);
    assert.deepEqual(await team.look(Date.now() + 140_000), { otel: null });
    assert.match(readFileSync(join(team.entry.run, "watchdog.log"), "utf8"), /otel: gave up on the traces of 1 task\(s\)/);
  });
});

test("members at work are by role, and left out when nobody could say", () => {
  const numbers = { tasks: [], usage: [], merges: 0 };
  const names = (members: Record<string, number> | null) =>
    metricsOf("t", { ...numbers, members }, 0, 1000).resourceMetrics[0]?.scopeMetrics[0]?.metrics.map((m) => m.name);
  assert.deepEqual(names({ builder: 2, reviewer: 0 }), ["a6g.members", "a6g.merges"]);
  assert.deepEqual(names(null), ["a6g.merges"]);
});
