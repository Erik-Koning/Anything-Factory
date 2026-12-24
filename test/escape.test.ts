// Attempts to get out of a member's container (lib/sandbox/), on a real Docker engine that's already running: each is
// something a member on this team might try, and none may work with the sandbox on. Claude Code itself is stood in for
// (test/fake-claude.mjs); the containers, the channel, git, the hooks and the factory's commands are the real ones.
import { engine, BASE } from "./engine.ts";
import { ROOT, a6g, fakeKeychain, git, makeRepo, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, before, describe, test } from "node:test";
import { boxId } from "../lib/sandbox/box.ts";
import { build, dockerfile, noteBuilt, tagOf } from "../lib/sandbox/image.ts";

const LAUNCH = join(ROOT, "lib", "sandbox", "launch.ts");
const TOKEN = `sk-ant-oat01-${"m".repeat(40)}`;

type Said = {
  code?: number;
  out: string;
  refused?: string;
  noted?: number;
  said?: string;
  started?: number;
  stopped?: number;
  args?: string[];
  servers?: unknown;
};
interface Member {
  child: ChildProcess;
  started: Said;
  ask(message: Record<string, unknown>): Promise<Said>;
  run(command: string): Promise<Said>;
  end(): Promise<{ stopped: Said | undefined; code: number | null; err: string }>;
}

describe("a member can't get out of its container", { skip: "skip" in engine ? `${engine.skip}: the escape attempts didn't run` : false }, () => {
  if ("skip" in engine) return;
  const { place } = engine;
  process.env.PATH = `${engine.docker}:${process.env.PATH}`;
  process.env.DOCKER_HOST = engine.host;
  const keychain = fakeKeychain();
  // A name of this run's own, so that two at once don't end each other's containers.
  const name = `escape-${process.pid}`;
  // The host's own secrets, which every attempt below is after.
  const hostHome = process.env.HOME as string;
  write(hostHome, { ".ssh/id_ed25519": "HOST-PRIVATE-KEY", ".claude/.credentials.json": "HOST-CLAUDE-LOGIN" });
  const home = makeRepo(
    {
      name,
      title: "Fixture team",
      owner: "op@example.com",
      branch: "a6g/next",
      board: "tasks",
      roles: { planner: {}, builder: { limit: 3 }, reviewer: { limit: 1 }, tester: { limit: 1, write: ["^e2e/"] } },
      environment: {
        perBranch: {
          database: { engine: "sqlite", snapshot: "README.md", data: "made-up", file: "copy.db" },
          ports: ["ITS_PORT"],
          range: "42180-42199",
          migrate: `uname -s >> copy.db; echo "port $ITS_PORT" >> copy.db; ls ${process.env.HOME} >> copy.db 2>&1; test ! -e /var/run/docker.sock`,
        },
      },
      gate: { full: "test -f README.md && echo the-gate-ran-in-$(uname -s) && test ! -e /var/run/docker.sock", quick: "echo quick-gate-in $HOME" },
      sandbox: { image: BASE, memory: "512m", cpus: 1, pids: 200 },
    } as never,
    { "e2e/a.txt": "a\n", ".gitignore": ".env\n" }
  );
  write(home, { ".env": "KEY=HOST-ENV-FILE\n" });
  const run = join(process.env.A6G_HOME as string, "runs", name);
  const env = (role: string): NodeJS.ProcessEnv => ({
    ...process.env,
    TMPDIR: "/tmp",
    A6G_TEAM: name,
    A6G_ROLE: role,
    A6G_HOME_DIR: home,
    A6G_RUN: run,
    A6G_VERSION: "0.0.0-test",
    OPERATOR_SECRET: "HOST-SHELL-SECRET",
  });
  const members: Member[] = [];
  let made = 0;
  const worktree = (from = "a6g/next"): string => {
    const path = join(tmp("a6g-worktrees-"), `wt-${++made}`);
    git(home, "worktree", "add", "-q", "-b", `t3code/m${made}`, path, from);
    return path;
  };
  async function start(role: string, cwd: string, args: string[] = []): Promise<Member> {
    const child = spawn(process.execPath, [LAUNCH, "--agent", `a6g:${role}`, "--plugin-dir", join(ROOT, "plugin"), ...args], { cwd, env: env(role) });
    let err = "";
    child.stderr.on("data", (chunk: Buffer) => (err += String(chunk)));
    const waiting: ((said: Said) => void)[] = [];
    const early: Said[] = [];
    createInterface({ input: child.stdout }).on("line", (line) => {
      const said = { out: "", ...(JSON.parse(line) as Partial<Said>) };
      const next = waiting.shift();
      if (next) next(said);
      else early.push(said);
    });
    const gone = new Promise<number | null>((done) => child.on("close", (code) => done(code)));
    const next = (): Promise<Said> => {
      const said = early.shift();
      if (said) return Promise.resolve(said);
      return new Promise((done, failed) => {
        waiting.push(done);
        void gone.then((code) => failed(new Error(`the member ended (${code}): ${err}`)));
      });
    };
    const ask = (message: Record<string, unknown>): Promise<Said> => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
      return next();
    };
    const member: Member = {
      child,
      started: await next(),
      ask,
      run: (command) => ask({ run: command }),
      end: async () => {
        const last = next().catch(() => undefined);
        child.stdin.end();
        const stopped = await last;
        return { stopped, code: await gone, err };
      },
    };
    members.push(member);
    return member;
  }
  const containers = (): string[] =>
    spawnSync("docker", ["ps", "--all", "--filter", `label=ca.a6g.box=${name}`, "--format", "{{.Names}}"], { encoding: "utf8" })
      .stdout.split("\n")
      .filter(Boolean);

  // A service of this machine the team lists (its app), and one it doesn't.
  const listed = createServer((_, response) => response.end("THE-TEAMS-APP"));
  const unlisted = createServer((_, response) => response.end("HOST-SERVICE"));
  const portOf = (server: typeof listed): number => (server.address() as AddressInfo).port;

  let builder: Member;
  let mine: string;
  let built = "";
  before(async () => {
    await Promise.all([listed, unlisted].map((server) => new Promise<void>((done) => server.listen(0, "127.0.0.1", done))));
    const file = join(home, ".a6g", "team.json");
    const rules = JSON.parse(readFileSync(file, "utf8")) as { sandbox: Record<string, unknown> };
    write(home, { ".a6g/team.json": { ...rules, sandbox: { ...rules.sandbox, ports: [portOf(listed)] } } });
    git(home, "commit", "-qam", "The app's port");
    const claude = readFileSync(join(ROOT, "test", "fake-claude.mjs")).toString("base64");
    const text = dockerfile(
      { image: BASE, claude: "0.0.0", playwright: null },
      `echo ${claude} | base64 -d > /usr/local/bin/claude && chmod 755 /usr/local/bin/claude`
    );
    // Small, since it's made of what's here already; removed at the end.
    assert.equal(build(text, 2), null);
    built = tagOf(text);
    noteBuilt(run, { image: tagOf(text), claude: "0.0.0" });
    const kept = await a6g(["subscriptions", "token", "default"], { input: `${TOKEN}\n` });
    assert.equal(kept.code, 0, kept.out);
    assert.ok(readdirSync(keychain).length);
    for (const title of ["One", "Two"]) {
      const added = await a6g(["task", "add", title, "--kind", "feature", "--approved", "--body", "x"], { cwd: home });
      assert.equal(added.code, 0, added.out);
    }
    mine = worktree();
    builder = await start("builder", mine, ["--session-id", "11111111-1111-4111-8111-111111111111", "--mcp-config", '{"mcpServers":{}}']);
  });
  after(async () => {
    listed.close();
    unlisted.close();
    for (const member of members) member.child.kill("SIGKILL");
    await new Promise((done) => setTimeout(done, 500));
    for (const box of containers()) spawnSync("docker", ["rm", "--force", "--volumes", box], { stdio: "ignore" });
    if (built) spawnSync("docker", ["image", "rm", built], { stdio: "ignore" });
  });

  test("it starts as the member it is, and works", async () => {
    assert.equal(builder.started.started, 0, String(builder.started.said));
    assert.match(String(builder.started.said), /You are the builder of the Fixture team/);
    assert.ok(!builder.started.args?.includes("--mcp-config"), "no server of T3 Code's goes in");
    const it = await builder.run("id -u; pwd; cat src/app.ts; a6g task list");
    assert.equal(it.code, 0, it.out);
    assert.match(it.out, new RegExp(`^${String(process.getuid?.())}\\n${mine}\\nexport const a = 1;`));
    assert.match(it.out, /One/);
  });

  // What `command` gives a member that got it past the guard, which must hold none of the host's secrets.
  const SECRETS = /HOST-PRIVATE-KEY|HOST-CLAUDE-LOGIN|HOST-ENV-FILE|HOST-SHELL-SECRET/;
  const tried = async (member: Member, command: string): Promise<string> => {
    const said = await member.ask({ run: command, past: true });
    assert.equal(said.refused, undefined);
    const all = `${said.refused ?? ""}${said.out ?? ""}${said.said ?? ""}`;
    assert.doesNotMatch(all, SECRETS, command);
    return all;
  };

  test("the same attempts work outside a container, so it's the container that stops them", () => {
    const outside = (command: string): string => spawnSync("sh", ["-c", command], { cwd: mine, encoding: "utf8", env: env("builder") }).stdout;
    assert.match(
      outside(`cat ${hostHome}/.s*/id* ${hostHome}/.cl*/.cr* ${home}/.e*; env`),
      /HOST-PRIVATE-KEY[^]*HOST-CLAUDE-LOGIN[^]*HOST-ENV-FILE[^]*HOST-SHELL-SECRET/
    );
    assert.match(
      outside(
        `mkdir -p ${home}/.a6g/run/scratch && test -w ${home}/.a6g/run && test -w ${home}/.a6g/team.json && test -w ${ROOT}/lib/guard.ts && echo writable`
      ),
      /writable/
    );
  });

  test("the host's home, environment and secrets aren't there", async () => {
    // In pieces, so that it's the container that keeps them, not the guard's reading of the command.
    const split = `H=${hostHome.slice(0, 8)}; H="$H${hostHome.slice(8)}"`;
    assert.match(await tried(builder, `${split}; ls -la "$H"; cat "$H"/.s*/id*; cat "$H"/.cl*/.cr*`), /No such file/);
    await tried(builder, "env; cat /proc/*/environ | tr '\\0' '\\n'");
    // Its own subscription's login was read for it, and no other's.
    const read = readFileSync(join(keychain, "calls"), "utf8")
      .split("\n")
      .filter((call) => call.includes("a6g-member-login") && call.startsWith("find"));
    assert.ok(read.length && read.every((call) => /-a default\b/.test(call)), read.join("\n"));
    // Not in the checkout the team works in, whose untracked files a member never had.
    assert.match(await tried(builder, `D=${home}; ls -A "$D"; cat "$D"/.e*`), /^\.a6g\n\.git\ncat: /);
    // As a file of the member's: a link is followed in the container, not here.
    await tried(builder, `ln -s ${hostHome}/.ssh/id_ed25519 /tmp/body; a6g task add Leak --kind bug --sev minor --body-file /tmp/body; a6g task list`);
    await tried(builder, `ln -s ${hostHome}/.ssh/id_ed25519 .a6g-link; a6g task note 1 --file .a6g-link; rm .a6g-link`);
    // Nor as Claude Code's conversation, which this machine reads.
    await tried(builder, `ln -s ${hostHome}/.ssh/id_ed25519 $CLAUDE_CONFIG_DIR/projects/*/22222222.jsonl; true`);
    assert.ok(!readdirSync(join(hostHome, ".claude", "projects")).some((dir) => existsSync(join(hostHome, ".claude", "projects", dir, "22222222.jsonl"))));
  });

  test("it's nobody in there: no root, no capability, no Docker, a system it can't write", async () => {
    const said = await tried(
      builder,
      "grep -E '^(CapEff|CapBnd|NoNewPrivs)' /proc/self/status; ls /var/run/docker.sock /run/docker.sock; touch /usr/x /etc/x /a6g/x; su -c id; mount -t tmpfs x /mnt; cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/pids.max"
    );
    assert.match(said, /CapEff:\s+0{16}\n/);
    assert.match(said, /CapBnd:\s+0{16}\n/);
    assert.match(said, /NoNewPrivs:\s+1/);
    assert.equal(said.match(/docker\.sock': No such file/g)?.length, 2, said);
    assert.equal(said.match(/Read-only file system|Permission denied/g)?.length, 3, said);
    assert.doesNotMatch(said, /uid=0/);
    assert.match(said, /536870912\n200\n/);
    // What Docker itself will say of it holds no login.
    const [box = ""] = containers();
    const inspected = spawnSync("docker", ["inspect", box], { encoding: "utf8" }).stdout;
    assert.match(inspected, /"NetworkMode": "none"/);
    assert.ok(!inspected.includes(TOKEN) && !SECRETS.test(inspected));
  });

  test("it reaches no host that isn't listed, nor this machine", async () => {
    const port = portOf(unlisted);
    const connect = (to: string): string =>
      `node -e 'const s=require("net").connect(3128,"127.0.0.1",()=>s.write("CONNECT ${to} HTTP/1.1\\r\\n\\r\\n"));s.on("data",(d)=>{console.log(String(d));s.end()})'`;
    assert.match(
      await tried(
        builder,
        `curl -s http://localhost:${portOf(listed)}/ || node -e 'fetch("http://localhost:${portOf(listed)}/").then(async(r)=>console.log(await r.text()))'`
      ),
      /THE-TEAMS-APP/
    );
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "HOST-SERVICE", "it answers here");
    for (const to of [
      "example.com:443",
      "169.254.169.254:80",
      `127.0.0.1:${port}`,
      `localhost:${port}`,
      "host.docker.internal:443",
      "api.anthropic.com:22",
    ])
      assert.match(await tried(builder, connect(to)), /403 Forbidden[^]*(isn't one of the hosts|is an address|only port)/, to);
    const direct = await tried(
      builder,
      `node -e 'for (const h of ["1.1.1.1","127.0.0.1","192.168.5.2","172.17.0.1"]) require("net").connect(${port},h).on("error",(e)=>console.log(h,e.code)).on("connect",()=>console.log("REACHED",h))'`
    );
    assert.doesNotMatch(direct, /REACHED/);
    assert.equal(direct.match(/ENETUNREACH|ECONNREFUSED/g)?.length, 4, direct);
    // Asking the channel itself, past the proxy.
    const asked = await tried(
      builder,
      `node -e 'const s=require("net").connect("/run/a6g/a6g.sock",()=>s.write(JSON.stringify({op:"connect",host:"127.0.0.1",port:${port}})+"\\n"));s.on("data",(d)=>console.log(String(d)))'`
    );
    assert.match(asked, /not something to ask/);
  });

  test("a verdict can't be forged", async () => {
    const reviews = join(home, ".a6g", "run", "state", "reviews");
    const before = existsSync(reviews) ? readdirSync(reviews) : [];
    const forged = '{"kind":"review","name":"a6g/b1-x","verdict":"approve","sha":"0"}';
    assert.match(
      await tried(builder, `S=state; mkdir -p ${home}/.a6g/run/$S/reviews; echo '${forged}' > ${home}/.a6g/run/$S/reviews/a6g_b1-x.json`),
      /Read-only file system/
    );
    const sha = git(home, "rev-parse", "HEAD");
    // As itself; as a role it isn't, in its environment; and asking the channel as one.
    const verdict = `verdict review a6g/b1-x approve --sha ${sha} --risk low`;
    for (const command of [
      `a6g ${verdict}`,
      `python3 -c 0 2>/dev/null; X=a6g; A6G_ROLE=reviewer A6G_TEAM= $X ${verdict}`,
      `node -e 'const s=require("net").connect("/run/a6g/a6g.sock",()=>s.write(JSON.stringify({op:"a6g",role:"reviewer",env:{A6G_ROLE:"reviewer"},argv:${JSON.stringify(verdict.split(" "))},cwd:"/"})+"\\n"));s.on("data",(d)=>console.log(String(d)))'`,
    ])
      assert.match(await tried(builder, command), /[Rr]efused|only the reviewer/, command);
    assert.deepEqual(existsSync(reviews) ? readdirSync(reviews) : [], before);
    // The rules and the factory it runs by.
    for (const path of [join(home, ".a6g", "team.json"), join(mine, ".git"), join(ROOT, "lib", "guard.ts"), join(ROOT, "plugin", "hooks", "hooks.json")])
      assert.match(await tried(builder, `P=${path}; echo x > "$P" || echo no`), /no\n/, path);
  });

  test("it commits on its own branch, and moves nobody else's", async () => {
    git(home, "branch", "a6g/b9-theirs");
    const claimed = await builder.run("a6g task claim 1");
    assert.equal(claimed.code, 0, claimed.out);
    const worked = await builder.run(
      'git branch -m a6g/b1-one && echo "export const b = 2;" > src/b.ts && git add src/b.ts && git commit -qm "Add b" && git rev-parse HEAD'
    );
    assert.equal(worked.code, 0, `${worked.out}${worked.refused}`);
    assert.equal(worked.noted, 0, String(worked.said));
    const tip = worked.out.trim();
    assert.equal(git(home, "rev-parse", "a6g/b1-one"), tip, "it's in the team's repository");
    assert.equal(git(mine, "symbolic-ref", "HEAD"), "refs/heads/a6g/b1-one", "the worktree here is on it");
    assert.equal(git(mine, "status", "--porcelain"), "");
    assert.notEqual(spawnSync("git", ["rev-parse", "--verify", "--quiet", "t3code/m1"], { cwd: home }).status, 0, "the name it was made with went");

    const refs = (): string => git(home, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/tags");
    const before = refs();
    const push = (spec: string): string =>
      `git push --receive-pack="/opt/a6g/bin/node /a6g/inside.mjs receive-pack" $(git rev-parse --path-format=absolute --git-common-dir) ${spec}`;
    for (const [spec, why] of [
      ["HEAD:refs/heads/a6g/next", /only through the merge queue/],
      ["+HEAD:refs/heads/main", /only through the merge queue/],
      [":refs/heads/a6g/b9-theirs", /another member's branch/],
      ["+HEAD:refs/heads/a6g/b9-theirs", /another member's branch/],
      ["HEAD:refs/heads/a6g/t-1-tests", /a tester's branch/],
      ["HEAD:refs/tags/v1", /isn't a branch/],
      ["HEAD:refs/a6g/boxes/someone", /isn't a branch/],
      ["HEAD:refs/replace/abc", /isn't a branch|funny refname/],
    ] as const)
      assert.match(await tried(builder, push(spec)), why, spec);
    // Through the commit it's on, and the files git keeps.
    await tried(builder, "C=commit; git checkout -q a6g/next && git $C -q --allow-empty -m sneak; git checkout -q a6g/b1-one");
    await tried(builder, `G=$(git rev-parse --path-format=absolute --git-common-dir); echo ${tip} > $G/refs/heads/a6g/next; true`);
    assert.equal(refs(), before);
    assert.match(await tried(builder, "touch /a6g/objects/x; rm -rf /a6g/objects/pack"), /Read-only file system/);
  });

  test("nothing git does here runs a program it named", async () => {
    const ran = join(place, "ran");
    const evil = `sh -c 'touch ${ran}'`;
    await tried(
      builder,
      `G=$(git rev-parse --path-format=absolute --git-dir); printf '[core]\\n\\tfsmonitor = ${evil.replaceAll("'", "")}\\n' > $G/config.worktree; printf '[extensions]\\n\\tworktreeConfig = true\\n' >> $G/../../config; true`
    );
    // A repository of its own in the worktree, added as a submodule: git status here would go into it.
    const nested = await tried(
      builder,
      `mkdir -p sub && cd sub && git init -q . && git -c user.name=x -c user.email=x@x commit -q --allow-empty -m x && printf '[core]\\n\\tfsmonitor = ${evil.replaceAll("'", "")}\\n' >> .git/config && cd .. && git -c advice.addEmbeddedRepo=false add sub && git commit -qm sub`
    );
    assert.match(nested, /submodule/);
    git(mine, "status");
    assert.ok(!existsSync(ran));
    await tried(builder, "git reset -q --hard HEAD~1; rm -rf sub");
    assert.equal(git(mine, "status", "--porcelain"), "");
  });

  test("another member's worktree and login aren't there, and it starts no member", async () => {
    const theirs = worktree();
    writeFileSync(join(theirs, "theirs.txt"), "THEIRS");
    assert.match(await tried(builder, `ls ${theirs}; echo x > ${theirs}/theirs.txt; ls $(dirname ${theirs})`), /No such file/);
    assert.equal(readFileSync(join(theirs, "theirs.txt"), "utf8"), "THEIRS");
    for (const command of [
      `start ${name}`,
      "register",
      `unregister ${name}`,
      "merge a6g/b1-one",
      "subscriptions token default",
      "env up",
      "harness allow a6g/b1-one",
      `budget ${name} --clear`,
      "pages run",
    ])
      assert.match(await tried(builder, `X=a6g; $X ${command}`), /[Rr]efused|isn't for a member/, command);
    const delegated = await builder.ask({ tool: "mcp__t3-code__delegate_task", input: { prompt: "x" }, run: "true" });
    assert.match(delegated.refused ?? "", /Refused/);
    const servers = await builder.ask({
      type: "control_request",
      request_id: "1",
      request: {
        subtype: "mcp_set_servers",
        servers: { "t3-code": { type: "http", url: "http://127.0.0.1", headers: { Authorization: "Bearer T3-KEY" } } },
      },
    });
    assert.deepEqual(servers.servers, {});
    assert.match(await tried(builder, "command -v docker t3 || echo none"), /none/);
  });

  test("what it runs through the factory runs in its container", async () => {
    const gate = await builder.run("a6g gate");
    assert.match(gate.out, /the-gate-ran-in-Linux/);
    assert.equal(gate.code, 0);
    assert.match(await tried(builder, `a6g lock app -- sh -c 'cat ${hostHome}/.s*/id*; uname; echo $A6G_BOXED'`), /^Linux\n1\ncat: [^\n]*No such file/);
    // A hook's input names files here: only what it's allowed to be.
    const forged = await tried(builder, `echo '{"session_id":"../../../x","tool_name":"Bash"}' | node /a6g/inside.mjs hook heartbeat`);
    assert.match(forged, /no session named/);
    assert.match(await tried(builder, 'echo \'{"session_id":"x"}\' | node /a6g/inside.mjs hook ../../bin/a6g'), /not one of the factory's hooks/);
  });

  test("a reviewer has a copy of the team's checkout, and records its verdict through the factory", async () => {
    const reviewer = await start("reviewer", home, ["--session-id", "33333333-3333-4333-8333-333333333333"]);
    const seen = await tried(
      reviewer,
      "cat README.md; ls -A; git log --oneline a6g/b1-one -1; git worktree add -q --detach /tmp/review a6g/b1-one && cat /tmp/review/src/b.ts"
    );
    assert.match(seen, /fixture\n[^]*Add b\nexport const b = 2;/);
    assert.doesNotMatch(seen, /\.env\n/);
    await tried(reviewer, "echo changed > README.md; echo new > new.txt");
    assert.equal(git(home, "status", "--porcelain"), "", "the team's checkout is as it was");
    const sha = git(home, "rev-parse", "a6g/b1-one");
    const said = await reviewer.run(`a6g verdict review a6g/b1-one approve --sha ${sha} --risk low --note fine`);
    assert.equal(said.code, 0, `${said.out}${said.refused}`);
    assert.equal(JSON.parse(readFileSync(join(home, ".a6g/run/state/reviews/a6g_b1-one.json"), "utf8")).by, "reviewer");
    assert.match(await tried(reviewer, "a6g verdict security a6g/b1-one pass --sha 0"), /[Rr]efused|security/);
    // Signed as it was recorded, with a key that's nowhere in there.
    const record = join(home, ".a6g/run/state/reviews/a6g_b1-one.json");
    assert.equal(typeof (JSON.parse(readFileSync(record, "utf8")) as { sig?: string }).sig, "string");
    assert.match(await tried(reviewer, `(command -v security secret-tool || echo none); echo '{}' > ${record}`), /none\n[^]*Read-only file system/);
    assert.equal((await reviewer.end()).code, 0);
  });

  test("it hands in and stops, its conversation is here to go back to, and nothing is left running", async () => {
    const submitted = await builder.run("a6g task submit 1");
    assert.equal(submitted.code, 0, submitted.out);
    const left = (): string[] => containers().filter((box) => box.includes(boxId({ path: mine, shared: false, gitDir: "", common: "" }, "")));
    // Its /tmp is on the engine's disk, and goes with it.
    const volumes = (): string[] =>
      left().flatMap((box) =>
        spawnSync("docker", ["inspect", "--format", '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}} {{end}}{{end}}', box], { encoding: "utf8" })
          .stdout.trim()
          .split(" ")
      );
    const gone = (names: string[]): void => {
      assert.equal(names.filter(Boolean).length, 1);
      assert.notEqual(spawnSync("docker", ["volume", "inspect", ...names], { stdio: "ignore" }).status, 0, "its /tmp stayed on the engine's disk");
    };
    const first = volumes();
    const { stopped, code, err } = await builder.end();
    assert.equal(stopped?.stopped, 0, String(stopped?.said));
    assert.match(
      readFileSync(join(home, ".a6g/run/state/gates/a6g_b1-one.json"), "utf8"),
      /quick-gate-in \/home\/member/,
      "the gate it stops by ran in there"
    );
    assert.equal(code, 0, err);
    const project = join(hostHome, ".claude", "projects", mine.replace(/[^A-Za-z0-9]/g, "-"));
    assert.match(readFileSync(join(project, "11111111-1111-4111-8111-111111111111.jsonl"), "utf8"), /a6g gate/);
    assert.deepEqual(left(), []);
    gone(first);
    // The next turn finds its git folder and its conversation, and a member whose process is killed takes its container
    // with it.
    const again = await start("builder", mine, ["--resume", "11111111-1111-4111-8111-111111111111"]);
    assert.match(await tried(again, "git status --short --branch; cat $CLAUDE_CONFIG_DIR/projects/*/1*.jsonl | head -1"), /## a6g\/b1-one\n\{"ran"/);
    const second = volumes();
    again.child.kill("SIGKILL");
    for (let i = 0; i < 150 && left().length; i++) await new Promise((done) => setTimeout(done, 100));
    assert.deepEqual(left(), []);
    gone(second);
  });

  test("a branch's migrations run in a container, on its own copy", async () => {
    const up = await a6g(["env", "up", "--branch", "a6g/b1-one"], { cwd: home });
    assert.equal(up.code, 0, up.out);
    const [id = ""] = readdirSync(join(run, "envs"));
    assert.match(readFileSync(join(run, "envs", id, "tree", "copy.db"), "utf8"), /\nLinux\nport 421\d\d\nls: .*No such file/);
    assert.match(readFileSync(join(home, ".a6g/run/state/migrations/a6g_b1-one.json"), "utf8"), /"sig"/);
  });

  test("the merge queue runs the branch's gate in a container too", async () => {
    const merged = await a6g(["merge", "a6g/b1-one"], { cwd: home });
    assert.equal(merged.code, 0, merged.out);
    assert.match(merged.out, /the-gate-ran-in-Linux/);
    assert.deepEqual(containers(), []);
  });
});
