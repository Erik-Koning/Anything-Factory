import { a6g, baseTeam, git, makeRepo, ROOT, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { join } from "node:path";
import { describe, test } from "node:test";
import { acquire, acquireSlot, OVERRAN, TIMED_OUT, withLock } from "../lib/lock.ts";
import { runner } from "../lib/runner.ts";
import { AGENT_MARKERS, teamEnv } from "../lib/util.ts";

describe("lock", { concurrency: true }, () => {
  test("one slot: the second holder waits for the first", async () => {
    const home = tmp();
    const first = await acquire(home, "merge", { slots: 1, waitMin: 1 });
    assert.ok(first);
    const started = Date.now();
    setTimeout(first, 300);
    const second = await acquire(home, "merge", { slots: 1, waitMin: 1 });
    assert.ok(second);
    assert.ok(Date.now() - started >= 250, "it waited");
    second();
  });

  test("two slots hold two at once", async () => {
    const home = tmp();
    const a = await acquire(home, "gate", { slots: 2, waitMin: 0.01 });
    const b = await acquire(home, "gate", { slots: 2, waitMin: 0.01 });
    assert.ok(a && b);
    a();
    b();
  });

  test("those who wait go in the order they came, and the first ones before them", async () => {
    const home = tmp();
    const held = await acquire(home, "merge", { slots: 1, waitMin: 1 });
    const went: string[] = [];
    const wait = async (name: string, first = false): Promise<void> => {
      const release = await acquire(home, "merge", { slots: 1, waitMin: 2, holder: name, first });
      went.push(name);
      release?.();
    };
    const all: Promise<void>[] = [];
    for (const name of ["a", "b", "c"]) all.push(wait(name));
    all.push(wait("urgent", true));
    // Everyone has looked once and found it held, each at a moment of its own from here on.
    await new Promise((done) => setTimeout(done, 300));
    held?.();
    await Promise.all(all);
    assert.deepEqual(went, ["urgent", "a", "b", "c"]);
    assert.deepEqual(readdirSync(join(home, ".a6g/run/locks/merge/line")), [], "nobody is left standing in it");
  });

  test("a line that moves drops nobody: the limit is how long one holder keeps the slot, not how long the line is", async () => {
    const slot = join(tmp(), "merge", "slot-0");
    const line = join(slot, "..", "line");
    const wait = (moving: boolean) => acquireSlot([slot], { waitMin: 0.015, pollMs: 20, line, moving });
    // Three in turn hold it for 0.6 s each, and the limit is 0.9 s: longer than any of them, and shorter than all.
    const held = async (): Promise<void> => {
      const release = await acquireSlot([slot], { waitMin: 1, pollMs: 5, line, first: true });
      assert.ok(release);
      await new Promise((done) => setTimeout(done, 600));
      release();
    };
    const turns = Promise.all([held(), held(), held()]);
    await new Promise((done) => setTimeout(done, 50));
    const [kept, dropped] = await Promise.all([wait(true), wait(false)]);
    assert.equal(dropped, null, "without it the wait is over, whoever moved on");
    assert.ok(kept, "it kept its place");
    await turns;
    // One that never lets go still ends the wait.
    const started = Date.now();
    assert.equal(await wait(true), null);
    assert.ok(Date.now() - started >= 850);
    kept();
  });

  test("one that stands in the line again keeps the place it came to", async () => {
    const home = tmp();
    const held = await acquire(home, "merge", { slots: 1, waitMin: 1 });
    const came = Date.now();
    const went: string[] = [];
    const wait = async (name: string, since?: number): Promise<void> => {
      const release = await acquire(home, "merge", { slots: 1, waitMin: 2, holder: name, first: true, since });
      went.push(name);
      release?.();
    };
    await new Promise((done) => setTimeout(done, 20));
    const all = [wait("came later")];
    await new Promise((done) => setTimeout(done, 20));
    all.push(wait("here before", came));
    await new Promise((done) => setTimeout(done, 200));
    held?.();
    await Promise.all(all);
    assert.deepEqual(went, ["here before", "came later"]);
  });

  test("one that died or stopped looking holds nobody up, and with slots to spare nobody waits for the one ahead", async () => {
    const home = tmp();
    const line = join(home, ".a6g/run/locks/gate/line");
    mkdirSync(line, { recursive: true });
    const dead = spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" }).stdout.trim();
    const early = (pid: number | string, name: string): string => join(line, `0-00000000000001-000000-${pid}-${name}`);
    writeFileSync(early(dead, "died"), "");
    writeFileSync(early(process.pid, "stopped"), "");
    const long = new Date(Date.now() - 60_000);
    utimesSync(early(process.pid, "stopped"), long, long);
    const one = await acquire(home, "gate", { slots: 1, waitMin: 0.01 });
    assert.ok(one, "neither of them is waiting");
    one();
    // Someone who is waiting, ahead of this one: the only slot is theirs to take, and of two there's one left over.
    writeFileSync(early(process.pid, "waiting"), "");
    assert.equal(await acquire(home, "gate", { slots: 1, waitMin: 0.01 }), null);
    const spare = await acquire(home, "gate", { slots: 2, waitMin: 0.01 });
    assert.ok(spare);
    spare();
  });

  test("a slot whose holder died is taken over", async () => {
    const home = tmp();
    const dead = spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" }).stdout.trim();
    mkdirSync(join(home, ".a6g/run/locks/app/slot-0"), { recursive: true });
    writeFileSync(join(home, ".a6g/run/locks/app/slot-0/pid"), dead);
    const started = Date.now();
    const release = await acquire(home, "app", { slots: 1, waitMin: 0.01 });
    assert.ok(release);
    assert.ok(Date.now() - started < 1000, "without waiting");
    release();
  });

  test("no slot in time: null, and withLock reports TIMED_OUT", async () => {
    const home = tmp();
    const held = await acquire(home, "journeys", { slots: 1, waitMin: 1 });
    assert.equal(await acquire(home, "journeys", { slots: 1, waitMin: 0.01 }), null);
    const error = console.error;
    console.error = () => {};
    try {
      assert.equal(await withLock(home, "journeys", ["true"], { slots: 1, waitMin: 0.01 }), TIMED_OUT);
    } finally {
      console.error = error;
    }
    held?.();
    assert.equal(await withLock(home, "journeys", ["sh", "-c", "exit 3"], { slots: 1, waitMin: 0.01, stdio: "ignore" }), 3, "the command's own exit code");
  });

  // Next.js 16.4 stops `next dev` and `next build` once under an agent; a team's app and scripts aren't one.
  test("a team's own command runs without the variables that say an agent started it", async () => {
    const markers = { CLAUDECODE: "1", CLAUDE_CODE: "1", AI_AGENT: "claude-code_2-1-311_agent", CURSOR_AGENT: "1" };
    const env = teamEnv({ ...markers, AFTER: "abc" });
    for (const name of AGENT_MARKERS) assert.equal(env[name], undefined, name);
    assert.equal(env["AFTER"], "abc", "what the caller adds stays");
    assert.equal(env["PATH"], process.env["PATH"], "and so does the rest");

    // withLock runs the team's command so, whatever its caller has or passes.
    const home = tmp();
    let out = "";
    const status = await withLock(home, "app", ["sh", "-c", 'echo "agent=[${CLAUDECODE-}${CLAUDE_CODE-}${AI_AGENT-}${CURSOR_AGENT-}] after=$AFTER"'], {
      env: { ...markers, AFTER: "abc" },
      stdio: ["ignore", "pipe", "pipe"],
      onOutput: (chunk) => (out += chunk),
    });
    assert.equal(status, 0, out);
    assert.equal(out.trim(), "agent=[] after=abc");
  });
});

describe("a gate that never ends", () => {
  test("is ended at its time limit with all it started, says that it ran out of time, and frees its place", async () => {
    const home = makeRepo(baseTeam({ gate: { full: "sh hangs.sh", concurrency: 1, timeLimit: "0.05m" } }));
    const started = join(home, "started");
    // Heeds no request to stop, nor does what it started.
    writeFileSync(
      join(home, "hangs.sh"),
      `trap "" TERM\nsh -c 'trap "" TERM; echo $$ > ${started}; while :; do sleep 0.1; done' &\nwait\nwait\nwhile :; do sleep 0.1; done\n`
    );
    const at = Date.now();
    const ran = await a6g(["gate"], { cwd: home, env: { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: "builder", A6G_RUN: `${home}-run` } });
    assert.ok(Date.now() - at < 60_000, "it didn't hang");
    assert.equal(ran.code, OVERRAN, ran.out);
    assert.match(ran.out, /gate: it wasn't done after 0\.05 minutes.*gate\.timeLimit.*ran out of time, which isn't a check that failed/);
    const pid = Number(readFileSync(started, "utf8"));
    assert.throws(() => process.kill(pid, 0), "what it started is gone too");
    const next = await acquire(home, "gate", { slots: 1, waitMin: 0.01 });
    assert.ok(next, "the next gate can start");
    next();
  });

  test("says that it's still at it on the way; one that ends in time ends as it did", async () => {
    const home = tmp();
    const said: string[] = [];
    const error = console.error;
    console.error = (text: string) => said.push(text);
    try {
      const limit = { min: 1, sayMin: 0.005 };
      assert.equal(await withLock(home, "gate", ["sh", "-c", "sleep 1; exit 3"], { slots: 1, stdio: "ignore", limit }), 3);
    } finally {
      console.error = error;
    }
    assert.match(said[0] ?? "", /^gate: still running after 0\.\d+ min; it's ended if it isn't done in 1$/);
  });
});

describe("a6g env use", () => {
  const as = (home: string) => ({ cwd: home, env: { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: "tester", A6G_RUN: `${home}-run` } });
  const use = (home: string, ...args: string[]) => a6g(["env", "use", ...args], as(home));

  test("holds the team's app for its command, waits no longer than --wait-min, and ends a command past --max-min with all it started", async () => {
    const home = makeRepo();
    const ran = await use(home, "--", "sh", "-c", "echo held=$A6G_APP_LOCK as=$A6G_NAMESPACE");
    assert.equal(ran.code, 0, ran.out);
    assert.match(ran.out, /held=held as=tester/);
    assert.equal((await use(home, "--", "sh", "-c", "exit 3")).code, 3, "the command's own exit code");

    // The app is busy (a merge restarting it): it waits as long as it was told, and says so.
    const held = await acquire(home, "app", { slots: 1, waitMin: 1, holder: "a merge restarting it" });
    assert.ok(held);
    const busy = await use(home, "--wait-min", "0.01", "--", "sh", "-c", "echo ran");
    held();
    assert.equal(busy.code, TIMED_OUT, busy.out);
    assert.match(busy.out, /env use: the team's app stayed busy for 0\.01 minutes \(a merge restarting it, or another run\); try again/);
    assert.doesNotMatch(busy.out, /^ran$/m);

    // A command that hangs doesn't hold the app for good: past --max-min it's ended, with what it started.
    const pidFile = join(tmp(), "pid");
    const over = await use(home, "--max-min", "0.02", "--", "sh", "-c", `sleep 60 & echo $! > ${pidFile}; wait`);
    assert.equal(over.code, 124, over.out);
    assert.match(over.out, /env use: the command held the team's app for 0\.02 minutes \(--max-min\) and was ended, with everything it started\./);
    const started = Number(readFileSync(pidFile, "utf8"));
    const alive = (): boolean => {
      try {
        process.kill(started, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 50 && alive(); i++) await new Promise((next) => setTimeout(next, 100));
    assert.ok(!alive(), "what the command started is gone too");
    const free = await acquire(home, "app", { slots: 1, waitMin: 0.01 });
    assert.ok(free, "and the app is free again");
    free();

    // Nothing holds the app for longer than two hours, whatever it says.
    const much = await use(home, "--max-min", "121", "--", "true");
    assert.equal(much.code, 2);
    assert.match(much.out, /env use: --max-min 121 is more than the 120 minutes anything may hold the team's app/);
    assert.match((await use(home, "--max-min", "soon", "--", "true")).out, /env use: not a duration: soon/);
  });

  test("runs its command without the variables that say an agent started it", async () => {
    const home = makeRepo();
    const agent = { ...as(home).env, CLAUDECODE: "1", CLAUDE_CODE: "1", AI_AGENT: "claude-code", KEPT: "yes" };
    const ran = await a6g(["env", "use", "--", "sh", "-c", 'echo "agent=[${CLAUDECODE-}${CLAUDE_CODE-}${AI_AGENT-}] kept=$KEPT held=$A6G_APP_LOCK"'], {
      cwd: home,
      env: agent,
    });
    assert.equal(ran.code, 0, ran.out);
    assert.match(ran.out, /^agent=\[\] kept=yes held=held$/m);
  });
});

describe("a6g env", () => {
  test("starting or stopping the app waits for whoever holds it, and holds it while it runs; status never waits", async () => {
    const home = makeRepo(baseTeam({ environment: { script: "sh .a6g/adapters/env.sh" } }), {
      ".a6g/adapters/env.sh": 'mkdir -p .a6g/run && echo "$1 held=$A6G_APP_LOCK" >> .a6g/run/env-calls\n',
    });
    const asPlanner = { cwd: home, env: { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: "planner", A6G_RUN: `${home}-run` } };
    const file = join(home, ".a6g/run/env-calls");
    const calls = (): string => (existsSync(file) ? readFileSync(file, "utf8") : "");

    // A check after merges holds the app: a restart waits for it, and status doesn't.
    const held = await acquire(home, "app", { slots: 1, waitMin: 1, holder: "the merge queue's check" });
    assert.ok(held);
    const restart = a6g(["env", "restart"], asPlanner);
    const status = await a6g(["env", "status"], asPlanner);
    assert.equal(status.code, 0, status.out);
    await new Promise((next) => setTimeout(next, 1500));
    assert.equal(calls(), "status held=\n", "the restart waits for the check");
    held();
    const restarted = await restart;
    assert.equal(restarted.code, 0, restarted.out);
    assert.match(restarted.out, /waiting for a app slot/);
    assert.equal(calls(), "status held=\nrestart held=held\n", "and holds the app while it runs");

    // Inside something that holds the app (an after-merge command), it doesn't wait for itself.
    const merge = await acquire(home, "app", { slots: 1, waitMin: 1, holder: "a merge restarting it" });
    const inside = await a6g(["env", "up"], { ...asPlanner, env: { ...asPlanner.env, A6G_APP_LOCK: "held" } });
    merge?.();
    assert.equal(inside.code, 0, inside.out);
    assert.match(calls(), /up held=held\n$/);
  });

  test("an app that isn't the team's, on the port its own would answer on, is refused by name; one its restart left running is said", async () => {
    const serve = async (cwd: string) => {
      const words = `require("node:http").createServer((_, r) => r.end("old")).listen(Number(process.argv[1] ?? 0), "127.0.0.1", function () { console.log(this.address().port); })`;
      const child = spawn(process.execPath, ["-e", words], { cwd, stdio: ["ignore", "pipe", "ignore"] });
      const port = Number(await new Promise<string>((done) => child.stdout.once("data", (chunk) => done(String(chunk)))));
      return { child, port, pid: child.pid ?? 0 };
    };
    const team = (home: string, health: string) => {
      write(home, { ".a6g/team.json": { ...baseTeam({ environment: { script: "sh env.sh", health: [health] } }) }, "env.sh": 'echo "ran $1"\n' });
      return (sub: string) =>
        a6g(["env", sub], { cwd: home, env: { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: "planner", A6G_RUN: `${home}-run` } });
    };
    const other = makeRepo();
    const home = makeRepo();
    const left = await serve(other);
    const own = await serve(home);
    try {
      const env = team(home, `http://localhost:${left.port}/`);
      for (const sub of ["up", "restart", "reset"]) {
        const ran = await env(sub);
        assert.equal(ran.code, 2, ran.out);
        assert.doesNotMatch(ran.out, /ran /, "the team's script wasn't run");
        assert.ok(ran.out.includes(`(process ${left.pid}, from ${other}`), ran.out);
        assert.match(ran.out, new RegExp(`port ${left.port} is answered by node .*isn't this team's app.*kill ${left.pid}`));
      }
      assert.match((await env("down")).out, /ran down/);
      // The team's own, already up, is the script's to say. One that a restart leaves as it was is what it was.
      const mine = team(home, `http://127.0.0.1:${own.port}/`);
      const up = await mine("up");
      assert.equal(up.code, 0, up.out);
      assert.doesNotMatch(up.out, /process/);
      const again = await mine("restart");
      assert.equal(again.code, 0, again.out);
      assert.match(again.out, new RegExp(`port ${own.port} is still answered by .*process ${own.pid}.*from before the restart.*kill ${own.pid}`));
      // A team may serve its app from a worktree of its own, beside its checkout; one of a member's is a branch's.
      const beside = join(tmp(), "served");
      const members = join(runner.worktrees(home), "a6g-b1");
      for (const [tree, branch, code] of [
        [beside, "served", 0],
        [members, "a6g/b1-x", 2],
      ] as const) {
        git(home, "worktree", "add", "-q", "-b", branch, tree);
        const its = await serve(tree);
        try {
          for (const sub of ["up", "restart", "reset"]) {
            const ran = await team(home, `http://localhost:${its.port}/`)(sub);
            assert.equal(ran.code, code, ran.out);
            assert.equal(ran.out.includes(`ran ${sub}`), code === 0, ran.out);
          }
        } finally {
          its.child.kill();
        }
      }
      // An address by name goes through a proxy, whose folder says nothing of the app behind it.
      assert.equal((await team(home, `any:http://app.localhost:${left.port}/`)("up")).code, 0);
    } finally {
      left.child.kill();
      own.child.kill();
    }
  });

  test("the env adapter ends all that its app started, and doesn't take another program's answer for its app", async () => {
    const home = makeRepo();
    const port = await new Promise<number>((done) => {
      const server = createServer().listen(0, "127.0.0.1", () => {
        const { port } = server.address() as AddressInfo;
        server.close(() => done(port));
      });
    });
    // As npm does: what's started starts another, and that one listens.
    const filled = readFileSync(join(ROOT, "templates/team/adapters/env.sh"), "utf8")
      .replace("{{PORT}}", String(port))
      .replace("{{INSTALL}}", ":")
      .replace("{{SERVE}}", "sh run.sh");
    write(home, {
      ".a6g/adapters/env.sh": filled,
      "run.sh": "node server.js\necho ended\n",
      "server.js": 'require("node:http").createServer((_, r) => r.end(String(process.pid))).listen(process.env.PORT, "127.0.0.1");\n',
    });
    const env = (sub: string) => {
      const ran = spawnSync("bash", [".a6g/adapters/env.sh", sub], { cwd: home, encoding: "utf8" });
      return { code: ran.status, out: `${ran.stdout}${ran.stderr}` };
    };
    const who = async (): Promise<number> => Number(await (await fetch(`http://127.0.0.1:${port}/`)).text());
    let left = 0;
    try {
      assert.match(env("up").out, /env: app up at/);
      const first = await who();
      assert.match(env("up").out, /already up/);
      const again = env("restart");
      assert.equal(again.code, 0, again.out);
      left = await who();
      assert.notEqual(left, first, "a restart starts another one");
      // What it started last is forgotten, as after a crash, and still answers.
      rmSync(join(home, ".a6g/run/env/app.pid"));
      const up = env("up");
      assert.equal(up.code, 1, up.out);
      assert.match(up.out, /another program answers at .*so the app wasn't started/);
    } finally {
      if (left) process.kill(left);
      env("down");
    }
  });

  test("the env adapter runs without the variables that say an agent started it, under the app lock or not", async () => {
    const home = makeRepo(baseTeam({ environment: { script: "sh .a6g/adapters/env.sh" } }), {
      ".a6g/adapters/env.sh": 'echo "$1 agent=[${CLAUDECODE-}${CLAUDE_CODE-}${AI_AGENT-}]"\n',
    });
    const env = {
      A6G_HOME_DIR: home,
      A6G_TEAM: "fixture",
      A6G_ROLE: "planner",
      A6G_RUN: `${home}-run`,
      CLAUDECODE: "1",
      CLAUDE_CODE: "1",
      AI_AGENT: "claude-code",
    };
    const restart = await a6g(["env", "restart"], { cwd: home, env });
    assert.equal(restart.code, 0, restart.out);
    assert.match(restart.out, /^restart agent=\[\]$/m);
    const status = await a6g(["env", "status"], { cwd: home, env });
    assert.match(status.out, /^status agent=\[\]$/m);
  });
});
