// A team at work, shown as it works: when the pictures play (server/activity.ts), and the pictures themselves
// (components/pixel-frames.ts). How they're drawn on a page is the end-to-end tests' (tests/e2e/app.spec.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TeamState } from "../../../lib/tasks/teams.ts";
import { activityOf, kindOf } from "../../server/activity.ts";
import { FRAMES, PIXEL_FRAMES, PIXEL_KINDS, PIXEL_SIZE, REST } from "../../components/pixel-frames.ts";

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
