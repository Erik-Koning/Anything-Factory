// a6g clean: the worktrees finished members left, which can go and what the rest hold.
import { a6g, commit, git, write } from "./helpers.ts";
import { fakeWorld } from "./fake-t3.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { loadTeam } from "../lib/config.ts";
import { machineName } from "../lib/machine.ts";
import { newTask } from "../lib/tasks/model.ts";
import { openStore } from "../lib/tasks/store.ts";

type World = Awaited<ReturnType<typeof fakeWorld>>;
// A finished member's worktree, with one commit of its own on its branch.
function finished(w: World, name: string, file = `${name}.ts`): string {
  const path = w.worktree(name, `a6g/${name}`);
  commit(path, { [file]: "export const one = 1;\n" }, name);
  w.child({ parent: "mcp:planner", id: name, instance: "a6g-fixture-builder", status: "completed", worktreePath: path });
  return path;
}
const detached = (path: string, branch: string): void => {
  git(path, "checkout", "-q", "--detach");
  git(path, "branch", "-q", "-D", branch);
};

describe("a6g clean", { concurrency: 3 }, () => {
  test("says which can go and what each of the rest holds, and changes nothing; --remove removes the first kind only", async () => {
    const w = await fakeWorld();
    let running: ReturnType<typeof spawn> | null = null;
    try {
      const branch = git(w.home, "branch", "--show-current");
      const onBranch = finished(w, "t3-branch");
      // Merged by rebase: the integration branch has what it does, under another commit.
      const merged = finished(w, "t3-merged");
      commit(w.home, { "other.ts": "export const other = 1;\n" }, "other");
      git(w.home, "cherry-pick", git(merged, "rev-parse", "HEAD"));
      detached(merged, "a6g/t3-merged");
      const alone = finished(w, "t3-alone");
      detached(alone, "a6g/t3-alone");
      const changed = finished(w, "t3-changed");
      write(changed, { "a.ts": "1\n", "b.ts": "2\n", "c.ts": "3\n", "d.ts": "4\n" });
      const marked = finished(w, "t3-marked");
      write(w.run, { "keep/t3-marked": "" });
      const busy = finished(w, "t3-busy");
      running = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: busy, stdio: "ignore" });

      const said = await w.a6g("clean", "fixture");
      assert.equal(said.code, 0, said.out);
      const [safe = "", rest = ""] = said.out.split("Kept, since each may hold something:");
      assert.match(safe, /removing these 2: a6g clean fixture --remove/);
      assert.match(safe, /t3-branch\n {4}its commits are on a branch/);
      assert.match(safe, new RegExp(`t3-merged\\n {4}all it holds is merged into ${branch}, under other commits`));
      assert.match(rest, /t3-alone\n {4}1 commit no branch has, the last: t3-alone/);
      assert.match(rest, /t3-changed\n {4}4 files nobody committed: a\.ts, b\.ts, c\.ts and 1 more/);
      assert.match(rest, /t3-marked\n {4}marked to be kept/);
      assert.match(rest, new RegExp(`t3-busy\\n {4}1 program still runs in it \\(process ${running.pid}\\)`));
      for (const path of [onBranch, merged, alone, changed, marked, busy]) assert.ok(existsSync(path), `${path} is still there`);

      const done = await w.a6g("clean", "fixture", "--remove");
      assert.equal(done.code, 0, done.out);
      assert.match(done.out, /Removed 2 finished worktrees\. The disk has \d+ GB free/);
      assert.deepEqual(
        [onBranch, merged, alone, changed, marked, busy].map((path) => existsSync(path)),
        [false, false, true, true, true, true]
      );
      assert.ok(git(w.home, "branch", "--list", "a6g/t3-branch"), "its branch is kept");
      const kept = JSON.parse(readFileSync(join(w.run, "worktrees-kept.json"), "utf8")) as { kept: string[]; merged: string[] };
      assert.deepEqual([kept.kept.length, kept.merged], [3, []], "a6g status says what's kept now, and nothing of what's marked");
      const again = await w.a6g("clean", "fixture", "--remove", "--json");
      assert.deepEqual((JSON.parse(again.out) as { removed: unknown[] }).removed, []);
    } finally {
      running?.kill();
      await w.close();
    }
  });

  test("one whose task is still being built is kept, and a team whose tasks can't be read isn't touched", async () => {
    const w = await fakeWorld();
    try {
      const path = finished(w, "t3-claimed");
      const store = await openStore(loadTeam(w.home), w.run);
      const task = await store.tasks.create(newTask({ team: "fixture", title: "Carts", kind: "feature", status: "approved", by: "planner" }));
      await store.tasks.replace({
        ...task,
        status: "building",
        claim: {
          role: "builder",
          machine: machineName(),
          worktree: path,
          at: new Date().toISOString(),
          until: new Date(Date.now() + 3_600_000).toISOString(),
        },
      } as never);
      await store.close();
      const said = await w.a6g("clean", "fixture", "--remove");
      assert.match(said.out, new RegExp(`#${task.id} is still being built there`));
      assert.ok(existsSync(path));
      // The database they're in can't be reached.
      const file = join(w.a6gHome, "teams", "fixture.json");
      const entry = JSON.parse(readFileSync(file, "utf8")) as { tasks: object };
      writeFileSync(file, JSON.stringify({ ...entry, tasks: { ...entry.tasks, store: "mongo" } }));
      const unread = await w.a6g("clean", "fixture", "--remove");
      assert.equal(unread.code, 1, unread.out);
      assert.match(unread.out, /tasks can't be read .* Nothing was changed/);
      assert.ok(existsSync(path));
    } finally {
      await w.close();
    }
  });

  test("an agent on the team doesn't run it", async () => {
    const w = await fakeWorld();
    try {
      const agent = await a6g(["clean", "fixture"], { cwd: w.home, env: { A6G_TEAM: "fixture", A6G_HOME_DIR: w.home, A6G_ROLE: "builder" } });
      assert.notEqual(agent.code, 0);
      assert.match(agent.out, /clean is the operator's/);
    } finally {
      await w.close();
    }
  });
});
