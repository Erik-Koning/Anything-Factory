// What an organisation's teams spent, by group (server/group-spend.ts): every figure on the clock that counted it.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Organisation } from "../../../lib/tasks/organisation.ts";
import type { UsageDay } from "../../../lib/tasks/spend.ts";
import { rollUp } from "../../server/group-spend.ts";

const NOW = new Date("2026-12-23T12:00:00");
const day = (team: string, on: string, cost: number, machine = "studio"): UsageDay => ({
  ...{ team, day: on, machine, updatedAt: "" },
  rows: [{ role: "builder", model: "opus", task: null, requests: 1, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost, unpriced: 0 }],
});
const group = (teams: string[]) => ({ name: "G", people: [], teams, role: null, budget: null });
const o: Pick<Organisation, "teams" | "groups"> = {
  teams: ["shop", "blog", "till"],
  groups: { design: group(["shop", "blog"]), sales: group(["shop"]), empty: group([]) },
};

test("adds up each team once in all, and in each group it's in; today, this week from Monday, and the last days", () => {
  const usage = [
    day("shop", "2026-12-23", 5),
    day("shop", "2026-12-23", 1, "attic"),
    day("shop", "2026-12-21", 10),
    day("shop", "2026-12-20", 100),
    day("shop", "2026-11-23", 1000),
    day("blog", "2026-12-23", 2),
    day("till", "2026-12-22", 0.1),
    day("elsewhere", "2026-12-23", 9999),
  ];
  const { all, teams, groups } = rollUp(o, [], usage, 30, NOW);
  assert.deepEqual(teams["shop"], { today: 6, week: 16, days: 116 });
  assert.deepEqual(groups["design"], { today: 8, week: 18, days: 118 });
  assert.deepEqual(groups["sales"], { today: 6, week: 16, days: 116 });
  assert.deepEqual(groups["empty"], { today: 0, week: 0, days: 0 });
  assert.deepEqual(all, { today: 8, week: 18.1, days: 118.1 });
});

test("a team whose Mac is a day behind or ahead of the site is counted on its Mac's day, while it reports", () => {
  const status = (on: string, at: Date) => ({ spend: { day: on, at: at.toISOString() } }) as never;
  const usage = [day("shop", "2026-12-22", 7), day("shop", "2026-12-23", 1)];
  const behind = rollUp(o, [{ name: "shop", status: status("2026-12-22", new Date(NOW.getTime() - 60_000)) }], usage, 30, NOW);
  assert.equal(behind.teams["shop"]?.today, 7);
  // One quiet since yesterday spent nothing today.
  const quiet = rollUp(o, [{ name: "shop", status: status("2026-12-22", new Date(NOW.getTime() - 20 * 3_600_000)) }], usage, 30, NOW);
  assert.equal(quiet.teams["shop"]?.today, 1);
});
