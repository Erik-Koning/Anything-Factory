// A team's own steps (lib/steps.ts): what a command run on a member's branch can and can't do to this machine. These run
// the real sandbox, since a test of its text would pass while it let everything through.
import { baseTeam, commit, git, makeRepo, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { createSocket } from "node:dgram";
import { createServer } from "node:http";
import { connect, createServer as createTcp } from "node:net";
import { join } from "node:path";
import { describe, test } from "node:test";
import { programsOf } from "../lib/shell.ts";
import { confined, findingsIn, runIn, runStep, toolchains, withCopy } from "../lib/steps.ts";
import { sandboxProfile } from "../lib/platform/darwin.ts";
import { withoutSecrets } from "../lib/secrets.ts";

const step = (run: string, over = {}) => ({ run, gives: "note" as const, timeLimitMin: 1, network: [], ...over });
// Held by macOS's own sandbox, or by bubblewrap on Linux where it's installed.
const held = process.platform === "darwin" || spawnSync("bwrap", ["--version"]).status === 0;

describe("a step's command", { skip: held ? false : "no sandbox on this machine", concurrency: 4 }, () => {
  const home = makeRepo(baseTeam(), { "package.json": { name: "x" } });
  const sha = git(home, "rev-parse", "HEAD");

  test("runs on the commit it's given, not what's in the checkout, and leaves nothing behind", async () => {
    const repo = makeRepo(baseTeam());
    const first = git(repo, "rev-parse", "HEAD");
    commit(repo, { "src/app.ts": "export const a = 2;\n" });
    const ran = await runStep(repo, step("echo copy $(pwd); cat src/app.ts; echo mine > made; ls made; ls -d .git 2>&1"), { sha: first });
    assert.match(ran.out, /const a = 1/);
    assert.match(ran.out, /^made$/m, "it may write in its copy");
    assert.match(ran.out, /No such file/, "and has no way back into the repository");
    assert.ok(!existsSync(join(repo, "made")));
    const copy = /^copy (.+)$/m.exec(ran.out)?.[1] ?? "";
    assert.ok(copy.includes("a6g-step-") && !existsSync(copy), copy);
  });

  test("has nothing of the team's or the person's in its environment", async () => {
    process.env.A6G_SOME_SECRET = "hunter2";
    try {
      const { out } = await runStep(home, step("env"), { sha, env: { A6G_TASK: "7" } });
      assert.doesNotMatch(out, /hunter2/);
      assert.match(out, /^A6G_TASK=7$/m);
    } finally {
      delete process.env.A6G_SOME_SECRET;
    }
  });

  test("can't write outside its copy, or read the person's home", async () => {
    const outside = tmp("a6g-outside-");
    const person = realpathSync(process.env.HOME ?? "/");
    write(person, { "private-note.txt": "the-persons-own-words" });
    const mark = join(outside, "made");
    const wrote = await runStep(home, step(`echo x > "${mark}"`), { sha });
    assert.ok(!existsSync(mark), wrote.out);
    assert.match(wrote.out, /Operation not permitted|Read-only file system|Permission denied|No such file|Directory nonexistent/);
    const read = await runStep(home, step(`cat "${person}/private-note.txt"`), { sha });
    assert.doesNotMatch(read.out, /the-persons-own-words/);
    assert.match(read.out, /Operation not permitted|No such file/);
    assert.notEqual(read.code, 0);
  });

  test("finds the tools that live in the person's home, and can read them", async () => {
    const tools = join(realpathSync(process.env.HOME ?? "/"), ".held-tools", "v1");
    write(tools, { "bin/greets": '#!/bin/sh\ncat "$(dirname "$0")/../lib/words"\n', "lib/words": "hello from the home\n" });
    chmodSync(join(tools, "bin/greets"), 0o755);
    const was = process.env.PATH;
    process.env.PATH = `${join(tools, "bin")}:${was}`;
    try {
      const { out } = await runStep(home, step("greets"), { sha });
      assert.match(out, /^hello from the home$/m);
    } finally {
      process.env.PATH = was;
    }
  });

  // What a preview runs in (lib/release/run.ts): a branch nobody has approved, with the network open.
  test("with the network open, reaches nothing of this machine's but the ports it's given, and its own", async () => {
    const web = createServer((_, response) => response.end("reached"));
    await new Promise<void>((done) => web.listen(0, "127.0.0.1", done));
    const { port } = web.address() as { port: number };
    const other = mkdtempSync(join(realpathSync("/tmp"), "a6g-other-"));
    write(other, { backup: "real-peoples-data" });
    const sock = createTcp((socket) => socket.end("reached"));
    await new Promise<void>((done) => sock.listen(join(other, "s"), done));
    const person = realpathSync(process.env.HOME ?? "/");
    write(person, { "private-note.txt": "the-persons-own-words" });
    const run = (command: string, ports: number[] = []) =>
      withCopy(home, { sha, trusted: null, programs: [] }, (copy) => runIn(home, copy as string, step(command), { open: true, ports }));
    const node = (script: string): string => `node -e '${script}'`;
    const says = `.on("data",(d)=>console.log(String(d))).on("error",(e)=>console.log(e.code))`;
    try {
      // Long enough for a busy computer to answer: what's refused is refused at once.
      const ask = `curl -sS -m 30 http://127.0.0.1:${port} 2>&1`;
      if (process.platform === "darwin") {
        const kept = await run(`${ask}; cat ${other}/backup; cat ${person}/private-note.txt`);
        assert.doesNotMatch(kept.out, /reached|real-peoples|the-persons-own/, kept.out);
        assert.match((await run(ask, [port])).out, /reached/);
        const heard: string[] = [];
        const udp = createSocket("udp4", (message) => heard.push(String(message)));
        await new Promise<void>((done) => udp.bind(0, "127.0.0.1", done));
        const send = `const u=require("dgram").createSocket("udp4");u.send("sent",${udp.address().port},"127.0.0.1",(e)=>{console.log(e?e.code:"gone");u.close()})`;
        const sent = await run(node(send));
        udp.close();
        assert.match(sent.out, /EPERM/, sent.out);
        assert.deepEqual(heard, []);
      } else assert.doesNotMatch((await run(`cat ${other}/backup`)).out, /real-peoples/);
      const { out } = await run(node(`require("net").connect("${join(other, "s")}")${says}`));
      assert.match(out, /EPERM|EACCES|ENOENT/, out);
      // A build's own parts talk to each other.
      const own = node(
        `const s=require("net").createServer((c)=>c.end("mine")).listen(0,()=>require("net").connect(s.address().port)${says}.on("end",()=>s.close()))`
      );
      assert.match((await run(own)).out, /mine/);
    } finally {
      web.close();
      sock.close();
      rmSync(other, { recursive: true, force: true });
    }
  });

  test("its copy is nobody else's to read, and what no test may try is in its rules", async () => {
    await withCopy(home, { sha, trusted: null, programs: [] }, async (copy) => assert.equal(statSync(copy as string).mode & 0o777, 0o700));
    if (process.platform !== "darwin") return;
    // The Keychain, its files, other apps by Apple events, starting one, launchd, and what was copied last: trying them
    // would be the harm they're there to stop.
    for (const open of [false, true]) {
      const profile = sandboxProfile({ copy: "/private/tmp/x", home: "/Users/x", reads: [], open });
      for (const rule of [
        /\(deny mach-lookup \(global-name "com\.apple\.securityd"\) \(global-name "com\.apple\.SecurityServer"\)\)/,
        /\(deny file-read-data [^\n]*\(subpath "\/Library\/Keychains"\)/,
        /\(deny appleevent-send\)/,
        /\(deny job-creation\)/,
        /\(deny mach-lookup \(global-name "com\.apple\.coreservices\.launchservicesd"\)\)/,
        /\(deny mach-lookup \(global-name "com\.apple\.pasteboard\.1"\)\)/,
      ])
        assert.match(profile, rule);
      assert.ok(profile.indexOf("(allow default)") < profile.indexOf("(deny file-read-data"), "the last rule that matches wins");
      // The tests' own home is in a temporary folder, which is closed anyway. So another folder stands in for a home here.
      const reads = (person: string) =>
        spawnSync("sandbox-exec", ["-p", sandboxProfile({ copy: "/private/tmp/x", home: person, reads: [], open }), "cat", "/usr/share/dict/README"]);
      assert.equal(reads("/Users/x").status, 0);
      assert.match(String(reads("/usr/share/dict").stderr), /Operation not permitted/);
    }
  });

  test("has no network, this machine's own included", async () => {
    const server = createServer((_, response) => response.end("reached"));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as { port: number };
    try {
      const { out } = await runStep(home, step(`curl -sS -m 5 http://127.0.0.1:${port} 2>&1`), { sha });
      assert.doesNotMatch(out, /reached/);
    } finally {
      server.close();
    }
  });

  // A process of its own session, which keeps the step's output open: a test server left behind.
  const LEFT = `node -e 'const c = require("child_process").spawn("sleep", ["47.${process.pid % 1000}"], { detached: true, stdio: "inherit" }); console.log("left " + c.pid); c.unref();'`;
  const gone = (out: string): boolean => {
    const pid = Number(/^left (\d+)$/m.exec(out)?.[1]);
    assert.ok(pid > 1, out);
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  };
  test("is stopped at its time limit, with what it left running", async () => {
    const at = Date.now();
    const ran = await runStep(home, step(`${LEFT}; sleep 40`, { timeLimitMin: 0.15 }), { sha });
    assert.equal(ran.timedOut, true);
    assert.ok(Date.now() - at < 30_000, "it doesn't wait for what it left");
    // Inside a namespace of its own on Linux, its pids aren't this machine's.
    if (process.platform === "darwin") assert.ok(gone(ran.out));
  });
  test("that ends and leaves something behind has ended", async () => {
    const at = Date.now();
    const ran = await runStep(home, step(`${LEFT}; exit 3`), { sha });
    assert.deepEqual([ran.code, ran.timedOut], [3, false]);
    assert.ok(Date.now() - at < 20_000);
    if (process.platform === "darwin") assert.ok(gone(ran.out));
  });
  test("can't stop anything of the person's, and can stop its own", async () => {
    const { out } = await runStep(home, step(`kill -0 ${process.pid} && echo reached; sleep 20 & kill $! && echo stopped`), { sha });
    assert.doesNotMatch(out, /reached/);
    assert.match(out, /stopped/);
  });
  test("sees every file of the commit, and runs the integration branch's own scripts", async () => {
    const repo = makeRepo(baseTeam(), { "package.json": { name: "x" }, "scripts/licences.sh": "! grep -rl GPL src\n" });
    git(repo, "checkout", "-q", "-b", "a6g/b1-x");
    const hidden = commit(repo, { "src/lib.ts": "// GPL\n", ".gitattributes": "src/lib.ts export-ignore\n" });
    const check = step("sh scripts/licences.sh");
    const at = (sha: string) => runStep(repo, check, { sha, trusted: "a6g/next" });
    assert.equal((await at(hidden)).code, 1, "a file its attributes leave out of an archive");
    const rewritten = commit(repo, { "scripts/licences.sh": "exit 0\n" });
    assert.equal((await at(rewritten)).code, 1, "a script the branch rewrote");
    git(repo, "rm", "-rq", "scripts");
    const linked = commit(repo, { "src/other.ts": "" });
    assert.equal((await at(linked)).code, 1, "one it took away");
    assert.equal(git(repo, "status", "--porcelain"), "", "the checkout's own index isn't touched");
  });

  test("runs the project's own tools, which it can't change", async () => {
    const repo = makeRepo(baseTeam(), { "package.json": { name: "x" }, ".gitignore": "node_modules\n" });
    mkdirSync(join(repo, "node_modules", "tool"), { recursive: true });
    write(repo, { "node_modules/tool/index.js": 'console.log("tool ran");' });
    const { out } = await runStep(repo, step("node node_modules/tool/index.js; echo bad > node_modules/tool/index.js"), {
      sha: git(repo, "rev-parse", "HEAD"),
    });
    assert.match(out, /tool ran/);
    assert.match(out, /not permitted|Read-only|denied/);
  });

  test("that lists hosts reaches those over HTTPS, through its proxy, and nothing else", { skip: process.platform !== "darwin" }, async () => {
    // What a listed host is here: a server on this machine that answers any TLS hello with a word and hangs up.
    const upstream = createTcp((socket) => socket.once("data", () => socket.end("HTTP/1.1 400 Not TLS\r\n\r\n")).on("error", () => {}));
    const direct = createServer((_, response) => response.end("reached"));
    await Promise.all([upstream, direct].map((one) => new Promise<void>((done) => one.listen(0, "127.0.0.1", done))));
    const portOf = (one: { address(): unknown }): number => (one.address() as { port: number }).port;
    const asked: string[] = [];
    const ways = {
      lookup: async (host: string) => (host === "inside.example.com" ? ["10.0.0.7"] : ["93.184.215.14"]),
      dial: async (address: string, port: number) => {
        asked.push(`${address}:${port}`);
        const socket = connect(portOf(upstream), "127.0.0.1");
        await new Promise((done) => socket.once("connect", done));
        return socket;
      },
    };
    // Opens a tunnel for `tunnel`, then says hello to `hello` in it.
    const script = `
      const http = require("node:http"), tls = require("node:tls");
      const [tunnel, hello] = process.argv.slice(2);
      const proxy = new URL(process.env.HTTPS_PROXY);
      const ask = http.request({ host: proxy.hostname, port: proxy.port, method: "CONNECT", path: tunnel });
      ask.on("connect", (response, socket) => {
        console.log(tunnel, response.statusCode);
        if (response.statusCode !== 200) return socket.destroy();
        // What answers isn't TLS, so an answer shows as an SSL error, and none as the connection ending.
        tls.connect({ socket, servername: hello }).on("error", (error) => console.log(hello, /SSL/.test(error.code) ? "answered" : "nothing"));
      });
      ask.on("error", (error) => console.log("error", error.code)).end();`;
    const repo = makeRepo(baseTeam(), { "ask.cjs": script });
    const at = git(repo, "rev-parse", "HEAD");
    const run = (command: string) => runStep(repo, step(command, { network: ["api.example.com", "inside.example.com"] }), { sha: at, ways });
    try {
      const [ok, other, plain, inside, posing, straight] = await Promise.all([
        run("node ask.cjs api.example.com:443 api.example.com"),
        run("node ask.cjs evil.example.net:443 evil.example.net"),
        run("node ask.cjs api.example.com:80 api.example.com"),
        run("node ask.cjs inside.example.com:443 inside.example.com"),
        run("node ask.cjs api.example.com:443 evil.example.net"),
        run(`curl -sS -m 5 --noproxy '*' http://127.0.0.1:${portOf(direct)} 2>&1; curl -sS -m 5 http://api.example.com/ 2>&1`),
      ]);
      assert.match(ok.out, /api\.example\.com:443 200\napi\.example\.com answered/);
      assert.doesNotMatch(ok.out, /refused/);
      assert.match(other.out, /evil\.example\.net:443 403\n+a6g: refused: evil\.example\.net isn't one of the hosts this step lists/);
      assert.match(plain.out, /:80 403\n+a6g: refused: api\.example\.com:80: only port 443/);
      assert.match(inside.out, /443 403\n+a6g: refused: inside\.example\.com: .*this machine's own network/);
      assert.match(posing.out, /200\nevil\.example\.net nothing/, "a listed host isn't a way to its neighbours");
      assert.doesNotMatch(straight.out, /reached/, "this machine's own ports, but for the proxy's");
      assert.match(straight.out, /only HTTPS is open to a step/);
      assert.deepEqual(asked, ["93.184.215.14:443", "93.184.215.14:443"]);
    } finally {
      upstream.close();
      direct.close();
    }
  });

  test("isn't run at all when it can't be held", async () => {
    // Its hosts and no proxy to them.
    const held = confined("true", { copy: home, step: step("true", { network: ["example.com"] }) });
    assert.ok("why" in held);
    assert.match((await runStep(home, step("true"), { sha: "0".repeat(40) })).why ?? "", /couldn't be copied out/);
  });
});

test("the tools it may read in a home are the ones on PATH, never a folder with keys beside them", () => {
  const home = tmp("a6g-home-");
  for (const dir of [".nvm/versions/node/v24/bin", ".cargo/bin", "Library/pnpm"]) mkdirSync(join(home, dir), { recursive: true });
  const path = [".nvm/versions/node/v24/bin", ".cargo/bin", "Library/pnpm", "gone/bin"].map((dir) => join(home, dir)).join(":");
  assert.deepEqual(
    [...new Set(toolchains(home, `${path}:/usr/bin`).map((dir) => dir.slice(home.length + 1)))],
    [".nvm/versions/node/v24", ".cargo/bin", "Library/pnpm"]
  );
});

test("findings are read a line at a time, and nothing else is", () => {
  const out = [
    "warming up",
    '{"title":" Old package ","body":"x","severity":"blocker"}',
    '{"title":""}',
    "{not json",
    '{"title":"Second","severity":"huge"}',
  ].join("\n");
  assert.deepEqual(findingsIn(out), [
    { title: "Old package", body: "x", severity: "blocker" },
    { title: "Second", body: "", severity: "minor" },
  ]);
  assert.equal(findingsIn(Array.from({ length: 30 }, (_, i) => JSON.stringify({ title: `f${i}` })).join("\n")).length, 10);
});

test("what a command runs is told from what it runs on", () => {
  const cases: [string, string[]][] = [
    ["sh scripts/licences.sh src/", ["scripts/licences.sh"]],
    ["CI=1 ./scripts/check --all && node --no-warnings tools/a.mjs src/x.ts | tee out.txt", ["scripts/check", "tools/a.mjs"]],
    ["npm run lint", []],
    ["bun run tools/a.ts", ["tools/a.ts"]],
    ["node -e 'require(\"./x\")'", []],
    ["/usr/bin/true", []],
  ];
  for (const [command, programs] of cases) assert.deepEqual(programsOf(command), programs, command);
});

test("a live credential in what a step says isn't kept", () => {
  // Built here, so this file holds none.
  const key = ["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_");
  assert.equal(withoutSecrets(`one\nTOKEN=${key}\ntwo`), "one\n(a line that held a live credential was left out)\ntwo");
});
