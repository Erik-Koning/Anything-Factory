// What the status page and /api/v1/status say (server/status.ts): the worst of what's wrong, and nothing of what's meant to rest.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TeamDoc } from "../../../lib/tasks/teams.ts";
import type { Machine } from "../../server/machines.ts";
import { statusOf } from "../../server/status.ts";

const now = Date.parse("2026-12-22T12:00:00.000Z");
const ago = (min: number): string => new Date(now - min * 60_000).toISOString();
const team = (name: string, state: string, min: number, planner: string | null = "running"): TeamDoc =>
  ({ name, title: name, publishedAt: ago(10_000), status: { state, planner, members: {}, at: ago(min) } }) as unknown as TeamDoc;
const machine = (name: string, min: number, state = "active", down: string | null = null): Machine =>
  ({
    id: name,
    name,
    at: ago(min),
    factory: "0.8.37",
    teams: [{ name: "shop", title: "Shop", state }],
    health: {
      t3: { version: "0.1.4", range: ">=0.1.4 <0.2.0", down },
      claude: { version: "2.1.300", range: ">=2.1.300" },
      watchdog: { installed: true, lastRun: ago(min) },
      docker: [],
      doctor: null,
    },
  }) as unknown as Machine;
const of = (teams: TeamDoc[], machines: Machine[] = [], database = true) => {
  const { status, parts } = statusOf({ database, teams, machines, now });
  return [status, ...parts.filter((part) => part.state !== "ok").map((part) => `${part.name}: ${part.state}`)];
};

test("the whole is as bad as its worst part, and a team nobody runs is down", () => {
  assert.deepEqual(of([]), ["ok"]);
  assert.deepEqual(of([team("shop", "active", 2), team("cafe", "idle", 3, null)], [machine("mini", 2)]), ["ok"]);
  assert.deepEqual(of([team("shop", "active", 40), team("cafe", "active", 2)]), ["degraded", "shop: down"]);
  assert.deepEqual(of([team("shop", "active", 40)]), ["down", "shop: down"]);
  assert.deepEqual(of([team("shop", "active", 2, null)]), ["degraded", "shop: degraded"]);
  assert.deepEqual(of([team("shop", "active", 2)], [], false), ["down", "The site's database: down"]);
});

test("a planner whose last turn went wrong isn't at work", () => {
  for (const [planner, says] of [
    ["failed", "Its planner's last turn failed."],
    ["cancelled", "Its planner's last turn was cancelled."],
    ["interrupted", "Its planner's last turn was interrupted."],
  ] as const) {
    assert.deepEqual(of([team("shop", "active", 2, planner)]), ["degraded", "shop: degraded"]);
    const { parts } = statusOf({ database: true, teams: [team("shop", "active", 2, planner)], machines: [], now });
    assert.equal(parts.find((part) => part.name === "shop")?.says, says);
  }
  assert.deepEqual(of([team("shop", "idle", 2, "cancelled")]), ["ok"]);
});

test("what's paused or finished may be quiet, and so may a machine that runs only that", () => {
  assert.deepEqual(of([team("shop", "paused", 9000), team("cafe", "complete", 9000)], [machine("mini", 9000, "paused")]), ["ok"]);
});

test("a machine says its worst problem, and since when", () => {
  assert.deepEqual(of([team("shop", "active", 2)], [machine("mini", 40)]), ["degraded", "mini: down"]);
  assert.deepEqual(of([team("shop", "active", 2)], [machine("mini", 2, "active", ago(60))]), ["degraded", "mini: down"]);
  const { parts } = statusOf({ database: true, teams: [], machines: [machine("mini", 40)], now });
  assert.deepEqual([parts[1]?.says, parts[1]?.since], ["It stopped reporting, so nothing looks after its teams.", ago(40)]);
});
