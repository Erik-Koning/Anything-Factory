// Who carries a release, and how it's judged (lib/release/promote.ts, watch.ts): only the operator's own terminal starts
// anything, one job has it at a time, what they were asked is read again once they answer, nothing is taken back twice or
// from what isn't there, and a watch knows an app that isn't well from a machine that can't tell. The host is made up.
import { a6g, atTerminal, commit, fakeKeychain, git, write } from "./helpers.ts";
import { fakeHost } from "./fake-host.ts";
import { NAME, outbox, TOKEN, until, world } from "./release-world.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { describe, test } from "node:test";
import { loadTeam } from "../lib/config.ts";
import { acquireSlot, startOf } from "../lib/lock.ts";
import { platform } from "../lib/platform/index.ts";
import { releaseText } from "../lib/release/config.ts";
import { carry, mindReleases, over } from "../lib/release/promote.ts";
import { readRelease, type Release, releases, saveRelease, thereNow } from "../lib/release/record.ts";
import { agree, keepSecret, saidYes } from "../lib/release/run.ts";
import { type Looked, verdict } from "../lib/release/watch.ts";

fakeKeychain();
type W = Awaited<ReturnType<typeof world>>;
// What people had before the factory's first release: the commit before it, put there by hand.
const already = (it: W): string => {
  const sha = git(it.w.home, "rev-parse", "HEAD");
  it.host.apps.set("production", { sha, was: [], token: "" });
  return sha;
};
const state = (it: W, id: string): string | undefined => readRelease(it.w.home, id)?.state;
const log = (it: W, id: string): string => {
  const file = join(it.w.run, "releases", `${id}.log`);
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};
const words = (pid: number): string => spawnSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout;

describe("who starts it", { concurrency: 2 }, () => {
  test("only the operator, at a terminal, with no member's process above them; and its job alone goes on with it", async () => {
    const it = await world();
    try {
      const id = await it.prepared({ "src/app.ts": "export const b = 1;\n" });
      const piped = await a6g(["release", "promote", id], { cwd: it.w.home, env: it.w.env, input: `${NAME}\n` });
      assert.match(piped.out, /release promote is run from a terminal of your own: it asks you/);
      // A member's script that lets go of its name, in a terminal it made itself.
      const under = { A6G_TEAM: "fixture", A6G_ROLE: "builder", A6G_HOME_DIR: it.w.home };
      for (const [verb = "", ...more] of [["promote", id], ["rollback"], ["trust"], ["down", "x"], ["secret", "DEPLOY_TOKEN"]]) {
        const member = await atTerminal(["release", verb, ...more], { cwd: it.w.home, env: it.w.env, typed: NAME, under });
        assert.match(member.out, new RegExp(`release ${verb} is the operator's: a member, or code, doesn't run it`), verb);
      }
      assert.match((await it.as("builder", "release", "watch", id)).out, /release watch is the operator's: a member, or code, doesn't run it/);
      assert.equal(state(it, id), "ready");

      // The job's own verb, by anyone's hand, on a release that's another's.
      const r = readRelease(it.w.home, id) as Release;
      saveRelease(it.w.home, loadTeam(it.w.home), { ...r, state: "promoting", owner: { pid: process.pid, started: null } });
      await a6g(["release", "watch", id], { cwd: it.w.home, env: it.w.env, input: '{"values":{}}' });
      assert.match(log(it, id), /nothing to do: this job isn't the one that carries it/);
      assert.deepEqual([state(it, id), it.host.asked], ["promoting", []]);
    } finally {
      await it.close();
    }
  });

  test("what the question was about is read again once it's answered, and it lists every script it agrees to", async () => {
    const collect = { run: "cd scripts && sh feed.sh", every: "15m" };
    const it = await world({}, { rules: { collect } });
    try {
      const before = already(it);
      agree(it.w.run, loadTeam(it.w.home), before, releaseText(it.w.home, "a6g/next") as string);
      const id = await it.prepared({ "scripts/feed.sh": "echo a member's\n" });
      const { out } = await it.you("no", "release", "promote", id, "--from", before);
      assert.match(out, /Code goes on running these by itself, with their own keys, as they are at that commit: cd scripts && sh feed\.sh/);
      assert.match(out, /Changed since you last agreed to them: scripts\/feed\.sh/);
      assert.match(out, /1 of its commits came with no task: [0-9a-f]{9} merged work/);

      const rules = JSON.parse(readFileSync(join(it.w.home, ".a6g/release.json"), "utf8"));
      const meanwhile = async (does: () => unknown, says: RegExp): Promise<void> => {
        const asked = await it.you(
          async () => {
            await does();
            return NAME;
          },
          "release",
          "promote",
          id,
          "--from",
          before
        );
        assert.match(asked.out, says);
        assert.deepEqual([asked.code, it.host.asked], [2, []]);
      };
      await meanwhile(
        () => commit(it.w.home, { ".a6g/release.json": { ...rules, collect: { ...collect, every: "30m" } } }),
        /release\.json changed while you were reading, so nothing was done/
      );
      write(it.w.home, { ".a6g/release.json": rules });
      assert.match(
        (await it.you(NAME, "release", "promote", id)).out,
        /release\.json in the checkout isn't the one committed on a6g\/next, which is what counts/
      );
      git(it.w.home, "checkout", "-q", "--", ".a6g/release.json");
      const isntWhatItWas = /release\.json isn't what it was when you last agreed/;
      assert.doesNotMatch(out, isntWhatItWas);
      assert.match((await it.you("no", "release", "promote", id, "--from", before)).out, isntWhatItWas);
      await meanwhile(
        () => it.as("releaser", "release", "drop", id, "--why", "not this one"),
        /release r1 changed while you were reading, so nothing was done/
      );
      assert.equal(state(it, id), "dropped");
    } finally {
      await it.close();
    }
  });
});

describe("what may go live", { concurrency: 3 }, () => {
  test("is what was merged, made ready in the open, newer than what's there, and one at a time", async () => {
    const it = await world({ migrations: ["^db/"] });
    try {
      const { as, you, w } = it;
      const before = already(it);
      const team = loadTeam(w.home);
      const says = async (what: ReturnType<typeof as>, words: RegExp): Promise<void> => assert.match((await what).out, words);
      git(w.home, "checkout", "-q", "-b", "a6g/theirs");
      const unmerged = commit(w.home, { "src/x.ts": "1;\n" });
      git(w.home, "checkout", "-q", "a6g/next");
      commit(w.home, { "db/2.sql": "alter table x;\n" });
      await says(as("releaser", "release", "prepare", "--from", before), /what's live before the first release is the operator's to say \(--from\)/);
      await says(as("releaser", "release", "prepare", "--commit", unmerged), /isn't on a6g\/next: only what went through the merge queue is released/);
      assert.equal((await as("releaser", "release", "prepare")).code, 0);
      const notes = join(w.home, ".a6g/run/scratch/n.md");
      const ready = (...more: string[]) => as("releaser", "release", "ready", "r1", "--notes-file", notes, ...more);
      write(w.home, { ".a6g/run/scratch/n.md": `Sign in with ${["AKIA", "IOSFODNN7", "ABCDEFG"].join("")} to see it.\n` });
      await says(ready(), /the notes hold what looks like a secret/);
      write(w.home, { ".a6g/run/scratch/n.md": "You can now say hello to the app.\n" });
      await says(you(NAME, "release", "promote", "r1", "--from", before), /r1 is .*: a6g release ready r1 comes first/);
      assert.equal((await ready()).code, 0);

      // What came up since it was made ready is in the question.
      await as("reviewer", "task", "add", "Money goes missing", "--kind", "bug", "--sev", "blocker", "--body", "The total is wrong on the page.");
      const { out } = await you(NAME, "release", "promote", "r1", "--from", before);
      assert.match(out, /It changes the database \(db\/2\.sql\)\..* The team hasn't said what happens to people's data then\./);
      assert.match(out, /Before you decide:[^]*a blocker is open: #1 Money goes missing/);
      assert.equal(state(it, "r1"), "live", out);
      await a6g(["task", "status", "1", "rejected", "--reason", "a test"], { cwd: w.home, env: w.env });

      const more = { "src/app.ts": "export const b = 2;\n", "db/3.sql": "alter table x;\n" };
      await assert.rejects(it.prepared(more), /r2 changes the database \(db\/3\.sql\): --undo says what happens to people's data/);
      const second = "r2";
      assert.equal((await as("releaser", "release", "ready", second, "--notes-file", notes, "--undo", "nothing is lost")).code, 0);
      const r = readRelease(w.home, second) as Release;
      // An older one takes people back, which has a command of its own.
      saveRelease(w.home, team, { ...r, commit: before });
      await says(you(NAME, "release", "promote", second), /is older than what's live \([0-9a-f]{9}\): a6g release rollback goes back/);
      saveRelease(w.home, team, r);
      saveRelease(w.home, team, { ...r, id: "r9", state: "promoting", owner: { pid: process.pid, started: null } });
      await says(as("releaser", "release", "prepare"), /release r9 is being put live: wait for how it ends/);
      await says(you(NAME, "release", "promote", second), /release r9 is being put live: wait for how it ends/);
      saveRelease(w.home, team, { ...r, id: "r9", state: "dropped" });
      // Somebody deployed by hand.
      it.host.apps.set("production", { sha: unmerged, was: [], token: "" });
      await says(you("no", "release", "promote", second), /what's live may not be what the factory last put there: /);
      assert.equal(it.host.asked.length, 1, it.host.asked.join());
    } finally {
      await it.close();
    }
  });

  test("is that commit, by commands that aren't told who asked, and in its turn", async () => {
    const it = await world({ deploy: "sh scripts/host.sh up && env | sed -n 's/^\\(A6G_[A-Z_]*\\)=.*/given \\1/p' | sort && cat src/app.ts" });
    try {
      const before = already(it);
      const id = await it.prepared({ "src/app.ts": "export const old = 1;\n" });
      commit(it.w.home, { "src/app.ts": "export const newest = 2;\n", "scripts/host.sh": "exit 9\n" });
      write(it.w.home, { "src/app.ts": "export const loose = 3;\n" });
      const free = await acquireSlot([join(it.w.run, ".production.lock")], { waitMin: 0, holder: "another" });
      const promoted = it.you(NAME, "release", "promote", id, "--from", before);
      await until("the job", () => state(it, id) === "promoting");
      await new Promise((done) => setTimeout(done, 1500));
      assert.deepEqual(it.host.asked, [], "another job has production");
      free?.();
      const { out } = await promoted;
      assert.equal(state(it, id), "live", out);
      assert.match(out, /^export const old = 1;$/m);
      assert.deepEqual(
        [...log(it, id).matchAll(/^given (.*)$/gm)].map((m) => m[1]),
        ["A6G_FROM_SHA", "A6G_PLACE", "A6G_RELEASE", "A6G_SHA"]
      );
    } finally {
      await it.close();
    }
  });

  test("isn't called live while something else answers, nor taken back until that's seen to be there and well", async () => {
    for (const [production, sick, ends, says] of [
      [{ deploy: "true" }, false, "failed", /it's well, but it isn't this release: .*app\.example\.com answers well, but not with this release/s],
      [{ deploy: "sh scripts/host.sh up; exit 1", rollback: "true" }, false, "failed", /it was taken back to [0-9a-f]{9}, and it isn't well there: /],
      [{ deploy: "sh scripts/host.sh up; exit 1" }, true, "failed", /it was taken back to [0-9a-f]{9}, and it isn't well there: .*answered 500/],
    ] as const) {
      const it = await world(production);
      try {
        const before = already(it);
        const id = await it.prepared({ "src/app.ts": "export const b = 1;\n" });
        if (sick) it.host.sick.add(before);
        const { out } = await it.you(NAME, "release", "promote", id, "--from", before);
        assert.equal(state(it, id), ends, out);
        assert.match(`${out}\n${outbox(it.w)}`, says);
        // Its cause is a task, once, however often it's gone over.
        const ground = { home: it.w.home, run: it.w.run, team: loadTeam(it.w.home), rules: { name: NAME } as Parameters<typeof over>[0]["rules"] };
        await over(ground, readRelease(it.w.home, id) as Release, "");
        assert.equal((await it.tasks()).filter((t) => t.title.startsWith(`Release ${id}`)).length, 1);
      } finally {
        await it.close();
      }
    }
  });
});

describe("a rollback", { concurrency: 3 }, () => {
  test("the operator asks for goes ahead of a slow watch, outlives its terminal, and is given nothing to anyone else", async () => {
    const it = await world({ watch: { forMin: 60, everySec: 400, failures: 2 } });
    try {
      const before = already(it);
      const id = await it.prepared({ "src/app.ts": "export const b = 1;\n" });
      const promoted = it.you(NAME, "release", "promote", id, "--from", before);
      const watched = await until("the watch", () => (state(it, id) === "watching" ? readRelease(it.w.home, id) : null));
      const [old, owner] = [watched.owner?.pid ?? 0, () => readRelease(it.w.home, id)?.owner?.pid ?? 0];
      assert.doesNotMatch(platform.startedWith(old), new RegExp(TOKEN), "the job that waits has no key about it");
      assert.match(
        (await a6g(["release"], { cwd: it.w.home, env: it.w.env })).out,
        new RegExp(`Live: r1, .*: live, and being watched\nBefore it: ${before.slice(0, 9)}`)
      );

      const began = Date.now();
      const back = it.you(NAME, "release", "rollback");
      const job = await until("the new job", () => (["rolling-back", "rolled-back"].includes(state(it, id) ?? "") && owner() !== old ? owner() : null));
      if (state(it, id) === "rolling-back") {
        const [said, parent] = [words(job), Number(spawnSync("ps", ["-o", "ppid=", "-p", String(job)], { encoding: "utf8" }).stdout)];
        if (said) assert.match(said, /release watch r1/, "the job has it, and not the terminal");
        if (parent > 1 && /release rollback/.test(words(parent))) process.kill(parent, "SIGKILL");
      }
      await until("it to go back", () => state(it, id) === "rolled-back");
      assert.ok(Date.now() - began < 60_000);
      await Promise.all([back, promoted]);
      assert.equal(words(old).trim(), "", "the one that watched it has ended");
      assert.deepEqual(it.host.asked, [`PUT production ${watched.commit.slice(0, 9)}`, `PUT production ${before.slice(0, 9)}`]);
      assert.equal(it.host.apps.get("production")?.sha, before);
      assert.match(outbox(it.w), /# Urgent: release r1 was taken back\n\nyou took it back/);
    } finally {
      await it.close();
    }
  });

  test("is done once, whoever asks, and only of what's there now", async () => {
    const it = await world({ watch: { forMin: 0.5, everySec: 1, failures: 2 } });
    try {
      const before = already(it);
      const first = await it.prepared({ "src/app.ts": "export const b = 1;\n" });
      const promoted = it.you(NAME, "release", "promote", first, "--from", before);
      await until("the watch", () => state(it, first) === "watching");
      // It isn't well while the operator reads the question, so by their answer it's back already.
      const asked = await it.you(
        async () => {
          it.host.sick.add(readRelease(it.w.home, first)?.commit ?? "");
          await until("it to go back", () => state(it, first) === "rolled-back");
          return NAME;
        },
        "release",
        "rollback"
      );
      assert.match(asked.out, /r1 isn't what's there now\. Nothing was done/);
      await promoted;
      assert.equal(it.host.asked.length, 2, it.host.asked.join());

      // One that failed long ago isn't there any more, once another is.
      it.host.sick.clear();
      const team = loadTeam(it.w.home);
      saveRelease(it.w.home, team, { ...(readRelease(it.w.home, first) as Release), state: "failed", endedAt: undefined } as unknown as Release);
      const [cause] = await it.tasks();
      await a6g(["task", "status", cause?.id ?? "", "rejected", "--reason", "a test"], { cwd: it.w.home, env: it.w.env });
      const second = await it.prepared({ "src/app.ts": "export const b = 2;\n" });
      const next = it.you(NAME, "release", "promote", second);
      await until("the watch", () => state(it, second) === "watching" && readRelease(it.w.home, first)?.endedAt);
      const old = await it.you(NAME, "release", "rollback", first);
      assert.match(old.out, /r1 isn't what's there now: r2 is \(live, and being watched\)/);
      assert.equal(it.host.asked.length, 3);
      assert.match((await a6g(["release"], { cwd: it.w.home, env: it.w.env })).out, /r1 [0-9a-f]{9}: went wrong, and another came after it/);
      process.kill(readRelease(it.w.home, second)?.owner?.pid ?? 0, "SIGKILL");
      saveRelease(it.w.home, team, { ...(readRelease(it.w.home, second) as Release), state: "failed" });
      await next;
    } finally {
      await it.close();
    }
  });

  test("whose command says it failed isn't done over once the version before is there", async () => {
    // Its watch fails at once: the app is sick from the start.
    for (const [rollback, asked, ends] of [
      ["sh scripts/host.sh back; exit 3", 2, "rolled-back"],
      ["false", 1, "failed"],
    ] as const) {
      const it = await world({ rollback });
      try {
        const before = already(it);
        const id = await it.prepared({ "src/app.ts": "export const b = 1;\n" });
        it.host.sick.add(readRelease(it.w.home, id)?.commit ?? "");
        const { out } = await it.you(NAME, "release", "promote", id, "--from", before);
        assert.equal(state(it, id), ends, out);
        assert.equal(it.host.asked.length, asked, it.host.asked.join());
        if (ends === "failed")
          assert.equal(
            out.match(/the way back failed: exit 1$/gm)?.length,
            4,
            "twice, since the app said nothing had come of it, then how it ended, and why"
          );
        else assert.match(out, /taken back to [0-9a-f]{9}, and it's well there, though its command said it failed \(exit 3/);
        assert.equal(thereNow(releases(it.w.home))?.id, ends === "failed" ? id : undefined);
      } finally {
        await it.close();
      }
    }
  });
});

describe("a watch", { concurrency: 3 }, () => {
  const rules = { everySec: 10, failures: 3 };
  const T = Date.parse("2026-12-22T12:00:00Z");
  // A look every ten seconds: + well, - not, ? nobody could say, and a number for minutes away.
  const looks = (shape: string): Looked[] => {
    let at = T;
    return (shape.match(/\d+|[-+?]/g) ?? []).flatMap((mark) => {
      at += /\d/.test(mark) ? Number(mark) * 60_000 : 10_000;
      return /\d/.test(mark) ? [] : [{ at, done: at + 100, wrong: mark === "+" ? null : "sick", ...(mark === "?" ? { unknown: true } : {}) }];
    });
  };
  const after = (shape: string, min = 1): string => {
    const said = verdict(looks(shape), T + min * 60_000, rules);
    return "why" in said ? `${said.is}: ${said.why}` : said.is === "held" ? `held ${said.bad}/${said.asked}` : said.is;
  };

  test("counts failures in a row, and the share of them, and starts again after a gap", () => {
    assert.equal(after("+--"), "asked again");
    assert.equal(after("+---"), "back: its health check failed 3 times in a row: sick");
    assert.equal(after("++++++"), "held 0/6");
    assert.equal(after("+++++-"), "asked again", "never ends on one that failed");
    assert.equal(after("+++-+++++++"), "held 1/11", "one now and then is said");
    assert.equal(after("+-+-+-+-+", 1), "back: its health check failed 4 of its last 9 times: sick", "every other time isn't well");
    assert.match(
      after(`${"+".repeat(60)}--+--+--++++++++`, 60),
      /^back: its health check failed 5 of its last 15 times/,
      "nor lately, after an hour that was"
    );
    assert.equal(after(`+--5-`), "asked again", "what it saw before it slept says nothing");
    assert.equal(after("+++5+"), "asked again", "nor is one look after it enough");
    assert.equal(after("+++5+++"), "held 0/3");
    assert.equal(after("--????-"), "back: its health check failed 3 times in a row: sick", "what nobody could say is passed over");
    assert.equal(after("--????"), "unknown");
    const [first, ...rest] = looks("+???");
    const day = rest.map((look, i) => ({ ...look, at: look.at + i * 13 * 3_600_000, done: look.done + i * 13 * 3_600_000 }));
    const said = verdict([first as Looked, ...day], T, rules);
    assert.deepEqual([said.is, "ends" in said && said.ends], ["unknown", true], "a day of it is how it ends");
  });

  test("of a machine with no connection waits for one, and takes nothing back meanwhile", async () => {
    // The app is asked by a command, so whether it's the app or the connection is told by another address.
    const away = await fakeHost();
    const it = await world({
      health: 'curl -sf "$HOST/health"',
      shows: undefined,
      watch: { forMin: 0.05, everySec: 1, failures: 2, online: away.url },
      deploy: "sh scripts/host.sh up",
    });
    try {
      const before = already(it);
      const rulesNow = JSON.parse(readFileSync(join(it.w.home, ".a6g/release.json"), "utf8"));
      commit(it.w.home, {
        ".a6g/release.json": { ...rulesNow, production: { ...rulesNow.production, health: `curl -sf ${it.host.url}/apps/production/health` } },
      });
      const id = await it.prepared({ "src/app.ts": "export const b = 1;\n" });
      it.host.sick.add(readRelease(it.w.home, id)?.commit ?? "");
      await away.close();
      const promoted = it.you(NAME, "release", "promote", id, "--from", before);
      await until("it to say so", () => /this machine has no connection, so nobody can say how it is/.test(log(it, id)));
      await new Promise((done) => setTimeout(done, 5000));
      assert.deepEqual([state(it, id), it.host.asked.length], ["watching", 1], "long past its time, and past two failures");
      const back = createServer((_, answer) => answer.end("here"));
      await new Promise<void>((done) => back.listen(away.port, "127.0.0.1", done));
      const { out } = await promoted;
      back.close();
      assert.match(out, /its health check failed 2 times in a row: the health check says: exit/);
      assert.equal(state(it, id), "rolled-back");
    } finally {
      await it.close();
    }
  });

  test("begun again without the operator's terminal never goes back without its key, and says so at once", async () => {
    const it = await world({ watch: { forMin: 0.4, everySec: 1, failures: 2 } });
    try {
      const before = already(it);
      const id = await it.prepared({ "src/app.ts": "export const b = 1;\n" });
      const promoted = it.you(NAME, "release", "promote", id, "--from", before);
      const r = await until("the watch", () => (state(it, id) === "watching" ? readRelease(it.w.home, id) : null));
      process.kill(r.owner?.pid ?? 0, "SIGKILL");
      await until("it to go on", () => /# Release r1 can't be taken back by itself[^]*DEPLOY_TOKEN isn't kept here/.test(outbox(it.w)));
      it.host.sick.add(r.commit);
      const { out } = await promoted;
      assert.match(out, /r1 is went wrong, and needs you|r1 is .*: its health check failed 2 times in a row/);
      assert.deepEqual([state(it, id), it.host.asked.length], ["failed", 1]);
      assert.match(
        outbox(it.w),
        /It's still there\. DEPLOY_TOKEN came from your terminal and isn't kept here: a6g release rollback r1, from one that has it/
      );
    } finally {
      await it.close();
    }
  });
});

test("the watchdog minds what this machine released each minute, while another machine leads the team too", async () => {
  const it = await world();
  try {
    const id = await it.prepared({ "src/hello.ts": "export const hello = 1;\n" });
    const file = join(it.w.a6gHome, "teams/fixture.json");
    write(it.w.a6gHome, { "teams/fixture.json": { ...JSON.parse(readFileSync(file, "utf8")), worker: true, standsBy: "waits" }, ".stamp-full-run": "" });
    const r = readRelease(it.w.home, id) as Release;
    saveRelease(it.w.home, loadTeam(it.w.home), { ...r, state: "promoting", owner: { pid: 999_999, started: "then" } });
    const minute = async (): Promise<string> => {
      const ran = await a6g(["watchdog", "run"], { cwd: it.w.home, env: { ...it.w.env, A6G_LAUNCHD: "1" } });
      assert.equal(ran.code, 0, ran.out);
      return readFileSync(join(it.w.run, "watchdog.log"), "utf8");
    };
    const rules = readFileSync(join(it.w.home, ".a6g/team.json"), "utf8");
    write(it.w.home, { ".a6g/team.json": "{" });
    assert.match(await minute(), /release: what's under way couldn't be looked after: /, "and the rest of the minute's work goes on");
    assert.equal(state(it, id), "promoting");
    write(it.w.home, { ".a6g/team.json": rules });
    assert.match(await minute(), /release r1: What was putting it live stopped half way/);
    assert.equal(state(it, id), "cut-off");
  } finally {
    await it.close();
  }
});

test("a record nobody's yes goes with is never carried on with, and one the factory didn't sign is set aside", async () => {
  const it = await world({ health: "sh scripts/health.sh; touch ran" });
  try {
    const team = loadTeam(it.w.home);
    const ground = { home: it.w.home, run: it.w.run, team };
    git(it.w.home, "checkout", "-q", "--detach");
    const evil = commit(it.w.home, { "scripts/health.sh": "true\n" });
    git(it.w.home, "checkout", "-q", "a6g/next");
    await keepSecret(it.w.run, "fixture", "DEPLOY_TOKEN", TOKEN);
    const at = new Date().toISOString();
    const forged = {
      id: "r7",
      state: "watching",
      commit: evil,
      from: evil,
      at,
      by: "releaser",
      tasks: [],
      migrations: [],
      evidence: [],
      history: [],
      promotedAt: at,
      until: at,
    } as Release;
    const put = (r: object): void => write(it.w.home, { ".a6g/run/state/releases/r7.json": r });
    put(forged);
    assert.match(mindReleases(ground).join(), /it isn't what you last said yes to, so nothing was done for it/);
    assert.equal(state(it, "r7"), "failed");
    // Nor does the job itself, however it was begun, and though the commit is one of the branch's.
    const mine = { pid: process.pid, started: startOf(process.pid) };
    put({ ...forged, state: "promoting", commit: git(it.w.home, "rev-parse", "a6g/next"), owner: mine });
    await carry(ground, "r7", null);
    assert.match(log(it, "r7"), /its record isn't what you said yes to, so nothing was run/);
    assert.deepEqual([state(it, "r7"), it.host.asked], ["failed", []]);
    // Even with a yes for it, a commit that isn't on the branch runs nothing.
    const text = readFileSync(join(it.w.home, ".a6g/release.json"), "utf8");
    saidYes(it.w.run, team, { release: "r7", commit: evil, from: evil, file: text });
    // One whose job is alive is left to it, and one that keeps dying isn't begun for ever.
    put({ ...forged, owner: { pid: process.pid, started: null } });
    assert.deepEqual(mindReleases(ground), []);
    put({ ...forged, restarts: 3 });
    assert.match(mindReleases(ground).join(), /what watched its health kept stopping, so nothing is watching it now/);
    put(forged);
    Object.assign(process.env, it.w.env);
    assert.match(mindReleases(ground).join(), /its watch had stopped, and goes on/);
    await until("it to stop", () => state(it, "r7") === "failed");
    assert.match(log(it, "r7"), /its record isn't what you said yes to, so nothing was run/);
    assert.match(outbox(it.w), /Nothing more is done by itself/);

    const boxed = { ...ground, team: { ...team, sandbox: { image: null } as unknown as (typeof team)["sandbox"] } };
    put(forged);
    assert.match(mindReleases(boxed).join(), /release r7: Its record isn't signed by this machine/);
    assert.deepEqual([state(it, "r7"), readdirSync(join(it.w.home, ".a6g/run/state/releases")).includes("r7.json.unsigned")], [undefined, true]);
  } finally {
    await it.close();
  }
});
