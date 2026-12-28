// Programs a finished member left running from a worktree that has been removed since (lib/commands/watchdog.ts).
import { tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { endLeftRunning, startedFrom } from "../lib/commands/watchdog.ts";

test("what a process runs is its program, or the script node was given", () => {
  assert.equal(startedFrom("/w/t3-1/node_modules/workerd serve --binary /x"), "/w/t3-1/node_modules/workerd");
  assert.equal(startedFrom("/opt/node/bin/node --no-warnings /w/t3-1/cli.js dev"), "/w/t3-1/cli.js");
  assert.equal(startedFrom("node"), "");
  assert.equal(startedFrom("vim /w/t3-1/a.ts"), "vim");
});

test("one from a worktree that's gone is ended; one from a worktree that's there, or that only names it, isn't", async () => {
  const worktreesDir = tmp();
  const serve = "setInterval(() => {}, 1000); console.log('up');";
  write(worktreesDir, { "t3-gone/serve.mjs": serve, "t3-here/serve.mjs": serve });
  const elsewhere = tmp();
  write(elsewhere, { "edit.mjs": serve });
  const start = async (...args: string[]) => {
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "ignore"] });
    await once(child.stdout, "data");
    return child;
  };
  const left = await start(join(worktreesDir, "t3-gone/serve.mjs"));
  const used = await start("--no-warnings", join(worktreesDir, "t3-here/serve.mjs"));
  const names = await start(join(elsewhere, "edit.mjs"), join(worktreesDir, "t3-gone/serve.mjs"));
  try {
    assert.deepEqual(endLeftRunning({ worktreesDir }), [], "its worktree is there");
    rmSync(join(worktreesDir, "t3-gone"), { recursive: true });
    const ended = once(left, "exit");
    assert.deepEqual(endLeftRunning({ worktreesDir }), ["serve.mjs"]);
    assert.equal((await ended)[1], "SIGTERM");
    assert.deepEqual([used.exitCode, used.signalCode, names.exitCode, names.signalCode], [null, null, null, null]);
  } finally {
    for (const child of [left, used, names]) child.kill("SIGKILL");
  }
});
