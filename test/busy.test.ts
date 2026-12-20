// A machine too busy to start members: the planner is told so in its tick, rather than trying one role after another
// and being refused each time; and while its own members are at work, a routine tick isn't sent (their reports wake it).
import { baseTeam, write } from "./helpers.ts";
import { fakeWorld } from "./fake-t3.ts";
import assert from "node:assert/strict";
import { cpus } from "node:os";
import { readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

describe("a machine too busy to start members", () => {
  const ticks = (w: { calls: () => string[] }) => w.calls().filter((c) => /thread send mcp:planner tick/.test(c));
  async function world() {
    const w = await fakeWorld(baseTeam());
    write(w.run, { "planner-thread": "mcp:planner\n" });
    w.thread({ id: "mcp:planner", instance: "a6g-fixture-planner" });
    // The last tick was long enough ago for the next.
    const ticked = (min: number) => {
      const stamp = join(w.run, ".stamp-tick");
      writeFileSync(stamp, "");
      utimesSync(stamp, new Date(Date.now() - min * 60_000), new Date(Date.now() - min * 60_000));
    };
    return { w, ticked };
  }
  const busy = async <T>(run: () => Promise<T>): Promise<T> => {
    const before = process.env.A6G_MACHINE_LOAD;
    process.env.A6G_MACHINE_LOAD = String(cpus().length * 3);
    try {
      return await run();
    } finally {
      process.env.A6G_MACHINE_LOAD = before;
    }
  };

  test("the tick says so, and asks for no member this wake", async () => {
    const { w, ticked } = await world();
    try {
      ticked(30);
      assert.equal((await busy(() => w.a6g("watchdog", "run", "fixture"))).code, 0);
      assert.equal(ticks(w).length, 1);
      assert.match(ticks(w)[0] ?? "", /This Mac is too busy to start members now \(its load is \d+ on \d+ cores\): start none this wake/);
    } finally {
      await w.close();
    }
  });

  test("while its own members are at work, no routine tick: their reports wake the planner", async () => {
    const { w, ticked } = await world();
    try {
      w.child({ parent: "mcp:planner", id: "mcp:builder", instance: "a6g-fixture-builder", status: "running", worktreePath: "/wt/b1" });
      w.sql(
        "insert into orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json) values ('mcp:builder:1', 'mcp:builder', 1, 'claudeAgent', 'running', '2026-12-19T00:00:00Z', '{}')"
      );
      ticked(30);
      assert.equal((await busy(() => w.a6g("watchdog", "run", "fixture"))).code, 0);
      assert.deepEqual(ticks(w), []);
      assert.match(
        readFileSync(join(w.run, "watchdog.log"), "utf8"),
        /no tick: this Mac is busy \(its load is \d+ on \d+ cores\) and members are at work/
      );
      // Not busy: the tick goes as before.
      ticked(30);
      assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);
      assert.equal(ticks(w).length, 1);
      assert.doesNotMatch(ticks(w)[0] ?? "", /too busy/);
    } finally {
      await w.close();
    }
  });
});
