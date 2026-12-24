// What code runs by itself for a team with its members in containers: a step of the team's own runs in one, and nothing
// that would run a branch's code on this machine with the network open is run at all. The containers are a stand-in's
// (test/fake-box.mjs).
import { a6g, baseTeam, commit, fakeKeychain, git, makeRepo, tmp } from "./helpers.ts";
import { fakeBoxes, member, telltale } from "./member.ts";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { bringDown, bringUp } from "../lib/branch-env.ts";
import { type LoadedTeam, loadTeam, MEMBER_COMMAND_MIN, normalize, type RawTeam } from "../lib/config.ts";
import { MEMBER_HOLD, withLock } from "../lib/lock.ts";
import { putUp, takeDown } from "../lib/release/preview-jobs.ts";
import { previewRules, releaseLayer } from "../lib/release/layer.ts";
import { type Preview, previewsUp, writePreview } from "../lib/release/previews.ts";
import { type Fault, saveFault, tryTest } from "../lib/release/faults.ts";
import { linkPackages, runStep, withCopy } from "../lib/steps.ts";

fakeKeychain();
const boxes = fakeBoxes();
let n = 0;
function repo(more: RawTeam = {}, files: Record<string, unknown> = {}): { home: string; run: string; team: LoadedTeam } {
  const name = `boxed-steps-${process.pid}-${++n}`;
  const home = makeRepo(baseTeam({ name, board: "tasks", sandbox: true, ...more }), files);
  const run = join(process.env.A6G_HOME as string, "runs", name);
  boxes.made(run);
  return { home, run, team: loadTeam(home, { strict: false }) };
}
// A branch that brings hooks where the repository keeps them; what they'd write, had one run here.
function hooked(home: string, hooks: string[]): { tip: string; ran: () => string } {
  const log = join(tmp("ran-"), "log");
  writeFileSync(log, "");
  git(home, "checkout", "-q", "-b", "a6g/b1-x");
  mkdirSync(join(home, ".husky"), { recursive: true });
  for (const hook of hooks) writeFileSync(join(home, ".husky", hook), telltale(log, hook), { mode: 0o755 });
  const tip = commit(home, {}, "hooks");
  git(home, "checkout", "-q", "a6g/next");
  git(home, "config", "core.hooksPath", ".husky");
  return { tip, ran: () => readFileSync(log, "utf8") };
}
const step = (run: string, over = {}) => ({ run, gives: "note" as const, timeLimitMin: 1, network: [] as string[], ...over });

describe("a step of a team with its members in containers", () => {
  test("runs in one, on its commit, with the integration branch's own script, and what it lists as its only way out", async () => {
    // What the team's members may reach, a host and the app's own port, isn't what the step may.
    const { home, run, team } = repo(
      { hosts: ["other.example.com"], environment: { health: ["http://localhost:3000"] } },
      { "check.sh": 'echo "the team\'s, in $IN_A_BOX: $(cat src/app.ts) $A6G_TASK"\n' }
    );
    git(home, "checkout", "-q", "-b", "a6g/b1-x");
    const sha = commit(home, { "check.sh": "echo the branch\'s own\n", "src/app.ts": "the branch\n" });
    git(home, "checkout", "-q", "a6g/next");
    boxes.asks([
      { path: "/connect", question: { host: "other.example.com", port: 443 } },
      { path: "/connect", question: { host: "api.example.com", port: 80 } },
      { path: "/port", question: { port: 3000 } },
    ]);
    const on = { sha, trusted: "a6g/next", env: { A6G_TASK: "7" } };
    const ran = await runStep(home, step("sh check.sh; exit 3", { network: ["api.example.com"] }), { ...on, place: { run, team } });
    assert.match(ran.out, /^the team's, in a6g-boxed-steps-\S+: the branch 7\n$/);
    assert.deepEqual([ran.code, ran.timedOut, ran.why], [3, false, undefined]);
    const answers = boxes.answers();
    boxes.asks([]);
    const about = (host: string): string => answers.find((a) => (a.question as { host?: string }).host === host)?.said ?? "";
    assert.match(about("other.example.com"), /isn't one of the hosts/);
    assert.match(about("api.example.com"), /only port 443/);
    assert.match(answers.find((a) => (a.question as { port: number }).port === 3000)?.said ?? "", /isn't one this team's members may reach/);
    assert.deepEqual(readdirSync(join(home, ".a6g/run/steps")), [], "nothing of it is left");
    assert.doesNotMatch(git(home, "worktree", "list"), /steps/);
    // Whoever calls it: a caller that doesn't say which team it is has it read.
    process.env.A6G_RUN = run;
    const unsaid = await runStep(home, step("echo in $IN_A_BOX"), { sha });
    delete process.env.A6G_RUN;
    assert.match(unsaid.out, /^in a6g-boxed-steps-/);
  });
  test("none of the hooks its commit brings runs here as its files are put out", async () => {
    const { home, run, team } = repo();
    const { tip, ran } = hooked(home, ["post-checkout", "post-index-change", "reference-transaction"]);
    const { code } = await runStep(home, step("exit 4"), { sha: tip, place: { run, team } });
    assert.deepEqual([code, ran()], [4, ""]);
    // They'd run, for a git that's told nothing.
    git(home, "worktree", "add", "-q", "--detach", join(tmp(), "wt"), tip);
    assert.match(ran(), /reference-transaction ran/);
  });
  test("is ended at its time, and isn't run at all where no container can be made", async () => {
    const { home, run, team } = repo();
    const sha = git(home, "rev-parse", "HEAD");
    const place = { run, team };
    const long = await runStep(home, step("echo begun; sleep 60", { timeLimitMin: 0.05 }), { sha, place });
    assert.deepEqual([long.timedOut, long.code], [true, null]);
    const none = await runStep(home, step("echo ran"), { sha, place: { run: tmp("a6g-run-"), team } });
    assert.match(none.why ?? "", /its container didn't start \(the members' image isn't made yet/);
    assert.equal(none.out, "");
  });
  test("a test a responder brings runs in one too, and is never written through a link of the repository's", async () => {
    const { home, run, team } = repo();
    const outside = tmp("operators-");
    mkdirSync(join(home, "test"), { recursive: true });
    symlinkSync(outside, join(home, "test/out"));
    commit(home, {}, "a link");
    const f = { id: "f1", commit: null } as Fault;
    const brought = (path: string) => ({ path, test: "the test\n", run: `echo "in $IN_A_BOX"; cat ${path}; exit 1`, says: "in a6g-boxed" });
    const there = await tryTest({ home, run, team }, f, brought("test/x.test.ts"));
    // The command says so without the test too, which is how it's known to have run in there.
    assert.match("why" in there ? there.why : "", /says "in a6g-boxed" without your test too/);
    const { sandbox: _, ...off } = team;
    for (const each of [team, { ...off, sandbox: null }]) {
      const linked = await tryTest({ home, run, team: each }, f, brought("test/out/x.test.ts"));
      assert.match("why" in linked ? linked.why : "", /test\/out\/x\.test\.ts leads out of the repository/);
    }
    assert.deepEqual(readdirSync(outside), []);
  });
  test("the packages it's given are the checkout's, whatever the commit has in their place", () => {
    const home = makeRepo(baseTeam(), { "package.json": { name: "x" }, "node_modules/tool/index.js": "" });
    const copy = tmp("copy-");
    writeFileSync(join(copy, "package.json"), "{}");
    symlinkSync("/nowhere/at/all", join(copy, "node_modules"));
    assert.deepEqual(linkPackages(home, copy), []);
  });
  test("its scratch folder is its own, where the commit brought a link by that name", async () => {
    const home = makeRepo(baseTeam());
    symlinkSync("/nowhere/at/all", join(home, ".tmp"));
    commit(home, {}, "a link");
    const at = { sha: git(home, "rev-parse", "HEAD"), trusted: null, programs: [] };
    await withCopy(home, at, (copy) => {
      assert.ok(typeof copy === "string" && lstatSync(join(copy, ".tmp")).isDirectory());
      return Promise.resolve();
    });
  });
});

describe("previews, and members in containers", () => {
  const RELEASE = {
    preview: { make: 'echo made > "$HOME/made"; echo https://x.example.com', remove: "sh down.sh", url: "https://{preview}.example.com", secrets: [] },
  };
  test("both on is refused as team.json loads, and by a6g check and doctor", async () => {
    const both = { policies: { previews: "allow" } };
    const said = /policies\.previews: with the sandbox on there are no previews: one is made by running a branch's code on this machine/;
    assert.match(normalize(baseTeam({ board: "tasks", sandbox: true, ...both }), "/x").problems.join("\n"), said);
    assert.doesNotMatch(normalize(baseTeam({ board: "tasks", ...both }), "/x").problems.join("\n"), /no previews/);
    const { home, run, team } = repo(both, { ".a6g/release.json": RELEASE });
    assert.match((await a6g(["check"], { cwd: home })).out, said);
    mkdirSync(join(process.env.A6G_HOME as string, "teams"), { recursive: true });
    const entry = { team: team.name, title: "x", home, run, version: "0.0.0" };
    writeFileSync(join(process.env.A6G_HOME as string, "teams", `${team.name}.json`), JSON.stringify(entry));
    assert.match((await a6g(["doctor"], { cwd: home })).out, said);
    const { out } = await a6g(["release"], { cwd: home });
    assert.match(out, /Previews: with the sandbox on there are no previews/);
    assert.doesNotMatch(out, /unlock them/);
  });
  test("so none is wanted, none is made, and one from before is taken down with what's merged", async () => {
    const { home, run, team } = repo(
      { policies: { previews: "allow" } },
      // By the script that's merged, in what's merged: the branch's commit has a package.json.
      { ".a6g/release.json": { preview: { ...RELEASE.preview, remove: "sh ./down.sh && test ! -e package.json" } }, "down.sh": "exit 0\n" }
    );
    assert.equal(previewRules(home, team), null);
    assert.notEqual(previewRules(home, { ...team, sandbox: null }), null, "it's the containers that are in the way");
    assert.equal(releaseLayer(home, team), null);
    git(home, "checkout", "-q", "-b", "a6g/b1-x");
    const mark = join(tmp("ran-"), "mark");
    const sha = commit(home, { "down.sh": telltale(mark, "the branch's"), "package.json": "{}" });
    git(home, "checkout", "-q", "a6g/next");
    const rules = { ...previewRules(home, { ...team, sandbox: null }), secrets: [], timeLimitMin: 1, health: "/", shows: null } as never;
    const what = { name: "x-abcde", branch: "a6g/b1-x", task: null, cycle: null, sha };
    const up = await putUp({ home, run, team }, rules, null, what);
    assert.match("why" in up ? up.why : "", /with the sandbox on there are no previews/);
    assert.deepEqual(previewsUp(home), []);
    const one: Preview = {
      ...what,
      url: null,
      state: "up",
      at: new Date().toISOString(),
      rules: git(home, "rev-parse", "HEAD"),
    };
    writePreview(home, team, one);
    assert.ok(releaseLayer(home, team)?.["handoffs"], "what's up still comes down");
    const down = await takeDown({ home, run, team }, null, "x-abcde");
    if (process.platform === "darwin") assert.deepEqual(down, { ok: true, said: "taken down" });
    assert.ok(!existsSync(mark));
  });
});

test("a merge of a team with its members in containers runs none of the hooks a branch brings", async () => {
  const { home } = repo({ gate: { full: 'test -n "$IN_A_BOX"' } });
  const { tip, ran } = hooked(home, ["post-checkout", "pre-merge-commit", "commit-msg", "post-merge", "reference-transaction"]);
  const approved = await a6g(["verdict", "review", "a6g/b1-x", "approve", "--sha", tip, "--risk", "low", "--note", "ok"], { cwd: home });
  assert.equal(approved.code, 0, approved.out);
  const merged = await a6g(["merge", "a6g/b1-x"], { cwd: home });
  assert.equal(merged.code, 0, merged.out);
  assert.equal(ran(), "");
});

test("a branch's migrations run in a container too, and here only without", async () => {
  for (const sandbox of [true, false]) {
    const database = { engine: "sqlite", snapshot: "dev.sqlite", data: "made-up", file: "app.sqlite" };
    const environment = { perBranch: { database, migrate: 'echo "in [$IN_A_BOX]" > where; mkdir -p out; cp where out/' } };
    const { home, run, team } = repo({ sandbox, environment } as RawTeam);
    execFileSync("sqlite3", [join(home, "dev.sqlite"), "create table people (a)"]);
    commit(home, {}, "The snapshot");
    git(home, "checkout", "-q", "-b", "a6g/b1-x");
    commit(home, { "src/app.ts": "the branch\n" });
    git(home, "checkout", "-q", "a6g/next");
    const place = { home, run, team: loadTeam(home) };
    await bringUp(place, "a6g/b1-x");
    const [env] = readdirSync(join(run, "envs"));
    const where = readFileSync(join(run, "envs", env as string, "tree/out/where"), "utf8");
    assert.match(where, sandbox ? /^in \[a6g-boxed-steps-/ : /^in \[\]$/m);
    await bringDown(place, "a6g/b1-x");
    assert.equal(team.sandbox !== null, sandbox);
  }
});

test("a responder's test is run in a container when it's brought from one", async () => {
  const release = {
    production: { deploy: "true", rollback: "true", name: "x.example.com", health: "https://x.example.com/", shows: "https://x.example.com/version" },
  };
  const roles = { planner: {}, builder: { limit: 1 }, responder: { limit: 1 } };
  const m = await member({ roles } as RawTeam, { ".a6g/release.json": release }, { role: "responder" });
  try {
    boxes.made(m.run);
    const at = new Date().toISOString();
    const about = { key: "k", kind: "error", state: "new", title: "It fails", place: "", body: "", release: null, commit: null, task: null } as const;
    saveFault(m.home, { id: "f1", ...about, count: 1, first: at, last: at });
    const argv = ["release", "fault", "f1", "reproduced", "--test-file", "x.test.ts", "--test-path", "test/x.test.ts"];
    const run = ["--run", 'echo "in [$IN_A_BOX]"; test -e test/x.test.ts && echo "it is there"; exit 1', "--says", "it is there"];
    const files = { "--test-file": Buffer.from("// shows it\n").toString("base64") };
    const { code, said, out } = await m.ask({ op: "a6g", argv: [...argv, ...run], cwd: m.wt, files });
    assert.deepEqual([code, said], [0, ""], out);
    assert.ok(
      boxes.asked().some((words) => words[0] === "exec" && words.join(" ").includes("it is there")),
      "in there, and not here"
    );
  } finally {
    m.end();
  }
});

test("a member holds a lock of the team's no longer than a command of its may take, whether it lets go or not", { timeout: 60_000 }, async () => {
  assert.equal(MEMBER_HOLD.mostMin, MEMBER_COMMAND_MIN.most);
  const { home } = repo();
  const box = `held-${process.pid}`;
  spawnSync("docker", ["run", "--name", box]);
  const usual = { ...MEMBER_HOLD };
  const pids = join(tmp("pids-"), "pids");
  Object.assign(process.env, { A6G_BOX: box, A6G_BOX_CWD: home });
  Object.assign(MEMBER_HOLD, { mostMin: 0.03, endMs: 1000 });
  try {
    const held = async (command: string): Promise<[number, number]> => {
      const began = Date.now();
      const code = await withLock(home, "app", ["sh", "-c", command]);
      return [code, Date.now() - began];
    };
    const [slow, took] = await held("sleep 30");
    assert.ok(slow !== 0 && took < 10_000, `${slow} after ${took} ms`);
    // One that has stopped what would end it: its hold ends all the same.
    const [stuck, after] = await held(`echo "$$ $PPID" > '${pids}'; kill -STOP $PPID; sleep 30`);
    assert.ok(stuck !== 0 && after < 10_000, `${stuck} after ${after} ms`);
    MEMBER_HOLD.mostMin = usual.mostMin;
    assert.equal((await held("exit 4"))[0], 4, "and the lock is free again");
  } finally {
    Object.assign(MEMBER_HOLD, usual);
    delete process.env.A6G_BOX;
    delete process.env.A6G_BOX_CWD;
    for (const pid of existsSync(pids) ? readFileSync(pids, "utf8").split(/\s+/).filter(Boolean) : []) spawnSync("kill", ["-KILL", pid]);
  }
});
