// Work that waits for other work, and never has to be remembered: a hold that says what it waits for ends by itself
// (a6g task hands-off --until), and work closed and filed again under another number keeps those who wait on it
// (a6g task status <id> rejected --as <id>).
import { a6g, baseTeam, makeRepo } from "./helpers.ts";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { fileStore } from "../lib/tasks/files.ts";
import { deadWaits, givenBackAt, heldWords, holdOutcome, newTask, type Task, waitsInstead, WATCHDOG } from "../lib/tasks/model.ts";
import { liftHolds } from "../lib/tasks/ops.ts";

const at = "2026-12-28T00:00:00.000Z";
const task = (id: string, over: Partial<Task> = {}): Task =>
  ({ ...newTask({ team: "fixture", title: `Task ${id}`, kind: "bug", status: "approved", by: "planner" }), id, version: 1, ...over }) as Task;
const held = (id: string, until: string[]): Task => task(id, { handsOff: { reason: "One update, after it.", by: "operator", at, until } });

function team() {
  const home = makeRepo(baseTeam({ board: "tasks", tasks: { store: "files" } }));
  const store = fileStore(`${home}-run`, "fixture");
  const say = (...args: string[]) =>
    a6g(["task", ...args], {
      cwd: home,
      env: { A6G_HOME_DIR: home, A6G_RUN: `${home}-run`, A6G_NO_DISPATCH: "1", A6G_TEAM: "fixture", A6G_ROLE: "planner" },
    });
  return { store, say, get: async (id: string) => (await store.tasks.get(id)) as Task };
}

describe("a hold that says what it waits for", () => {
  test("is over once all of it is done, and not before", () => {
    const t = held("3", ["1", "2"]);
    const [open, done] = [task("2"), task("2", { status: "done" })];
    assert.equal(holdOutcome(t, [t, task("1", { status: "done" }), open]), null);
    assert.deepEqual(holdOutcome(t, [t, task("1", { status: "done" }), done]), {
      handsOff: null,
      why: "gave it back to code: #1, #2 are done, which the hold waited for",
    });
    assert.equal(holdOutcome({ ...t, handsOff: { reason: "x", by: "planner", at } }, [done]), null, "one that waits for nothing is lifted by hand");
    assert.equal(
      heldWords(t),
      "held out of code's hands by the operator until #1, #2 are done: One update, after it (a6g task hands-on 3 gives it back now)"
    );
  });

  test("stays, and says it's lifted by hand, when what it waited for was rejected or is gone", () => {
    for (const all of [[task("1", { status: "rejected" })], []]) {
      const outcome = holdOutcome(held("3", ["1"]), all);
      assert.equal(outcome?.handsOff?.until, undefined);
      assert.match(outcome?.handsOff?.reason ?? "", /^One update, after it\. It waited for #1, rejected or removed since: lift it by hand$/);
    }
  });

  test("is set with --until and lifted by the factory's own round, once", async () => {
    const { store, say, get } = team();
    for (const id of ["1", "2", "3"]) await store.tasks.create(task(id));
    assert.match((await say("hands-off", "3", "--reason", "x", "--until", "9")).out, /--until: there's no task #9/);
    assert.match((await say("hands-off", "3", "--reason", "x", "--until", "3")).out, /can't wait on itself/);
    const set = await say("hands-off", "3", "--reason", "One update, after it.", "--until", "#1,2");
    assert.equal(set.code, 0, set.out);
    assert.match(set.out, /code leaves it alone until #1, #2 are done, or until a6g task hands-on 3/);
    assert.match((await say("show", "3")).out, /by the planner until #1, #2 are done: One update/);
    assert.deepEqual(await liftHolds(store, WATCHDOG), []);
    for (const id of ["1", "2"]) await store.tasks.replace({ ...(await get(id)), status: "done" });
    assert.deepEqual(await liftHolds(store, WATCHDOG), [
      { id: "3", lifted: true, why: "gave it back to code: #1, #2 are done, which the hold waited for" },
    ]);
    const now = await get("3");
    assert.equal(now.handsOff, null);
    // Counted as given back, so what refused it before is tried again (lib/dispatch.ts).
    assert.notEqual(givenBackAt(now), "");
    assert.deepEqual(await liftHolds(store, WATCHDOG), []);
    assert.match((await say("hands-off", "3", "--reason", "x", "--until", "1")).out, /#1 is done already, so there's nothing to wait for/);
  });
});

describe("work closed and filed again", () => {
  test("those who wait on it wait on the new one, wherever they said so", () => {
    const t = { ...held("3", ["1"]), after: ["1", "2"], wait: { on: ["1"], then: "resume" as const, by: "planner", at } };
    const all = [t, task("1", { status: "rejected" }), task("2"), task("4")];
    assert.deepEqual(deadWaits(t, all), ["1"]);
    const now = waitsInstead(t, "1", "4", all);
    assert.deepEqual([now?.after, now?.wait?.on, now?.handsOff?.until], [["4", "2"], ["4"], ["4"]]);
    assert.equal(waitsInstead(task("5"), "1", "4", all), null, "it never waited on it");
    // Never two that wait on each other.
    assert.equal(waitsInstead(t, "1", "4", [...all.slice(0, 3), task("4", { after: ["6"] }), task("6", { after: ["3"] })]), null);
    assert.deepEqual(deadWaits(task("7", { after: ["1"], status: "done" }), all), []);
  });

  test("--as moves them, and closing it without says who is left waiting", async () => {
    const { store, say, get } = team();
    await store.tasks.create(task("1"));
    await store.tasks.create(task("2"));
    await store.tasks.create(task("3", { after: ["1"] }));
    await store.tasks.create(task("4", { after: ["2"] }));
    assert.match((await say("status", "1", "proposed", "--as", "2", "--reason", "x")).out, /--as names the one task this was filed again as/);
    const moved = await say("status", "1", "rejected", "--as", "2", "--reason", "filed again");
    assert.equal(moved.code, 0, moved.out);
    assert.match(moved.out, /filed again as #2/);
    assert.match(moved.out, /#3 waits on #2 now, in place of #1/);
    assert.deepEqual((await get("3")).after, ["2"]);
    const left = await say("status", "2", "rejected", "--reason", "not needed");
    assert.match(left.out, /#3, #4 still wait on #2, which is closed, and don't start/);
  });
});
