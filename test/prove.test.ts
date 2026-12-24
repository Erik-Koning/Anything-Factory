// The whole of it at once (test/prove.ts): a release of what's committed, installed in an empty home by following
// docs/administrators.md, with a team that's upgraded, put back, and restored from a backup on another machine.
import { ROOT, tmp } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { which } from "../lib/util.ts";

test("a release does what the administrators' guide says, from nothing; and says so where it can't be tried", () => {
  const dir = join(tmp("a6g-prove-"), "all");
  const said = spawnSync(process.execPath, [join(ROOT, "test/prove.ts"), dir], { encoding: "utf8", timeout: 280_000 });
  assert.equal(said.status, 0, `${said.stdout}${said.stderr}`);
  assert.match(said.stdout, /does what its guide says, on /);
  assert.ok((said.stdout.match(/^ok {4}/gm) ?? []).length >= 23, said.stdout);
  // The same kit on a machine without a tool it needs proves nothing, and doesn't pass.
  const few = tmp("a6g-few-");
  mkdirSync(join(few, "bin"));
  symlinkSync(which("git") as string, join(few, "bin/git"));
  const bare = spawnSync(process.execPath, [join(dir, "kit/run.ts")], { encoding: "utf8", env: { PATH: join(few, "bin") } });
  assert.equal(bare.status, 3);
  assert.match(bare.stderr, /nothing was proved: this machine hasn't sqlite3, tar, sh/);
});
