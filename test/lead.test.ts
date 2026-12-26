// One machine leads a team at a time (lib/lead.ts, lib/takeover.ts). Two machines, each in processes of its own, over one
// store and one remote: the lead is stopped half way through what it's doing, the other takes over, and the first is
// let go on. Whatever it does then must come to nothing.
import { a6g, commit, git, guardAsync, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { fakeMongo } from "./fake-mongo.ts";
import { holdsTip, lease, type Machine, pair, type Pair, raw, status, TASKS, there, until } from "./pair.ts";
import { normalize, type RawTeam } from "../lib/config.ts";
import { fence, keepCopy, leadsHere } from "../lib/lead.ts";
import { adoptControls } from "../lib/takeover.ts";
import { actedControl, actionControl, type Control, pauseControl, resumeControl, settledControl } from "../lib/tasks/controls.ts";
import type { Lease } from "../lib/tasks/lead.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";
import { storeOver } from "../lib/tasks/mongo.ts";
import { type Store, update } from "../lib/tasks/store.ts";
import { signatureMark } from "../lib/tasks/signed.ts";
import { firstUse } from "../lib/holds.ts";
import { saveMachineName } from "../lib/machine.ts";

describe("a lead that stops half way, and another that takes over", { timeout: 180_000 }, () => {
  let p: Pair;
  beforeEach(async () => {
    p = await pair();
    const first = await p.studio.a6g("watchdog", "run", "fixture");
    assert.equal(first.code, 0, first.out);
    assert.deepEqual([(await lease(p)).machine, (await lease(p)).number], ["studio", 1], p.studio.log());
  });
  afterEach(() => p.close());

  test("frozen in the gate: the merge it was making is refused when it wakes, and the new lead's work stands", async () => {
    const { id, branch, tip } = await p.ready("Export");
    rmSync(p.goOn);
    const merge = p.studio.start("merge", branch, "--no-after");
    await until("the gate", () => existsSync(p.gateRuns));
    process.kill(merge.pid, "SIGSTOP");
    writeFileSync(p.goOn, "");

    const before = there(p);
    const taken = await p.mini.a6g("start", "fixture", "--take-over");
    assert.equal(taken.code, 0, taken.out);
    assert.match(taken.out, /mini leads fixture now \(lease 2; studio did, last heard from/);
    assert.equal(git(p.bare, "log", "-1", "--format=%s", "a6g/next"), "mini leads the team now");
    assert.equal(git(p.bare, "rev-parse", "a6g/next^"), before, "nothing but the mark went on top");
    assert.equal(git(p.bare, "diff", "--name-only", before, "a6g/next"), "", "and it changes no file");

    process.kill(merge.pid, "SIGCONT");
    const woke = await merge.done;
    assert.equal(woke.code, 2, woke.out);
    assert.match(woke.out, /merge: mini leads the team now \(lease 2, since .*\); studio stood in as lease 1; nothing was merged/);
    assert.equal(holdsTip(p, tip), false);
    assert.equal(git(p.studio.home, "rev-parse", "HEAD"), before, "its own checkout didn't move either");
    assert.equal(await status(p, id), "review");
  });

  test("frozen inside the push, past every look: the remote refuses it, and the checkout goes back", async () => {
    const { id, branch, tip } = await p.ready("Export");
    const [pushing, push] = [join(p.studio.root, "pushing"), join(p.studio.root, "push")];
    write(p.studio.home, { ".git/hooks/pre-push": `#!/bin/sh\necho > ${pushing}\nwhile [ ! -e ${push} ]; do sleep 0.05; done\n` });
    chmodSync(join(p.studio.home, ".git/hooks/pre-push"), 0o755);
    const before = there(p);
    const merge = p.studio.start("merge", branch, "--no-after");
    await until("the push", () => existsSync(pushing));
    assert.notEqual(git(p.studio.home, "rev-parse", "HEAD"), before, "it had merged in its own checkout");

    const taken = await p.mini.a6g("start", "fixture", "--take-over");
    assert.equal(taken.code, 0, taken.out);
    writeFileSync(push, "");
    const woke = await merge.done;
    assert.equal(woke.code, 2, woke.out);
    assert.match(woke.out, /mini leads the team now .*, and this machine's push didn't go through; a6g\/b1-work wasn't merged/);
    assert.equal(holdsTip(p, tip), false);
    assert.equal(git(p.studio.home, "rev-parse", "HEAD"), before, "its checkout says nothing merged");
    assert.equal(existsSync(join(p.studio.run, "unpushed.json")), false, "and nothing is left to push later");
    assert.equal(await status(p, id), "review");
    // The new lead can merge: the queue starts there with the review made again.
    const next = await p.mini.a6g("merge", branch, "--no-after");
    assert.match(next.out, /needs a reviewer|no review|isn't approved|approval/i, "the review is made again on the new lead");
  });

  test("frozen inside the push, and the store can't be read when it wakes: what it merged stays with it until it knows", async () => {
    const { id, branch, tip } = await p.ready("Export");
    const [pushing, push] = [join(p.studio.root, "pushing"), join(p.studio.root, "push")];
    write(p.studio.home, { ".git/hooks/pre-push": `#!/bin/sh\necho > ${pushing}\nwhile [ ! -e ${push} ]; do sleep 0.05; done\n` });
    chmodSync(join(p.studio.home, ".git/hooks/pre-push"), 0o755);
    const before = there(p);
    const merge = p.studio.start("merge", branch, "--no-after");
    await until("the push", () => existsSync(pushing));
    assert.equal((await p.mini.a6g("start", "fixture", "--take-over")).code, 0);
    p.db.reaches = (machine) => machine !== "studio";
    writeFileSync(push, "");
    const woke = await merge.done;
    p.db.reaches = () => true;
    assert.match(
      woke.out,
      /merged here, but couldn't push a6g\/next.* it isn't known whether this machine still leads the team\. Its tasks \(1\) stay open/
    );
    assert.equal(holdsTip(p, tip), false);
    assert.equal(await status(p, id), "review");
    assert.notEqual(git(p.studio.home, "rev-parse", "HEAD"), before);
    // The store is back: another leads, so it stands down, and what it merged is kept beside the branch.
    await p.studio.a6g("watchdog", "run", "fixture");
    assert.equal(git(p.studio.home, "rev-parse", "HEAD"), there(p));
    assert.ok(git(p.studio.home, "log", "--format=%H", "a6g/left-studio-1").includes(tip));
    assert.equal(existsSync(join(p.studio.run, "unpushed.json")), false, "and nothing is left to push later");
    assert.equal(await status(p, id), "review");
  });

  test("frozen in a write to the store, its look already passed: the write fails, and so does its next try", async () => {
    const task = await p.store.tasks.create(newTask({ team: "fixture", title: "Export", kind: "feature", status: "approved", by: "planner" }));
    let arrived = false;
    let letGo = () => {};
    const held = new Promise<void>((done) => (letGo = done));
    p.db.gate = (r) => {
      if (r.machine !== "studio" || r.collection !== "tasks" || r.op !== "replaceOne" || arrived) return;
      arrived = true;
      return held;
    };
    const edit = a6g(["task", "edit", task.id, "--title", "Late words"], {
      cwd: p.studio.home,
      env: { ...p.studio.env, A6G_HOME_DIR: p.studio.home, A6G_RUN: p.studio.run, A6G_TEAM: "fixture", A6G_ROLE: "planner" },
    });
    await until("the write", () => arrived);
    const taken = await p.mini.a6g("start", "fixture", "--take-over");
    assert.equal(taken.code, 0, taken.out);
    letGo();
    const woke = await edit;
    assert.notEqual(woke.code, 0, woke.out);
    assert.match(woke.out, /mini leads the team now \(lease 2.*Nothing was changed/);
    assert.equal((await p.store.tasks.get(task.id))?.title, "Export");
  });

  test("a merge the old lead had pushed and not closed is closed by the new one", async () => {
    const { id, branch, tip } = await p.ready("Export");
    let arrived = false;
    let letGo = () => {};
    const held = new Promise<void>((done) => (letGo = done));
    p.db.gate = (r) => {
      if (arrived || r.machine !== "studio" || r.collection !== "tasks" || r.op !== "replaceOne") return;
      arrived = true;
      return held;
    };
    const merge = p.studio.start("merge", branch, "--no-after");
    await until("the close", () => arrived);
    assert.equal(holdsTip(p, tip), true, "it's on the remote");
    // Another task's branch, made at that very commit: nothing was built on it.
    const idle = await p.store.tasks.create(newTask({ team: "fixture", title: "Import", kind: "feature", status: "approved", by: "planner" }));
    const its = `a6g/b${idle.id}-work`;
    git(p.studio.home, "push", "-q", "origin", `${tip}:refs/heads/${its}`);
    await p.store.tasks.replace({ ...((await p.store.tasks.get(idle.id)) as Task), status: "review", branch: its, sha: tip });
    const taken = await p.mini.a6g("start", "fixture", "--take-over");
    assert.equal(taken.code, 0, taken.out);
    assert.match(taken.out, new RegExp(`Merged there and closed here: #${id}\\b(?!.*#${idle.id})`));
    assert.equal(await status(p, idle.id), "review", "what came with another's merge closes nothing");
    letGo();
    const woke = await merge.done;
    assert.match(woke.out, /couldn't close the tasks|Not closed/);
    assert.equal(await status(p, id), "done");
    assert.equal((await p.store.tasks.get(id))?.history.filter((e) => /merged a6g\/b/.test(e.what)).length, 1, "once");
  });
});

describe("who leads, minute by minute", { timeout: 180_000 }, () => {
  let p: Pair;
  before(async () => {
    p = await pair();
  });
  after(() => p.close());
  const age = (m: Machine, minutes: number): void => {
    const copy = m.copy();
    const since = new Date(Date.now() - minutes * 60_000).toISOString();
    writeFileSync(join(m.run, "lease.json"), JSON.stringify({ ...copy, seen: { ...copy.seen, since } }));
  };
  const run = async (m: Machine): Promise<void> => {
    const ran = await m.a6g("watchdog", "run", "fixture");
    assert.equal(ran.code, 0, ran.out);
  };

  test("the lead team.json names takes the first lease, and the other stands by: no planner, no controls, no report", async () => {
    await run(p.mini);
    assert.equal(await p.store.lead?.read(), null, "one that stands by doesn't start a lease");
    await run(p.studio);
    await run(p.mini);
    assert.equal((await lease(p)).machine, "studio");
    assert.ok(
      p.studio.calls().some((c) => c.startsWith("t3 thread start")),
      "the lead starts its planner"
    );
    assert.ok(!p.mini.calls().some((c) => c.startsWith("t3 thread start")), "the other starts none");
    assert.ok(!p.db.seen.some((r) => r.machine === "mini" && r.collection === "teams" && r.op === "updateOne"), "nor reports the team's state");
    assert.match((await p.mini.a6g("status", "fixture")).out, /studio leads \(lease 1\); mini may take over after 20 min/);
  });

  test("a lead heard from is left alone, however long ago the other last looked", async () => {
    age(p.mini, 600);
    await run(p.studio);
    await run(p.mini);
    assert.equal((await lease(p)).number, 1, "its beat had changed");
  });

  test("a store that doesn't answer stops the lead's work, and hands it to nobody", async () => {
    const starts = p.mini.calls().length;
    p.db.reaches = () => false;
    await run(p.studio);
    age(p.mini, 600);
    await run(p.mini);
    p.db.reaches = () => true;
    assert.match(p.studio.log(), /couldn't settle who leads the team \(fetch failed\), so nothing of the lead's work is done here/);
    assert.equal(
      p.mini
        .calls()
        .slice(starts)
        .filter((c) => c.includes("thread start")).length,
      0
    );
    assert.equal((await lease(p)).number, 1);
    await run(p.studio);
    await run(p.mini);
  });

  test("silent for as long as team.json says, it's taken over from, and the operator is told", async () => {
    age(p.mini, 19);
    await run(p.mini);
    assert.equal((await lease(p)).number, 1, "not yet");
    age(p.mini, 21);
    // The old lead's planner committed something nobody pushed.
    commit(p.studio.home, { "docs/note.md": "only here\n" }, "a note of the planner's");
    writeFileSync(join(p.studio.run, "planner-thread"), "old-planner\n");
    const paused = await p.store.controls.create(pauseControl([], "fixture", { scope: "now", journeys: [], by: "cli", note: "", until: null }));
    await run(p.mini);
    const now = await lease(p);
    assert.deepEqual([now.machine, now.number, now.by, now.from], ["mini", 2, "lapsed", "studio"], p.mini.log());
    assert.match(p.mini.log(), /took over the lead from studio, silent for 2\d min \(lease 2\)/);
    assert.ok(p.mini.calls().some((c) => c.startsWith("osascript") && c.includes("mini leads fixture now, in place of studio")));
    assert.equal(p.mini.entry().worker, undefined, "it's no worker now");
    assert.ok(existsSync(join(p.mini.run, "paused")), `the operator's pause (${paused.id}) holds there`);
  });

  test("the old lead stands down when it's back: its planner is told, and what never left it is kept", async () => {
    await run(p.studio);
    assert.match(p.studio.log(), /mini leads the team now \(lease 2\): this machine stands down/);
    assert.ok(p.studio.calls().some((c) => c.startsWith("t3 thread send old-planner mini leads this team now")));
    assert.equal(existsSync(join(p.studio.run, "planner-thread")), false);
    assert.deepEqual([p.studio.entry().worker, p.studio.entry().standsBy], [true, "waits"]);
    assert.equal(git(p.studio.home, "rev-parse", "HEAD"), there(p));
    assert.equal(git(p.studio.home, "log", "-1", "--format=%s", "a6g/left-studio-1"), "a note of the planner's");
    assert.ok(
      p.studio.calls().some((c) => c.startsWith("osascript") && c.includes("a6g/left-studio-1")),
      "and the operator is told where"
    );
    const merge = await p.studio.a6g("merge", "a6g/b1-x");
    assert.match(merge.out, /merges happen on the team's lead machine, mini/);
    assert.equal((await lease(p)).machine, "mini", "it doesn't take the lead back by itself");
  });

  test("taken off its lead by the operator, nobody takes over on their own; by command they do", async () => {
    const off = await p.mini.a6g("unregister", "fixture");
    assert.equal(off.code, 0, off.out);
    age(p.studio, 600);
    await run(p.studio);
    assert.deepEqual([(await lease(p)).machine, (await lease(p)).released], ["mini", true]);
    const taken = await p.studio.a6g("start", "fixture", "--take-over");
    assert.equal(taken.code, 0, taken.out);
    assert.deepEqual([(await lease(p)).machine, (await lease(p)).number, (await lease(p)).by], ["studio", 3, "command"]);
  });

  test("one that can't lead says why, and takes nothing", async () => {
    write(p.studio.home, { "README.md": "half a change\n" });
    const file = join(p.studio.a6gHome, "machine.json");
    const beside = readFileSync(file, "utf8");
    writeFileSync(join(p.studio.run, "lease.json"), JSON.stringify({ ...p.studio.copy(), ready: false }));
    const dirty = await p.studio.a6g("start", "fixture", "--take-over");
    assert.equal(dirty.code, 1);
    assert.match(dirty.out, /studio doesn't lead fixture: its checkout has uncommitted changes/);
    git(p.studio.home, "checkout", "--", "README.md");
    writeFileSync(file, JSON.stringify({ name: "laptop" }));
    const stranger = await p.studio.a6g("start", "fixture", "--take-over");
    assert.equal(stranger.code, 1);
    assert.match(stranger.out, /laptop isn't one of the machines that may lead fixture/);
    writeFileSync(file, beside);
    assert.equal((await lease(p)).number, 3);
  });
});

describe("the parts", () => {
  const tasks = normalize(raw(), "/x").team.tasks;
  test("the settings, and what each refuses", () => {
    assert.deepEqual(tasks, TASKS);
    assert.deepEqual(Object.keys(normalize({ ...raw(), tasks: { store: "mongo", lead: "studio" } }, "/x").team.tasks), ["store", "database", "lead"]);
    const said = (t: RawTeam["tasks"]) => normalize({ ...raw(), tasks: t as NonNullable<RawTeam["tasks"]> }, "/x").problems.join(" ");
    assert.match(said({ store: "mongo", lead: "studio", standby: ["studio"] }), /tasks\.standby: studio is the lead already/);
    assert.match(said({ store: "mongo", standby: ["mini"] }), /tasks\.standby: .*name that one first/);
    assert.match(said({ store: "mongo", lead: "studio", standby: ["Mini!"] }), /tasks\.standby: machines' names .*"Mini!"/);
    assert.match(said({ store: "mongo", lead: "studio", takeOverAfter: "20m" }), /tasks\.takeOverAfter: .*name one there/);
    assert.match(said({ store: "mongo", lead: "studio", standby: ["mini"], takeOverAfter: "2m" }), /tasks\.takeOverAfter: at least 10m/);
  });

  test("only one of two that try at once gets the lease", async () => {
    const lead = storeOver(fakeMongo(), { name: "fixture", tasks: TASKS }).lead!;
    const base: Lease = { number: 1, machine: "studio", beat: 1, at: "", since: "", by: "start", from: null };
    assert.deepEqual([await lead.swap(base, null), await lead.swap({ ...base, machine: "mini" }, null)], [true, false]);
    assert.deepEqual(
      [await lead.swap({ ...base, beat: 2 }, base), await lead.swap({ ...base, number: 2, machine: "mini" }, base)],
      [true, false],
      "one heard from meanwhile"
    );
  });

  test("a write that began under one lease isn't made under the next, on the same machine too", async () => {
    saveMachineName("studio");
    const store = storeOver(fakeMongo(), { name: "fixture", tasks: TASKS });
    const task = await store.tasks.create(newTask({ team: "fixture", title: "one", kind: "feature", status: "approved", by: "planner" }));
    const one: Lease = { number: 1, machine: "studio", beat: 1, at: "", since: "2026-12-22T10:00:00.000Z", by: "start", from: null };
    await store.lead?.swap(one, null);
    const held = fence(store, 1, "fixture");
    await update(held.tasks, task.id, (t) => ({ ...t, title: "two" }));
    await store.lead?.swap({ ...one, number: 3 }, one);
    await assert.rejects(
      update(held.tasks, task.id, (t) => ({ ...t, title: "three" })),
      /stopped leading the team and took it over again since this began \(lease 3, not 1\)/
    );
    await assert.rejects(held.controls.create(resumeControl("fixture", "cli")), /Nothing was changed/);
    assert.equal((await store.tasks.get(task.id))?.title, "two");
  });

  test("a new lead takes the operator's word as it stands, and does nothing twice", () => {
    const run = tmp("a6g-run-");
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const made = [
      pauseControl([], "fixture", { scope: "now", journeys: [], by: "cli", note: "", until: null }),
      resumeControl("fixture", "cli"),
      actionControl("fixture", "cli", "unregister", ""),
      actedControl("fixture", "studio", { of: "k3", outcome: "done", said: "Took the team off its Mac." }),
      actionControl("fixture", "cli", "rotate", ""),
      { ...pauseControl([], "fixture", { scope: "now", journeys: [], by: "cli", note: "", until: null }), scope: "journeys" as const, journeys: ["9"] },
    ];
    const controls = made.map((c, i) => ({ ...c, id: `k${i + 1}`, version: 1, at: at(50 - i) }) as Control);
    controls[2]!.sig = "the-signature";
    controls.push({ ...settledControl("fixture", { ...controls[5]!, control: "k6", since: at(40) } as never), id: "k7", version: 1 } as Control);
    adoptControls({ run }, controls, { state: "paused", at: at(0) });
    assert.ok(existsSync(join(run, "paused")), "the pause that had settled on the old lead holds");
    const hold = JSON.parse(readFileSync(join(run, "hold.json"), "utf8"));
    assert.ok(hold.settledAt, "and isn't settled, and reported, again");
    const marked = JSON.parse(readFileSync(join(run, "controls-applied"), "utf8")) as string[];
    assert.ok(marked.includes("k3"), "the old lead took it off its Mac: this one doesn't");
    assert.ok(!marked.includes("k5"), "what nobody answered is still to be answered");
    assert.equal(firstUse(run, signatureMark("the-signature")), false, "its signature is used: a copy of it under another number does nothing here");
    assert.equal(existsSync(join(run, "planner-notes.json")), false, "the planner hears none of it again");
  });

  test("the lead's own copy decides what can't wait on the store, and the guard goes by it", async () => {
    saveMachineName("studio");
    const w = tmp("a6g-lead-run-");
    process.env.A6G_RUN = w;
    try {
      const team = { name: "fixture", tasks: TASKS };
      assert.equal(leadsHere(team), true, "no lease read yet: the one team.json names");
      const other: Lease = { number: 2, machine: "mini", beat: 1, at: "", since: "", by: "command", from: "studio" };
      keepCopy(w, other, false);
      assert.equal(leadsHere(team), false);
      keepCopy(w, { ...other, number: 3, machine: "studio" }, false);
      assert.equal(leadsHere(team), false, "it holds the lease and hasn't finished taking over");
      keepCopy(w, { ...other, number: 3, machine: "studio" }, true);
      assert.equal(leadsHere(team), true);
      const { makeRepo } = await import("./helpers.ts");
      const home = makeRepo(raw());
      keepCopy(w, other, false);
      const said = await guardAsync(home, "planner", "mcp__t3-code__delegate_task", { target: { providerInstanceId: "a6g-fixture-builder" } }, { run: w });
      assert.equal(said.outcome, "refuse");
      assert.match(said.said, /mini leads the team now, and its planner starts its members/);
      const take = await guardAsync(home, "planner", "Bash", { command: "a6g start fixture --take-over" }, { run: w });
      assert.equal(take.outcome, "refuse", take.said);
    } finally {
      delete process.env.A6G_RUN;
    }
  });
});
