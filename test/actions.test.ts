import { commit, git, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { ACTION_EXPIRES_MIN, applyActions, restartAsked } from "../lib/actions.ts";
import { steeringNote, waitRefusal } from "../lib/steer.ts";
import { applied, applyControls } from "../lib/holds.ts";
import type { RegistryEntry } from "../lib/paths.ts";
import { actedControl, actionControl, actionsOf, type Control, restoreControl, retireControl, retiredOf } from "../lib/tasks/controls.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { newTask } from "../lib/tasks/model.ts";
import { publicKeyText, signed, signingKeyFrom } from "../lib/tasks/signed.ts";

const entryAt = (run: string): RegistryEntry => ({ name: "fixture", title: "Fixture team", home: run, run }) as unknown as RegistryEntry;
const minutesAgo = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const asControl = (fields: Omit<Control, "id" | "version">, id: string): Control => ({ ...fields, id, version: 1 });

describe("the operator's actions on a team's lead", () => {
  test("an action starts once, as a job of its own, and says so; the pauses' pass leaves it alone", async () => {
    const run = tmp("a6g-run-");
    const store = fileStore(run, "fixture");
    const asked = await store.controls.create(actionControl("fixture", "web:s1", "env"));
    applyControls(run, await store.controls.all());
    assert.equal(applied(run)(asked.id), false, "the pauses' pass doesn't take it as applied");

    const started: string[] = [];
    const start = (_entry: RegistryEntry, control: Control) => void started.push(control.id);
    const log = await applyActions(entryAt(run), store, await store.controls.all(), "mac", { start });
    assert.deepEqual(started, [asked.id]);
    assert.match(log[0] ?? "", /the operator \(web app\) asked to restart the environment \(k1\): started/);
    assert.equal(applied(run)(asked.id), true);
    const [state] = actionsOf(await store.controls.all());
    assert.deepEqual([state?.action, state?.outcome], ["env", "started"]);
    assert.match(state?.said ?? "", /Restarting the environment/);

    // The next pass starts nothing again, and the lead's word is the app's alone.
    await applyActions(entryAt(run), store, await store.controls.all(), "mac", { start });
    assert.deepEqual(started, [asked.id]);
    const { log: pauses } = applyControls(run, await store.controls.all());
    assert.deepEqual(pauses, []);
  });

  test(`one asked more than ${ACTION_EXPIRES_MIN} minutes before the lead picked it up is passed over, but a delete still holds`, async () => {
    const run = tmp("a6g-run-");
    const store = fileStore(run, "fixture");
    const old = await store.controls.create(actionControl("fixture", "web:s1", "rotate", "", minutesAgo(ACTION_EXPIRES_MIN + 5)));
    const remove = await store.controls.create(actionControl("fixture", "web:s1", "unregister", "", minutesAgo(ACTION_EXPIRES_MIN + 5)));
    const started: string[] = [];
    await applyActions(entryAt(run), store, await store.controls.all(), "mac", { start: (_e, c) => void started.push(c.id) });
    assert.deepEqual(started, [remove.id]);
    const states = actionsOf(await store.controls.all());
    const rotate = states.find((s) => s.control.id === old.id);
    assert.equal(rotate?.outcome, "failed");
    assert.match(rotate?.said ?? "", /too long ago to act on now\. Ask again/);
    assert.equal(applied(run)(old.id), true, "and it isn't tried again");
  });

  test("a planner restart that waits starts no new member, goes on waiting past the hour, and starts once the planner is free", async () => {
    const run = tmp("a6g-run-");
    const store = fileStore(run, "fixture");
    const asked = await store.controls.create(actionControl("fixture", "web:s1", "rotate", "", minutesAgo(5)));
    const started: string[] = [];
    const start = (_e: RegistryEntry, c: Control) => void started.push(c.id);
    const members = () => "the planner has 2 members running; they report to it, so it restarts once they've finished";
    const log = await applyActions(entryAt(run), store, await store.controls.all(), "mac", { start, busy: members });
    assert.match(log[0] ?? "", /waiting, as the planner has 2 members running; .*no new member starts until it's done/);
    assert.equal(restartAsked(run), asked.id);
    assert.match(waitRefusal(run, "builder") ?? "", /no builder can start now: the operator asked to restart the planner \(k1\)/);
    assert.equal(waitRefusal(run, "planner"), null, "the planner itself isn't held");
    assert.match(steeringNote(run), /The operator asked to restart your thread \(k1\): start no members/);

    // Seventy minutes on, still waiting, with more members at work: it was seen in time, so it isn't too old, and the
    // same reason isn't said again.
    const later = Date.now() + 70 * 60_000;
    const more = () => "the planner has 5 members running; they report to it, so it restarts once they've finished";
    await applyActions(entryAt(run), store, await store.controls.all(), "mac", { start, busy: more, now: later });
    assert.equal((await store.controls.all()).filter((c) => c.kind === "acted").length, 1);
    assert.deepEqual(started, []);
    assert.deepEqual(
      actionsOf(await store.controls.all()).map((s) => s.outcome),
      ["waiting"]
    );

    // Free: retired in this very pass (no job, which could find it woken again), a fresh planner started, and members
    // may start again.
    const retired: string[] = [];
    const woken: string[] = [];
    await applyActions(entryAt(run), store, await store.controls.all(), "mac", {
      start,
      busy: () => null,
      now: later,
      retire: (r) => (retired.push(r), "mcp:old"),
      wake: (e) => void woken.push(e.name),
    });
    assert.deepEqual([started, retired, woken], [[], [run], ["fixture"]]);
    assert.deepEqual(
      actionsOf(await store.controls.all()).map((s) => [s.outcome, s.said]),
      [["done", "The planner's thread (mcp:old) was retired; a fresh one starts now and carries on from the log."]]
    );
    assert.equal(restartAsked(run), null);
    assert.equal(waitRefusal(run, "builder"), null);
  });

  test("a job that won't start says why", async () => {
    const run = tmp("a6g-run-");
    const store = fileStore(run, "fixture");
    await store.controls.create(actionControl("fixture", "web:s1", "upgrade"));
    const log = await applyActions(entryAt(run), store, await store.controls.all(), "mac", {
      start: () => {
        throw new Error("spawn ENOENT");
      },
    });
    assert.match(log[0] ?? "", /the job didn't start: spawn ENOENT/);
    assert.deepEqual(
      actionsOf(await store.controls.all()).map((s) => [s.outcome, s.said]),
      [["failed", "The job didn't start: spawn ENOENT"]]
    );
  });

  test("deleting a team takes it off the web app until it's put back; actionsOf says where each action stands", () => {
    const remove = asControl(actionControl("fixture", "web:s1", "unregister"), "k2");
    assert.equal(retiredOf([asControl(retireControl("fixture", "operator"), "k1"), remove]), remove);
    assert.equal(retiredOf([remove, asControl(restoreControl("fixture", "operator"), "k3")]), null, "a6g register puts it back");
    assert.equal(retiredOf([asControl(actionControl("fixture", "web:s1", "rotate"), "k1")]), null, "no other action takes it off");

    const states = actionsOf([
      asControl(actionControl("fixture", "web:s1", "rotate"), "k1"),
      asControl(actedControl("fixture", "mac", { of: "k1", outcome: "waiting", said: "The planner is mid-turn." }), "k2"),
      asControl(actionControl("fixture", "web:s1", "wake"), "k3"),
      asControl(actedControl("fixture", "mac", { of: "k1", outcome: "done", said: "The planner restarted." }), "k4"),
    ]);
    assert.deepEqual(
      states.map((s) => [s.control.id, s.action, s.outcome, s.said]),
      [
        ["k3", "wake", "asked", ""],
        ["k1", "rotate", "done", "The planner restarted."],
      ]
    );
  });
});

describe("a6g act, and the watchdog that starts it", () => {
  async function world() {
    const { fakeWorld } = await import("./fake-t3.ts");
    const w = await fakeWorld();
    const file = join(w.a6gHome, "teams", "fixture.json");
    write(join(w.a6gHome, "teams"), {
      "fixture.json": { ...JSON.parse(readFileSync(file, "utf8")), tasks: { store: "files", database: "a6g", lead: null } },
    });
    return { w, store: fileStore(w.run, "fixture") };
  }

  test("wakes the team and deletes it, writing what came of each", async () => {
    const { w, store } = await world();
    try {
      const wake = await store.controls.create(actionControl("fixture", "web:s1", "wake"));
      const woke = await w.a6g("act", "fixture", wake.id);
      assert.equal(woke.code, 0, woke.out);
      assert.deepEqual(
        actionsOf(await store.controls.all()).map((s) => [s.action, s.outcome, s.said]),
        [["wake", "done", "The watchdog ran for the team."]]
      );

      const remove = await store.controls.create(actionControl("fixture", "web:s1", "unregister"));
      const removed = await w.a6g("act", "fixture", remove.id);
      assert.equal(removed.code, 0, removed.out);
      assert.ok(!existsSync(join(w.a6gHome, "teams", "fixture.json")), "off its Mac");
      assert.ok(existsSync(w.run), "its run folder is kept");
      const controls = await store.controls.all();
      assert.equal(retiredOf(controls)?.id, remove.id, "and off the web app, by the ask itself");
      assert.equal(controls.filter((c) => c.kind === "retire").length, 0, "with no retire of its own beside it");
      assert.match(actionsOf(controls)[0]?.said ?? "", /Taken off its Mac\. Its checkout, run folder and history are kept/);
      assert.match(readFileSync(join(w.run, "watchdog.log"), "utf8"), /the operator's unregister \(k\d+\): done/);
      assert.notEqual((await w.a6g("act", "fixture", "k99")).code, 0, "nothing to act on for a team no longer here");
    } finally {
      await w.close();
    }
  });

  test("allows a commit as the operator would, and answers the question that carried it", async () => {
    const { w, store } = await world();
    try {
      git(w.home, "checkout", "-q", "-b", "a6g/b1-drop");
      const sha = commit(w.home, { "e2e/old.spec.ts": "// gone\n" }, "drop the old test");
      git(w.home, "checkout", "-q", "a6g/next");
      const ask = { reason: "Only you can let the tests check less.", recommendation: "Allow it", by: "planner", at: new Date().toISOString() };
      const {
        id: _id,
        version: _v,
        ...fields
      } = { ...newTask({ team: "fixture", title: "Drop the old test", kind: "test", status: "blocked", by: "planner" }), id: "1", version: 1 };
      await store.tasks.createAs("1", { ...fields, ask: { ...ask, allow: { branch: "a6g/b1-drop", sha } } });
      const allow = { task: "1", branch: "a6g/b1-drop", sha, why: "the new flow's test covers checkout" };
      // The web app signs it; this Mac keeps the app's key, as its report's answer gave it (lib/app.ts).
      const app = signingKeyFrom("the web app's auth secret in these tests, 0123456789abcdef");
      writeFileSync(
        join(w.a6gHome, "app.json"),
        JSON.stringify({
          url: "https://app.example",
          machine: { id: "m1", name: "studio" },
          linkedAt: new Date().toISOString(),
          controlKey: publicKeyText(app),
        })
      );
      // Unsigned, as whoever can write the database could make it: nothing is allowed.
      const forged = await store.controls.create(actionControl("fixture", "web:s1", "allow", allow.why, undefined, allow));
      assert.equal((await w.a6g("act", "fixture", forged.id)).code, 1);
      assert.match(actionsOf(await store.controls.all()).find((s) => s.control.id === forged.id)?.said ?? "", /isn't signed by the web app/);
      assert.ok(!existsSync(join(w.home, ".a6g", "run", "state", "harness-allow", "a6g_b1-drop.json")), "nothing allowed");
      const asked = await store.controls.create(signed(actionControl("fixture", "web:s1", "allow", allow.why, undefined, allow), app));
      const ran = await w.a6g("act", "fixture", asked.id);
      assert.equal(ran.code, 0, ran.out);
      const kept = JSON.parse(readFileSync(join(w.home, ".a6g", "run", "state", "harness-allow", "a6g_b1-drop.json"), "utf8")) as Record<string, string>;
      assert.deepEqual([kept.branch, kept.sha, kept.why], ["a6g/b1-drop", sha, allow.why]);
      const note = (await store.tasks.get("1"))?.notes.at(-1);
      assert.equal(note?.kind, "answer");
      assert.equal(note?.by, "operator");
      assert.equal(
        note?.text,
        `Allowed this commit to check less: a6g/b1-drop at ${sha.slice(0, 9)}, because: the new flow's test covers checkout. The allowance is recorded (a6g harness allow); queue its merge again.`
      );
      const [state] = actionsOf(await store.controls.all()).filter((s) => s.control.id === asked.id);
      assert.deepEqual([state?.action, state?.outcome], ["allow", "done"]);
      // The same signed ask copied under a new id, or kept back past the hour, isn't acted on.
      const { id: _askedId, version: _askedVersion, ...copy } = asked;
      const copied = await store.controls.create(copy);
      assert.equal((await w.a6g("act", "fixture", copied.id)).code, 1);
      assert.match(actionsOf(await store.controls.all()).find((s) => s.control.id === copied.id)?.said ?? "", /acted on once already/);
      const stale = await store.controls.create(
        signed(actionControl("fixture", "web:s1", "allow", allow.why, new Date(Date.now() - 2 * 3_600_000).toISOString(), allow), app)
      );
      assert.equal((await w.a6g("act", "fixture", stale.id)).code, 1);
      assert.match(actionsOf(await store.controls.all()).find((s) => s.control.id === stale.id)?.said ?? "", /asked more than 60 minutes ago/);
      assert.match(state?.said ?? "", /^Allowed a6g\/b1-drop at [0-9a-f]{9} to check less; the planner hears it with the answer/);

      // Signed, but for a commit the question doesn't carry: refused, and nothing is answered.
      const wrong = await store.controls.create(signed(actionControl("fixture", "web:s1", "allow", "x", undefined, { ...allow, sha: "deadbeef1" }), app));
      assert.equal((await w.a6g("act", "fixture", wrong.id)).code, 1);
      const refused = actionsOf(await store.controls.all()).find((s) => s.control.id === wrong.id);
      assert.equal(refused?.outcome, "failed");
      assert.match(refused?.said ?? "", /#1 doesn't wait on that commit any more/);
      assert.equal((await store.tasks.get("1"))?.notes.length, 1);
    } finally {
      await w.close();
    }
  });

  test("a6g pause --interrupt stops the team and interrupts its members at once, and a6g resume tells the planner what to start again", async () => {
    const { w, store } = await world();
    const { fakeT3Server } = await import("./fake-t3-server.ts");
    const server = await fakeT3Server({
      onStop: (id) => {
        w.sql(
          `update orchestration_v2_projection_runs set status = 'interrupted' where status = 'running' and (thread_id = '${id}' or thread_id in (select child_thread_id from orchestration_v2_projection_subagents where thread_id = '${id}'))`
        );
      },
    });
    try {
      write(join(w.t3Home, "userdata"), {
        "server-runtime.json": { origin: server.origin },
        "settings.json": {
          providerInstances: Object.fromEntries(
            ["planner", "builder"].map((role) => [
              `a6g-fixture-${role}`,
              {
                driver: "claudeAgent",
                environment: [
                  { name: "A6G_TEAM", value: "fixture" },
                  { name: "A6G_ROLE", value: role },
                ],
              },
            ])
          ),
        },
      });
      writeFileSync(join(w.run, "planner-thread"), "mcp:planner\n");
      w.thread({ id: "mcp:planner", instance: "a6g-fixture-planner" });
      w.child({ parent: "mcp:planner", id: "mcp:builder", instance: "a6g-fixture-builder", status: "running", worktreePath: "/wt/b1" });
      w.thread({ id: "mcp:mine", instance: "claudeAgent" });
      for (const [id, status] of [
        ["mcp:planner", "completed"],
        ["mcp:builder", "running"],
        ["mcp:mine", "running"],
      ])
        w.sql(
          `insert into orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json) values ('${id}:1', '${id}', 1, 'claudeAgent', '${status}', '2026-12-19T00:00:00Z', '{}')`
        );
      const {
        id: _id,
        version: _v,
        ...fields
      } = { ...newTask({ team: "fixture", title: "Checkout", kind: "feature", status: "building", by: "planner" }), id: "12", version: 1 };
      await store.tasks.createAs("12", {
        ...fields,
        claim: { role: "builder", machine: "mac", worktree: "/wt/b1", at: "", until: new Date(Date.now() + 3_600_000).toISOString() },
      });

      const paused = await w.a6g("pause", "fixture", "--interrupt");
      assert.equal(paused.code, 0, paused.out);
      assert.match(paused.out, /fixture paused: the watchdog sends no ticks and starts nothing, and the planner can't start members or merge\.\n/);
      assert.match(paused.out, /Interrupted 1 member \(the builder on #12\)\. The team stays stopped/);
      assert.deepEqual(
        server.commands.map((c) => [c.type, c.threadId]),
        [["thread.stop", "mcp:planner"]],
        "through the planner's thread, which stops its member"
      );
      assert.equal(
        w.sql("select status from orchestration_v2_projection_runs where thread_id = 'mcp:mine'").trim(),
        "running",
        "never the operator's own"
      );
      const controls = await store.controls.all();
      assert.deepEqual(
        controls.map((c) => [c.kind, c.by, c.scope ?? c.action ?? c.acted?.outcome]),
        [
          ["pause", "operator", "now"],
          ["action", "operator", "interrupt"],
          ["acted", `machine:${controls.at(-1)?.by.slice(8)}`, "done"],
        ]
      );
      assert.ok(existsSync(join(w.run, "paused")));

      const resumed = await w.a6g("resume", "fixture");
      assert.equal(resumed.code, 0, resumed.out);
      // The fake t3 logs a message over several lines: the resume is the last one sent to the planner, whole.
      const log = w.calls().join("\n");
      const sent = log.slice(log.lastIndexOf("t3 thread send mcp:planner"));
      assert.match(
        sent,
        /The operator resumed the team\. .*they interrupted 1 member at work \(the builder on #12\)\. The tasks they held are still claimed: release each \(a6g task release <id>: #12\)/s
      );
    } finally {
      await server.close();
      await w.close();
    }
  });

  test("the watchdog's pass starts an action as a job, which says when it's done", async () => {
    const { w, store } = await world();
    try {
      const wake = await store.controls.create(actionControl("fixture", "web:s1", "wake"));
      const ran = await w.a6g("watchdog", "run", "fixture");
      assert.equal(ran.code, 0, ran.out);
      let state = actionsOf(await store.controls.all())[0];
      for (let i = 0; i < 200 && state?.outcome !== "done"; i++) {
        await new Promise((next) => setTimeout(next, 100));
        state = actionsOf(await store.controls.all())[0];
      }
      assert.equal(state?.control.id, wake.id);
      assert.equal(state?.outcome, "done", readFileSync(join(w.run, "actions.log"), "utf8"));
      assert.match(readFileSync(join(w.run, "watchdog.log"), "utf8"), /asked to wake the team now \(k1\): started/);
    } finally {
      await w.close();
    }
  });
});
