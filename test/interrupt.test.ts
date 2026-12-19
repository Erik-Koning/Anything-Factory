// Stopping a team's work at once: which of T3 Code's threads are the team's and at work (lib/t3.ts threadsAtWork), how
// they're stopped through T3's server (stopThreads, against a stand-in server), what the lead does with an ask to
// interrupt (lib/actions.ts), and what the planner hears when the team is resumed (lib/holds.ts).
import { NO_SERVER, ROOT, tmp } from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { applyActions, interruptOnWorker, interruptTeam, type Interruption } from "../lib/actions.ts";
import { applied, applyControls, interruptedMessage, readInterrupted } from "../lib/holds.ts";
import type { RegistryEntry } from "../lib/paths.ts";
import { stopThreads, threadsAtWork } from "../lib/t3.ts";
import { actionControl, actionsOf, pauseControl, resumeControl } from "../lib/tasks/controls.ts";
import { fileStore } from "../lib/tasks/files.ts";
import type { Task } from "../lib/tasks/model.ts";
import { fakeT3Server, type FakeServer } from "./fake-t3-server.ts";

const T3 = process.env.T3CODE_HOME ?? "";
const DB = join(T3, "userdata", "statev2.sqlite");
const sql = (text: string): string => execFileSync("sqlite3", [DB, text], { encoding: "utf8" });
const ago = (min: number): string => new Date(Date.now() - min * 60_000).toISOString();
const serveAt = (origin: string): void => writeFileSync(join(T3, "userdata", "server-runtime.json"), JSON.stringify({ origin }));

let n = 0;
// A thread with its runs, oldest first (the last is the one that counts), and the thread that started it.
function thread(
  id: string,
  instance: string,
  runs: (string | { status: string; held?: boolean })[],
  { parent = null, project = "proj-1", worktree = null }: { parent?: string | null; project?: string; worktree?: string | null } = {}
): void {
  sql(
    `insert into orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json, provider_instance_id) values ('${id}', '${project}', '${id}', 'claudeAgent', 'full-access', 'default', '${ago(100 - ++n)}', '${ago(1)}', '${JSON.stringify({ worktreePath: worktree })}', '${instance}')`
  );
  runs.forEach((run, i) => {
    const { status, held = false } = typeof run === "string" ? { status: run } : run;
    sql(
      `insert into orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json, provider_instance_id) values ('${id}:${i + 1}', '${id}', ${i + 1}, 'claudeAgent', '${status}', '${ago(5)}', '${JSON.stringify(held ? { queueHeld: true } : {})}', '${instance}')`
    );
  });
  if (parent)
    sql(
      `insert into orchestration_v2_projection_subagents (subagent_id, thread_id, parent_node_id, provider, child_thread_id, origin, status, updated_at, payload_json, provider_instance_id) values ('sa-${id}', '${parent}', 'node', 'claudeAgent', '${id}', 'app_owned', 'running', '${ago(1)}', '{}', '${instance}')`
    );
}
// What T3 does with a stop: the thread's turn is interrupted, and with it every member it started (but `stubborn`
// ones, which only stop when stopped themselves).
const interrupt = (stubborn: Set<string>) => (id: string) => {
  sql(`update orchestration_v2_projection_runs set status = 'interrupted' where thread_id = '${id}' and status in ('running','queued','waiting')`);
  for (const line of sql(`select child_thread_id from orchestration_v2_projection_subagents where thread_id = '${id}'`).split("\n").filter(Boolean))
    if (!stubborn.has(line)) sql(`update orchestration_v2_projection_runs set status = 'interrupted' where thread_id = '${line}' and status = 'running'`);
};

const INSTANCES = ["planner", "builder", "reviewer"].map((role) => `a6g-fixture-${role}`);
const settings = (teams: Record<string, string[]>) =>
  writeFileSync(
    join(T3, "userdata", "settings.json"),
    JSON.stringify({
      providerInstances: Object.fromEntries(
        Object.entries(teams).flatMap(([team, roles]) =>
          roles.map((role) => [
            `a6g-${team}-${role}`,
            {
              driver: "claudeAgent",
              environment: [
                { name: "A6G_TEAM", value: team },
                { name: "A6G_ROLE", value: role },
              ],
            },
          ])
        )
      ),
    })
  );

// The team at work, beside what isn't its own: the planner mid-turn with a builder (on #12) and a reviewer under it, a
// retired planner's builder still at work, a builder a worker's watchdog started (no planner over it); and what's
// never touched: another team's builder, the operator's own session, a builder in another project, a builder done
// with only a held message left, an archived thread.
function seed(): void {
  sql("delete from orchestration_v2_projection_threads; delete from orchestration_v2_projection_runs; delete from orchestration_v2_projection_subagents;");
  thread("planner", "a6g-fixture-planner", ["completed", "running"]);
  thread("builder", "a6g-fixture-builder", ["running"], { parent: "planner", worktree: "/wt/builder" });
  thread("reviewer", "a6g-fixture-reviewer", ["running"], { parent: "planner" });
  thread("retired", "a6g-fixture-planner", ["completed"]);
  thread("late", "a6g-fixture-builder", ["running"], { parent: "retired", worktree: "/wt/late" });
  thread("worker", "a6g-fixture-builder", ["running"]);
  thread("other-planner", "a6g-other-planner", ["completed"]);
  thread("other", "a6g-other-builder", ["running"], { parent: "other-planner" });
  thread("mine", "claudeAgent", ["running"]);
  thread("elsewhere", "a6g-fixture-builder", ["running"], { project: "proj-2" });
  thread("done", "a6g-fixture-builder", ["completed", { status: "queued", held: true }]);
  thread("waiting", "a6g-fixture-reviewer", ["completed", "queued"]);
  thread("archived", "a6g-fixture-builder", ["running"]);
  sql("update orchestration_v2_projection_threads set archived_at = '2026-01-01T00:00:00Z' where thread_id = 'archived'");
}

const entryAt = (run: string): RegistryEntry =>
  ({ name: "fixture", title: "Fixture team", home: run, run, project: "proj-1" }) as unknown as RegistryEntry;
const building = (id: string, worktree: string): Task =>
  ({ id, status: "building", claim: { role: "builder", machine: "mac", worktree, at: "", until: "" } }) as unknown as Task;

before(() => {
  execFileSync("sqlite3", [DB], { input: readFileSync(join(ROOT, "test", "fake-t3", "schema.sql"), "utf8") });
  settings({ fixture: ["planner", "builder", "reviewer"], other: ["planner", "builder"] });
});
after(() => serveAt(NO_SERVER));

describe("the team's threads at work, as T3 Code's database has them", () => {
  test("only the team's, in its project, busy with a turn or a message about to start one", () => {
    seed();
    const found = threadsAtWork("proj-1", INSTANCES) ?? [];
    assert.deepEqual(
      found.map((w) => w.thread),
      ["planner", "builder", "reviewer", "late", "worker", "waiting"]
    );
    const builder = found.find((w) => w.thread === "builder");
    assert.deepEqual([builder?.parent, builder?.parentInstance, builder?.worktreePath], ["planner", "a6g-fixture-planner", "/wt/builder"]);
    assert.equal(found.find((w) => w.thread === "worker")?.parent, null);
    assert.deepEqual(threadsAtWork("proj-1", []), []);
  });
});

describe("stopping threads through T3 Code's server", () => {
  let server: FakeServer;
  before(async () => {
    server = await fakeT3Server({ refuse: ["stuck"], ping: true });
  });
  after(() => server.close());

  test("each thread is stopped as T3's own Stop does, over one WebSocket, on a session issued for the moment and revoked", async () => {
    serveAt(server.origin);
    const log = tmp("a6g-t3log-");
    process.env.FAKE_T3_LOG = join(log, "t3.log");
    try {
      const results = await stopThreads(["planner", "stuck"], { reason: "The operator stopped the team." });
      assert.deepEqual(results[0], { thread: "planner", ok: true });
      assert.equal(results[1]?.ok, false);
      assert.match(results[1]?.error ?? "", /T3 Code refused it: .*not interruptible/);
      const stops = server.commands.filter((c) => c.threadId === "planner" || c.threadId === "stuck");
      assert.deepEqual(
        stops.map((c) => [c.tag, c.type, c.threadId, c.reason]),
        [
          ["orchestration.dispatchCommand", "thread.stop", "planner", "The operator stopped the team."],
          ["orchestration.dispatchCommand", "thread.stop", "stuck", "The operator stopped the team."],
        ]
      );
      assert.match(String(stops[0]?.commandId), /^[0-9a-f-]{36}$/);
      assert.ok(server.tickets.includes("fake-ticket"));
      const calls = readFileSync(join(log, "t3.log"), "utf8");
      assert.match(calls, /t3 auth session issue --scope orchestration:read --scope orchestration:operate --ttl 5m/);
      assert.match(calls, /t3 auth session revoke fake-session/);
    } finally {
      delete process.env.FAKE_T3_LOG;
    }
  });

  test("a server that doesn't answer, or no session, says so for every thread", async () => {
    serveAt(NO_SERVER);
    const down = await stopThreads(["planner"], { reason: "x", timeoutMs: 3000 });
    assert.equal(down[0]?.ok, false);
    assert.match(down[0]?.error ?? "", /T3 Code's server didn't answer at http:\/\/127\.0\.0\.1:1\//);
    process.env.FAKE_T3_NO_SESSION = "1";
    try {
      const none = await stopThreads(["planner", "builder"], { reason: "x" });
      assert.deepEqual(
        none.map((r) => r.ok),
        [false, false]
      );
      assert.match(none[0]?.error ?? "", /T3 Code issued no session to stop it with \(no server\)/);
    } finally {
      delete process.env.FAKE_T3_NO_SESSION;
    }
    assert.deepEqual(await stopThreads([], { reason: "x" }), []);
  });
});

describe("interrupting a team's work", () => {
  let server: FakeServer;
  const stubborn = new Set(["builder"]);
  before(async () => {
    server = await fakeT3Server({ onStop: interrupt(stubborn) });
  });
  after(() => server.close());

  test("the planner's thread is stopped with every member under it, a straggler on its own, and nothing that isn't the team's", async () => {
    seed();
    serveAt(server.origin);
    server.commands.length = 0;
    const result = await interruptTeam(entryAt(tmp("a6g-run-")), async () => [building("12", "/wt/builder"), building("14", "/wt/gone")], {
      settleMs: 10,
    });
    // Through the threads that started them (the planner, a retired planner), then the builder that outlived its
    // planner's stop; and the worker's builder and a message about to start, on their own.
    assert.deepEqual(
      server.commands.map((c) => c.threadId),
      ["planner", "retired", "worker", "waiting", "builder"]
    );
    assert.equal(result.outcome, "done");
    assert.equal(result.planner, true);
    assert.deepEqual(
      result.members.map((m) => [m.thread, m.role, m.tasks]),
      [
        ["builder", "builder", ["12"]],
        ["reviewer", "reviewer", []],
        ["late", "builder", []],
        ["worker", "builder", []],
        ["waiting", "reviewer", []],
      ]
    );
    assert.match(
      result.said,
      /^Interrupted the planner's turn and 5 members \(the builder on #12; the reviewer; the builder; the builder; the reviewer\)\./
    );
    // What isn't the team's runs on.
    for (const id of ["other", "mine", "elsewhere"])
      assert.equal(sql(`select status from orchestration_v2_projection_runs where thread_id = '${id}'`).trim(), "running", id);
    assert.deepEqual(threadsAtWork("proj-1", INSTANCES), []);

    // Nothing at work: nothing to stop.
    server.commands.length = 0;
    const idle = await interruptTeam(entryAt(tmp("a6g-run-")), async () => [], { settleMs: 10 });
    assert.deepEqual([idle.outcome, server.commands.length], ["done", 0]);
    assert.match(idle.said, /Nothing was at work/);
  });

  test("what couldn't be stopped is said, and the team stays stopped", async () => {
    seed();
    const result = await interruptTeam(entryAt(tmp("a6g-run-")), async () => [], {
      settleMs: 10,
      stop: async (threads) => threads.map((thread) => ({ thread, ok: thread !== "worker", error: "T3 Code refused it: busy" })),
      atWork: (project, ids) => (threadsAtWork(project, ids) ?? []).filter((w) => w.thread === "worker"),
    });
    assert.equal(result.outcome, "failed");
    assert.match(result.said, /Nothing was interrupted: 1 thread is still at work \(builder\): T3 Code refused it: busy\. The team stays stopped/);
    const unread = await interruptTeam(entryAt(tmp("a6g-run-")), async () => [], { instances: () => null });
    assert.deepEqual([unread.outcome, unread.said], ["failed", "T3 Code's settings couldn't be read, so its threads weren't interrupted."]);
  });
});

describe("the lead's pass with an ask to interrupt", () => {
  const done: Interruption = {
    outcome: "done",
    said: "Interrupted the planner's turn and 1 member (the builder on #12).",
    members: [{ thread: "builder", role: "builder", tasks: ["12"] }],
    planner: true,
  };

  test("runs in the pass that stopped the team, says what it stopped, and keeps it for the resume", async () => {
    const run = tmp("a6g-run-");
    const store = fileStore(run, "fixture");
    // Asked well over an hour before this Mac saw it: an interrupt still holds.
    const at = ago(120);
    await store.controls.create(pauseControl([], "fixture", { scope: "now", by: "web:s1" }, at));
    const asked = await store.controls.create(actionControl("fixture", "web:s1", "interrupt", "", at));
    applyControls(run, await store.controls.all());
    assert.ok(existsSync(join(run, "paused")));
    const calls: string[] = [];
    const started: string[] = [];
    const log = await applyActions(entryAt(run), store, await store.controls.all(), "mac", {
      start: (_e, c) => void started.push(c.id),
      interrupt: async (entry) => {
        calls.push(entry.name);
        return done;
      },
    });
    assert.deepEqual([calls, started], [["fixture"], []], "not a job: it runs in the pass");
    assert.match(log[0] ?? "", /the operator \(web app\) asked to stop the team and interrupt its work \(k2\): done: Interrupted the planner's turn/);
    assert.ok(applied(run)(asked.id));
    const [state] = actionsOf(await store.controls.all());
    assert.deepEqual([state?.action, state?.outcome, state?.said], ["interrupt", "done", done.said]);
    assert.deepEqual(readInterrupted(run)?.members, done.members);
    // Once only.
    await applyActions(entryAt(run), store, await store.controls.all(), "mac", { interrupt: async () => assert.fail("applied twice") });

    // The resume tells the planner what to start again, and the record goes with it.
    await store.controls.create(resumeControl("fixture", "web:s1", "go on"));
    const { tell } = applyControls(run, await store.controls.all());
    assert.match(tell[0]?.text ?? "", /The operator resumed the team, and wrote:\n\ngo on/);
    assert.match(tell[0]?.text ?? "", /they interrupted your turn and 1 member at work \(the builder on #12\)/);
    assert.match(tell[0]?.text ?? "", /release each \(a6g task release <id>: #12\) and start a member on it/);
    assert.equal(readInterrupted(run), null);
  });

  test("one the operator resumed the team after, or on a team that isn't stopped, interrupts nothing", async () => {
    const run = tmp("a6g-run-");
    const store = fileStore(run, "fixture");
    await store.controls.create(pauseControl([], "fixture", { scope: "now", by: "web:s1" }));
    await store.controls.create(actionControl("fixture", "web:s1", "interrupt"));
    await store.controls.create(resumeControl("fixture", "web:s1"));
    applyControls(run, await store.controls.all());
    const never = async (): Promise<Interruption> => assert.fail("interrupted");
    await applyActions(entryAt(run), store, await store.controls.all(), "mac", { interrupt: never });
    assert.match(actionsOf(await store.controls.all())[0]?.said ?? "", /The team was resumed before its Mac got to this, so nothing was interrupted\./);

    const loose = tmp("a6g-run-");
    const other = fileStore(loose, "fixture");
    await other.controls.create(actionControl("fixture", "operator", "interrupt"));
    await applyActions(entryAt(loose), other, await other.controls.all(), "mac", { interrupt: never });
    const [state] = actionsOf(await other.controls.all());
    assert.deepEqual([state?.outcome, state?.said], ["failed", "The team isn't stopped, so nothing was interrupted: stop it first."]);
  });

  test("a worker machine interrupts its own builders once for each ask since the last resume", async () => {
    const run = tmp("a6g-run-");
    const store = fileStore(run, "fixture");
    await store.controls.create(actionControl("fixture", "web:s1", "interrupt"));
    await store.controls.create(resumeControl("fixture", "web:s1"));
    const asked = await store.controls.create(actionControl("fixture", "web:s1", "interrupt"));
    let calls = 0;
    const fake = async (): Promise<Interruption> => {
      calls++;
      return { outcome: "done", said: "Interrupted 1 member (the builder).", members: [], planner: false };
    };
    const said = await interruptOnWorker(entryAt(run), await store.controls.all(), fake);
    assert.equal(said, "the operator (web app) asked to interrupt the team's work (k3): on this machine, interrupted 1 member (the builder).");
    assert.ok(applied(run)(asked.id));
    assert.equal(await interruptOnWorker(entryAt(run), await store.controls.all(), fake), null);
    assert.equal(calls, 1);
  });

  test("what the planner hears names what each member held, and what it should start again", () => {
    const text = interruptedMessage({
      at: "",
      planner: false,
      members: [
        { thread: "a", role: "builder", tasks: ["12", "13"] },
        { thread: "b", role: "reviewer", tasks: [] },
      ],
    });
    assert.match(text, /^When the operator stopped the team, they interrupted 2 members at work \(the builder on #12, #13; the reviewer\)\./);
    assert.match(text, /release each \(a6g task release <id>: #12, #13\)/);
    assert.match(text, /Start again any review or pass that was cut short/);
    assert.doesNotMatch(text, /held, not delivered/);
  });
});
