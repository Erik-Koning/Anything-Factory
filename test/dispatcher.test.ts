// The factory's code taking work from approved to merged (lib/dispatcher.ts), in a throwaway home with a fake T3 Code:
// each member is a thread that's only recorded, and the test does its work with the team's own commands.
import { a6g, baseTeam, commit, git, guard, write } from "./helpers.ts";
import { fakeWorld, type World } from "./fake-t3.ts";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { pendingNotes } from "../lib/holds.ts";
import { defaultModel } from "../lib/models.ts";
import { actionsOf, checkControl } from "../lib/tasks/controls.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { newTask } from "../lib/tasks/model.ts";
import { publicKeyText, signed, signingKeyFrom } from "../lib/tasks/signed.ts";
import { type CheckAsk, yourChecks } from "../lib/tasks/your-checks.ts";
import { encodePath } from "../lib/usage.ts";

const SCORED =
  "--pain 2 --reach 2 --revenue 1 --wow 1 --distribution 1 --leverage 1 --urgency 1 --risk 0 --confidence data --size S --why w --asked operator --simplify nothing --simplest one-line".split(
    " "
  );
interface Start {
  id: string;
  prompt: string;
  instance: string;
  title: string;
  worktree: string | null;
}
const team = baseTeam({
  board: "tasks",
  roles: { planner: {}, builder: { limit: 2 }, reviewer: { limit: 1 } },
  tasks: { store: "files" },
});

async function world(
  handoffs: Record<string, unknown>,
  over: Record<string, unknown> = {}
): Promise<World & { starts: () => Start[]; as: (role: string, cwd: string, ...args: string[]) => ReturnType<typeof a6g> }> {
  const w = await fakeWorld({ ...team, ...over });
  commit(w.home, { ".a6g/handoffs.json": handoffs }, "the map");
  const file = join(w.a6gHome, "teams", "fixture.json");
  const entry = JSON.parse(readFileSync(file, "utf8"));
  write(w.a6gHome, { "teams/fixture.json": { ...entry, tasks: { store: "files", lead: null, ...(over["tasks"] as object) }, branch: "a6g/next" } });
  Object.assign(w.env, { FAKE_T3_DB: w.db, A6G_MACHINE_LOAD: "0" });
  write(w.run, { "planner-thread": "the-planner\n" });
  const starts = (): Start[] =>
    existsSync(`${w.db}.starts`)
      ? readFileSync(`${w.db}.starts`, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Start)
      : [];
  const as = (role: string, cwd: string, ...args: string[]) =>
    a6g(args, { cwd, env: { ...w.env, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_HOME_DIR: w.home, A6G_RUN: w.run } });
  return Object.assign(w, { starts, as });
}
async function until<T>(what: string, look: () => T | undefined | false | Promise<T | undefined | false>, ms = 40_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (Date.now() > end) throw new Error(`waited ${ms / 1000} s for ${what}`);
    await new Promise((done) => setTimeout(done, 200));
  }
}
const ledger = (w: World): { key: string; result: string }[] =>
  existsSync(join(w.run, "dispatch.jsonl"))
    ? readFileSync(join(w.run, "dispatch.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
const ends = (w: World, thread: string): string => w.sql(`update orchestration_v2_projection_runs set status = 'completed' where thread_id = '${thread}'`);

describe("the dispatcher", { concurrency: 4 }, () => {
  test("takes a task from approved to merged, with no planner in it", async () => {
    const w = await world({ extends: "flow", mode: "on" }, { tasks: { store: "files", trail: true } });
    try {
      const added = await a6g(
        [
          "task",
          "add",
          "Say hello",
          "--kind",
          "bug",
          "--sev",
          "minor",
          "--body",
          "The page says nothing; it should greet.",
          "--files",
          "src/",
          "--approved",
        ],
        {
          cwd: w.home,
          env: { ...w.env, A6G_NO_DISPATCH: "1" },
        }
      );
      assert.equal(added.code, 0, added.out);

      const run = await w.a6g("dispatch", "run", "fixture");
      assert.equal(run.code, 0, run.out);
      const [builder] = w.starts();
      assert.equal(builder?.instance, "a6g-fixture-builder", run.out);
      assert.match(builder?.prompt ?? "", /^Claim task 1 and build it: a6g task claim 1/);
      assert.equal(builder?.worktree, "a6g/next");
      await w.a6g("dispatch", "run", "fixture");
      assert.equal(w.starts().length, 1, "started once, though it hasn't claimed yet");

      // The builder's own work: the hand-in asks for a look by itself.
      const tree = w.worktree("one", "scratch");
      const claimed = await w.as("builder", tree, "task", "claim", "1");
      assert.equal(claimed.code, 0, claimed.out);
      git(tree, "branch", "-m", "a6g/b1-say-hello");
      const sha = commit(tree, { "src/app.ts": 'export const a = "hello";\n' });
      const submitted = await w.as("builder", tree, "task", "submit", "1");
      assert.equal(submitted.code, 0, submitted.out);
      ends(w, builder?.id ?? "");
      const reviewer = await until("a reviewer", () => w.starts().find((s) => s.instance === "a6g-fixture-reviewer"));
      assert.match(reviewer.prompt, new RegExp(`Review task 1: branch a6g/b1-say-hello, at ${sha.slice(0, 12)}`));
      assert.equal(reviewer.worktree, null, "a reviewer works in the team's checkout");

      // Its verdict queues the merge, which closes the task.
      const verdict = await w.as("reviewer", w.home, "verdict", "review", "a6g/b1-say-hello", "approve", "--sha", sha, "--risk", "low", "--note", "good");
      assert.equal(verdict.code, 0, verdict.out);
      ends(w, reviewer.id);
      await until("the merge", () => /hello/.test(readFileSync(join(w.home, "src/app.ts"), "utf8")));
      await until("the merge in the log", () => existsSync(join(w.home, ".a6g/run/state/log.md")) && ledger(w).some((e) => e.key.startsWith("landed:")));
      const shown = await a6g(["task", "show", "1", "--json"], { cwd: w.home, env: w.env });
      assert.equal(JSON.parse(shown.out).status, "done", shown.out);
      assert.deepEqual(
        ledger(w).map((e) => `${e.result} ${e.key.split(":")[0]}`),
        ["done start", "done review", "done merge", "done landed"]
      );
      // The trail says which rule queued it, and what came of that names the same commit whole, as the task does.
      const trail = (await a6g(["audit", "export", "fixture"], { cwd: w.home, env: w.env })).out;
      const entries = trail.trim().split("\n").map((line) => JSON.parse(line) as { who: string; does: string; detail: string | null; commit: string | null }); // prettier-ignore
      const of = (does: string) => entries.filter((e) => e.does === does).map((e) => [e.who, e.detail, e.commit]);
      assert.deepEqual(of("merge.queued"), [["code:dispatcher", "by the rule merge (verdicts.passed)", sha]]);
      const landed = git(w.home, "rev-parse", "a6g/next");
      assert.deepEqual(of("merge.merged"), [["code:merge-queue", null, landed]]);
      assert.deepEqual(of("task.moved").at(-1), ["code:merge-queue", "review → done", landed]);
      assert.ok(!w.calls().some((call) => call.startsWith("t3 thread send the-planner")), "nothing in it needed the planner");
      const status = await w.a6g("dispatch", "fixture");
      assert.match(status.out, /the flow pack\. On:/);
    } finally {
      await w.close();
    }
  });

  test("leaves a risky merge to the planner, stays within the role's limit, and stops for a pause", async () => {
    const w = await world({ extends: "flow", mode: "on" });
    const quiet = { ...w.env, A6G_NO_DISPATCH: "1" };
    try {
      for (const [i, area] of ["a", "b", "c"].entries()) {
        const added = await a6g(["task", "add", `Task ${i}`, "--kind", "chore", "--files", `src/${area}/`, "--approved"], { cwd: w.home, env: quiet });
        assert.equal(added.code, 0, added.out);
      }
      write(w.run, { paused: "" });
      await w.a6g("dispatch", "run", "fixture");
      assert.equal(w.starts().length, 0, "paused");
      rmSync(join(w.run, "paused"));
      await w.a6g("dispatch", "run", "fixture");
      await w.a6g("dispatch", "run", "fixture");
      assert.equal(w.starts().length, 2, "two builders at the most");
      // The guard counts code's members with the planner's own.
      const refused = guard(
        w.home,
        "a6g:planner",
        "mcp__t3-code__delegate_task",
        { target: { providerInstanceId: "a6g-fixture-builder", model: defaultModel("builder") }, isolation: "worktree" },
        { env: { ...w.env, A6G_TEAM: "fixture", A6G_ROLE: "planner", A6G_HOME_DIR: w.home, A6G_RUN: w.run } } as never
      );
      assert.match(refused.said, /2 builder members are running and the limit is 2/);

      const tree = w.worktree("one", "scratch");
      const env = { ...quiet, A6G_TEAM: "fixture", A6G_ROLE: "builder", A6G_HOME_DIR: w.home, A6G_RUN: w.run };
      assert.equal((await a6g(["task", "claim", "1"], { cwd: tree, env })).code, 0);
      git(tree, "branch", "-m", "a6g/b1-task-0");
      const sha = commit(tree, { "src/a/x.test.ts": "export {};\n" });
      assert.equal((await a6g(["task", "submit", "1"], { cwd: tree, env })).code, 0);
      const judged = await a6g(["verdict", "review", "a6g/b1-task-0", "approve", "--sha", sha, "--risk", "high"], {
        cwd: w.home,
        env: { ...env, A6G_ROLE: "reviewer" },
      });
      assert.equal(judged.code, 0, judged.out);
      const run = await w.a6g("dispatch", "run", "fixture");
      const told = w.calls().filter((call) => call.startsWith("t3 thread send the-planner"));
      assert.equal(told.length, 1, run.out);
      assert.match(readFileSync(join(w.root, "t3.log"), "utf8"), /Queue the merge: #1 Task 0 \(a6g\/b1-task-0 at/);
      await w.a6g("dispatch", "run", "fixture");
      assert.equal(w.calls().filter((call) => call.startsWith("t3 thread send the-planner")).length, 1, "told once");
    } finally {
      await w.close();
    }
  });

  test("starts one member for one thing, whoever else is starting them", async () => {
    const w = await world({ extends: "flow", mode: "on" });
    try {
      await a6g(["task", "add", "Say hello", "--kind", "chore", "--approved"], { cwd: w.home, env: { ...w.env, A6G_NO_DISPATCH: "1" } });
      // Three at once: a hand-in, a verdict and the watchdog's minute.
      await Promise.all([1, 2, 3].map(() => w.a6g("dispatch", "run", "fixture")));
      assert.equal(w.starts().length, 1);
      const start = (prompt: string) =>
        guard(
          w.home,
          "a6g:planner",
          "mcp__t3-code__delegate_task",
          { target: { providerInstanceId: "a6g-fixture-builder", model: defaultModel("builder") }, isolation: "worktree", prompt },
          { env: { ...w.env, A6G_TEAM: "fixture", A6G_ROLE: "planner", A6G_HOME_DIR: w.home, A6G_RUN: w.run } } as never
        );
      assert.match(start("Build task 1.").said, /code has a builder on #1 already/);
      assert.equal(start("Build task 12.").outcome, "allow", start("Build task 12.").said);

      // The planner's own, on the same task: code leaves it to them.
      ends(w, w.starts()[0]?.id ?? "");
      w.child({ parent: "the-planner", id: "theirs", instance: "a6g-fixture-builder", status: "running" });
      w.sql("update orchestration_v2_projection_threads set title = 'b1 · Say hello' where thread_id = 'theirs'");
      w.sql(
        `insert into orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json) values ('r-theirs', 'theirs', 1, 'claudeAgent', 'running', '${new Date().toISOString()}', '{}')`
      );
      await w.a6g("dispatch", "run", "fixture");
      assert.equal(w.starts().length, 1);
      assert.match((await w.a6g("dispatch", "fixture")).out, /a builder is on it already/);

      // Turned off, nothing it said is left to mislead the planner.
      assert.ok(existsSync(join(w.run, "dispatch.json")));
      commit(w.home, { ".a6g/handoffs.json": { extends: "flow", mode: "off" } }, "off");
      await w.a6g("dispatch", "run", "fixture");
      assert.ok(!existsSync(join(w.run, "dispatch.json")));
    } finally {
      await w.close();
    }
  });

  // A task's branch, handed in and approved with a low risk, with nothing looking meanwhile.
  async function approvedBranch(w: Awaited<ReturnType<typeof world>>, files: Record<string, string>): Promise<string> {
    const env = { ...w.env, A6G_NO_DISPATCH: "1", A6G_TEAM: "fixture", A6G_HOME_DIR: w.home, A6G_RUN: w.run };
    const ok = async (cwd: string, role: string | null, ...args: string[]) => {
      const ran = await a6g(args, { cwd, env: role ? { ...env, A6G_ROLE: role } : { ...w.env, A6G_NO_DISPATCH: "1" } });
      assert.equal(ran.code, 0, ran.out);
    };
    await ok(w.home, null, "task", "add", "Say hello", "--kind", "chore", "--files", "src/", "--approved");
    const tree = w.worktree("one", "scratch");
    await ok(tree, "builder", "task", "claim", "1");
    git(tree, "branch", "-m", "a6g/b1-say-hello");
    const sha = commit(tree, files);
    await ok(tree, "builder", "task", "submit", "1");
    await ok(w.home, "reviewer", "verdict", "review", "a6g/b1-say-hello", "approve", "--sha", sha, "--risk", "low");
    return sha;
  }
  const toldPlanner = (w: World): string[] => w.calls().filter((call) => call.startsWith("t3 thread send the-planner"));
  const mergeOf = (w: World): { result: string; message: string } | null => {
    const file = join(w.home, ".a6g/run/state/merges/a6g_b1-say-hello.json");
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  };

  test("takes on a member T3 Code started without saying so, and stops asking when it starts none", async () => {
    const w = await world({ extends: "flow", mode: "on" });
    try {
      await a6g(["task", "add", "Say hello", "--kind", "chore", "--approved"], { cwd: w.home, env: { ...w.env, A6G_NO_DISPATCH: "1" } });
      Object.assign(w.env, { FAKE_T3_START: "loses" });
      for (let i = 0; i < 3; i++) await w.a6g("dispatch", "run", "fixture");
      assert.equal(w.starts().length, 1, "one thread, however often its answer is lost");
      assert.match((await w.a6g("dispatch", "fixture")).out, /Started by code and at work: b1 · Say hello/);
    } finally {
      await w.close();
    }
    const down = await world({ extends: "flow", mode: "on" });
    try {
      await a6g(["task", "add", "Say hello", "--kind", "chore", "--approved"], { cwd: down.home, env: { ...down.env, A6G_NO_DISPATCH: "1" } });
      Object.assign(down.env, { FAKE_T3_START: "refuses" });
      for (let i = 0; i < 6; i++) await down.a6g("dispatch", "run", "fixture");
      assert.equal(down.calls().filter((call) => call.startsWith("t3 thread start")).length, 3);
      assert.equal(toldPlanner(down).length, 1);
      assert.match(readFileSync(join(down.root, "t3.log"), "utf8"), /starting it failed 3 times within the hour/);
    } finally {
      await down.close();
    }
  });

  test("a merge that's killed is queued again; its gate has the team's own variables", async () => {
    const w = await world(
      { extends: "flow", mode: "on" },
      { gate: { full: 'test "$NEEDED" = yes && sleep "$(cat "$A6G_HOME_DIR/slow" 2>/dev/null || echo 0)"' }, vars: { NEEDED: "yes" } }
    );
    try {
      await approvedBranch(w, { "src/app.ts": 'export const a = "hello";\n' });
      const slow = join(w.home, "slow");
      write(w.home, { slow: "15" });
      await w.a6g("dispatch", "run", "fixture");
      const mark = join(w.home, ".a6g/run/state/merges/pending/a6g_b1-say-hello.json");
      const { pid } = await until("the merge's mark", () => existsSync(mark) && (JSON.parse(readFileSync(mark, "utf8")) as { pid: number }));
      await w.a6g("dispatch", "run", "fixture");
      assert.equal(ledger(w).filter((e) => e.key.startsWith("merge:")).length, 1, "once while it's in the queue");
      process.kill(pid, "SIGKILL");
      rmSync(slow);
      await w.a6g("dispatch", "run", "fixture");
      await until("the merge", () => mergeOf(w));
      assert.equal(mergeOf(w)?.result, "merged", mergeOf(w)?.message ?? "");
      assert.equal(ledger(w).filter((e) => e.key.startsWith("merge:")).length, 2);
    } finally {
      await w.close();
    }
  });

  test("a merge with something wrong after it wakes the planner, though code takes what follows one", async () => {
    const w = await world({ extends: "flow", mode: "on" }, { afterMerge: "exit 3" });
    try {
      await approvedBranch(w, { "src/app.ts": 'export const a = "hello";\n' });
      await w.a6g("dispatch", "run", "fixture");
      await until("the planner's message", () => toldPlanner(w).length > 0);
      assert.match(readFileSync(join(w.root, "t3.log"), "utf8"), /merge-queue: a6g\/b1-say-hello merged .*after merge: FAILED, exit 3/);
    } finally {
      await w.close();
    }
  });

  test("a task held back takes nobody's place, and a team at rest starts nobody", async () => {
    const w = await world({ extends: "flow", mode: "on" }, { roles: { planner: {}, builder: { limit: 1 }, reviewer: { limit: 1 } } });
    const env = { ...w.env, A6G_NO_DISPATCH: "1" };
    try {
      for (const area of ["a", "b"])
        assert.equal(
          (await a6g(["task", "add", `Task ${area}`, "--kind", "chore", "--files", `src/${area}/`, "--approved"], { cwd: w.home, env })).code,
          0
        );
      write(w.run, { idle: "" });
      const held = await a6g(["task", "hands-off", "1", "--reason", "a look first"], { cwd: w.home, env });
      assert.equal(held.code, 0, held.out);
      await w.a6g("dispatch", "run", "fixture");
      assert.equal(w.starts().length, 0, "at rest");
      // Set by the operator: the planner, who moves it by hand now, is told once it wakes.
      const heard = pendingNotes(w.run).join("\n");
      assert.match(heard, /#1 is held out of code's hands by the operator: a look first\. Until it's given back \(a6g task hands-on 1\)/);
      rmSync(join(w.run, "idle"));
      await w.a6g("dispatch", "run", "fixture");
      assert.match(w.starts()[0]?.title ?? "none", /^b2 /);
      const said = () => w.calls().filter((call) => call.startsWith("t3 thread send the-planner"));
      assert.match(w.calls().join("\n"), /#1 Task a: held out of code's hands by the operator: a look first \(a6g task hands-on 1 gives it back\)/);
      const times = said().length;
      await w.a6g("dispatch", "run", "fixture");
      assert.equal(said().length, times, "said once");

      // Shown wherever the task is, with the reason and how it's lifted.
      const words = /held out of code's hands by the operator: a look first \(a6g task hands-on 1 gives it back\)/;
      assert.match((await a6g(["task", "show", "1"], { cwd: w.home, env })).out, words);
      assert.match((await w.a6g("dispatch", "fixture")).out, words);
      assert.match((await a6g(["task", "list"], { cwd: w.home, env })).out, /held out of code's hands/);

      // A claim that names no task leaves it, and says so; one that names it takes it.
      const builder = { ...env, A6G_TEAM: "fixture", A6G_ROLE: "builder", A6G_HOME_DIR: w.home, A6G_RUN: w.run };
      const [one, two] = [w.worktree("one", "scratch"), w.worktree("two", "scratch-2")];
      const plain = await a6g(["task", "claim"], { cwd: one, env: builder });
      assert.match(plain.out, /Task b/);
      const none = await a6g(["task", "claim"], { cwd: two, env: builder });
      assert.equal(none.code, 3, none.out);
      assert.match(none.out, /#1 is held out of code's hands: claimed only by number/);
      const named = await a6g(["task", "claim", "1"], { cwd: two, env: builder });
      assert.equal(named.code, 0, named.out);

      const back = await a6g(["task", "hands-on", "1"], { cwd: w.home, env });
      assert.equal(back.code, 0, back.out);
      assert.match(said().at(-1) ?? "", /#1 isn't held any more: the operator gave it back/);
      assert.doesNotMatch((await a6g(["task", "show", "1"], { cwd: w.home, env })).out, /held out of code's hands/);
    } finally {
      await w.close();
    }
  });

  test("a task whose tries are used up gives up its place to the one behind it, and has it back once it's noted", async () => {
    const w = await world({ extends: "flow", mode: "on" }, { roles: { planner: {}, builder: { limit: 1 }, reviewer: { limit: 1 } } });
    const env = { ...w.env, A6G_NO_DISPATCH: "1" };
    try {
      for (const area of ["a", "b"])
        assert.equal(
          (await a6g(["task", "add", `Task ${area}`, "--kind", "chore", "--files", `src/${area}/`, "--approved"], { cwd: w.home, env })).code,
          0
        );
      const titles = () => w.starts().map((s) => s.title.slice(0, 2));
      for (const n of [1, 2]) {
        await w.a6g("dispatch", "run", "fixture");
        assert.equal(w.starts().length, n);
        ends(w, w.starts().at(-1)?.id ?? "");
      }
      assert.deepEqual(titles(), ["b1", "b1"], "twice, each ending with nothing");
      await w.a6g("dispatch", "run", "fixture");
      assert.deepEqual(titles(), ["b1", "b1", "b2"]);
      assert.match(w.calls().join("\n"), /#1 Task a.*2 members started for it ended without doing it/);
      assert.match((await w.a6g("dispatch", "fixture")).out, /Waiting to: .* #1, since .*2 members started for it ended without doing it/);
      ends(w, w.starts().at(-1)?.id ?? "");
      assert.equal((await a6g(["task", "note", "1", "Begin with the header"], { cwd: w.home, env })).code, 0);
      await w.a6g("dispatch", "run", "fixture");
      assert.deepEqual(titles(), ["b1", "b1", "b2", "b1"]);
    } finally {
      await w.close();
    }
  });

  test("a start that waits on this Mac or a subscription isn't handed to the planner; one that code can't get done is", async () => {
    const w = await world({ extends: "flow", mode: "on" });
    const told = () => w.calls().filter((call) => call.startsWith("t3 thread send the-planner"));
    type Waits = { key: string; why: string; heldTill?: string };
    const state = () => JSON.parse(readFileSync(join(w.run, "dispatch.json"), "utf8")) as { waiting: Waits[] };
    const why = () => state().waiting.find((x) => x.key.startsWith("start:1:"))?.why ?? "";
    // The wait as it is after two hours of looks like the last one.
    const twoHoursOn = () => {
      const now = state();
      const waiting = now.waiting.map((x) => ({ ...x, heldTill: new Date(Date.now() - 120 * 60_000).toISOString() }));
      write(w.run, { "dispatch.json": { ...now, waiting } });
    };
    const look = async (over: NodeJS.ProcessEnv = {}) => {
      const ran = await a6g(["dispatch", "run", "fixture"], { cwd: w.root, env: { ...w.env, ...over } });
      assert.equal(ran.code, 0, ran.out);
    };
    try {
      const task = newTask({ team: "fixture", title: "Say hello", kind: "chore", status: "approved", by: "operator" });
      const at = new Date(Date.now() - 180 * 60_000).toISOString();
      await fileStore(w.run, "fixture").tasks.createAs("1", { ...task, history: [{ at, by: "operator", what: "", to: "approved" }] });
      await look({ A6G_MACHINE_LOAD: "100000" });
      assert.match(why(), /this machine is too busy/);
      twoHoursOn();
      await look({ A6G_MACHINE_LOAD: "100000" });
      assert.deepEqual([w.starts().length, told()], [0, []], "however long the Mac stays busy");
      const wait = { why: "work is used up", until: null, key: "work" };
      write(w.run, { "subscription.json": { roles: { builder: "work" }, moving: {}, waiting: { builder: wait }, at: "" } });
      twoHoursOn();
      await look();
      assert.match(why(), /no subscription it runs on is open/);
      assert.deepEqual([w.starts().length, told()], [0, []]);
      // Held by neither, and still not started: that's the planner's to hear, with the reason.
      rmSync(join(w.run, "subscription.json"));
      write(w.home, { ".a6g/run/state/drain": "builder\n" });
      await look();
      assert.deepEqual(told(), [], "nothing but code has kept it waiting for a minute");
      twoHoursOn();
      await look();
      assert.equal(told().length, 1);
      assert.match(w.calls().join("\n"), /#1 Say hello.*it has waited 1[12]\d min \(the environment is draining for a reset\)/s);
      // One that starts after all isn't handed over as well.
      rmSync(join(w.home, ".a6g/run/state/drain"));
      rmSync(join(w.run, "dispatch.jsonl"));
      twoHoursOn();
      await look();
      assert.deepEqual([w.starts().length, told().length], [1, 1]);
    } finally {
      await w.close();
    }
  });

  test("members that end because Claude can't be reached use up no try; two of them hold the starts, and one at a time tries again", async () => {
    const w = await world({ extends: "flow", mode: "on" });
    const look = async () => {
      const ran = await w.a6g("dispatch", "run", "fixture");
      assert.equal(ran.code, 0, ran.out);
    };
    // How the last one started ends: on Claude Code's own error, or with an answer.
    const said = (name: string, over: object) => {
      const at = new Date().toISOString();
      const line = (type: string, more: object) => JSON.stringify({ type, timestamp: at, cwd: w.home, ...more });
      const lines = [
        JSON.stringify({ type: "agent-setting", agentSetting: "a6g:builder" }),
        line("user", { message: { content: w.starts().at(-1)?.prompt } }),
        line("assistant", over),
      ];
      write(join(w.env.HOME ?? "", ".claude/projects", encodePath(w.home)), { [`${name}.jsonl`]: `${lines.join("\n")}\n` });
      ends(w, w.starts().at(-1)?.id ?? "");
    };
    const words = "API Error: Can't reach the API server (ENOTFOUND)";
    const unreached = { isApiErrorMessage: true, error: "server_error", message: { model: "<synthetic>", content: [{ type: "text", text: words }] } };
    const waitOver = () => {
      const kept = JSON.parse(readFileSync(join(w.run, "outages.json"), "utf8")) as { on: Record<string, object> };
      const on = Object.fromEntries(Object.entries(kept.on).map(([name, outage]) => [name, { ...outage, until: new Date().toISOString() }]));
      write(w.run, { "outages.json": { ...kept, on } });
    };
    const why = () => (JSON.parse(readFileSync(join(w.run, "dispatch.json"), "utf8")) as { waiting: { why: string }[] }).waiting.map((x) => x.why).join();
    try {
      const env = { ...w.env, A6G_NO_DISPATCH: "1" };
      assert.equal((await a6g(["task", "add", "Say hello", "--kind", "chore", "--approved"], { cwd: w.home, env })).code, 0);
      await look();
      said("one", unreached);
      await look();
      assert.equal(w.starts().length, 2, "one alone holds nothing, and counts as a try until there's another");
      said("two", unreached);
      await look();
      assert.equal(w.starts().length, 2);
      assert.match(why(), /no builder can start now: Claude can't be reached on default since .*ENOTFOUND/);
      assert.ok(!w.calls().some((call) => call.startsWith("t3 thread send the-planner")), "it's not the planner's");
      waitOver();
      await look();
      assert.equal(w.starts().length, 3, "one tries it");
      // It answered, and gave up on the task by itself: that's a first try, so another one starts.
      said("three", { message: { model: "claude-opus-5-5", content: [] } });
      await look();
      assert.equal(w.starts().length, 4);
    } finally {
      await w.close();
    }
  });

  test("a member that ends on a rate limit is held, not started again without end: a moment's as an outage, a model's until it resets", async () => {
    const cases = [
      { text: 'API Error: 429 {"type":"error","error":{"type":"rate_limit_error"}}', starts: 2, why: /Claude turns requests away on default since/ },
      { text: "You've hit your Opus limit · resets 3pm", starts: 1, why: /default's Opus limit is used up \(until/ },
      { text: "You've hit your limit · resets 3pm", starts: 1, why: /default has used up its limit \(Claude turned a request away\) \(until/ },
    ];
    for (const { text, starts, why } of cases) {
      const w = await world({ extends: "flow", mode: "on" });
      try {
        const env = { ...w.env, A6G_NO_DISPATCH: "1" };
        assert.equal((await a6g(["task", "add", "Say hello", "--kind", "chore", "--approved"], { cwd: w.home, env })).code, 0);
        for (let n = 0; n < 4; n++) {
          assert.equal((await w.a6g("dispatch", "run", "fixture")).code, 0);
          if (n >= w.starts().length) continue;
          const at = new Date().toISOString();
          const line = (type: string, more: object) => JSON.stringify({ type, timestamp: at, cwd: w.home, ...more });
          const said = { isApiErrorMessage: true, error: "rate_limit", message: { id: `m${n}`, model: "<synthetic>", content: [{ type: "text", text }] } };
          const agent = JSON.stringify({ type: "agent-setting", agentSetting: "a6g:builder" });
          const lines = [agent, line("user", { message: { content: w.starts().at(-1)?.prompt } }), line("assistant", said)];
          write(join(w.env.HOME ?? "", ".claude/projects", encodePath(w.home)), { [`s${n}.jsonl`]: `${lines.join("\n")}\n` });
          ends(w, w.starts().at(-1)?.id ?? "");
        }
        assert.equal(w.starts().length, starts, text);
        const { waiting } = JSON.parse(readFileSync(join(w.run, "dispatch.json"), "utf8")) as { waiting: { why: string }[] };
        assert.match(waiting.map((x) => x.why).join(), why);
        assert.ok(!w.calls().some((call) => call.startsWith("t3 thread send the-planner")), "it's held, so it isn't the planner's");
      } finally {
        await w.close();
      }
    }
  });

  test("a check that's the operator's waits on them, and the web app's signed word on it is the terminal's", async () => {
    const checks = {
      look: { title: "A look by you", before: "merging", do: ["ask operator"], brief: "Open the front page and read the greeting." },
      words: { title: "The wording", before: "approved", do: ["ask operator"] },
    };
    const w = await world({ extends: "flow", mode: "on", checks });
    const store = fileStore(w.run, "fixture");
    const app = signingKeyFrom("the web app's auth secret in these tests, 0123456789abcdef");
    const linked = {
      url: "https://app.example",
      machine: { id: "m1", name: "studio" },
      linkedAt: new Date().toISOString(),
      controlKey: publicKeyText(app),
    };
    write(w.a6gHome, { "app.json": linked });
    const give = async (ask: CheckAsk, sign = true): Promise<string> => {
      const control = checkControl("fixture", "web:s1", ask);
      const { id } = await store.controls.create(sign ? signed(control, app) : control);
      const { code } = await w.a6g("act", "fixture", id);
      const [state] = actionsOf(await store.controls.all()).filter((s) => s.control.id === id);
      assert.equal(state?.outcome, code === 0 ? "done" : "failed");
      return state?.said ?? "";
    };
    const waiting = async (id: string) => {
      const t = await store.tasks.get(id);
      return t ? yourChecks(t) : [];
    };
    try {
      const sha = await approvedBranch(w, { "src/hello.ts": "export const hello = 1;\n" });
      await w.a6g("dispatch", "run", "fixture");
      const [look] = await waiting("1");
      assert.deepEqual([look?.check, look?.subject, look?.sha, look?.brief], ["look", "a6g/b1-say-hello", sha, checks.look.brief]);
      assert.equal(readdirSync(join(w.run, "outbox")).length, 1, "and they're written to, as before");
      // Said wherever they'd look, with the command that answers it, and no more once it's answered.
      const waits = `the merge of #1 Say hello (a6g/b1-say-hello) waits for your word, "A look by you": a6g verdict check look a6g/b1-say-hello pass --sha ${sha.slice(0, 12)}`;
      const says = async (...args: string[]) => (await a6g(args, { cwd: w.home, env: w.env })).out;
      for (const place of [
        ["status", "fixture"],
        ["dispatch", "fixture"],
        ["task", "show", "1"],
      ])
        assert.ok((await says(...place)).includes(waits), `${place.join(" ")}: ${await says(...place)}`);
      const ask: CheckAsk = { task: "1", check: "look", title: "A look by you", subject: "a6g/b1-say-hello", sha, verdict: "pass", note: "" };
      // Nothing unsigned, and nothing for a commit that isn't there.
      assert.match(await give(ask, false), /isn't signed by the web app/);
      assert.match(await give({ ...ask, sha: git(w.home, "rev-parse", "main") }), /has moved since/);
      assert.deepEqual([(await waiting("1")).length, mergeOf(w)], [1, null], "it still waits, and nothing merges");
      assert.match(await give(ask), /"A look by you" passed on a6g\/b1-say-hello at [0-9a-f]{9}: it's recorded/);
      const passed = await store.tasks.get("1");
      assert.deepEqual([passed?.checks?.["look"]?.verdict, passed?.checks?.["look"]?.by, passed?.yourChecks], ["pass", "operator", []]);
      await until("the merge", () => mergeOf(w)?.result === "merged");
      for (const place of [
        ["status", "fixture"],
        ["dispatch", "fixture"],
        ["task", "show", "1"],
      ])
        assert.doesNotMatch(await says(...place), /waits for your word/, place.join(" "));

      // A proposal is judged as it's written: changed since, the word on it isn't taken.
      const quiet = { cwd: w.home, env: { ...w.env, A6G_NO_DISPATCH: "1" } };
      const planner = { cwd: w.home, env: { ...quiet.env, A6G_TEAM: "fixture", A6G_ROLE: "planner", A6G_HOME_DIR: w.home, A6G_RUN: w.run } };
      const added = await a6g(
        ["task", "add", "Say goodbye", "--kind", "bug", "--sev", "minor", "--files", "src/", "--body", "Greets, never leaves."],
        planner
      );
      assert.equal(added.code, 0, added.out);
      const scored = await a6g(["task", "score", "2", ...SCORED, "--headline", "Say goodbye to people who leave?"], planner);
      assert.equal(scored.code, 0, scored.out);
      await w.a6g("dispatch", "run", "fixture");
      // The run that the merge began may still be at it, and then it takes this one's place.
      await until("the question", async () => (await waiting("2")).length > 0);
      const [words] = await waiting("2");
      assert.match(
        await says("status", "fixture"),
        /the approval of #2 Say goodbye waits for your word, "The wording": a6g verdict check words task:2 pass \(or/
      );
      assert.deepEqual([words?.check, words?.subject, words?.before], ["words", "task:2", "approved"]);
      const edited = await a6g(["task", "edit", "2", "--body", "Greets, and never says goodbye."], planner);
      assert.equal(edited.code, 0, edited.out);
      const send: CheckAsk = {
        task: "2",
        check: "words",
        title: "The wording",
        subject: "task:2",
        sha: words?.sha ?? "",
        verdict: "issues",
        note: "--say it kindly",
      };
      assert.match(await give(send), /has been changed since that was read/);
      await w.a6g("dispatch", "run", "fixture");
      const [again] = await waiting("2");
      assert.notEqual(again?.sha, words?.sha, "asked again for the words as they are now");
      assert.match(await give({ ...send, sha: again?.sha ?? "" }), /"The wording" found issues on #2 as it's written: it goes back/);
      const back = await store.tasks.get("2");
      assert.deepEqual([back?.checks?.["words"]?.verdict, back?.checks?.["words"]?.note, back?.yourChecks], ["issues", "--say it kindly", []]);
    } finally {
      await w.close();
    }
  });

  test("with quiet ticks alone, tells the planner of its own schedule once a turn, lists what's owed, and does nothing itself", async () => {
    const schedules = { prices: { title: "Compare the prices", every: "day", by: "planner", do: ["decide"], brief: "Look at the three shops." } };
    for (const mode of ["off", "shadow"]) {
      const w = await world({ extends: "flow", mode, ticks: "quiet", schedules });
      try {
        await a6g(["task", "add", "Say hello", "--kind", "chore", "--files", "src/", "--approved"], {
          cwd: w.home,
          env: { ...w.env, A6G_NO_DISPATCH: "1" },
        });
        for (let i = 0; i < 2; i++) await w.a6g("dispatch", "run", "fixture");
        const told = w.calls().filter((line) => /Compare the prices/.test(line));
        assert.equal(told.length, 1, `${mode}: ${w.calls().join("\n")}`);
        assert.match(told[0] ?? "", /Look at the three shops/);
        assert.equal(w.starts().length, 0, mode);
        const state = JSON.parse(readFileSync(join(w.run, "dispatch.json"), "utf8")) as { quiet: boolean; planner: string[] };
        assert.equal(state.quiet, true);
        assert.match(state.planner.join("; "), /start:1:0/, mode);
      } finally {
        await w.close();
      }
    }
    // A pack's go with the work it gives code: with that off, nothing is worked out.
    const w = await world({ extends: "flow", mode: "off", schedules });
    try {
      await w.a6g("dispatch", "run", "fixture");
      assert.deepEqual([toldPlanner(w).length, existsSync(join(w.run, "dispatch.json"))], [0, false]);
    } finally {
      await w.close();
    }
  });

  test("a finding waits for its check too, and one given on another machine is asked for again on the new lead", async () => {
    const checks = { legal: { title: "Legal", before: "approved", do: ["ask operator"] } };
    const w = await world({ extends: "flow", mode: "on", checks });
    const store = fileStore(w.run, "fixture");
    const quiet = { ...w.env, A6G_NO_DISPATCH: "1" };
    const as = (role: string, ...args: string[]) =>
      a6g(args, { cwd: w.home, env: { ...quiet, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_HOME_DIR: w.home, A6G_RUN: w.run } });
    const waiting = async () => {
      const t = await store.tasks.get("1");
      return t ? yourChecks(t).map((c) => c.check) : [];
    };
    try {
      const added = await as(
        "reviewer",
        "task",
        "add",
        "Prices are kept forever",
        "--kind",
        "bug",
        "--sev",
        "major",
        "--body",
        "Old prices never go. They should, a year after a plan ends."
      );
      assert.equal(added.code, 0, added.out);
      assert.equal((await store.tasks.get("1"))?.status, "triage");
      assert.match((await as("planner", "task", "approve", "1")).out, /isn't approved yet: "Legal" hasn't passed it as it's written now/);
      await w.a6g("dispatch", "run", "fixture");
      assert.deepEqual(await waiting(), ["legal"]);
      const passed = () => a6g(["verdict", "check", "legal", "task:1", "pass"], { cwd: w.home, env: quiet });
      assert.equal((await passed()).code, 0);
      assert.deepEqual(await waiting(), []);
      await w.a6g("dispatch", "run", "fixture");
      assert.deepEqual(await waiting(), [], "given, and not asked for again");

      // The machine that led is gone, and its records with it; the task says it passed, which the approval doesn't read.
      rmSync(join(w.home, ".a6g/run/state/checks"), { recursive: true });
      rmSync(join(w.run, "dispatch.jsonl"));
      assert.match((await as("planner", "task", "approve", "1")).out, /isn't approved yet/);
      await w.a6g("dispatch", "run", "fixture");
      assert.deepEqual(await waiting(), ["legal"], "theirs to give again, and shown so");
      assert.equal((await passed()).code, 0);
      const approved = await as("planner", "task", "approve", "1");
      assert.equal(approved.code, 0, approved.out);
    } finally {
      await w.close();
    }
  });

  test("the planner may look, and only the operator and the factory may run it", async () => {
    const w = await world({ extends: "flow", mode: "on" });
    try {
      const bash = (command: string) =>
        guard(w.home, "a6g:planner", "Bash", { command }, {
          env: { ...w.env, A6G_TEAM: "fixture", A6G_ROLE: "planner", A6G_HOME_DIR: w.home, A6G_RUN: w.run },
        } as never);
      for (const command of ["a6g dispatch", "a6g dispatch fixture"]) assert.equal(bash(command).outcome, "allow", bash(command).said);
      for (const command of ["a6g dispatch run fixture", "a6g dispatch step fixture x", "a6g dispatch  report"])
        assert.match(bash(command).said, /the operator runs the factory's own commands/, command);
      const looked = await w.as("planner", w.home, "dispatch");
      assert.equal(looked.code, 0, looked.out);
      assert.match((await w.as("planner", w.home, "dispatch", "run", "fixture")).out, /dispatch run is the operator's/);
      const brief = () =>
        guard(w.home, "a6g:planner", "Write", { file_path: join(w.home, ".a6g/briefs/reviewer.md"), content: "x" }, {
          env: { ...w.env, A6G_TEAM: "fixture", A6G_ROLE: "planner", A6G_HOME_DIR: w.home, A6G_RUN: w.run },
        } as never);
      assert.equal(brief().outcome, "allow", brief().said);
      commit(w.home, { ".a6g/handoffs.json": { extends: "flow", mode: "shadow" } }, "shadow");
      assert.equal(brief().outcome, "refuse", "its lane is what it was where code starts nobody");
    } finally {
      await w.close();
    }
  });

  test("the report says what code did where the hand-offs are on, and speaks of shadow only in shadow", async () => {
    const w = await world({ extends: "flow", mode: "on" });
    const report = async (): Promise<string> => (await w.a6g("dispatch", "report", "fixture")).out;
    try {
      assert.match(await report(), /Code has done nothing in the last 14 days: a6g dispatch fixture says what it waits on/);
      await a6g(["task", "add", "Say hello", "--kind", "chore", "--approved"], { cwd: w.home, env: { ...w.env, A6G_NO_DISPATCH: "1" } });
      await w.a6g("dispatch", "run", "fixture");
      const on = await report();
      assert.match(on, /What code did \(last 14 days\)\n {2}start +1 time, after a median wait of \d+ min/);
      assert.doesNotMatch(on, /[Ss]hadow|would have/);
      rmSync(join(w.run, "dispatch.jsonl"));
      commit(w.home, { ".a6g/handoffs.json": { extends: "flow", mode: "shadow" } }, "shadow");
      assert.match(await report(), /In shadow, nothing recorded yet/);
      commit(w.home, { ".a6g/handoffs.json": { extends: "flow", mode: "off" } }, "off");
      assert.match(await report(), /The planner does every hand-off.*a6g handoffs mode fixture shadow/);
    } finally {
      await w.close();
    }
  });

  test("in shadow writes down what it would do and does nothing; with no map it isn't there at all", async () => {
    const w = await world({ extends: "flow" });
    try {
      await a6g(["task", "add", "Say hello", "--kind", "chore", "--approved"], { cwd: w.home, env: { ...w.env, A6G_NO_DISPATCH: "1" } });
      await w.a6g("dispatch", "run", "fixture");
      assert.equal(w.starts().length, 0);
      assert.deepEqual(
        ledger(w).map((e) => `${e.result} ${e.key}`),
        ["would start:1:0"]
      );
      assert.match((await w.a6g("dispatch", "report", "fixture")).out, /start +1 times, +0 done by the team; not done: #1/);
      git(w.home, "rm", "-q", ".a6g/handoffs.json");
      git(w.home, "commit", "-qm", "no map");
      assert.match((await w.a6g("dispatch", "run", "fixture", "--dry")).out, /its map gives code nothing to do/);
    } finally {
      await w.close();
    }
  });
});
