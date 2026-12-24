// A release (lib/release/record.ts, promote.ts), on a made-up host: prepared by the team, put live by the operator alone,
// watched, and taken back by itself when it isn't well, with the cause filed and the operator told. What carries it may
// die half way: then a watch goes on, and a deploy is never done over by itself.
import { A6G, a6g, atTerminal, bash, commit, fakeKeychain, git, holds, tool, write } from "./helpers.ts";
import { NAME, outbox, TOKEN, until, world } from "./release-world.ts";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { loadTeam } from "../lib/config.ts";
import { readEvidence } from "../lib/evidence.ts";
import { compile } from "../lib/prompts.ts";
import { mindReleases, over, runOwn } from "../lib/release/promote.ts";
import { readLive, readRelease, releaseAt, releases, saveRelease, whatPeopleGet, type Release } from "../lib/release/record.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";
import { openTeamStore } from "../lib/tasks/ops.ts";
import { update } from "../lib/tasks/store.ts";

fakeKeychain();

describe("a release", { concurrency: 3 }, () => {
  test("each turn it takes is in the audit trail of a team that keeps one, and nowhere for one that doesn't", async () => {
    for (const trail of [true, false]) {
      const { w, you, prepared, close } = await world({}, { trail });
      try {
        const id = await prepared({ "src/app.ts": 'export const a = "one";\n' });
        const went = await you(NAME, "release", "promote", id);
        assert.equal(went.code, 0, went.out);
        const shown = await a6g(["audit", "show", "fixture"], { cwd: w.home, env: w.env });
        const noted = ["release.promoted", "release.watching", "release.live"];
        if (trail) for (const does of noted) assert.ok(shown.out.includes(does), `${does}: ${shown.out}`);
        else assert.ok(!existsSync(join(w.run, "trail.jsonl")) && !existsSync(join(w.run, "trail-notes")));
      } finally {
        await close();
      }
    }
  });

  test("one prepared the moment a merge landed says what that merge closed since, and counts it as a task's work", async () => {
    const { w, as, you, tasks, close } = await world();
    try {
      const before = git(w.home, "rev-parse", "HEAD");
      const store = fileStore(w.run, "fixture");
      const task = await store.tasks.create(newTask({ team: "fixture", title: "Say hello", kind: "feature", status: "approved", by: "planner" }));
      const branch = `a6g/b${task.id}-hello`;
      git(w.home, "checkout", "-q", "-b", branch);
      const sha = commit(w.home, { "src/hello.ts": "export const hello = 1;\n" });
      git(w.home, "checkout", "-q", "a6g/next");
      await store.tasks.replace({ ...task, status: "review", branch, sha });
      const said = await as("reviewer", "verdict", "review", branch, "approve", "--sha", sha, "--risk", "low", "--note", "ok");
      assert.equal(said.code, 0, said.out);
      // The branch is in, and its task isn't closed yet.
      const script = `[ "$(pwd -P)" = "${w.home}" ] || exit 0\nA6G_TEAM=fixture A6G_ROLE=releaser A6G_HOME_DIR="${w.home}" A6G_RUN="${w.run}" "${process.execPath}" "${A6G}" release prepare`;
      write(w.home, { ".git/hooks/post-merge": `#!/bin/sh\n${script}\n` });
      chmodSync(join(w.home, ".git/hooks/post-merge"), 0o755);
      const merged = await as("planner", "merge", branch, "--no-after");
      assert.equal(merged.code, 0, merged.out);
      assert.equal((await tasks())[0]?.status, "done");
      assert.deepEqual([readRelease(w.home, "r1")?.commit, readRelease(w.home, "r1")?.tasks], [git(w.home, "rev-parse", "HEAD"), []]);

      write(w.home, { ".a6g/run/scratch/n.md": "The app is a little faster than it was.\n" });
      const ready = () => as("releaser", "release", "ready", "r1", "--notes-file", ".a6g/run/scratch/n.md");
      assert.match((await ready()).out, new RegExp(`r1 also holds #${task.id} Say hello, closed since it was prepared: see that the notes say`));
      assert.deepEqual([readRelease(w.home, "r1")?.state, readRelease(w.home, "r1")?.tasks.map((t) => t.id)], ["draft", [task.id]]);
      write(w.home, { ".a6g/run/scratch/n.md": "The app says hello to you now.\n" });
      const made = await ready();
      assert.equal(made.code, 0, made.out);
      const { out } = await you("no", "release", "promote", "r1", "--from", before);
      assert.match(out, /This puts release r1 live/);
      assert.doesNotMatch(out, /came with no task/);
    } finally {
      await close();
    }
  });

  test("is prepared by the team, put live by the operator, and taken back by itself when it isn't well", async () => {
    const { w, host, as, you, tasks, prepared, close } = await world();
    try {
      const nobody = await as("builder", "release", "prepare");
      assert.match(nobody.out, /planner and releaser prepare a release; you're the builder/);
      const blocker = await as(
        "reviewer",
        "task",
        "add",
        "Money goes missing",
        "--kind",
        "bug",
        "--sev",
        "blocker",
        "--body",
        "The total is wrong on the page."
      );
      assert.equal(blocker.code, 0, blocker.out);
      const first = commit(w.home, { "src/app.ts": 'export const a = "one";\n' });
      assert.equal((await as("releaser", "release", "prepare")).code, 0);
      write(w.home, { ".a6g/run/scratch/n.md": "You can now say hello to the app.\n" });
      const early = await as("releaser", "release", "ready", "r1", "--notes-file", ".a6g/run/scratch/n.md");
      assert.match(early.out, /r1 isn't ready: a blocker is open: #1 Money goes missing/);
      assert.match(
        (await as("planner", "release", "ready", "r1", "--notes-file", ".a6g/run/scratch/n.md")).out,
        /releaser make ready a release; you're the planner/
      );
      await a6g(["task", "status", "1", "rejected", "--reason", "it was a test"], { cwd: w.home, env: w.env });
      const ready = await as("releaser", "release", "ready", "r1", "--notes-file", ".a6g/run/scratch/n.md");
      assert.equal(ready.code, 0, ready.out);
      assert.match(outbox(w), /# Release r1 is ready for you\n\nYou can now say hello/);

      // Not a member, not code, not another word.
      for (const role of ["planner", "releaser", "dispatcher"]) {
        const refused = await as(role, "release", "promote", "r1");
        assert.equal(refused.code, 2);
        assert.match(refused.out, /release promote is the operator's: a member, or code, doesn't run it \(Article 7\)/);
      }
      const left = await you("yes", "release", "promote", "r1");
      assert.equal(left.code, 1);
      assert.match(left.out, /This puts release r1 live at app\.example\.com, for everyone who uses it/);
      assert.match(left.out, /No earlier release is known .* there's nothing to go back to/);
      assert.match(left.out, /nothing was done/);
      assert.equal(host.asked.length, 0);

      const went = await you(NAME, "release", "promote", "r1");
      assert.equal(went.code, 0, went.out);
      assert.match(went.out, /r1 is live/);
      assert.deepEqual([host.apps.get("production")?.sha, host.apps.get("production")?.token], [first, TOKEN]);
      assert.equal(readLive(w.home)?.release, "r1");
      const everything = [went.out, readFileSync(join(w.run, "releases/r1.log"), "utf8"), JSON.stringify(readRelease(w.home, "r1"))].join("\n");
      assert.ok(!everything.includes(TOKEN));

      // The next one is sick.
      const id = await prepared({ "src/app.ts": 'export const a = "two";\n', "db/migrations/2.sql": "alter table x;\n" }, ["--undo", "nothing is lost"]);
      const second = readRelease(w.home, id) as Release;
      assert.deepEqual(second.migrations, ["db/migrations/2.sql"]);
      host.sick.add(second.commit);
      const back = await you(NAME, "release", "promote", id);
      assert.equal(back.code, 1, back.out);
      assert.match(back.out, new RegExp(`taken back to ${first.slice(0, 9)} by itself: sh scripts/host\\.sh back`));
      assert.match(back.out, /It changes the database \(db\/migrations\/2\.sql\).*nothing is lost/);
      assert.equal(readRelease(w.home, id)?.state, "rolled-back", back.out);
      assert.equal(host.apps.get("production")?.sha, first);
      assert.deepEqual([readLive(w.home)?.release, readLive(w.home)?.commit], ["r1", first]);
      assert.match(outbox(w), /# Urgent: release r2 was taken back\n\nits health check failed 2 times in a row: .*health answered 500/);
      const cause = (await tasks()).filter((t) => t.title.startsWith("Release r2"));
      assert.deepEqual(
        cause.map((t) => [t.severity, t.status, t.kind]),
        [["blocker", "triage", "bug"]]
      );
      const evidence = readEvidence(w.home, "rollback");
      assert.ok(evidence && !("problem" in evidence) && evidence.ok && /was taken back from release r2/.test(evidence.what));

      // And its cause holds the next.
      commit(w.home, { "src/app.ts": 'export const a = "three";\n' });
      assert.equal((await as("releaser", "release", "prepare")).code, 0);
      assert.match(
        (await as("releaser", "release", "ready", "r3", "--notes-file", ".a6g/run/scratch/n.md")).out,
        /a blocker is open: #2 Release r2 was not well/
      );
    } finally {
      await close();
    }
  });

  test("one that goes wrong again has a cause again, whatever became of the last one's", async () => {
    const { w, tasks, close } = await world();
    try {
      const team = loadTeam(w.home, { strict: false });
      const ground = { home: w.home, run: w.run, team, rules: { name: NAME } as never };
      const promoted = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString();
      const of = (over: Partial<Release> = {}): Release => ({
        ...{ id: "r2", state: "rolled-back", commit: "a".repeat(40), from: null, at: promoted(-90), by: "releaser" },
        ...{ tasks: [], migrations: [], evidence: [], history: [], promotedAt: promoted(-60), why: "it wasn't well" },
        ...over,
      });
      const wrong = async (r: Release): Promise<number> => {
        await over(ground, r, "Nothing more to do.");
        return (await tasks()).filter((t) => t.title.startsWith("Release r2")).length;
      };
      const store = await openTeamStore(team, w.run, w.home);
      try {
        const now = (id: string, change: Partial<Task>) => update(store.tasks, id, (t) => ({ ...t, ...change }));
        assert.deepEqual([await wrong(of()), await wrong(of())], [1, 1], "said twice, it's one cause");
        await now("1", { status: "done" });
        assert.equal(await wrong(of()), 1, "it's that time's still, though it's finished");
        assert.equal(await wrong(of({ promotedAt: promoted(1) })), 2, "put live again, it's another");
        // The machine that leads next has given the same number to another release.
        assert.equal(await wrong(of({ commit: "b".repeat(40), promotedAt: promoted(1) })), 3);
        // One filed when the mark was only a number is its own release's, by the commit in its words.
        for (const id of ["1", "2", "3"])
          await now(id, { status: "triage", body: `Release r2 (${(id === "3" ? "b" : "a").repeat(9)}) went\n\n(a6g: release:r2)` });
        assert.equal(await wrong(of({ promotedAt: promoted(2) })), 3);
        assert.equal(await wrong(of({ commit: "c".repeat(40) })), 4);
      } finally {
        await store.close();
      }
    } finally {
      await close();
    }
  });

  test("goes back when its deploy fails, and when the operator says so", async () => {
    const { w, host, you, prepared, close } = await world({ deploy: "sh scripts/host.sh up && sh scripts/after.sh" });
    try {
      const good = await prepared({ "scripts/after.sh": "exit 0\n" });
      assert.equal((await you(NAME, "release", "promote", good)).code, 0);
      const first = readRelease(w.home, good)?.commit;
      const bad = await prepared({ "scripts/after.sh": `echo "no room, with $DEPLOY_TOKEN"; exit 7\n` });
      const failed = await you(NAME, "release", "promote", bad);
      assert.match(failed.out, /Changed since you last agreed to them: scripts\/after\.sh/);
      assert.match(failed.out, /r2 is taken back: the deploy command failed: exit 7: .*no room, with \[the secret\]/);
      assert.equal(host.apps.get("production")?.sha, first);

      const another = await prepared({ "scripts/after.sh": "exit 0\n", "src/app.ts": "export const b = 2;\n" }).catch(() => null);
      assert.equal(another, null, "the last one's cause is open");
      await a6g(["task", "status", "1", "rejected", "--reason", "the disk was full"], { cwd: w.home, env: w.env });
      const third = await prepared({ "src/app.ts": "export const c = 3;\n" });
      assert.equal((await you(NAME, "release", "promote", third)).code, 0);
      assert.equal((await you("no", "release", "rollback")).code, 1);
      assert.equal(readLive(w.home)?.release, third);
      const back = await you(NAME, "release", "rollback");
      assert.equal(back.code, 0, back.out);
      assert.match(back.out, /This takes app\.example\.com back from release r3/);
      assert.deepEqual([readLive(w.home)?.release, host.apps.get("production")?.sha], [good, first]);
      assert.equal(readRelease(w.home, good)?.endedAt, undefined, "the one before is live again");
    } finally {
      await close();
    }
  });

  test("a watch whose job dies goes on, and a deploy that was cut off is said and not done over", async () => {
    const { w, host, prepared, close } = await world({ watch: { forMin: 0.2, everySec: 1, failures: 2 } });
    try {
      const id = await prepared({ "src/app.ts": "export const d = 4;\n" });
      const child = atTerminal(["release", "promote", id], { cwd: w.home, env: { ...w.env, DEPLOY_TOKEN: TOKEN }, typed: NAME });
      const watching = await until("the watch", () => {
        const r = readRelease(w.home, id);
        return r?.state === "watching" ? r : null;
      });
      process.kill(watching.owner?.pid ?? 0, "SIGKILL");
      const went = await child;
      assert.equal(went.code, 0, went.out);
      assert.match(went.out, /its watch had stopped, and goes on/);
      assert.deepEqual([readRelease(w.home, id)?.state, readRelease(w.home, id)?.restarts], ["live", 1]);

      const asked = host.asked.length;
      const r = readRelease(w.home, id) as Release;
      saveRelease(w.home, loadTeam(w.home), { ...r, id: "r9", state: "promoting", owner: { pid: 2 ** 22, started: null } });
      const ground = { home: w.home, run: w.run, team: loadTeam(w.home) };
      assert.match(mindReleases(ground).join(), /What was putting it live stopped half way/);
      assert.equal(readRelease(w.home, "r9")?.state, "cut-off");
      assert.equal(host.asked.length, asked);
      assert.match(outbox(w), /# Urgent: release r9 needs you/);
      assert.deepEqual(mindReleases(ground), [], "said once");
    } finally {
      await close();
    }
  });
});

describe("what a release is made of", () => {
  test("tasks are what people get, and a time belongs to the release that was live then", () => {
    const tasks = [
      { id: "1", title: "Say hello", kind: "feature" },
      { id: "2", title: "Total is right", kind: "bug" },
      { id: "3", title: "Tidy", kind: "chore" },
    ];
    assert.deepEqual(
      whatPeopleGet(tasks).map((g) => [g.title, g.tasks.map((t) => t.id).join()]),
      [
        ["New", "1"],
        ["Fixed", "2"],
        ["Behind the scenes", "3"],
      ]
    );
    const r = (id: string, promotedAt: string, endedAt?: string) => ({ id, promotedAt, ...(endedAt ? { endedAt } : {}) }) as Release;
    const all = [r("r1", "2026-01-01"), r("r2", "2026-01-05", "2026-01-06"), r("r3", "2026-01-09")];
    assert.deepEqual(
      ["2025-12-01", "2026-01-02", "2026-01-05T12", "2026-01-07", "2026-02-01"].map((at) => releaseAt(all, at)?.id ?? null),
      [null, "r1", "r2", "r1", "r3"]
    );
  });

  test("a command that outlives its limit is stopped, and all it started", async () => {
    let said = "";
    const started = Date.now();
    const ran = await runOwn("echo begun; sleep 60 & sleep 60", { cwd: "/", env: {}, values: {}, limitMin: 0.02, log: (text) => (said += text) });
    assert.ok(!ran.ok && /ran past its 0\.02 minutes and was stopped: begun/.test(ran.said), ran.said);
    assert.ok(Date.now() - started < 10_000 && said === "begun\n");
  });
});

test("no member puts a release live, by any name, and the planner is told whose it is", async () => {
  const { w, close } = await world();
  try {
    await holds([
      bash(w.home, "planner", "a6g release promote r1", "refuse"),
      bash(w.home, "releaser", "a6g release rollback", "refuse"),
      bash(w.home, "releaser", "a6g release watch r1", "refuse"),
      bash(w.home, "builder", "a6g release prepare", "refuse"),
      bash(w.home, "releaser", "a6g release prepare", "allow"),
      bash(w.home, "releaser", "a6g release ready r1 --notes-file .a6g/run/scratch/n.md", "allow"),
      bash(w.home, "builder", "sh scripts/host.sh up", "refuse"),
      bash(w.home, "planner", "cd scripts && ./host.sh back", "refuse"),
      bash(w.home, "builder", "cat scripts/host.sh", "allow"),
      tool(w.home, "planner", "Write", { file_path: join(w.home, ".a6g/run/state/releases/r1.json") }, "refuse"),
      tool(w.home, "releaser", "Write", { file_path: join(w.home, "src/app.ts") }, "refuse"),
      tool(w.home, "releaser", "Write", { file_path: join(w.home, ".a6g/run/scratch/n.md") }, "allow"),
    ]);
    const rules = compile(loadTeam(w.home), "planner");
    assert.match(rules, /## Releases\n\n- Production is `app\.example\.com`, and only the operator puts anything there.*start a releaser/);
    assert.match(compile(loadTeam(w.home), "releaser"), /`a6g release prepare \[--commit <commit>\]`/);
    git(w.home, "rm", "-q", ".a6g/release.json");
    assert.doesNotMatch(compile(loadTeam(w.home), "planner"), /## Releases/);
    assert.equal(releases(w.home).length, 0);
  } finally {
    await close();
  }
});
