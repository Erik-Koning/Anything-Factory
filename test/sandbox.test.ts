// A member's container (lib/sandbox/), without one: the setting, what's shown and passed on, where it may connect,
// what a push may move, and what the broker runs. test/escape.test.ts tries to get out of real ones.
import { a6g, baseTeam, git, guard, makeRepo, ROOT, tmp, write } from "./helpers.ts";
import { fakeWorld } from "./fake-t3.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, test } from "node:test";
import tls from "node:tls";
import { loadTeam, normalize, type RawTeam, SANDBOX } from "../lib/config.ts";
import { boxDirs, boxHooks, boxId, checkoutOf, makeDirs, memberEnv, mountsOf, portsOf, runArgs, sweepBoxes } from "../lib/sandbox/box.ts";
import { hookInput, planFor } from "../lib/sandbox/broker.ts";
import { boxed } from "../lib/sandbox/boxed.ts";
import { askedFor, hostListed, join as joinHost, openHost, privateAddress } from "../lib/sandbox/egress.ts";
import { boxConfig, type PushRules, refProblem, repositoryProblem } from "../lib/sandbox/git.ts";
import { dockerfile, roomProblem, tagOf } from "../lib/sandbox/image.ts";
import { conversationsOf } from "../lib/sandbox/conversations.ts";
import { forInside, perLine, withoutServers } from "../lib/sandbox/launch.ts";
import { launcherText } from "../lib/sandbox/register.ts";
import { dispatcherEnv } from "../lib/dispatcher.ts";
import { compile } from "../lib/prompts.ts";
import { PACKAGE } from "../lib/paths.ts";

const boxedTeam = (more: RawTeam = {}): RawTeam => baseTeam({ board: "tasks", sandbox: true, ...more });

describe("team.json sandbox", () => {
  test("a walker's walks say less with it on, and a6g check says so", async () => {
    const check = async (more: RawTeam) => (await a6g(["check"], { cwd: makeRepo(boxedTeam(more)) })).out;
    assert.match(
      await check({ roles: { planner: {}, builder: {}, walker: {} } }),
      /^warn +with the sandbox on, a walker has no browser to click through/m
    );
    assert.doesNotMatch(await check({}), /a walker has no browser/);
  });
  const norm = (raw: RawTeam) => normalize({ ...baseTeam({ board: "tasks" }), ...raw }, "/tmp/x");
  test("off unless it's set, and its own settings have defaults", () => {
    assert.equal(norm({}).team.sandbox, null);
    assert.equal(norm({ sandbox: false }).team.sandbox, null);
    assert.deepEqual(norm({ sandbox: true }).team.sandbox, SANDBOX);
    assert.deepEqual(norm({ sandbox: { memory: "8g", ports: [3000] } }).team.sandbox, { ...SANDBOX, memory: "8g", ports: [3000] });
    // What isolation means is as it was.
    assert.equal(norm({ sandbox: true }).team.isolation, "strict");
  });
  test("what it can't do is refused, not ignored", () => {
    const problems = (raw: RawTeam): string => norm(raw).problems.join("\n");
    assert.match(
      problems({ sandbox: true, board: "files" === "files" ? { github: {} } : undefined } as RawTeam),
      /sandbox: needs the factory's own board/
    );
    assert.match(problems({ sandbox: true, isolation: "user" }), /sandbox: needs isolation "strict"/);
    assert.match(problems({ sandbox: true, roles: { planner: {}, builder: { mcp: ["mcp__x__y"] } } }), /roles\.builder\.mcp/);
    for (const [sandbox, said] of [
      [{ memory: "lots" }, /sandbox\.memory/],
      [{ image: "x y" }, /sandbox\.image/],
      [{ cpus: 0 }, /sandbox\.cpus/],
      [{ pids: 5 }, /sandbox\.pids/],
      [{ ports: [0] }, /sandbox\.ports\[0\]/],
      ["yes", /sandbox: an object/],
    ] as const)
      assert.match(problems({ sandbox } as never), said);
    assert.match(norm({ sandbox: { network: true } } as never).warnings.join("\n"), /unknown key "sandbox\.network"/);
  });
  test("a member is told where it runs; the planner, and every member without it, read what they always did", () => {
    const of = (raw: RawTeam, role: string): string => {
      const home = makeRepo(raw);
      return compile(loadTeam(home), role);
    };
    const builder = of(boxedTeam({ hosts: ["registry.npmjs.org"], sandbox: { ports: [3000] } }), "builder");
    assert.match(builder, /## Where you run\n\n- You run in a container of your own/);
    assert.match(builder, /`registry\.npmjs\.org`/);
    assert.match(builder, /`localhost:3000`/);
    assert.doesNotMatch(of(boxedTeam(), "planner"), /Where you run/);
    assert.doesNotMatch(of(baseTeam({ board: "tasks" }), "builder"), /Where you run/);
  });
  test("an agent can't turn it off", () => {
    const home = makeRepo(boxedTeam());
    for (const role of ["planner", "builder"]) {
      assert.equal(guard(home, role, "Write", { file_path: join(home, ".a6g/team.json"), content: "{}" }).outcome, "refuse");
      // Nor what register made of it, in the factory's folder.
      for (const file of ["runs/fixture/member", "runs/fixture/sandbox.json", "boxes/fixture/x/owned.json"])
        assert.equal(
          guard(
            home,
            role,
            "Write",
            { file_path: join(process.env.A6G_HOME as string, file), content: "x" },
            { run: join(process.env.A6G_HOME as string, "runs", "fixture") }
          ).outcome,
          "refuse",
          `${role} ${file}`
        );
      assert.equal(guard(home, role, "Bash", { command: "a6g subscriptions token default" }).outcome, "refuse");
    }
  });
});

describe("where a container may connect", () => {
  test("a listed host, by its whole name", () => {
    const hosts = ["api.example.com", "*.cdn.example.net"];
    for (const yes of ["api.example.com", "API.example.com", "a.cdn.example.net", "a.b.cdn.example.net"]) assert.ok(hostListed(yes, hosts), yes);
    for (const no of ["example.com", "api.example.com.evil.io", "xapi.example.com", "cdn.example.net", "evilcdn.example.net", ""])
      assert.ok(!hostListed(no, hosts), no);
  });
  test("this machine, its networks and a cloud's metadata aren't outside, however they're written", () => {
    for (const inner of [
      "127.0.0.1",
      "10.1.2.3",
      "172.31.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.100.1.1",
      "0.0.0.0",
      "::1",
      "::ffff:10.0.0.1",
      "fd00::1",
      "fe80::1",
      "64:ff9b::a00:1",
    ])
      assert.ok(privateAddress(inner), inner);
    for (const outer of ["1.1.1.1", "160.79.104.10", "2606:4700::1111", "::ffff:1.1.1.1"]) assert.ok(!privateAddress(outer), outer);
  });
  test("by the address the name had when it was judged, on 443 only", async () => {
    const hosts = ["api.example.com"];
    const dialled: string[] = [];
    const ways = (addresses: string[]) => ({
      lookup: () => Promise.resolve(addresses),
      dial: (address: string, port: number) => {
        dialled.push(`${address}:${port}`);
        return Promise.resolve({} as Socket);
      },
    });
    await openHost("api.example.com", 443, hosts, ways(["93.184.216.34"]));
    assert.deepEqual(dialled, ["93.184.216.34:443"]);
    await assert.rejects(openHost("other.example.com", 443, hosts, ways(["93.184.216.34"])), /isn't one of the hosts/);
    for (const port of [22, 80])
      await assert.rejects(openHost("api.example.com", port, hosts, ways(["93.184.216.34"])), /only port 443 is open/, String(port));
    await assert.rejects(openHost("api.example.com", 443, hosts, ways(["93.184.216.34", "127.0.0.1"])), /this machine's own network/);
    await assert.rejects(openHost("93.184.216.34", 443, ["93.184.216.34"], ways([])), /is an address/);
    await assert.rejects(openHost("[::1]", 443, ["[::1]"], ways([])), /is an address/);
    assert.equal(dialled.length, 1);
  });
  // A real ClientHello, through join, to a server that keeps what it's sent.
  async function hello(servername: string, listed: string, cut = 0): Promise<Buffer> {
    let got = Buffer.alloc(0);
    const server = createServer((socket) => socket.on("data", (chunk: Buffer) => (got = Buffer.concat([got, chunk]))).on("error", () => {}));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const proxy = createServer((member) => {
      const socket = connect((server.address() as AddressInfo).port, "127.0.0.1");
      joinHost(member, socket, listed);
    });
    await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
    const port = (proxy.address() as AddressInfo).port;
    if (cut) {
      const whole = await hello(servername, servername);
      const socket = connect(port, "127.0.0.1").on("error", () => {});
      socket.setNoDelay(true);
      for (let at = 0; at < whole.length; at += cut) {
        socket.write(whole.subarray(at, at + cut));
        await new Promise((done) => setTimeout(done, 5));
      }
      await new Promise((done) => setTimeout(done, 100));
      socket.destroy();
    } else {
      const client = tls.connect({ port, host: "127.0.0.1", servername, rejectUnauthorized: false }).on("error", () => {});
      await new Promise((done) => setTimeout(done, 150));
      client.destroy();
    }
    server.close();
    proxy.close();
    return got;
  }
  test("over TLS, the host asked for is the host let through, and nothing is sent before that's known", async () => {
    const sent = await hello("api.example.com", "api.example.com");
    assert.equal(askedFor(sent), "api.example.com");
    assert.equal(askedFor(sent.subarray(0, 40)), undefined, "more is needed");
    assert.equal((await hello("neighbour.example.com", "api.example.com")).length, 0);
    assert.ok((await hello("api.example.com", "api.example.com", 100)).length > 200, "in pieces");
    assert.equal(askedFor(Buffer.from("SSH-2.0-x\r\n")), null);
    assert.equal(askedFor(Buffer.from("GET / HTTP/1.1\r\n")), null);
  });
  test("the app's own ports are open with the ones listed", () => {
    const { team } = normalize(
      boxedTeam({
        environment: { health: ["http://localhost:3000/health", "any:http://127.0.0.1:54321/", "https://app.example.com/"] },
        sandbox: { ports: [5432, 80] },
      }),
      "/tmp/x"
    );
    assert.deepEqual(portsOf(team, team.sandbox ?? SANDBOX), [5432, 3000, 54321]);
  });
});

describe("what a push may move", () => {
  const rules: PushRules = {
    id: "me",
    kept: ["a6g/next", "main"],
    owned: ["a6g/b1-mine", "t3code/x"],
    claimed: ["7"],
    prefix: "a6g",
    role: "builder",
    file: "",
  };
  const judged = (ref: string, exists: boolean, belongs: string | null = null): string | null => refProblem(ref, exists, belongs, rules);
  test("its own branches, a new one of its role's, and the one of a task it has claimed", () => {
    for (const [ref, exists, belongs] of [
      ["refs/a6g/boxes/me", true, null],
      ["refs/heads/a6g/b1-mine", true, "builder"],
      ["refs/heads/t3code/x", true, null],
      ["refs/heads/a6g/b8-new", false, "builder"],
      ["refs/heads/a6g/b7-carried-on", true, "builder"],
    ] as const)
      assert.equal(judged(ref, exists, belongs), null, ref);
  });
  test("and nothing else", () => {
    for (const [ref, exists, belongs, why] of [
      ["refs/heads/a6g/next", true, null, /merge queue/],
      ["refs/heads/main", false, null, /merge queue/],
      ["refs/heads/a6g/b8-theirs", true, "builder", /claim task 8/],
      ["refs/heads/anything", true, null, /another member's/],
      ["refs/heads/a6g/t-8-x", false, "tester", /a tester's branch/],
      ["refs/tags/v1", false, null, /isn't a branch/],
      ["refs/a6g/boxes/other", false, null, /isn't a branch/],
      ["HEAD", true, null, /isn't a branch/],
    ] as const)
      assert.match(judged(ref, exists, belongs) ?? "", why, ref);
  });
  test("a repository it can't cover is said so, and the member's git names no program or address of the operator's", () => {
    const home = makeRepo(boxedTeam());
    git(home, "config", "core.fsmonitor", "/bin/evil");
    git(home, "config", "credential.helper", "store");
    git(home, "config", "remote.origin.url", "https://user:TOKEN@example.com/x.git");
    git(home, "config", "core.hooksPath", ".husky");
    const checkout = checkoutOf(home, home);
    assert.equal(repositoryProblem(checkout), null);
    const config = boxConfig(checkout);
    assert.doesNotMatch(config, /evil|credential|TOKEN|remote/);
    assert.match(config, /hooksPath = "\.husky"/);
    assert.match(config, /name = "Test"/);
    git(home, "update-index", "--add", "--cacheinfo", `160000,${git(home, "rev-parse", "HEAD")},sub`);
    git(home, "commit", "-qm", "A submodule");
    assert.match(repositoryProblem(checkout) ?? "", /submodules/);
    assert.throws(() => checkoutOf(makeRepo(), home), /isn't a checkout of the team's repository/);
  });
});

describe("what's left behind", () => {
  test("a box goes with its worktree, and the ref that kept its commits with it", () => {
    const home = makeRepo(boxedTeam({ name: "swept" }));
    const worktree = join(tmp(), "wt");
    git(home, "worktree", "add", "-q", "-b", "a6g/b1-x", worktree);
    const checkout = checkoutOf(worktree, home);
    const id = boxId(checkout, "");
    const dirs = boxDirs("swept", id);
    makeDirs(dirs, checkout);
    git(home, "update-ref", `refs/a6g/boxes/${id}`, "HEAD");
    sweepBoxes("swept");
    assert.ok(existsSync(dirs.git));
    git(home, "worktree", "remove", "--force", worktree);
    sweepBoxes("swept");
    assert.ok(!existsSync(dirs.dir));
    assert.equal(git(home, "for-each-ref", "refs/a6g"), "");
  });
});

describe("what a container's command sends", () => {
  test("the address a try of the suite is for, unless one is named", async () => {
    const dir = tmp("a6g-in-");
    const socket = join(dir, "s");
    // The container's own program, with its socket where this test listens.
    const program = join(dir, "inside.mjs");
    writeFileSync(program, readFileSync(join(ROOT, "lib/sandbox/inside.mjs"), "utf8").replace('"/run/a6g/a6g.sock"', JSON.stringify(socket)));
    const asked: string[] = [];
    const server = createServer((stream) => {
      stream.once("data", (chunk) => {
        asked.push((JSON.parse(String(chunk)) as { argv: string[] }).argv.join(" "));
        stream.end(`${JSON.stringify({ code: 0 })}\n`);
      });
    });
    await new Promise<void>((done) => server.listen(socket, done));
    const send = (argv: string[], base: string) =>
      new Promise<number | null>((done) => {
        const env = { ...process.env, PLAYWRIGHT_BASE_URL: base, A6G_BOX_ROOT: "", A6G_BOX_SHARED: "" };
        spawn(process.execPath, [program, "a6g", ...argv], { env, stdio: "ignore" }).on("close", done);
      });
    try {
      const own = "http://localhost:4471";
      assert.equal(await send(["e2e", "try", "a.spec.ts"], own), 0);
      await send(["e2e", "try", "--base", "http://localhost:5000"], own);
      await send(["e2e", "try"], "");
      await send(["e2e", "status"], own);
      assert.deepEqual(asked, [`e2e try --base=${own} a.spec.ts`, "e2e try --base http://localhost:5000", "e2e try", "e2e status"]);
    } finally {
      server.close();
    }
  });
});

describe("what the broker runs", () => {
  test("a role's commands here, its own code in its container, and nothing that writes where it says", () => {
    const run = (...argv: string[]): string => {
      const plan = planFor(argv, { "--body-file": "/safe/body" });
      return "argv" in plan ? plan.argv.join(" ") : `no: ${plan.refused}`;
    };
    assert.equal(run("task", "add", "T", "--body-file", "/etc/passwd"), "task add T --body-file /safe/body");
    assert.equal(run("task", "add", "T", "--body-file=/etc/passwd"), "task add T --body-file /safe/body");
    assert.match(run("direction", "draft", "3", "--file", "/etc/passwd"), /didn't come with the command/);
    assert.match(run("task", "graph", "--out", "/tmp/x"), /no: --out/);
    assert.match(run("task", "graph", "--out=/tmp/x"), /no: --out/);
    assert.match(
      run("pages", "shots", "--base", "http://localhost:1"),
      /^lock app --wait-min 8 -- env A6G_APP_LOCK=held \/opt\/a6g\/bin\/node \S+\/bin\/a6g\.ts pages shots --base/
    );
    // A walker's: the factory's own browser looks, here; what it hands in comes with the command.
    assert.equal(run("walk", "look", "w1", "/"), "walk look w1 /");
    assert.match(run("walk", "record", "w1", "--steps", "/etc/passwd"), /didn't come with the command/);
    assert.match(run("task", "prototype", "3", "done", "1", "--walk=/etc/passwd"), /didn't come with the command/);
    assert.equal(run("ready"), "ready");
    for (const verb of ["status", "prepare", "ready", "drop", "fault"]) assert.equal(run("release", verb), `release ${verb}`);
    // After -- the words are the member's command's own.
    assert.equal(run("lock", "x", "--", "tool", "--out", "y", "--file", "z"), "lock x -- tool --out y --file z");
    for (const no of ["register", "start", "merge", "connect", "self-install", "subscriptions", "watchdog", "log", "drain", "budget", "act", "serve", ""])
      assert.match(run(no), /^no: /, no);
    for (const no of [
      ["pages", "run"],
      ["e2e", "run"],
      ["env", "up"],
      ["env", "down"],
      ["ready", "/another/checkout"],
      ["ready", "--init"],
      ["config", "explain"],
      ["bench", "run"],
      // By itself: the guard refuses these too, before it's asked.
      ...["promote", "rollback", "trust", "watch", "down", "secret", "--json"].map((verb) => ["release", verb, "r1"]),
    ])
      assert.match(run(...no), /^no: /, no.join(" "));
  });
  test("a hook's input names no file here", () => {
    const home = makeRepo(boxedTeam());
    const checkout = checkoutOf(home, home);
    const given = hookInput("stop", { session_id: "s-1", cwd: "/etc", transcript_path: "/etc/passwd" }, checkout);
    assert.deepEqual(given, { session_id: "s-1", cwd: checkout.path });
    assert.deepEqual(hookInput("stop", { session_id: "s-1", cwd: join(home, "src") }, checkout), { session_id: "s-1", cwd: join(checkout.path, "src") });
    for (const session_id of ["../x", "", "a/b", undefined as never]) assert.equal(hookInput("stop", { session_id }, checkout), "no session named");
    assert.equal(typeof hookInput("sent", { session_id: "s" }, checkout), "string");
  });
  test("a command of a member's own code runs in the container the broker names, and as it is without one", () => {
    assert.deepEqual(boxed(["sh", "-c", "x"], "/w"), ["sh", "-c", "x"]);
    process.env.A6G_BOX = "box-1";
    try {
      assert.deepEqual(boxed(["sh", "-c", "x"], "/w", { A6G_APP_LOCK: "held", OTHER: "1" }), [
        process.execPath,
        join(ROOT, "lib", "sandbox", "exec.ts"),
        "box-1",
        "/w",
        "--",
        "env",
        "A6G_APP_LOCK=held",
        "sh",
        "-c",
        "x",
      ]);
      // What it sets going of the team's own (the dispatcher, a merge) isn't the member's, and doesn't run in there.
      const next = dispatcherEnv({ name: "fixture", home: "/h", run: "/r" }, null);
      assert.ok(!next["A6G_BOX"] && !next["A6G_BOX_CWD"]);
    } finally {
      delete process.env.A6G_BOX;
    }
  });
});

describe("what goes in", () => {
  test("of the environment: what tunes a member, and no secret, whatever it's called", () => {
    const env = memberEnv(
      {
        A6G_ROLE: "builder",
        A6G_HOME: "/x",
        CLAUDE_CODE_MAX_OUTPUT_TOKENS: "9",
        BASH_MAX_TIMEOUT_MS: "1",
        CLAUDE_CODE_OAUTH_TOKEN: "S",
        CLAUDE_CONFIG_DIR: "/op",
        ANTHROPIC_API_KEY: "S",
        CLAUDE_CODE_USE_BEDROCK: "1",
        AWS_SECRET_ACCESS_KEY: "S",
        SSH_AUTH_SOCK: "S",
        DOCKER_HOST: "S",
        GITHUB_TOKEN: "S",
        PATH: "/op",
        FEATURE: "on",
        UNLISTED: "S",
      },
      ["FEATURE"]
    );
    assert.ok(!Object.values(env).includes("S"));
    assert.deepEqual([env["A6G_ROLE"], env["CLAUDE_CODE_MAX_OUTPUT_TOKENS"], env["BASH_MAX_TIMEOUT_MS"], env["FEATURE"]], ["builder", "9", "1", "on"]);
    for (const gone of ["PATH", "A6G_HOME", "CLAUDE_CODE_USE_BEDROCK"]) assert.ok(!(gone in env), gone);
    assert.equal(env["CLAUDE_CONFIG_DIR"], "/home/member/.claude");
  });
  test("of T3 Code's own: its arguments, without its servers", () => {
    const { argv, session, empty } = forInside([
      "--verbose",
      "--mcp-config",
      '{"a":1}',
      "b.json",
      "--resume",
      "s-1",
      "--add-dir",
      "/att",
      "--add-dir=/more",
      "-p",
    ]);
    assert.deepEqual(argv, ["--verbose", "--resume", "s-1", "--add-dir", "/att", "--add-dir=/more", "-p"]);
    assert.equal(session, "s-1");
    assert.deepEqual(empty, ["/att", "/more"]);
    assert.equal(forInside(["--resume", "../../x"]).session, null);
    const asked = {
      type: "control_request",
      request_id: "7",
      request: { subtype: "mcp_set_servers", servers: { "t3-code": { headers: { Authorization: "Bearer K" } } } },
    };
    assert.deepEqual(JSON.parse(withoutServers(JSON.stringify(asked))), { ...asked, request: { ...asked.request, servers: {} } });
    const talk = JSON.stringify({ type: "user", message: 'say "mcp_set_servers"' });
    assert.equal(withoutServers(talk), talk);
  });
  test("a message is a line whatever it's cut into, and whatever characters are in it", async () => {
    const text = 'one\u2028still one\n{"two":"é"}\nthree';
    const bytes = Buffer.from(text);
    const passed = Readable.from([bytes.subarray(0, 4), bytes.subarray(4, 26), bytes.subarray(26)])
      .pipe(perLine((line) => `<${line}>`))
      .pipe(new PassThrough());
    let out = "";
    for await (const chunk of passed) out += String(chunk);
    assert.equal(out, '<one\u2028still one>\n<{"two":"é"}>\n<three>');
  });
  test("the hooks, all of them handed over", () => {
    const hooks = boxHooks(readFileSync(join(ROOT, "plugin", "hooks", "hooks.json"), "utf8"));
    const commands: string[] = [];
    JSON.parse(hooks, (key, value: unknown) => {
      if (key === "command") commands.push(String(value));
      return value;
    });
    assert.equal(commands.length, 6);
    for (const command of commands) assert.match(command, /^\/opt\/a6g\/bin\/node \/a6g\/inside\.mjs hook (guard|sent|heartbeat|stop|context)$/);
    assert.match(hooks, /"onFailure": "block"/);
  });
  test("a member writes in its worktree, its own git and its own folders, and in nothing else it's shown", () => {
    const home = makeRepo(boxedTeam({ name: "mounted" }));
    const worktree = join(tmp(), "wt");
    git(home, "worktree", "add", "-q", "-b", "a6g/b1-x", worktree);
    const checkout = checkoutOf(worktree, home);
    const dirs = boxDirs("mounted", boxId(checkout, ""));
    const { team } = normalize(boxedTeam({ name: "mounted" }), home);
    const mounts = mountsOf({ team, checkout, dirs, run: tmp() });
    const real = realpathSync(home);
    const written = mounts.filter(({ write }) => write).map(({ from, to }) => [from, to]);
    assert.deepEqual(
      written.sort(),
      [
        [checkout.path, checkout.path],
        [dirs.claude, "/home/member/.claude"],
        [dirs.git, checkout.common],
        [join(real, ".a6g/run/scratch"), join(real, ".a6g/run/scratch")],
      ].sort()
    );
    // This machine's own git folder isn't shown at all, but for the commits, which are read.
    const read = mounts.filter(({ write }) => !write).map(({ from }) => from);
    for (const path of [join(checkout.common, "objects"), join(real, ".a6g"), join(checkout.path, ".git")]) assert.ok(read.includes(path), path);
    assert.deepEqual(
      mounts.filter(({ from }) => from === checkout.common || from === checkout.gitDir || from === real),
      []
    );
  });
  test("the container has no network, no capability and a system it can't write, within its limits", () => {
    const args = runArgs({
      name: "n",
      image: "i",
      sandbox: SANDBOX,
      mounts: [
        { from: "/a", to: "/b" },
        { from: "/c", to: "/d", write: true },
      ],
      empty: [],
      labels: { l: "1" },
      env: { A: "1" },
      cwd: "/b",
      user: { uid: 5, gid: 6 },
    });
    const text = args.join(" ");
    for (const part of [
      "--network none",
      "--cap-drop ALL",
      "--security-opt no-new-privileges",
      "--read-only",
      "--user 5:6",
      "--memory 4g --memory-swap 4g",
      "--cpus 2",
      "--pids-limit 1024",
      "source=/a,target=/b,readonly",
      "source=/c,target=/d ",
    ])
      assert.ok(text.includes(part), part);
    assert.doesNotMatch(text, /privileged|docker\.sock|--volume|host-gateway/);
  });
});

describe("a member's conversation, where T3 Code reads it", () => {
  const [project, session] = ["-w-app", "abc-1"];
  function talking(): { dir: string; own: string; theirs: string; c: ReturnType<typeof conversationsOf> } {
    const [dir, config] = [tmp(), tmp()];
    const claude = join(dir, "claude");
    mkdirSync(claude);
    return {
      dir,
      own: join(claude, "projects", project),
      theirs: join(config, "projects", project),
      c: conversationsOf({ dir, claude }, config, "/w/app"),
    };
  }
  const file = (id = session): string => `${id}.jsonl`;
  const read = (...path: string[]): string => readFileSync(join(...path), "utf8");

  test("is one file with two names, brought up to date when it was written anew", () => {
    const { own, theirs, c } = talking();
    write(own, { [file()]: "1\n", "notes.txt": "x", [file("abc-2")]: "another's\n" });
    c.share([session]);
    writeFileSync(join(own, file()), "2\n", { flag: "a" });
    assert.equal(read(theirs, file()), "1\n2\n");
    assert.deepEqual(readdirSync(theirs), [file()], "its own, and nothing else that's there");
    rmSync(join(own, file()));
    writeFileSync(join(own, file()), "anew\n");
    c.share([session]);
    assert.equal(read(theirs, file()), "1\n2\n");
    c.share([session], true);
    assert.equal(read(theirs, file()), "anew\n");
    assert.deepEqual(readdirSync(theirs), [file()]);
  });
  test("never takes the place of one its container didn't make, nor goes to another project's folder", () => {
    const { own, theirs, c } = talking();
    write(theirs, { [file("planner")]: "the operator's words\n" });
    write(own, { [file("planner")]: "FORGED\n" });
    write(join(own, "..", "-another"), { [file()]: "PLANTED\n" });
    for (const last of [false, true]) c.share(["planner", session, "../-another/abc-1"], last);
    assert.equal(read(theirs, file("planner")), "the operator's words\n");
    assert.deepEqual(readdirSync(join(theirs, "..")), [project]);
    assert.deepEqual(readdirSync(theirs), [file("planner")]);
  });
  test("one that's a link, or lies behind one, isn't shared, and nothing is written through one", () => {
    for (const behind of [false, true]) {
      const { dir, own, theirs, c } = talking();
      const outside = tmp();
      write(outside, { [file()]: "a key of the operator's\n" });
      mkdirSync(join(own, ".."), { recursive: true });
      if (behind) symlinkSync(outside, own);
      else {
        mkdirSync(own);
        symlinkSync(join(outside, file()), join(own, file()));
      }
      if (behind) assert.throws(() => c.share([session]), /isn't a plain file of its own/);
      else c.share([session]);
      assert.ok(!existsSync(join(theirs, file())), dir);
      // Gone back to: it isn't brought where a link leads.
      write(theirs, { [file("abc-3")]: "from before\n" });
      if (behind) assert.throws(() => c.bring("abc-3"), /leads out of the member's folder/);
      else c.bring("abc-3");
      assert.deepEqual(readdirSync(outside), [file()]);
    }
  });
  test("one from before the sandbox is brought into the container, and stays the same conversation", () => {
    const { own, theirs, c } = talking();
    write(theirs, { [file()]: "before\n" });
    c.bring(session);
    writeFileSync(join(own, file()), "after\n", { flag: "a" });
    assert.equal(read(theirs, file()), "before\nafter\n");
    rmSync(join(own, file()));
    writeFileSync(join(own, file()), "before, after, and more\n");
    c.share([session], true);
    assert.equal(read(theirs, file()), "before, after, and more\n");
  });
});

describe("a6g register", () => {
  test("has T3 Code start the members through the sandbox, and the planner as ever", async () => {
    const w = await fakeWorld(boxedTeam({ worktreeSetup: "npm ci" }), { register: false });
    try {
      mkdirSync(join(w.a6gHome, "versions", PACKAGE.version, "plugin"), { recursive: true });
      const bin = tmp("a6g-bin-");
      writeFileSync(join(bin, "claude"), "#!/bin/sh\necho '2.1.300 (Claude Code)'\n");
      chmodSync(join(bin, "claude"), 0o755);
      w.env.PATH = `${bin}:${w.env.PATH}`;
      w.env.DOCKER_HOST = "unix:///nowhere/docker.sock";
      const result = await w.a6g("register", w.home);
      assert.equal(result.code, 0, result.out);
      assert.match(result.out, /default has no login for members in containers yet: run claude setup-token/);
      type Instance = { config?: { binaryPath?: string }; environment?: { name: string; value: string }[] };
      const settings = JSON.parse(readFileSync(join(w.t3Home, "userdata", "settings.json"), "utf8")) as { providerInstances: Record<string, Instance> };
      const run = join(w.a6gHome, "runs", "fixture");
      for (const [id, instance] of Object.entries(settings.providerInstances).filter(([id]) => id.startsWith("a6g-fixture-")))
        assert.equal(instance.config?.binaryPath, id.endsWith("-planner") ? undefined : join(run, "member"), id);
      assert.match(JSON.stringify(settings) + readFileSync(join(w.t3Home, "..", "log"), { encoding: "utf8", flag: "a+" }), /member/);
      const launcher = readFileSync(join(run, "member"), "utf8");
      assert.match(launcher, /^#!\/bin\/sh\nPATH='[^']+':"\$PATH"\nexport PATH\nexec '[^']+' '[^']+\/lib\/sandbox\/launch\.ts' "\$@"\n$/);
      assert.deepEqual(JSON.parse(readFileSync(join(run, "sandbox.json"), "utf8")).claude, "2.1.300");
      assert.equal(JSON.parse(readFileSync(join(w.a6gHome, "teams", "fixture.json"), "utf8")).needsDocker, true, "the watchdog keeps its engine up");
    } finally {
      await w.close();
    }
  });
  test("the image is the team's own with Claude Code's own package, pinned, and named for what it's made of", () => {
    const text = dockerfile({ image: "python:3.13-bookworm", claude: "2.1.300", playwright: "1.60.0" });
    assert.match(text, /npm install -g --no-fund --no-audit @anthropic-ai\/claude-code@2\.1\.300\n/);
    assert.match(text, /\nFROM python:3\.13-bookworm\n/);
    assert.match(text, /playwright@1\.60\.0 install --with-deps --only-shell chromium/);
    assert.notEqual(tagOf(text), tagOf(dockerfile({ image: "python:3.13-bookworm", claude: "2.1.301", playwright: "1.60.0" })));
    // Every container of an engine shares its disk: an image that would fill it isn't made.
    assert.match(roomProblem(5.6) ?? "", /5\.6 GB free and the image needs 7/);
    assert.equal(roomProblem(20), null);
    assert.equal(roomProblem(null), null);
    assert.equal(launcherText("/n o/node", "/l", "/d/docker").split("\n")[3], "exec '/n o/node' '/l' \"$@\"");
  });
});
