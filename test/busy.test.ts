// A machine too busy to start members: the planner is told so in its tick, rather than trying one role after another
// and being refused each time; and while its own members are at work, a routine tick isn't sent (their reports wake it).
import { baseTeam, write } from "./helpers.ts";
import { fakeWorld } from "./fake-t3.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpus } from "node:os";
import { existsSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { machineBusy, MEMBER_LOAD } from "../lib/load.ts";
import { DB } from "../lib/t3.ts";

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

// The load average takes a minute to show a member, so several started in one minute would each see room for one.
test("a member started just now counts as the load it hasn't shown yet, whichever team's it is", () => {
  execFileSync("sqlite3", [DB], { input: readFileSync(join(import.meta.dirname, "fake-t3", "schema.sql"), "utf8") });
  let n = 0;
  const started = (instance: string, min: number): void => {
    const at = new Date(Date.now() - min * 60_000).toISOString();
    execFileSync("sqlite3", [
      DB,
      `insert into orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json, provider_instance_id) values ('t${++n}', 'p', 'x', 'claudeAgent', 'full-access', 'default', '${at}', '${at}', '{}', '${instance}')`,
    ]);
  };
  const before = process.env.A6G_MACHINE_LOAD;
  delete process.env.A6G_MACHINE_LOAD;
  try {
    const at = (load: number): string | null => machineBusy({ load, cores: 8 });
    assert.equal(at(16), null, "twice its cores is as much as it takes");
    assert.equal(at(17), "its load is 17 on 8 cores");
    // One from a while ago shows in the load; those who only read and think bring none; and what a person started isn't the factory's.
    started("a6g-shop-builder", 10);
    for (const light of ["councillor", "approver", "innovator", "business-lead"]) started(`a6g-shop-${light}`, 0);
    started("claudeAgent", 0);
    assert.equal(at(16), null);
    started("a6g-shop-builder", 0);
    assert.equal(at(16 - MEMBER_LOAD), null, "there's room for what it will bring");
    assert.equal(at(16), "its load is 16 on 8 cores, and what 1 member started in the last 2 minutes brings doesn't show in it yet");
    started("a6g-other-tester", 1);
    assert.match(at(16 - MEMBER_LOAD) ?? "", /its load is 12 on 8 cores, and what 2 members started in the last 2 minutes bring/);
    assert.equal(at(16 - 2 * MEMBER_LOAD), null);
  } finally {
    process.env.A6G_MACHINE_LOAD = before;
  }
});

// Where code does the routine and the team's map asks for quiet ticks, the planner is ticked for what waits for it.
describe("quiet ticks", () => {
  test("nothing waiting: hourly; something new waiting: at once, and once; a stale or failed dispatcher: as every team", async () => {
    const w = await fakeWorld(baseTeam());
    write(w.run, { "planner-thread": "mcp:planner\n" });
    w.thread({ id: "mcp:planner", instance: "a6g-fixture-planner" });
    const ticks = () => w.calls().filter((c) => /thread send mcp:planner tick/.test(c));
    const look = async (ticked: number, planner: string[], over: Record<string, unknown> = {}): Promise<number> => {
      const stamp = join(w.run, ".stamp-tick");
      writeFileSync(stamp, "");
      utimesSync(stamp, new Date(Date.now() - ticked * 60_000), new Date(Date.now() - ticked * 60_000));
      const state = { at: new Date().toISOString(), mode: "on", quiet: true, pack: "flow", map: "x", waiting: [], planner, plannerSince: "", ...over };
      write(w.run, { "dispatch.json": state });
      const before = ticks().length;
      assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);
      return ticks().length - before;
    };
    try {
      assert.equal(await look(30, []), 0, "nothing waits");
      assert.equal(await look(61, []), 1, "an hour on");
      assert.equal(await look(30, ["triage #4"]), 1, "something waits");
      assert.match(ticks().at(-1) ?? "", /yours to do: triage #4/);
      assert.equal(await look(30, ["triage #4"]), 0, "the same thing, already told");
      assert.equal(await look(30, ["triage #4", "blocked #7 1"]), 1, "something more");
      assert.equal(await look(30, [], { at: new Date(Date.now() - 20 * 60_000).toISOString() }), 1, "the dispatcher hasn't looked lately");
      assert.equal(await look(30, [], { error: "the map doesn't load" }), 1, "or couldn't");
      assert.equal(await look(30, [], { quiet: false }), 1, "a map that doesn't ask for quiet ticks");
    } finally {
      await w.close();
    }
  });

  test("code that can't do its hand-offs: the planner is told they're its own, and the operator what's wrong, once", async () => {
    const w = await fakeWorld(baseTeam());
    try {
      write(w.run, { "planner-thread": "mcp:planner\n" });
      w.thread({ id: "mcp:planner", instance: "a6g-fixture-planner" });
      const state = (at: number, more = {}) => {
        const on = { mode: "on", quiet: true, pack: "flow", map: "x", waiting: [], planner: [], plannerSince: "" };
        writeFileSync(join(w.run, "dispatch.json"), JSON.stringify({ ...on, at: new Date(at).toISOString(), ...more }));
      };
      const said = () => w.calls().filter((c) => /Code isn't doing the hand-offs/.test(c));
      const alerts = () => w.calls().filter((c) => /osascript.*Code has stopped doing this team's hand-offs/s.test(c));
      const since = (min: number) =>
        utimesSync(join(w.run, ".dispatch-trouble"), new Date(Date.now() - min * 60_000), new Date(Date.now() - min * 60_000));
      const look = async () => assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);

      // A look that fails is made again within a minute: nobody hears of the first.
      state(Date.now(), { error: '.a6g/handoffs.json: schedules.scan.by: "code", "planner"' });
      await look();
      assert.deepEqual([said().length, alerts().length], [0, 0]);
      since(11);
      state(Date.now(), { error: '.a6g/handoffs.json: schedules.scan.by: "code", "planner"' });
      await look();
      assert.equal(said().length, 1);
      assert.match(said()[0] ?? "", /schedules\.scan\.by.*Until it does again, they're yours/s);
      assert.equal(alerts().length, 1, w.calls().join("\n"));
      state(Date.now(), { error: "the same" });
      await look();
      assert.equal(said().length, 1, "told once, not each minute");

      // Put right, and then a dispatcher that doesn't look any more.
      state(Date.now());
      await look();
      assert.equal(existsSync(join(w.run, ".dispatch-trouble")), false);
      utimesSync(join(w.run, ".stamp-dispatch-trouble"), 0, 0);
      state(Date.now() - 20 * 60_000);
      await look();
      since(11);
      state(Date.now() - 20 * 60_000);
      await look();
      assert.match(said()[1] ?? "", /it hasn't looked since/);
    } finally {
      await w.close();
    }
  });
});
