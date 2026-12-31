// A merge's gate that looks again at what failed (team.json gate.again), and one that checks several waiting branches at
// once (gate.together): lib/merge-gate.ts, through a6g merge.
import { A6G, a6g, baseTeam, commit, git, makeRepo, ROOT, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { RawTeam } from "../lib/config.ts";
import { acquire } from "../lib/lock.ts";
import { locksDir } from "../lib/paths.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";
import { markQueued } from "../lib/verify.ts";

// The fixture's tests are shell files: tests/<name>.t passes when it exits 0. The gate runs them all and names those that
// fail; the second look runs the ones it's given. Each notes that it ran, and on what.
const GATE = `mkdir -p tests; bad=0; : > /dev/null
echo "full $(git log -1 --format=%s | cut -d' ' -f2)" >> "$RUNS"
[ ! -f broken-build ] || { echo "error: it doesn't build"; exit 1; }
for t in tests/*.t; do [ -f "$t" ] || continue; sh "$t" || { echo "FAILED $t"; echo "$t › works" >> "$A6G_GATE_FAILED"; bad=1; }; done
exit $bad
`;
const AGAIN = `bad=0
echo "again $(git log -1 --format=%s | cut -d' ' -f2) $(cut -d' ' -f1 "$A6G_GATE_AGAIN" | tr '\\n' ' ')" >> "$RUNS"
while read -r t rest; do sh "$t" || { echo "$t $rest" >> "$A6G_GATE_FAILED"; bad=1; }; done < "$A6G_GATE_AGAIN"
exit $bad
`;
interface Fixture {
  home: string;
  // Where a test keeps count between runs, outside the repository.
  out: string;
  runs: () => string[];
}
function fixture(gate: RawTeam["gate"], files: Record<string, unknown> = {}): Fixture {
  const out = tmp("a6g-gate-");
  const team = baseTeam({ board: "tasks", gate: { full: `RUNS=${out}/runs sh gate.sh`, quick: "true", ...gate } });
  if (team.gate?.again) team.gate.again = `RUNS=${out}/runs sh again.sh`;
  const home = makeRepo(team, { "gate.sh": GATE, "again.sh": AGAIN, "tests/a.t": "grep -q ok src/a\n", "src/a": "ok\n", ...files });
  return { home, out, runs: () => (existsSync(join(out, "runs")) ? readFileSync(join(out, "runs"), "utf8").replace(/ +$/gm, "").trim().split("\n") : []) };
}
const env = (home: string) => ({ A6G_HOME_DIR: home, A6G_RUN: `${home}-run` });
const merge = (home: string, ...args: string[]) => a6g(["merge", ...args], { cwd: home, env: env(home) });
const store = (home: string) => fileStore(`${home}-run`, "fixture").tasks;
const statusOf = async (home: string, id: string) => (await store(home).get(id))?.status;
const record = (home: string, branch: string): { result: string; message: string } =>
  JSON.parse(readFileSync(join(home, ".a6g/run/state/merges", `${branch.replaceAll("/", "_")}.json`), "utf8"));
const holds = (home: string, sha: string): boolean => git(home, "branch", "--contains", sha, "--list", "a6g/next") !== "";

// A task in review on an approved branch of its own.
async function handedIn(home: string, files: Record<string, unknown>): Promise<{ id: string; name: string; sha: string }> {
  const tasks = store(home);
  const task = await tasks.create(newTask({ team: "fixture", title: "Work", kind: "bug", status: "approved", by: "planner" }) as Task);
  const name = `a6g/b${task.id}-work`;
  git(home, "checkout", "-q", "-b", name, "a6g/next");
  const sha = commit(home, files, `work on ${name}`);
  git(home, "checkout", "-q", "a6g/next");
  await tasks.replace({ ...task, status: "review", branch: name, sha });
  const ok = await a6g(["verdict", "review", name, "approve", "--sha", sha, "--risk", "low", "--note", "ok"], {
    cwd: home,
    env: { ...env(home), A6G_TEAM: "fixture", A6G_ROLE: "reviewer" },
  });
  assert.equal(ok.code, 0, ok.out);
  return { id: task.id, name, sha };
}

async function waitFor(ready: () => boolean, what: string): Promise<void> {
  for (const end = Date.now() + 60_000; !ready(); await new Promise((done) => setTimeout(done, 50))) assert.ok(Date.now() < end, `never came: ${what}`);
}
// Queued in turn, as a6g merge --queue does it, while a merge under way (this test) has the lock; then all of them to
// their ends, in the order they ended.
async function queued(home: string, names: string[]): Promise<string[]> {
  const go = await acquire(home, "merge", { holder: "the one under way" });
  assert.ok(go);
  const ended: string[] = [];
  const line = join(locksDir(home), "merge", "line");
  const children: Promise<unknown>[] = [];
  for (const [i, name] of names.entries()) {
    const mark = join(home, ".a6g/run/state/merges/pending", `${name.replaceAll("/", "_")}.json`);
    const child = spawn(process.execPath, [A6G, "merge", name], {
      cwd: home,
      env: { ...process.env, ...env(home), A6G_MERGE_QUEUED: "1", A6G_MERGE_WAIT_MIN: "2", A6G_MERGE_MARK: mark },
      stdio: "ignore",
    });
    assert.ok(child.pid);
    markQueued(mark, child.pid, [name]);
    children.push(new Promise((done) => child.on("close", () => done(ended.push(name)))));
    await waitFor(() => existsSync(line) && readdirSync(line).length === i + 1, `${name} in line`);
  }
  go();
  await Promise.all(children);
  return ended;
}
// What git runs in the team's checkout once a merge of `branch` has moved it, before that merge ends.
const onceLanded = (home: string, branch: string, script: string): void => {
  const hook = join(home, ".git/hooks/post-merge");
  write(home, {
    ".git/hooks/post-merge": `#!/bin/sh\n[ "$(pwd -P)" = "${realpathSync(home)}" ] || exit 0\ncase "$(git log -1 --format=%s)" in *"${branch} "*) ${script} ;; esac\n`,
  });
  chmodSync(hook, 0o755);
};

describe("a second look at what failed", { concurrency: true }, () => {
  test("a test that fails once and passes run again keeps nothing from merging, and is filed", async () => {
    const count = join(tmp(), "count");
    const flaky = `echo x >> ${count}; [ "$(wc -l < ${count})" -gt 1 ]\n`;
    const f = fixture({ again: "yes" }, { "tests/chance.t": flaky });
    const one = await handedIn(f.home, { "src/b": "b\n" });
    const ran = await merge(f.home, one.name);
    assert.equal(ran.code, 0, ran.out);
    assert.deepEqual(f.runs(), [`full ${one.name}`, `again ${one.name} tests/chance.t`], "only what failed ran again");
    assert.match(record(f.home, one.name).message, /Failed once and passed when run again: tests\/chance\.t › works\. Filed: #\d+\./);
    const filed = (await store(f.home).all()).find((t) => t.title === "Flaky test: works");
    assert.ok(filed);
    assert.deepEqual([filed.kind, filed.severity], ["test-infra", "minor"]);
    assert.match(filed.body, /never a retry, a skip.*\n\n\(a6g: verify:flaky:tests\/chance\.t › works\)/s);
    assert.equal(await statusOf(f.home, one.id), "done");
  });

  test("one that the branch breaks still refuses it, by name", async () => {
    const f = fixture({ again: "yes" });
    const one = await handedIn(f.home, { "src/a": "bad\n" });
    const ran = await merge(f.home, one.name);
    assert.equal(ran.code, 4, ran.out);
    assert.deepEqual(f.runs(), [`full ${one.name}`, `again ${one.name} tests/a.t`, "again init tests/a.t"], "with the branch, and without");
    assert.match(
      record(f.home, one.name).message,
      /^the gate fails on .*; nothing was merged\. Failing again with .*, and passing without it: tests\/a\.t › works\./
    );
    assert.ok(!holds(f.home, one.sha));
  });

  test("one that fails without the branch too keeps nothing from merging, and is filed as broken", async () => {
    const f = fixture({ again: "yes" }, { "tests/old.t": "exit 1\n" });
    const one = await handedIn(f.home, { "src/b": "b\n" });
    const ran = await merge(f.home, one.name);
    assert.equal(ran.code, 0, ran.out);
    assert.match(record(f.home, one.name).message, /Failing on a6g\/next without it too: tests\/old\.t › works\. Filed: #\d+\./);
    const filed = (await store(f.home).all()).find((t) => t.title.startsWith("Fails without the branch"));
    assert.deepEqual([filed?.kind, filed?.severity], ["bug", "major"]);
    // The next one to meet it files nothing more.
    const two = await handedIn(f.home, { "src/c": "c\n" });
    assert.equal((await merge(f.home, two.name)).code, 0);
    assert.equal((await store(f.home).all()).filter((t) => t.title.startsWith("Fails without the branch")).length, 1);
  });

  test("both at once: what the branch broke refuses it, whatever else fails beside it", async () => {
    const f = fixture({ again: "yes" }, { "tests/old.t": "exit 1\n" });
    const one = await handedIn(f.home, { "src/a": "bad\n" });
    assert.equal((await merge(f.home, one.name)).code, 4);
    const { message } = record(f.home, one.name);
    assert.match(message, /passing without it: tests\/a\.t › works\./);
    assert.doesNotMatch(message, /passing without it:[^.]*old/);
  });

  test("a test in a file the branch changes gets none, and nor does a failure that names no test", async () => {
    const f = fixture({ again: "yes" });
    const own = await handedIn(f.home, { "tests/new.t": "exit 1\n" });
    const ran = await merge(f.home, own.name);
    assert.equal(ran.code, 4, ran.out);
    assert.match(record(f.home, own.name).message, /In a file that .* changes, so it's its own to put right: tests\/new\.t › works\./);
    const build = await handedIn(f.home, { "broken-build": "yes\n" });
    assert.equal((await merge(f.home, build.name)).code, 4);
    assert.match(record(f.home, build.name).message, /It says: error: it doesn't build/);
    assert.deepEqual(f.runs(), [`full ${own.name}`, `full ${build.name}`]);
  });

  test("a change to the packages or a build doesn't follow the look to the integration branch", async () => {
    // What the gate leaves in the worktree (packages, a build) would fail the test there too, and clear the branch of it.
    const f = fixture({ again: "yes" }, { ".gitignore": "left\n", "tests/a.t": "[ ! -f left ] && grep -q ok src/a || { touch left; exit 1; }\n" });
    const one = await handedIn(f.home, { "src/a": "bad\n" });
    assert.equal((await merge(f.home, one.name)).code, 4);
    assert.match(record(f.home, one.name).message, /passing without it: tests\/a\.t › works\./);
  });
});

describe("several waiting branches in one gate", { concurrency: true }, () => {
  test("one gate for all of them; each lands at its own turn, in order, and closes its own task", async () => {
    const f = fixture({ together: 3 });
    const all = [];
    for (const name of ["b", "c", "d", "e"]) all.push(await handedIn(f.home, { [`src/${name}`]: `${name}\n` }));
    const names = all.map((one) => one.name);
    const [one, two, three, four] = names;
    const ended = await queued(f.home, names);
    assert.deepEqual(ended, names);
    assert.deepEqual(f.runs(), [`full ${three}`, `full ${four}`], "three on top of each other, and the fourth on its own");
    for (const { name, id, sha } of all) {
      assert.equal(record(f.home, name).result, "merged", record(f.home, name).message);
      assert.equal(await statusOf(f.home, id), "done");
      assert.ok(holds(f.home, sha));
    }
    assert.ok(record(f.home, one ?? "").message.includes(`The gate passed on it together with ${two}, ${three}.`));
    assert.ok(record(f.home, two ?? "").message.includes(`It passed the gate together with ${one}, ${three}.`));
    assert.doesNotMatch(record(f.home, four ?? "").message, /together/);
  });

  test("the one that fails it is found, the rest pass without it, and it hears at its own turn", async () => {
    const f = fixture({ together: 3, again: "yes" });
    const one = await handedIn(f.home, { "src/b": "b\n" });
    const breaks = await handedIn(f.home, { "src/a": "bad\n" });
    const three = await handedIn(f.home, { "src/c": "c\n" });
    await queued(f.home, [one.name, breaks.name, three.name]);
    assert.deepEqual(
      [one, breaks, three].map(({ name }) => record(f.home, name).result),
      ["merged", "gate-failed", "merged"]
    );
    assert.match(record(f.home, breaks.name).message, new RegExp(`Failing again with ${breaks.name}, and passing without it: tests/a\\.t`));
    const full = f.runs().filter((line) => line.startsWith("full"));
    assert.deepEqual(full, [`full ${three.name}`, `full ${three.name}`, `full ${breaks.name}`], "all three, the two without it, and it by itself");
  });

  test("with no second look a lot that fails is halved, then it's the first by itself", async () => {
    const f = fixture({ together: 4 });
    const one = await handedIn(f.home, { "src/b": "b\n" });
    const breaks = await handedIn(f.home, { "src/a": "bad\n" });
    const three = await handedIn(f.home, { "src/c": "c\n" });
    await queued(f.home, [one.name, breaks.name, three.name]);
    assert.deepEqual(
      [one, breaks, three].map(({ name }) => record(f.home, name).result),
      ["merged", "gate-failed", "merged"]
    );
    assert.deepEqual(f.runs().slice(0, 3), [`full ${three.name}`, `full ${breaks.name}`, `full ${one.name}`]);
  });

  test("one refused at its turn takes the pass from those behind it, which go to the gate themselves", async () => {
    const f = fixture({ together: 3 });
    const all = [];
    for (const name of ["b", "c", "d"]) all.push(await handedIn(f.home, { [`src/${name}`]: `${name}\n` }));
    const [one, two, three] = all;
    assert.ok(one && two && three);
    // The second's approval is taken back once the first has landed.
    onceLanded(f.home, one.name, `rm -f ${f.home}/.a6g/run/state/reviews/${two.name.replaceAll("/", "_")}.json`);
    await queued(
      f.home,
      all.map(({ name }) => name)
    );
    assert.equal(record(f.home, two.name).result, "refused");
    assert.match(record(f.home, two.name).message, /has no review/);
    assert.equal(record(f.home, three.name).result, "merged");
    assert.doesNotMatch(record(f.home, three.name).message, /together/);
    assert.deepEqual(f.runs(), [`full ${three.name}`, `full ${three.name}`]);
  });

  test("the planner's own commit in between leaves the pass standing; anything else on the branch doesn't", async () => {
    for (const [file, gates] of [
      [".a6g/decisions.md", 1],
      ["src/other", 2],
    ] as const) {
      const f = fixture({ together: 2 });
      const one = await handedIn(f.home, { "src/b": "b\n" });
      const two = await handedIn(f.home, { "src/c": "c\n" });
      onceLanded(f.home, one.name, `echo more > ${file}; git add ${file}; git commit -qm meanwhile`);
      await queued(f.home, [one.name, two.name]);
      assert.deepEqual([record(f.home, one.name).result, record(f.home, two.name).result], ["merged", "merged"]);
      assert.equal(f.runs().length, gates, file);
    }
  });

  test("the suite's tests are counted branch by branch: one that adds some doesn't hide one that takes some out", async () => {
    const spec = (...names: string[]): string =>
      ['import { test } from "./fixtures.mjs";', ...names.map((name) => `test("${name}", async () => {});`), ""].join("\n");
    const f = fixture(
      { together: 3 },
      {
        ".a6g/harness.json": { e2e: { config: "playwright.config.mjs" } },
        "playwright.config.mjs": 'export default { testDir: "specs" };\n',
        "specs/fixtures.mjs": 'export { test } from "playwright/test";\n',
        "specs/one.spec.mjs": spec("a", "b"),
        "specs/two.spec.mjs": spec("c"),
        ".gitignore": "node_modules\n",
      }
    );
    mkdirSync(join(f.home, "node_modules"), { recursive: true });
    for (const name of ["playwright", "playwright-core"]) symlinkSync(join(ROOT, "node_modules", name), join(f.home, "node_modules", name));
    const one = await handedIn(f.home, { "src/b": "b\n" });
    const adds = await handedIn(f.home, { "specs/two.spec.mjs": spec("c", "d", "e") });
    const less = await handedIn(f.home, { "specs/one.spec.mjs": spec("a") });
    await queued(f.home, [one.name, adds.name, less.name]);
    assert.deepEqual(
      [one, adds, less].map(({ name }) => record(f.home, name).result),
      ["merged", "merged", "refused"]
    );
    assert.match(record(f.home, less.name).message, /checks less than a6g\/next: the suite runs 4 tests, 1 fewer than before/);
    assert.equal(f.runs().length, 1);
  });

  test("one that wouldn't come as far as the gate, or that conflicts, isn't put with the others", async () => {
    const f = fixture({ together: 4 });
    const one = await handedIn(f.home, { "src/b": "b\n" });
    const unreviewed = await handedIn(f.home, { "src/c": "c\n" });
    git(f.home, "checkout", "-q", unreviewed.name);
    commit(f.home, { "src/c": "c, changed since\n" }, "after the review");
    git(f.home, "checkout", "-q", "a6g/next");
    const clashes = await handedIn(f.home, { "src/b": "another b\n" });
    const four = await handedIn(f.home, { "src/d": "d\n" });
    await queued(f.home, [one.name, unreviewed.name, clashes.name, four.name]);
    assert.deepEqual(
      [one, unreviewed, clashes, four].map(({ name }) => record(f.home, name).result),
      ["merged", "refused", "conflict", "merged"]
    );
    assert.ok(record(f.home, one.name).message.includes(`The gate passed on it together with ${four.name}.`));
    assert.equal(f.runs().length, 1);
    // Trying them sent nothing back before its turn: each was told once.
    const log = readFileSync(join(f.home, ".a6g/run/state/merges.log"), "utf8");
    assert.equal(log.split(` ${unreviewed.name} refused `).length, 2);
  });
});
