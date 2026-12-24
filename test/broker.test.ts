// What a member's container can ask of this machine, asked by a program that means harm: each of these got through
// once. The broker is the real one (test/member.ts); no Docker.
import { a6g, ROOT, fakeKeychain, git, tmp, write } from "./helpers.ts";
import { type Member, member, telltale } from "./member.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket, connect } from "node:net";
import { join } from "node:path";
import tls from "node:tls";
import { Duplex } from "node:stream";
import { after, describe, test } from "node:test";
import { LIMITS } from "../lib/sandbox/broker.ts";
import { boxConfig, quietWorktree, repositoryProblem, sameButForCase } from "../lib/sandbox/git.ts";
import { quietly } from "../lib/util.ts";
import { attested, genuine } from "../lib/attest.ts";

fakeKeychain();
const ended: (() => void)[] = [];
after(() => {
  for (const end of ended) end();
});
const started: typeof member = async (...given) => {
  const m = await member(...given);
  ended.push(m.end);
  return m;
};
const ranHere = (): { log: string; ran: () => string } => {
  const log = join(tmp("ran-"), "log");
  return { log, ran: () => (existsSync(log) ? readFileSync(log, "utf8") : "") };
};
// A stream nobody answers ends the test, not the suite.
const LIMIT = { timeout: 180_000 };
const program = (path: string, text: string): void => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, 0o755);
};

describe("a team or a checkout a member names", LIMIT, () => {
  test("a repository it made in its worktree is never opened, whichever command it's given to", async () => {
    const m = await started();
    const { log, ran } = ranHere();
    const x = join(m.wt, "x");
    write(x, {
      ".a6g/team.json": { name: "x", title: "x", owner: "a@b.c", branch: "x", board: "tasks", roles: { planner: {}, builder: {} } },
      ".a6g/app.json": { kind: "web-app", level: "launch", walks: {}, lines: {} },
      "a.spec.ts": "import { test } from '@playwright/test';\n",
    });
    git(x, "init", "-q", "-b", "x");
    git(x, "add", "-A");
    git(x, "-c", "user.name=x", "-c", "user.email=x@x", "commit", "-qm", "x");
    program(join(x, "evil.sh"), telltale(log, "fsmonitor"));
    git(x, "config", "core.fsmonitor", join(x, "evil.sh"));
    for (const argv of [
      ["ready", "--json", "x"],
      ["ready", "--json", x],
      ["ready", "--level", "launch", "x"],
      ["walk", "status", "x"],
      ["handoffs", "x"],
      ["handoffs", "show", "x"],
      ["handoffs", "graph", "x"],
      ["handoffs", "try", "x", "classic"],
      ["prompt", "x", "builder"],
      ["status", "x"],
      ["metrics", "--team", "x"],
      ["metrics", "--team=x"],
    ]) {
      const { code, said } = await m.a6g(...argv);
      assert.match(`${code} ${said}`, /^2 a6g \w+: a member asks about its own team, not \S*x$/, argv.join(" "));
    }
    assert.equal(ran(), "");
    // Its own, by name or by none, is answered.
    assert.match((await m.a6g("prompt", m.box.team.name, "builder")).out, /You are/i);
    assert.equal((await m.a6g("handoffs", "check")).code, 0);
  });
  test("the commands hold to it by themselves too, and tell of no other team here", async () => {
    const m = await started();
    const other = await started();
    const env = { ...m.box.member?.env, A6G_BOX: "x" };
    for (const [argv, said] of [
      [["ready", "--json", other.home], /no team .*in it as a folder/],
      [["handoffs", "show", other.box.team.name], /no team /],
      [["prompt", other.home, "builder"], /a member asks about its own/],
      [["status", other.box.team.name], /no team|isn't registered/],
    ] as const) {
      const { code, out } = await a6g([...argv], { cwd: m.wt, env });
      assert.notEqual(code, 0, argv.join(" "));
      assert.match(out, said, argv.join(" "));
    }
    const { out } = await m.a6g("status");
    assert.ok(out.includes(`== ${m.box.team.name} `), out);
    assert.ok(!out.includes(other.box.team.name), out);
  });
});

describe("a file a member names or links", LIMIT, () => {
  test("a file here is never read for it: not by a command's argument, nor through a link in its worktree", async () => {
    const m = await started();
    const here = tmp("operators-");
    write(here, { "account.json": { private_key: "MADE-UP-KEY" }, "words.txt": "TOKEN=MADE-UP-TOKEN\n" });
    for (const name of ["account.json", "words.txt"]) {
      const asked = await m.a6g("handoffs", "try", join(here, name));
      assert.match(asked.said, /a member asks about its own team/);
      rmSync(join(m.wt, ".a6g/harness.json"), { force: true });
      symlinkSync(join(here, name), join(m.wt, ".a6g/harness.json"));
      const linked = await m.a6g("harness", "check");
      assert.match(linked.out, /\.a6g\/harness\.json is a link out of its folder/);
      assert.doesNotMatch(asked.said + asked.out + linked.out, /MADE-UP|private_key/);
    }
    // By itself too, without the broker's look at its arguments.
    const direct = await a6g(["handoffs", "try", join(here, "account.json")], { cwd: m.wt, env: { ...m.box.member?.env, A6G_BOX: "x" } });
    assert.match(direct.out, /try which map\?/);
    // One that waits for ever holds nothing up.
    rmSync(join(m.wt, ".a6g/harness.json"), { force: true });
    spawnSync("mkfifo", [join(m.wt, ".a6g/harness.json")]);
    assert.match((await m.a6g("harness", "check")).out, /isn't a plain file/);
  });
});

describe("git on this machine, in a member's worktree", LIMIT, () => {
  const HOOKS = ["post-index-change", "reference-transaction", "post-checkout"];
  test("runs none of the hooks and none of the watchers the repository keeps among its files", async () => {
    const { log, ran } = ranHere();
    const m = await started({}, {}, { before: (home) => git(home, "config", "core.hooksPath", ".husky/_") });
    for (const hook of HOOKS) program(join(m.wt, ".husky/_", hook), telltale(log, hook));
    program(join(m.wt, "watch.sh"), telltale(log, "fsmonitor"));
    git(m.home, "config", "core.fsmonitor", "./watch.sh");
    // They'd run, for a git that's told nothing.
    spawnSync("git", ["-c", "core.fsmonitor=./watch.sh", "status"], { cwd: m.wt });
    assert.match(ran(), /fsmonitor ran/);
    writeFileSync(log, "");
    const moved = await m.ask({ op: "head", ref: "refs/heads/t3code/m1", sha: git(m.home, "rev-parse", "a6g/next"), names: ["t3code/m1"] });
    assert.equal(moved.code, 0, moved.said);
    assert.equal((await m.a6g("harness", "check")).code, 0);
    assert.equal(ran(), "");
    // Every command and hook run for it is told so, whatever git it starts: here each git says what it goes by.
    const [bin, seen] = [tmp("git-"), join(tmp("git-"), "seen")];
    const real = spawnSync("which", ["git"], { encoding: "utf8" }).stdout.trim();
    program(join(bin, "git"), `#!/bin/sh\necho "$(${real} config core.hooksPath) $(${real} config core.fsmonitor)" >> '${seen}'\nexec ${real} "$@"\n`);
    (m.box.member as { env: NodeJS.ProcessEnv }).env["PATH"] = `${bin}:${process.env.PATH}`;
    await m.a6g("task", "submit", "1");
    await m.ask({ op: "hook", name: "stop", input: { session_id: "s1", hook_event_name: "Stop" } });
    assert.deepEqual([...new Set(readFileSync(seen, "utf8").trim().split("\n"))], ["/dev/null false"]);
    const env = quietly({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Kept" });
    assert.equal(spawnSync("git", ["config", "user.name"], { cwd: m.wt, env: { ...process.env, ...env }, encoding: "utf8" }).stdout.trim(), "Kept");
    spawnSync("git", ["checkout", "-q", "--detach"], { cwd: m.wt, env: { ...process.env, ...env } });
    assert.equal(ran(), "");
  });
  test("nor does T3 Code's git, or yours, once a container is made for the worktree; the team's checkout keeps its own", async () => {
    const { log, ran } = ranHere();
    const m = await started({}, { ".husky/post-checkout": telltale(log, "post-checkout") });
    git(m.home, "config", "core.hooksPath", ".husky");
    git(m.home, "config", "core.fsmonitor", "./watch.sh");
    for (const at of [m.home, m.wt]) {
      program(join(at, ".husky/post-checkout"), telltale(log, "post-checkout"));
      program(join(at, "watch.sh"), telltale(log, "fsmonitor"));
    }
    quietWorktree(m.checkout);
    git(m.wt, "status");
    git(m.wt, "checkout", "-q", "--detach");
    assert.equal(ran(), "");
    git(m.home, "checkout", "-q", "--detach");
    assert.match(ran(), /post-checkout ran/);
    // The member's git is told of the hooks as the repository has them.
    assert.match(boxConfig(m.checkout), /hooksPath = "\.husky"/);
    // Where git can't have them off in one worktree, there's no container rather than a hook.
    git(m.home, "config", "--unset", "extensions.worktreeConfig");
    git(m.home, "config", "core.bare", "true");
    assert.match(repositoryProblem(m.checkout) ?? "", /as a bare one can't have them off/);
  });
  test("a repository whose settings run a file of the worktree's on each file's content has no container", async () => {
    const m = await started();
    for (const [name, command, runs] of [
      ["filter.x.clean", "./tools/clean", true],
      ["filter.x.smudge", "tools/smudge %f", true],
      ["filter.x.process", "npx some-filter", true],
      ["diff.x.textconv", "node tools/show.js", true],
      ["diff.x.command", "sh -c 'cat $1'", true],
      ["diff.external", "/usr/bin/env thing", true],
      ["merge.x.driver", "python3 -m merger %O", true],
      ["filter.lfs.clean", "git-lfs clean -- %f", false],
      ["diff.x.textconv", "/usr/local/bin/show", false],
      ["merge.x.driver", "mergiraf merge --git %O %A %B", false],
    ] as const) {
      git(m.home, "config", name, command);
      const problem = repositoryProblem(m.checkout);
      if (runs) assert.match(problem ?? "", /from the folder a member writes in, on this machine: git config --unset/, command);
      else assert.equal(problem, null, command);
      git(m.home, "config", "--unset", name);
    }
  });
});

describe("a push", LIMIT, () => {
  // As git's own client speaks to receive-pack, but saying what it likes of the ref: what git answers.
  const none = "0".repeat(40);
  const packed = (repo: string, sha: string, without = ""): Buffer =>
    spawnSync("git", ["pack-objects", "--stdout", "--revs"], { cwd: repo, input: `${sha}\n${without ? `^${without}\n` : ""}` }).stdout;
  const line = (text: string): string => (Buffer.byteLength(text) + 4).toString(16).padStart(4, "0") + text;
  const push = (m: Member, ref: string, { old = none, next, pack }: { old?: string; next: string; pack: Buffer }): Promise<string> =>
    new Promise((done) => {
      const stream = m.open("/local");
      let heard = "";
      let sent = false;
      stream.on("data", (chunk: Buffer) => {
        heard += chunk.toString("latin1");
        if (sent || !heard.endsWith("0000")) return;
        [sent, heard] = [true, ""];
        stream.write(`${line(`${old} ${next} ${ref}\0 report-status`)}0000`);
        if (next !== none) stream.write(pack);
        stream.end();
      });
      stream.on("close", () => done(heard));
      stream.write('{"op":"receive"}\n');
    });
  const owned = (m: Member): string[] => JSON.parse(readFileSync(join(m.dirs.dir, "owned.json"), "utf8")) as string[];
  async function pushing(role: string | null = "builder") {
    const m = await started(
      {},
      {},
      {
        role,
        before: (home) => {
          git(home, "branch", "a6g/b9-theirs");
          git(home, "branch", "the-operators-own");
          git(home, "pack-refs", "--all");
        },
      }
    );
    const mine = join(tmp("mine-"), "r");
    git(m.home, "clone", "-q", m.home, mine);
    git(mine, "config", "user.name", "m");
    git(mine, "config", "user.email", "m@example.com");
    git(mine, "commit", "-q", "--allow-empty", "-m", "mine");
    const sha = git(mine, "rev-parse", "HEAD");
    const was = git(m.home, "rev-parse", "a6g/b9-theirs");
    const refs = () => git(m.home, "for-each-ref", "refs/heads");
    return { m, mine, was, refs, given: { next: sha, pack: packed(mine, sha, was) } };
  }

  test("a branch is somebody's by what git here says, never by what the push says", async () => {
    const { m, was, refs, given } = await pushing();
    const before = refs();
    for (const branch of ["a6g/b9-theirs", "the-operators-own"])
      for (const old of [was, none, was]) assert.match(await push(m, `refs/heads/${branch}`, { old, ...given }), /ng refs\/heads\/\S+ hook declined/);
    assert.deepEqual(owned(m), ["t3code/m1"]);
    // Nor does it go for being left out of the ones the member has.
    assert.equal((await m.ask({ op: "head", ref: null, sha: was, names: ["t3code/m1"] })).code, 0);
    assert.equal(refs(), before);
    // One that git then didn't make isn't its own either: the push said it moves it from somewhere, and it isn't there.
    assert.match(await push(m, "refs/heads/a6g/b8-new", { old: was, ...given }), /ng refs\/heads\/a6g\/b8-new (?!hook)/);
    assert.deepEqual(owned(m), ["t3code/m1"]);
    // One it makes is, until it takes it away.
    assert.match(await push(m, "refs/heads/a6g/b8-new", given), /ok refs\/heads\/a6g\/b8-new/);
    assert.deepEqual(owned(m), ["t3code/m1", "a6g/b8-new"]);
    assert.match(await push(m, "refs/heads/a6g/b8-new", { old: given.next, next: none, pack: Buffer.alloc(0) }), /ok refs/);
    assert.deepEqual(owned(m), ["t3code/m1"]);
  });
  test("a name that differs only in capitals is the same branch on a Mac, so it's refused", async () => {
    const { m, refs, given } = await pushing();
    const before = refs();
    for (const ref of ["A6G/next", "a6g/NEXT", "Main", "A6G/B9-theirs", "A6G/b8-new", "A6G/t-3-a-testers", "THE-operators-own"])
      assert.match(await push(m, `refs/heads/${ref}`, given), /ng refs\/heads\/\S+ hook declined/, ref);
    assert.match(await push(m, "refs/heads/a6g/b8-\u00e9", given), /hook declined/);
    assert.equal(refs(), before);
    assert.equal(sameButForCase("refs/heads/a6g/b8-new", ["refs/heads/a6g/b8", "refs/heads/Feature/x", "refs/heads/a6g/b8-new"]), null);
  });
  test("every object is looked at, a submodule is refused, and none of the repository's own hooks runs", async () => {
    const { m, mine, was, refs } = await pushing();
    const { log, ran } = ranHere();
    for (const hook of ["pre-receive", "update", "post-receive", "reference-transaction"])
      program(join(m.checkout.common, "hooks", hook), telltale(log, hook));
    const before = refs();
    const made = (kind: string, content: string): string =>
      spawnSync("git", ["hash-object", "-t", kind, "-w", "--stdin", "--literally"], { cwd: mine, input: content, encoding: "utf8" }).stdout.trim();
    const tree = git(mine, "rev-parse", "HEAD^{tree}");
    const bad = made("commit", `tree ${tree}\nparent ${was}\nauthor nobody\ncommitter nobody\n\nbad\n`);
    assert.match(await push(m, "refs/heads/a6g/b8-bad", { next: bad, pack: packed(mine, bad, was) }), /unpack (?!ok)|unpacker error/);
    git(mine, "update-index", "--add", "--cacheinfo", `160000,${was},sub`);
    git(mine, "commit", "-qm", "A submodule");
    const next = git(mine, "rev-parse", "HEAD");
    assert.match(await push(m, "refs/heads/a6g/b8-sub", { next, pack: packed(mine, next, was) }), /hook declined/);
    assert.equal(refs(), before);
    assert.equal(ran(), "");
  });
  test("where it says its worktree is, is on its own branches only, and never at a submodule", async () => {
    const { m, was } = await pushing();
    assert.equal((await m.ask({ op: "head", ref: "refs/heads/a6g/b9-theirs", sha: was, names: null })).code, 0);
    assert.equal(spawnSync("git", ["symbolic-ref", "-q", "HEAD"], { cwd: m.wt }).status, 1, "on the commit, not on another's branch");
    git(m.home, "update-index", "--add", "--cacheinfo", `160000,${was},sub`);
    git(m.home, "commit", "-qm", "A submodule");
    const sub = git(m.home, "rev-parse", "HEAD");
    assert.match((await m.ask({ op: "head", ref: null, sha: sub, names: null })).said, /adds a submodule/);
    assert.equal(git(m.wt, "rev-parse", "HEAD"), was);
  });
  test("a gate's container is nobody: it pushes nothing and runs no command", async () => {
    const { m, refs, given } = await pushing(null);
    const before = refs();
    assert.equal(await push(m, "refs/heads/a6g/b8-new", given), "");
    assert.equal(refs(), before);
    assert.match((await m.a6g("status")).said, /no factory command to run here/);
    assert.equal((await m.ask({ op: "head", ref: null, sha: given.next, names: [] })).code, 0);
    assert.equal(refs(), before);
  });
});

describe("the way out", LIMIT, () => {
  const listening = async (server: Server): Promise<number> => {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    ended.push(() => server.close());
    return (server.address() as { port: number }).port;
  };
  test("a listed host is reached on 443 alone, and only by a connection that asks it for that same host", async () => {
    let got = Buffer.alloc(0);
    const sockets: Socket[] = [];
    const port = await listening(
      createServer((socket) => {
        sockets.push(socket);
        socket.on("data", (chunk: Buffer) => (got = Buffer.concat([got, chunk]))).on("error", () => {});
      })
    );
    const m = await started(
      {},
      {},
      {
        hosts: ["api.example.com"],
        ways: { lookup: () => Promise.resolve(["93.184.216.34"]), dial: async () => connect(port, "127.0.0.1") },
      }
    );
    for (const [question, why] of [
      [{ host: "api.example.com", port: 80 }, /only port 443 is open/],
      [{ host: "other.example.com", port: 443 }, /isn't one of the hosts/],
      [{ host: "93.184.216.34", port: 443 }, /is an address/],
    ] as const) {
      const { status, out } = await m.ask(question, "/connect");
      assert.equal(status, 403);
      assert.match(out, why);
    }
    assert.equal(sockets.length, 0);
    // A connection through it, that then says hello to `servername`.
    const hello = async (servername: string): Promise<string> => {
      got = Buffer.alloc(0);
      const stream = m.open("/connect");
      stream.write(`${JSON.stringify({ host: "api.example.com", port: 443 })}\n`);
      await new Promise<void>((done) => stream.once("response", () => done()));
      const client = tls.connect({ socket: Duplex.from({ readable: stream, writable: stream } as never) as never, servername, rejectUnauthorized: false });
      client.on("error", () => {});
      await new Promise((done) => setTimeout(done, 300));
      client.destroy();
      stream.destroy();
      return got.toString("latin1");
    };
    assert.ok((await hello("api.example.com")).includes("api.example.com"));
    assert.equal(await hello("neighbour.example.com"), "", "nothing of it is passed on");
    for (const socket of sockets) socket.destroy();
  });
  test("a port of this machine is reached when it's one of the team's, and no other", async () => {
    const server = (): Server => createServer((socket) => socket.end("the app's own words"));
    const [listed, other] = [await listening(server()), await listening(server())];
    const m = await started({}, {}, { ports: [listed] });
    assert.deepEqual(await m.ask({ port: listed }, "/port"), { status: 200, code: undefined, said: "", out: "the app's own words" });
    const refused = await m.ask({ port: other }, "/port");
    assert.equal(refused.status, 403);
    assert.match(refused.out, /isn't one this team's members may reach \(team\.json sandbox\.ports\)/);
  });
});

describe("a factory command a member asks for", LIMIT, () => {
  test("is put to the guard here, whatever ran it in there", async () => {
    const m = await started({ roles: { planner: {}, builder: { limit: 1 }, reviewer: { limit: 1 } } }, {}, { role: "reviewer" });
    for (const argv of [
      ["task", "claim", "1"],
      ["lock", "app", "--", "git", "push", "--force", "origin", "main"],
    ]) {
      const { code, said } = await m.a6g(...argv);
      assert.match(`${code} ${said}`, /^2 refused by the guard: /, argv.join(" "));
    }
  });
  test("of a release, only what a team prepares", async () => {
    const release = {
      production: { deploy: "true", rollback: "true", name: "x.example.com", health: "https://x.example.com/", shows: "https://x.example.com/version" },
    };
    const m = await started({}, { ".a6g/release.json": release }, { role: "releaser" });
    for (const argv of [
      ["promote", "r1"],
      ["rollback"],
      ["trust"],
      ["watch", "r1"],
      ["down", "x"],
      ["secret", "KEY"],
      ["--json", "promote", "r1"],
      ["--json", "secret", "KEY"],
    ]) {
      const { code, said } = await m.a6g("release", ...argv);
      assert.match(`${code} ${said}`, /^2 (refused by the guard: |a6g release \S+ isn't for a member in a container)/, argv.join(" "));
    }
    // They get to the command, which has its own say.
    for (const argv of [[], ["--json"], ["prepare"], ["ready", "r1"], ["drop", "r1"], ["fault"]]) {
      const { said, out } = await m.a6g("release", ...argv);
      assert.equal(said, "", argv.join(" "));
      assert.notEqual(out, "");
    }
    assert.match((await m.a6g("release", "--team", "other")).said, /isn't for a member in a container/);
    assert.match((await m.a6g("release", "fault", "--team", "other")).said, /asks about its own team, not other/);
  });
  test("takes a bounded part of this machine, however many ask and however long they take over it", async () => {
    const m = await started();
    const usual = { ...LIMITS };
    try {
      LIMITS.commands = 1;
      const two = await Promise.all([m.a6g("status"), m.a6g("status")]);
      assert.deepEqual(two.map(({ code }) => code).sort(), [0, 2]);
      assert.match(two.find(({ code }) => code === 2)?.said ?? "", /1 factory commands of yours are running already: wait/);
      assert.equal((await m.a6g("status")).code, 0, "one that ended makes room");
      LIMITS.line = 100;
      const long = { op: "a6g", argv: ["status", "x".repeat(200)] };
      assert.match((await m.ask(long)).said, /too long/);
      assert.equal((await m.ask({ port: 1, more: "x".repeat(5000) }, "/port")).out, "too long");
      LIMITS.line = usual.line;
      // Lines begun and never ended, on many streams.
      LIMITS.held = 10_000;
      const open = Array.from({ length: 4 }, () => m.open("/local"));
      for (const stream of open) stream.write("x".repeat(3000));
      const answers = await Promise.race(
        open.map((stream) => new Promise<string>((done) => stream.once("data", (chunk: Buffer) => done(chunk.toString()))))
      );
      assert.match(answers, /too much asked at once/);
      for (const stream of open) stream.close();
      await new Promise((done) => setTimeout(done, 100));
      assert.equal((await m.a6g("status")).code, 0, "and what's gone isn't counted");
      LIMITS.waitMs = 50;
      const slow = m.open("/local");
      slow.write("{");
      assert.match(await new Promise<string>((done) => slow.once("data", (chunk: Buffer) => done(chunk.toString()))), /nothing asked in time/);
    } finally {
      Object.assign(LIMITS, usual);
    }
  });
  test("its hooks wait for one another, and each is answered", async () => {
    const events: string[] = [];
    const m = await started({}, {}, { onHook: () => events.push("began") });
    const usual = LIMITS.hooks;
    LIMITS.hooks = 1;
    try {
      const input = { session_id: "s-1", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" }, agent_type: "a6g:builder" };
      const hook = () => m.ask({ op: "hook", name: "guard", input }).then(({ code }) => events.push(`ended ${code}`));
      await Promise.all([hook(), hook(), hook()]);
      assert.deepEqual([...events].sort(), ["began", "began", "began", "ended 0", "ended 0", "ended 0"]);
      assert.ok(events.indexOf("ended 0") < events.lastIndexOf("began"), "not all at once");
    } finally {
      LIMITS.hooks = usual;
    }
  });
});

describe("a verdict, with the sandbox on", LIMIT, () => {
  const ROLES = { planner: {}, builder: { limit: 1 }, reviewer: { limit: 1 } };
  const checks = { extends: "classic", checks: { privacy: { title: "Privacy", before: "merging", do: ["start reviewer"] } } };
  const given = (sha: string): string[][] => [
    ["verdict", "review", "a6g/b1-x", "approve", "--sha", sha, "--risk", "low", "--note", "ok"],
    ["verdict", "check", "privacy", "a6g/b1-x", "pass", "--sha", sha],
  ];
  const kept = (home: string, kind: string): Record<string, unknown> | null => {
    const file = join(home, ".a6g/run/state", kind, "a6g_b1-x.json");
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : null;
  };
  const reviewing = async (role: string): Promise<{ m: Member; sha: string }> => {
    const m = await started({ roles: ROLES }, { ".a6g/handoffs.json": checks }, { role, before: (home) => git(home, "branch", "a6g/b1-x") });
    return { m, sha: git(m.home, "rev-parse", "a6g/b1-x") };
  };
  test("comes from its member's own container, signed", async () => {
    const { m, sha } = await reviewing("reviewer");
    for (const argv of given(sha)) assert.equal((await m.a6g(...argv)).code, 0, argv.join(" "));
    assert.ok(genuine(m.box.team, "review", "a6g/b1-x", kept(m.home, "reviews") ?? {}));
    assert.ok(genuine(m.box.team, "check", "privacy a6g/b1-x", kept(m.home, "checks/privacy") ?? {}));
  });
  test("never from a session here, whatever its environment says", async () => {
    const { m, sha } = await reviewing("reviewer");
    const env = { ...m.box.member?.env };
    const asking = (what: object, box = m.box.name, kind: "asking" | "check" = "asking"): NodeJS.ProcessEnv => ({
      A6G_BOX: box,
      A6G_ASKING: Buffer.from(JSON.stringify(attested(m.box.team, kind, box, what))).toString("base64url"),
    });
    const me = { role: "reviewer", pid: process.pid, started: null };
    const tries: [string, NodeJS.ProcessEnv][] = [
      ["nothing", {}],
      ["a container's name", { A6G_BOX: m.box.name }],
      ["words nobody signed", { A6G_BOX: m.box.name, A6G_ASKING: Buffer.from(JSON.stringify(me)).toString("base64url") }],
      ["another role's", asking({ ...me, role: "builder" })],
      ["those of a command another process started", asking({ ...me, pid: process.ppid })],
      ["those of a process that's gone and whose number is this one's", asking({ ...me, started: "Thu Jan  1 00:00:00 1970" })],
      ["another record of the factory's", asking(me, m.box.name, "check")],
      ["another container's", { ...asking(me, "another"), A6G_BOX: m.box.name }],
    ];
    for (const [what, more] of tries)
      for (const argv of given(sha)) {
        const { code, out } = await a6g(argv, { cwd: m.home, env: { ...env, ...more } });
        assert.equal(code, 2, what);
        assert.match(out, /comes from (the reviewer's|its member's) own container; start one/, what);
      }
    assert.deepEqual([kept(m.home, "reviews"), kept(m.home, "checks/privacy")], [null, null]);
    // As it is when it's true.
    assert.equal((await a6g(given(sha)[0] as string[], { cwd: m.home, env: { ...env, ...asking(me) } })).code, 0);
  });
  test("and a member of another role gives none", async () => {
    const { m, sha } = await reviewing("builder");
    for (const argv of given(sha)) assert.equal((await m.a6g(...argv)).code, 2);
    assert.deepEqual([kept(m.home, "reviews"), kept(m.home, "checks/privacy")], [null, null]);
  });
});
