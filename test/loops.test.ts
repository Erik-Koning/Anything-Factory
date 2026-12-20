import { write } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { interruptTasks } from "../lib/actions.ts";
import { findLoops, lastStep, LOOP_DEFAULTS, loopLimitsOf, spentSince, stopWords } from "../lib/loops.ts";
import type { RegistryEntry } from "../lib/paths.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { answer } from "../lib/tasks/answer.ts";
import { type Event, newTask, OPERATOR, type Task } from "../lib/tasks/model.ts";
import type { UsageDay, UsageRow } from "../lib/tasks/spend.ts";
import { encodePath } from "../lib/usage.ts";

const T0 = "2026-12-18T09:00:00.000Z";
const at = (hour: number) => `2026-12-18T${String(hour).padStart(2, "0")}:10:00.000Z`;
const ev = (hour: number, what: string, moved: Partial<Event> = {}, by = "builder"): Event => ({ at: at(hour), by, what, ...moved });
function task(id: string, status: Task["status"], history: Event[], kind: Task["kind"] = "feature"): Task {
  return { ...newTask({ team: "t", title: `task ${id}`, kind, status, by: "planner" }), id, version: 1, createdAt: T0, history } as Task;
}
// Dollars a task (or none) spent, by the hour they were spent in.
const row = (taskId: string | null, hours: Record<number, number>): UsageRow => {
  const byHour = Object.fromEntries(Object.entries(hours).map(([h, cost]) => [`2026-12-18T${String(h).padStart(2, "0")}`, cost]));
  const cost = Object.values(byHour).reduce((sum, c) => sum + c, 0);
  return {
    role: "builder",
    model: "claude-opus-5-5",
    task: taskId,
    requests: 1,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost,
    unpriced: 0,
    hours: byHour,
  };
};
const day = (...rows: UsageRow[]): UsageDay[] => [{ team: "t", day: "2026-12-18", machine: "studio", rows, updatedAt: T0 }];

describe("when a task last moved forward", () => {
  test("a step forward resets the count; a send-back, a let-go, a hand-in at the same commit and notes don't", () => {
    const step = lastStep(
      task("7", "building", [
        ev(9, "added as proposed", {}, "planner"),
        ev(10, "approved → building", { from: "approved", to: "building" }),
        ev(11, "building → review: a6g/b7-x at aaa", { from: "building", to: "review", sha: "aaa" }),
        ev(12, "review → approved: changes requested (round 1 of 3)", { from: "review", to: "approved" }, "reviewer"),
        ev(13, "approved → building", { from: "approved", to: "building" }),
        ev(14, "building → review: a6g/b7-x at aaa", { from: "building", to: "review", sha: "aaa" }),
        ev(15, "review → approved: changes requested (round 2 of 3)", { from: "review", to: "approved" }, "reviewer"),
        ev(16, "building → approved: let go", { from: "building", to: "approved" }),
        ev(16, "added a note"),
        ev(16, "added a note", {}, "reviewer"),
      ])
    );
    // The first hand-in at aaa was the last step forward; taking it up again after a send-back isn't one.
    assert.equal(step.at, at(11));
    assert.deepEqual([step.sentBack, step.letGo, step.again, step.notes], [2, 1, 1, 2]);
    assert.deepEqual([...step.by].sort(), ["builder", "reviewer"]);
  });

  test("a new commit handed in, a review passed or the operator's answer moving it on is a step", () => {
    assert.equal(
      lastStep(task("7", "review", [ev(11, "x", { from: "building", to: "review", sha: "a" }), ev(12, "x", { from: "building", to: "review", sha: "b" })]))
        .at,
      at(12)
    );
    assert.equal(
      lastStep(task("7", "review", [ev(11, "x", { from: "building", to: "review", sha: "a" }), ev(12, "review approved", {}, "reviewer")])).at,
      at(12)
    );
    assert.equal(lastStep(task("7", "approved", [ev(12, "question → approved", { from: "question", to: "approved" }, "operator")])).at, at(12));
  });
});

describe("spending that goes nowhere", () => {
  test("what a task spent since a time, by the hour; rows from before hours were kept count nothing", () => {
    const { hours: _none, ...before } = row("7", {});
    const days = day(row("7", { 9: 1, 11: 2, 12: 3 }), row("8", { 12: 5 }), { ...before, cost: 50 });
    // From the hour after 11:10: what came in 11:00–11:59 may have been before the step.
    assert.equal(spentSince(days, at(11), "7"), 3);
    assert.equal(spentSince(days, at(11), null), 8);
  });

  test("a task that spent the limit since it moved and shows a loop is stopped; one that moves, however costly, isn't", () => {
    const looping = task("7", "building", [
      ev(9, "x", { from: "approved", to: "building" }),
      ev(10, "x", { from: "building", to: "review", sha: "a" }),
      ev(11, "x", { from: "review", to: "approved" }, "reviewer"),
      ev(12, "x", { from: "review", to: "approved" }, "reviewer"),
    ]);
    const moving = task("8", "review", [ev(9, "x", { from: "approved", to: "building" }), ev(13, "x", { from: "building", to: "review", sha: "z" })]);
    const found = findLoops({
      tasks: [looping, moving],
      days: day(row("7", { 10: 9, 11: 10, 12: 16 }), row("8", { 9: 60, 13: 2 })),
      limits: LOOP_DEFAULTS,
    });
    assert.deepEqual(
      found.tasks.map((l) => [l.task, l.spent, l.signs]),
      [["7", 26, ["sent back twice"]]],
      "what it spent in the hour of its last step (10:10) isn't counted"
    );
    assert.equal(found.team, null, "the team moved forward at 13:10");
  });

  test("under the limit, or a loop with too little spent, isn't stopped; twice the limit with no step at all is", () => {
    const quiet = task("7", "building", [ev(9, "x", { from: "approved", to: "building" })]);
    assert.deepEqual(findLoops({ tasks: [quiet], days: day(row("7", { 10: 30 })), limits: LOOP_DEFAULTS }).tasks, [], "spent, but no loop shows");
    const spinning = findLoops({ tasks: [quiet], days: day(row("7", { 10: 30, 11: 21 })), limits: LOOP_DEFAULTS }).tasks;
    assert.deepEqual(
      spinning.map((l) => [l.task, l.spent, l.signs]),
      [["7", 51, ["nothing in its history since"]]]
    );
  });

  test("only approved work is stopped: not journeys, direction proposals, what isn't approved yet, finished work or what waits on the operator", () => {
    const history = [
      ev(9, "x", { from: "approved", to: "building" }),
      ev(10, "x", { from: "review", to: "approved" }),
      ev(11, "x", { from: "review", to: "approved" }),
    ];
    const days = day(...["1", "2", "3", "4", "5", "6", "7"].map((id) => row(id, { 12: 50 })));
    const tasks = [
      task("1", "building", history, "journey"),
      task("2", "done", history),
      task("3", "question", history),
      task("4", "building", history),
      task("5", "researching", history, "direction"),
      task("6", "proposed", history),
      task("7", "researching", history),
    ];
    assert.deepEqual(
      findLoops({ tasks, days, limits: LOOP_DEFAULTS }).tasks.map((l) => l.task),
      ["4"]
    );
    assert.deepEqual(findLoops({ tasks, days, limits: { task: null, team: null } }), { tasks: [], team: null });
  });

  test("a team that spent its limit with nothing moving is paused; counted from the operator's resume at the earliest", () => {
    const old = task("7", "approved", [ev(9, "x", { from: "proposed", to: "approved" }, "approver")]);
    const days = day(row(null, { 10: 30, 12: 35 }));
    assert.deepEqual(findLoops({ tasks: [old], days, limits: LOOP_DEFAULTS }).team, { spent: 65, since: at(9) });
    assert.equal(findLoops({ tasks: [old], days, limits: LOOP_DEFAULTS, resumedAt: at(11) }).team, null, "resumed at 11:10: $35 since");
    assert.equal(findLoops({ tasks: [old], days, limits: { task: 25, team: 100 } }).team, null);
    // A question raised to the operator is the team's step: it moved the work to them.
    const raised = { ...task("8", "question", []), ask: { reason: "r", recommendation: "x", by: "planner", at: at(12) } } as Task;
    assert.equal(findLoops({ tasks: [old, raised], days, limits: LOOP_DEFAULTS }).team, null);
  });

  test("the limits are the budget's where it says, the factory's where it doesn't", () => {
    assert.deepEqual(loopLimitsOf(null), LOOP_DEFAULTS);
    assert.deepEqual(loopLimitsOf({ loops: { task: 35 } }), { task: 35, team: 60 });
    assert.deepEqual(loopLimitsOf({ loops: { team: null } }), { task: 25, team: null });
  });

  test("the operator reads what it cost, what loops, and the two ways on", () => {
    const words = stopWords({ task: "7", title: "Save the card", spent: 22.5, since: at(10), signs: ["sent back twice"] });
    assert.match(words.headline, /^#7 cost \$22\.50 without moving forward/);
    assert.match(words.reason, /"Save the card".*\$22\.50 since it last moved forward \(2026-12-18 10:10 UTC\).*sent back twice/);
    assert.deepEqual(words.options, ["Try it again, as it is", "Drop it"]);
  });
});

describe("a stopped task's members are interrupted", () => {
  const at = (thread: string, title: string, instance: string, worktreePath: string | null) => ({
    thread,
    title,
    instance,
    status: "running",
    worktreePath,
    parent: null,
    parentInstance: null,
  });
  const instances = () => ({ planner: { id: "t-planner" }, builder: { id: "t-builder" }, reviewer: { id: "t-reviewer" } });
  const entry = { name: "t", project: "p" } as RegistryEntry;

  test("the member in the task's claimed checkout and one titled for it, and no one else", async () => {
    const asked: string[][] = [];
    const said = await interruptTasks(entry, [{ id: "7", worktree: "/w/b7" }], "stopped", {
      instances,
      atWork: () => [
        at("th-planner", "Planner", "t-planner", null),
        at("th-b7", "b7 · Save the card", "t-builder", "/w/b7"),
        at("th-r7", "r7 · Save the card", "t-reviewer", null),
        at("th-b8", "b8 · Refunds", "t-builder", "/w/b8"),
        at("th-other", "b7 · another team's", "t-elsewhere", "/w/b7"),
      ],
      stop: async (threads) => {
        asked.push(threads);
        return threads.map((thread) => ({ thread, ok: true }));
      },
    });
    assert.deepEqual(asked, [["th-b7", "th-r7"]]);
    assert.equal(said, "interrupted the builder on #7; interrupted the reviewer on #7");
  });

  test("none at work is nothing to say; one T3 Code wouldn't stop is said", async () => {
    const none = await interruptTasks(entry, [{ id: "7", worktree: null }], "stopped", { instances, atWork: () => [], stop: async () => [] });
    assert.equal(none, null);
    const refused = await interruptTasks(entry, [{ id: "7", worktree: null }], "stopped", {
      instances,
      atWork: () => [at("th-b7", "b7 · Save", "t-builder", null)],
      stop: async (threads) => threads.map((thread) => ({ thread, ok: false, error: "T3 Code isn't answering" })),
    });
    assert.equal(refused, "couldn't interrupt the builder on #7 (T3 Code isn't answering)");
  });
});

describe("the watchdog stops it", () => {
  async function world() {
    const { fakeWorld } = await import("./fake-t3.ts");
    const w = await fakeWorld();
    const file = join(w.a6gHome, "teams", "fixture.json");
    write(join(w.a6gHome, "teams"), {
      "fixture.json": { ...JSON.parse(readFileSync(file, "utf8")), tasks: { store: "files", database: "a6g", lead: null } },
    });
    write(w.run, { "planner-thread": "mcp:planner\n" });
    return { w, store: fileStore(w.run, "fixture") };
  }
  // A transcript of `dollars` spent now by `role` on `branch`, opened by `prompt`.
  function transcript(w: { root: string; home: string }, name: string, role: string, branch: string, dollars: number, prompt?: string) {
    const dir = join(w.root, "home", ".claude", "projects", encodePath(w.home));
    mkdirSync(dir, { recursive: true });
    const lines = [
      JSON.stringify({ type: "agent-setting", agentSetting: `a6g:${role}` }),
      ...(prompt ? [JSON.stringify({ type: "user", message: { role: "user", content: prompt } })] : []),
      JSON.stringify({
        type: "assistant",
        timestamp: new Date().toISOString(),
        gitBranch: branch,
        message: { id: `m-${name}`, model: "claude-opus-5-5", usage: { input_tokens: (dollars / 4) * 1e6, output_tokens: 0 } },
      }),
    ];
    writeFileSync(join(dir, `${name}.jsonl`), `${lines.join("\n")}\n`);
  }

  test("a task sent back twice that keeps costing is raised to the operator; the planner is told; their answer tries it again", async () => {
    const { w, store } = await world();
    try {
      const earlier = new Date(Date.now() - 3 * 3_600_000).toISOString();
      const made = await store.tasks.createAs(
        "7",
        newTask({ team: "fixture", title: "Save the card", kind: "feature", status: "building", by: "planner", branch: "a6g/b7-save-the-card" })
      );
      assert.ok(made);
      const later = new Date(Date.now() + 3_600_000).toISOString();
      await store.tasks.replace({
        ...made,
        claim: { role: "builder", machine: "studio", worktree: "/w", at: earlier, until: later },
        score: { pain: 1, reach: 1, revenue: 1, wow: 1, distribution: 1, leverage: 1, urgency: 1, risk: 1, confidence: "asks", size: "S", why: "" },
        history: [
          { at: earlier, by: "builder", what: "x", from: "building", to: "review", sha: "aaa" },
          { at: earlier, by: "reviewer", what: "changes requested", from: "review", to: "approved" },
          { at: earlier, by: "reviewer", what: "changes requested", from: "review", to: "approved" },
        ],
      });
      transcript(w, "b7", "builder", "a6g/b7-save-the-card", 26);
      assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);
      const stopped = await store.tasks.get("7");
      assert.equal(stopped?.status, "question");
      assert.equal(stopped?.claim, null, "its claim let go, so no member keeps it");
      assert.equal(stopped?.ask?.by, "watchdog");
      assert.match(stopped?.ask?.headline ?? "", /^#7 cost \$26\.00 without moving forward/);
      assert.match(readFileSync(join(w.run, "watchdog.log"), "utf8"), /stopped #7: \$26\.00 since it last moved forward \(sent back twice\)/);
      assert.ok(
        w.calls().some((c) => /#7 cost \$26\.00 without moving forward/.test(c)),
        "the operator is told"
      );
      assert.ok(
        w.calls().some((c) => /The watchdog stopped #7/.test(c)),
        "and the planner"
      );
      // A second run stops nothing more.
      assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);
      assert.equal((await store.tasks.get("7"))?.history.filter((e) => e.by === "watchdog").length, 1);
      // "Try it again": approved by the operator, back to work.
      const held: string[] = [];
      await answer(store, "7", { who: OPERATOR, text: "a", held: (why: string) => held.push(why) });
      assert.deepEqual(held, []);
      assert.equal((await store.tasks.get("7"))?.status, "approved");
    } finally {
      await w.close();
    }
  });

  test("a team that spends its limit with nothing moving is paused by loops; turned off, it isn't", async () => {
    const { w, store } = await world();
    try {
      // Approved two hours ago, and nothing since.
      const two = new Date(Date.now() - 2 * 3_600_000).toISOString();
      const waiting = await store.tasks.createAs("3", newTask({ team: "fixture", title: "waiting", kind: "feature", status: "approved", by: "planner" }));
      assert.ok(waiting);
      await store.tasks.replace({
        ...waiting,
        createdAt: two,
        history: [{ at: two, by: "approver", what: "proposed → approved", from: "proposed", to: "approved" }],
      });
      transcript(w, "p1", "planner", "a6g/next", 64, "tick (2026-12-18 10:00).");
      assert.equal((await w.a6g("budget", "fixture", "--loop-team", "off")).code, 0);
      assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);
      assert.ok(!existsSync(join(w.run, "paused")), "off: nothing paused");
      const back = await w.a6g("budget", "fixture", "--loop-team", "default");
      assert.match(back.out, /no budget now|budget is/);
      transcript(w, "p2", "planner", "a6g/next", 1, "tick (2026-12-18 10:05).");
      assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);
      const pause = (await store.controls.all()).findLast((c) => c.kind === "pause");
      assert.deepEqual([pause?.by, pause?.scope], ["loops", "now"]);
      assert.match(pause?.note ?? "", /^Paused: the team spent \$65\.00 since .* with nothing moving forward/);
      assert.ok(existsSync(join(w.run, "paused")));
      assert.ok(
        w.calls().some((c) => /the team spent \$65\.00/.test(c)),
        "the operator is told"
      );
    } finally {
      await w.close();
    }
  });
});
