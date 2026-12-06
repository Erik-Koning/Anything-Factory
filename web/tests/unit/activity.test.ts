// A team at work, shown as it works: when the pictures play (server/activity.ts), and the pictures themselves
// (components/pixel-frames.ts). How they're drawn on a page is the end-to-end tests' (tests/e2e/app.spec.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { newTask, type Task } from "../../../lib/tasks/model.ts";
import type { TeamState } from "../../../lib/tasks/teams.ts";
import { activityOf, kindOf, workingNow } from "../../server/activity.ts";
import { FRAMES, PIXEL_FRAMES, PIXEL_KINDS, PIXEL_SIZE, REST, spriteOf } from "../../components/pixel-frames.ts";

const NOW = Date.parse("2026-11-28T22:00:00.000Z");
const minutesAgo = (n: number): string => new Date(NOW - n * 60_000).toISOString();
const team = (status: Partial<TeamState> | null) => ({
  status: status ? ({ state: "active", planner: null, members: {}, at: minutesAgo(2), ...status } as TeamState) : null,
  publishedAt: minutesAgo(600),
});

test("a team is at work while its Mac reports the planner in a turn or a member running, and not otherwise", () => {
  assert.equal(activityOf(team(null), NOW), null, "never reported");
  assert.equal(activityOf(team({}), NOW), null, "nobody at work");
  assert.equal(activityOf(team({ planner: "completed", members: { builder: 0 } }), NOW), null, "a role at none");
  assert.equal(activityOf(team({ planner: "queued" }), NOW), null, "a planner queued isn't in a turn");
  assert.equal(activityOf(team({ planner: "running", members: { builder: 2 }, at: minutesAgo(20) }), NOW), null, "no Mac has reported for 15 minutes");
  assert.equal(activityOf(team({ state: "paused", members: { builder: 1 } }), NOW), null, "paused");
  // Pausing: members finish what they started, and that's work.
  assert.equal(activityOf(team({ state: "pausing", members: { builder: 1 } }), NOW)?.main, "building");
  // An idle team whose planner checks for new work is thinking.
  assert.deepEqual(activityOf(team({ state: "idle", planner: "running" }), NOW), {
    main: "thinking",
    who: [{ kind: "thinking", words: "the planner" }],
    said: "the planner at work",
  });
});

test("what leads: building, then testing, reviewing, exploring, and the planner's thinking only alone", () => {
  const busy = activityOf(team({ planner: "running", members: { reviewer: 1, "business-lead": 1, builder: 2, tester: 1, "security-reviewer": 1 } }), NOW);
  assert.equal(busy?.main, "building");
  assert.deepEqual(
    busy?.who.map((w) => `${w.kind}: ${w.words}`),
    [
      "building: 2 builders",
      "testing: 1 tester",
      "reviewing: 1 reviewer",
      "reviewing: 1 security reviewer",
      "exploring: 1 business lead",
      "thinking: the planner",
    ]
  );
  assert.equal(busy?.said, "2 builders, 1 tester, 1 reviewer, 1 security reviewer, 1 business lead and the planner at work");
  assert.equal(activityOf(team({ members: { "ux-specialist": 1, innovator: 1 } }), NOW)?.main, "reviewing");
  assert.equal(kindOf("scaffolder"), "building");
  assert.equal(kindOf("approver"), "reviewing");
  assert.equal(kindOf("a-role-from-a-newer-factory"), "exploring");
});

test("every picture is a 7 by 7 bitmap of eight frames, made of lit, half-lit and unlit cells, and rests on a frame with light", () => {
  for (const kind of PIXEL_KINDS) {
    const frames = FRAMES[kind];
    assert.equal(frames.length, PIXEL_FRAMES, kind);
    for (const [i, rows] of frames.entries()) {
      assert.equal(rows.length, PIXEL_SIZE, `${kind} frame ${i}`);
      for (const line of rows) assert.match(line, new RegExp(`^[.#+]{${PIXEL_SIZE}}$`), `${kind} frame ${i}`);
      assert.ok(rows.join("").includes("#"), `${kind} frame ${i} lights a cell`);
    }
    // Consecutive frames differ, or nothing would move.
    for (let i = 0; i < frames.length; i++) assert.notDeepEqual(frames[i], frames[(i + 1) % frames.length], `${kind} frames ${i} and ${i + 1}`);
    assert.ok(REST[kind] >= 0 && REST[kind] < PIXEL_FRAMES);
  }
});

test("the graph's work at work: built under a live lease on any Mac, or in review while a reviewer is at work", () => {
  const task = (id: string, fields: Partial<Task>): Task =>
    ({ ...newTask({ team: "shop", title: `Task ${id}`, kind: "feature", status: "approved", by: "planner" }), id, ...fields }) as Task;
  const lease = (minutes: number) => ({ role: "builder", machine: "worker", worktree: `/w/${minutes}`, at: minutesAgo(30), until: minutesAgo(-minutes) });
  const tasks = [
    task("1", { status: "building", claim: lease(8) }),
    task("2", { status: "building", claim: lease(-1) }),
    task("3", { status: "review" }),
    task("4", { status: "approved" }),
    task("5", { kind: "journey", status: "building" }),
  ];
  // A worker Mac's builder isn't in the lead's report: its lease says it's at work, whatever the report.
  assert.deepEqual([...workingNow(tasks, team(null), NOW)], ["1"], "a lease run out isn't; review needs a reviewer reported");
  assert.deepEqual([...workingNow(tasks, team({ members: { reviewer: 1 } }), NOW)].sort(), ["1", "3"]);
  assert.deepEqual([...workingNow(tasks, team({ members: { "security-reviewer": 1 } }), NOW)].sort(), ["1", "3"]);
  assert.deepEqual([...workingNow(tasks, team({ members: { tester: 1 } }), NOW)], ["1"], "not a reviewer");
  // Stopped, or a pause settled: nobody is at work, whatever lease is left. Pausing, members finish what they began.
  assert.deepEqual([...workingNow(tasks, team({ state: "paused", members: { reviewer: 1 } }), NOW)], [], "paused");
  assert.deepEqual([...workingNow(tasks, team({ state: "pausing", members: { reviewer: 1 } }), NOW)].sort(), ["1", "3"], "pausing");
});

test("the asterisk for a card the graph's editor draws: the spark's eight frames side by side, lit, half-lit and faint", () => {
  const svg = spriteOf("spark");
  assert.match(svg, new RegExp(`viewBox="0 0 ${PIXEL_SIZE * PIXEL_FRAMES} ${PIXEL_SIZE}"`));
  assert.equal(svg.match(/<rect /g)?.length, PIXEL_SIZE * PIXEL_SIZE * PIXEL_FRAMES);
  const lit = FRAMES.spark
    .flat()
    .join("")
    .split("")
    .filter((c) => c === "#").length;
  assert.equal(svg.match(/fill-opacity="1"/g)?.length, lit);
});
