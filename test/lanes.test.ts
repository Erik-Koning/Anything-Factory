// Work whose files its role may not change (lib/lanes.ts): the branch could never merge, so nobody of that role is given
// it, by a claim or by code, and the planner hears when no role can take it.
import { a6g, baseTeam, git, makeRepo, tmp } from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import { normalize, type RawTeam } from "../lib/config.ts";
import { laneRefusal } from "../lib/lanes.ts";
import { pace } from "../lib/pace.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";

const roles = {
  planner: {},
  builder: { limit: 2, deny: ["^e2e/", "^infra/"] },
  tester: { limit: 1, write: ["^e2e/", "\\.spec\\.ts$"] },
  ops: { base: "writes", summary: "keeps the servers", limit: 1, write: ["^infra/", "^deploy/(web|api)/"] },
};
const task = (id: string, files: string[], over: Partial<Task> = {}): Task =>
  ({ ...newTask({ team: "t", title: `Task ${id}`, kind: "chore", status: "approved", by: "planner" }), id, version: 1, files, ...over }) as Task;

describe("work outside a role's lane", () => {
  const { team, problems } = normalize({ name: "t", branch: "a6g/next", roles, protect: ["^src/generated/"] } as unknown as RawTeam, "/tmp/x");
  const refused = (role: string, ...files: string[]): boolean => laneRefusal(team, role, task("1", files)) !== null;

  test("is refused only when all that the task names is outside, for sure", () => {
    assert.deepEqual(problems, []);
    assert.ok(refused("builder", "infra/main.tf"));
    assert.ok(refused("builder", "infra/", "e2e/pay.spec.ts"), "a folder, and a file");
    assert.ok(refused("builder", "infra/*.tf", "e2e"), "a pattern, and a folder without its slash");
    assert.ok(refused("builder", "src/generated/api.ts"), "what only the team's scripts write");
    assert.ok(refused("ops", "src/app.ts", "src/"));
    for (const files of [[], ["infra/main.tf", "src/app.ts"], ["src/"], ["**/*.tf"], ["README.md"]])
      assert.ok(!refused("builder", ...files), files.join());
    // What a role may write in part of a folder keeps the folder open to it.
    for (const files of [["src/"], ["src/pay.spec.ts"], ["e2e"], ["src/**"]]) assert.ok(!refused("tester", ...files), files.join());
    assert.ok(refused("tester", "src/app.ts"));
    for (const files of [["deploy/"], ["deploy/web/run.sh"], ["infra/x/*.tf"], ["*.tf"]]) assert.ok(!refused("ops", ...files), files.join());
    // Work under way goes on: what it names is a guess, and its branch is there to look at.
    assert.equal(laneRefusal(team, "builder", task("1", ["infra/main.tf"], { branch: "a6g/b1-x" })), null);
    assert.match(
      laneRefusal(team, "builder", task("7", ["infra/main.tf"])) ?? "",
      /^all that task 7 names \(infra\/main\.tf\) is outside the builder's lane/
    );
  });

  // A tester was handed a test-infra task on four files, one of them its own to write, and could only stop and say so.
  test("goes to the role that may change all of it, where one takes its kind", () => {
    const { team: tested } = normalize(
      { name: "t", branch: "a6g/next", roles: { planner: {}, builder: {}, tester: { write: ["^tests/"] }, scaffolder: {} } } as unknown as RawTeam,
      "/tmp/x"
    );
    const files = ["core/test/orders.test.ts", "tests/money.failures.ts"];
    const infra = task("4", files, { kind: "test-infra" });
    assert.match(
      laneRefusal(tested, "tester", infra) ?? "",
      /^task 4 names core\/test\/orders\.test\.ts, outside the tester's lane, and the scaffolder may change all it names$/
    );
    assert.equal(laneRefusal(tested, "scaffolder", infra), null);
    assert.equal(laneRefusal(tested, "tester", task("5", ["tests/money.failures.ts"], { kind: "test-infra" })), null, "all of it is the tester's");
    assert.equal(laneRefusal(team, "tester", task("6", ["e2e/pay.spec.ts", "src/app.ts"], { kind: "test" })), null, "nobody else takes it: it's a guess");
    assert.equal(laneRefusal(tested, "tester", task("7", files, { kind: "test-infra", branch: "a6g/t-7-x" })), null, "work under way goes on");
  });

  test("takes no place in line", () => {
    const all = [task("1", ["infra/main.tf"]), task("2", ["src/a.ts"]), task("3", ["infra/dns.tf"], { role: "ops" })];
    const { starts } = pace({
      ...{ all, days: [], spend: null, limits: null, running: {}, slots: { builder: 1, ops: 1 } },
      skip: (t, role) => laneRefusal(team, role, t) !== null,
    });
    assert.deepEqual(
      starts.map((s) => [s.id, s.role]),
      [
        ["2", "builder"],
        ["3", "ops"],
      ]
    );
  });

  test("isn't claimed, by its number or as the next one, and the refusal says what to do", async () => {
    const home = makeRepo(baseTeam({ board: "tasks", tasks: { store: "files" }, roles } as Partial<RawTeam>), {
      ".a6g/roles/ops.md": "Keep the servers.\n",
    });
    const { tasks } = fileStore(`${home}-run`, "fixture");
    await tasks.create(task("1", ["infra/main.tf"]));
    const tree = join(tmp(), "one");
    git(home, "worktree", "add", "-q", "-b", "scratch", tree, "a6g/next");
    const claim = (...id: string[]) =>
      a6g(["task", "claim", ...id], { cwd: tree, env: { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: "builder", A6G_RUN: `${home}-run` } });
    const named = await claim("1");
    assert.equal(named.code, 2, named.out);
    assert.match(named.out, /all that task 1 names \(infra\/main\.tf\) is outside the builder's lane.*a6g task edit 1 --files/s);
    const next = await claim();
    assert.equal(next.code, 3, next.out);
    assert.match(next.out, /nothing to claim.*all that task 1 names/);
    await tasks.create(task("2", ["src/a.ts"]));
    assert.match((await claim()).out, /Claimed task 2/);
  });
});
