// The runner behind lib/runner.ts: T3 Code, through its command-line tool (test/fake-t3/).
import { baseTeam, ROOT } from "./helpers.ts";
import { fakeWorld } from "./fake-t3.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runner } from "../lib/runner.ts";

test("starts a thread, sends it a message, and names its worktrees' folder through T3 Code", async () => {
  const w = await fakeWorld(baseTeam(), { register: false });
  const code = `import { runner } from ${JSON.stringify(join(ROOT, "lib", "runner.ts"))};
const made = runner.start("p1", "Begin.", { instance: "a6g-fixture-planner", model: "opus", title: "planner" });
console.log(JSON.stringify([runner.name, made, runner.message("mcp:t1", "hello"), runner.worktrees("/x/shop")]));`;
  const ran = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, ...w.env }, encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  const [name, made, sent, worktrees] = JSON.parse(ran.stdout) as [string, { id: string }, boolean, string];
  assert.equal(name, "T3 Code");
  assert.equal(made.id, "mcp:new-planner");
  assert.equal(sent, true);
  assert.match(worktrees, /\/worktrees\/shop$/);
  assert.equal(runner.isAtWork("mcp:nobody"), false);
  await w.close();
});

// watchdog.ts, guard.ts and tasks/ops.ts still ask lib/t3.ts themselves (they're being changed elsewhere).
test("the commands start, message, stop and list members through the runner", () => {
  const THREADS = /\bt3\.(threadStart|threadSend|stopThreads|threadsAtWork|threadShow|threadAtWork|midTurn|turns|worktreesDir)\b/;
  const files = ["lib", "lib/commands", "lib/tasks"].flatMap((dir) =>
    readdirSync(join(ROOT, dir))
      .filter((name) => name.endsWith(".ts"))
      .map((name) => `${dir}/${name}`)
  );
  assert.deepEqual(
    files
      .filter((file) => THREADS.test(readFileSync(join(ROOT, file), "utf8")))
      .filter((file) => !["lib/runner.ts", "lib/commands/watchdog.ts"].includes(file)),
    []
  );
});
