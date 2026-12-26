// A team's tasks in Mongo, kept on this machine as last read: a whole read brings each task's version and the tasks
// that changed, never the graph again.
import "./helpers.ts";
import { fakeMongo } from "./fake-mongo.ts";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { keptIn, keptTasks } from "../lib/tasks/kept.ts";
import { storeOver } from "../lib/tasks/mongo.ts";
import type { Task } from "../lib/tasks/model.ts";
import { update } from "../lib/tasks/store.ts";

const TEAM = { name: "fixture", tasks: { store: "mongo" as const, database: "a6g", lead: null } };
const fields = (title: string): Omit<Task, "id" | "version"> => ({ title, status: "triage", updatedAt: "2026-11-28T00:00:00.000Z" }) as never;
const retitle =
  (title: string) =>
  (t: Task): Task => ({ ...t, title, updatedAt: new Date().toISOString() });

describe("a team's tasks kept as last read", () => {
  test("the first read is whole; the next asks for versions and brings only what changed", async () => {
    const reads: string[] = [];
    const client = fakeMongo(reads);
    const dir = mkdtempSync(join(tmpdir(), "a6g-kept-"));
    const writer = storeOver(client, TEAM);
    for (let n = 1; n <= 4; n++) await writer.tasks.create(fields(`task ${n}`));
    const store = storeOver(client, TEAM, keptIn(join(dir, "tasks")));

    reads.length = 0;
    assert.deepEqual(
      (await store.tasks.all()).map((t) => t.title),
      ["task 1", "task 2", "task 3", "task 4"]
    );
    assert.deepEqual(reads, ["tasks versions: 4", "tasks by ids: 4"], "nothing kept yet: every task is brought");
    assert.deepEqual(readdirSync(join(dir, "tasks")).sort(), ["1.json", "2.json", "3.json", "4.json"]);

    reads.length = 0;
    assert.deepEqual(await store.tasks.all(), await writer.tasks.all());
    assert.deepEqual(reads, ["tasks versions: 4", "tasks whole: 4"], "the kept read asked for versions only (the whole one is the writer's)");

    // Another machine changes one and adds one: only those two come.
    await update(writer.tasks, "2", retitle("task 2, changed"));
    await writer.tasks.create(fields("task 5"));
    reads.length = 0;
    const read = await store.tasks.all();
    assert.deepEqual(reads, ["tasks versions: 5", "tasks by ids: 2"]);
    assert.deepEqual(
      read.map((t) => `${t.id} ${t.title} v${t.version}`),
      ["1 task 1 v1", "2 task 2, changed v2", "3 task 3 v1", "4 task 4 v1", "5 task 5 v1"]
    );
    assert.deepEqual(read, await writer.tasks.all(), "exactly what a whole read gives, in its order");
  });

  test("this machine's own writes are read back from the database, once", async () => {
    const reads: string[] = [];
    const dir = mkdtempSync(join(tmpdir(), "a6g-kept-"));
    const store = storeOver(fakeMongo(reads), TEAM, keptIn(join(dir, "tasks")));
    const made = await store.tasks.create(fields("made here"));
    assert.equal(existsSync(join(dir, "tasks", `${made.id}.json`)), false, "what's kept is what the database gave, never what was sent");
    await store.tasks.all();
    await update(store.tasks, made.id, retitle("changed here"));
    reads.length = 0;
    assert.deepEqual(
      (await store.tasks.all()).map((t) => `${t.title} v${t.version}`),
      ["changed here v2"]
    );
    assert.deepEqual(reads, ["tasks versions: 1", "tasks by ids: 1"]);
    reads.length = 0;
    await store.tasks.all();
    assert.deepEqual(reads, ["tasks versions: 1"]);
  });

  test("a kept file that's stale, spoiled or of a task that's gone is never served", async () => {
    const reads: string[] = [];
    const client = fakeMongo(reads);
    const dir = mkdtempSync(join(tmpdir(), "a6g-kept-"));
    const writer = storeOver(client, TEAM);
    for (let n = 1; n <= 3; n++) await writer.tasks.create(fields(`task ${n}`));
    const store = storeOver(client, TEAM, keptIn(join(dir, "tasks")));
    await store.tasks.all();
    const file = (id: string) => join(dir, "tasks", `${id}.json`);
    // The same version, written at another moment (a graph moved here again): not the document the database has.
    writeFileSync(
      file("1"),
      JSON.stringify({ ...JSON.parse(readFileSync(file("1"), "utf8")), title: "from an older graph", updatedAt: "2026-01-01T00:00:00.000Z" })
    );
    writeFileSync(file("2"), "{ not json");
    writeFileSync(file("9"), JSON.stringify({ id: "9", version: 1, title: "gone from the database" }));
    reads.length = 0;
    assert.deepEqual(
      (await store.tasks.all()).map((t) => t.title),
      ["task 1", "task 2", "task 3"]
    );
    assert.deepEqual(reads, ["tasks versions: 3", "tasks by ids: 2"]);
    assert.equal(existsSync(file("9")), false, "and what's kept of a task that's gone is dropped");
    assert.equal(JSON.parse(readFileSync(file("1"), "utf8")).title, "task 1");
  });

  test("a graph mostly changed is read whole once, not by hundreds of ids", async () => {
    const reads: string[] = [];
    const client = fakeMongo(reads);
    const dir = mkdtempSync(join(tmpdir(), "a6g-kept-"));
    const writer = storeOver(client, TEAM);
    for (let n = 1; n <= 320; n++) await writer.tasks.create(fields(`task ${n}`));
    const store = storeOver(client, TEAM, keptIn(join(dir, "tasks")));
    reads.length = 0;
    assert.equal((await store.tasks.all()).length, 320);
    assert.deepEqual(reads, ["tasks versions: 320", "tasks whole: 320"]);
    reads.length = 0;
    assert.equal((await store.tasks.all()).length, 320);
    assert.deepEqual(reads, ["tasks versions: 320"]);
  });

  test("only ids the stores make name a file, and A6G_KEPT=0 keeps nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "a6g-kept-"));
    const kept = keptIn<Task>(join(dir, "tasks"));
    kept.write({ id: "../../outside", version: 1 } as Task);
    assert.equal(existsSync(join(dir, "outside.json")), false);
    assert.equal(kept.read("../../outside"), null);
    process.env["A6G_KEPT"] = "0";
    try {
      assert.equal(keptTasks(dir), undefined);
    } finally {
      delete process.env["A6G_KEPT"];
    }
    assert.ok(keptTasks(dir));
  });
});
