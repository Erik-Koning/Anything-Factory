// Environments of a branch's own (lib/branch-env.ts): the setting, leased ports, a copy of the database with the
// branch's migrations run on it, the limit, the clean-up, and the merge queue's wait for them. The ones with containers
// are real ones, on a Docker engine that's already running, and don't run where there's none or its image isn't there.
import { engine } from "./engine.ts";
import { fakeWorld } from "./fake-t3.ts";
import { a6g, baseTeam, commit, fakeKeychain, git, guard, makeRepo, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  appPorts,
  type BranchEnv,
  branchEnvs,
  branchPorts,
  bringDown,
  bringUp,
  envId,
  envVars,
  leasePorts,
  linksOut,
  migrationProblem,
  sweepEnvs,
} from "../lib/branch-env.ts";
import { loadTeam, normalize, type RawTeam, SANDBOX, type Team } from "../lib/config.ts";
import { compile } from "../lib/prompts.ts";

fakeKeychain();
const POSTGRES = "postgres:17-alpine";
const withEnv = (perBranch: Record<string, unknown>, more: RawTeam = {}): RawTeam => baseTeam({ environment: { perBranch }, ...more } as RawTeam);
const query = (file: string, sql: string): string => execFileSync("sqlite3", [file, sql], { encoding: "utf8" }).trim();

const SQLITE = {
  database: { engine: "sqlite", snapshot: ".a6g/snapshots/dev.sqlite", data: "made-up", file: "data/app.sqlite" },
  migrate: "for f in migrations/*.sql; do sqlite3 data/app.sqlite < $f || exit 1; done; echo $APP_PORT > /dev/null",
  migrations: ["^migrations/"],
  ports: ["APP_PORT"],
  range: "42100-42119",
};
let n = 0;
function repo(
  perBranch: Record<string, unknown>,
  more: RawTeam = {}
): { home: string; run: string; team: Team; branch(name: string, files: Record<string, unknown>): string } {
  const name = `envs-${process.pid}-${++n}`;
  const home = makeRepo(withEnv(perBranch, { name, ...more }), { "migrations/000.sql": "create table if not exists done (id text);\n" });
  const snapshot = join(home, ".a6g", "snapshots", "dev.sqlite");
  write(home, { ".a6g/snapshots/.keep": "" });
  execFileSync("sqlite3", [snapshot, "create table people (name text); insert into people values ('Made Up');"]);
  git(home, "add", "-A");
  git(home, "commit", "-qm", "The snapshot");
  const run = join(process.env.A6G_HOME as string, "runs", name);
  return {
    home,
    run,
    team: loadTeam(home),
    branch(branch, files) {
      git(home, "checkout", "-q", "-b", branch, "a6g/next");
      const sha = commit(home, files, `work on ${branch}`);
      git(home, "checkout", "-q", "a6g/next");
      return sha;
    },
  };
}

describe("team.json environment.perBranch", () => {
  const problems = (perBranch: unknown): string => normalize(withEnv(perBranch as never), "/tmp/x").problems.join("\n");
  test("off unless it's set; defaults when it is", () => {
    assert.equal(normalize(baseTeam(), "/tmp/x").team.environment.perBranch, null);
    const { team, problems: none } = normalize(withEnv({ compose: "compose.yml" }), "/tmp/x");
    assert.deepEqual(none, []);
    const { range, most, hours, timeLimitMin, ports, database, migrations } = team.environment.perBranch ?? assert.fail();
    assert.deepEqual([range, most, hours, timeLimitMin, ports, database, migrations], [[42000, 42999], 2, 24, 30, [], null, []]);
  });
  test("a setting nothing could act on is refused", () => {
    const db = { engine: "postgres", snapshot: "s.sql", data: "scrubbed", service: "db" };
    for (const [perBranch, said] of [
      [{}, /compose .* or script/],
      [{ compose: "c.yml", script: "x" }, /not both/],
      [{ compose: "/etc/c.yml" }, /a path in the checkout/],
      [{ compose: "../c.yml" }, /a path in the checkout/],
      [{ compose: "c.yml", database: { ...db, data: undefined } }, /"made-up" or "scrubbed"/],
      [{ compose: "c.yml", database: { ...db, data: "production" } }, /"made-up" or "scrubbed"/],
      [{ compose: "c.yml", database: { ...db, engine: "oracle" } }, /postgres, mysql, mongodb, sqlite/],
      [{ compose: "c.yml", database: { ...db, service: undefined } }, /the compose service/],
      [{ script: "x", database: db }, /only with compose/],
      [{ compose: "c.yml", database: { ...db, file: "x" } }, /only for it/],
      [{ database: { ...SQLITE.database, file: undefined } }, /where in the checkout/],
      [{ compose: "c.yml", migrate: "x" }, /migrate: needs/],
      [{ compose: "c.yml", migrations: ["x"] }, /migrations: needs/],
      [{ compose: "c.yml", range: "80-90" }, /ports from 1024/],
      [{ compose: "c.yml", ports: ["A6G_X"] }, /a variable's name/],
      [{ compose: "c.yml", most: 0 }, /most/],
    ] as const)
      assert.match(problems(perBranch), said, JSON.stringify(perBranch));
  });
  test("only a team that has it reads of it, and only the planner starts one", async () => {
    const { home, run } = repo(SQLITE);
    assert.match((await a6g(["check"], { cwd: home })).out, /^ok +a branch can have an environment of its own .*: 2 at once, 24 hours each/m);
    rmSync(join(home, ".a6g/snapshots/dev.sqlite"));
    assert.match((await a6g(["check"], { cwd: home })).out, /^FAIL +team\.json environment\.perBranch: \.a6g\/snapshots\/dev\.sqlite isn't there/m);
    assert.match(compile(loadTeam(home), "planner"), /a6g env up --branch <b>.*made-up data.*merges only once this ran/);
    assert.match(compile(loadTeam(home), "builder"), /`a6g env status`.*each branch's own/);
    assert.doesNotMatch(compile(loadTeam(makeRepo()), "planner"), /--branch <b>|each branch's own/);
    assert.equal(
      guard(home, "builder", "Write", { file_path: join(home, ".a6g/run/state/migrations/a6g_b1-x.json"), content: "{}" }, { run }).outcome,
      "refuse"
    );
    assert.equal(guard(home, "planner", "Write", { file_path: join(home, ".a6g/snapshots/dev.sqlite"), content: "x" }, { run }).outcome, "refuse");
  });
});

describe("leased ports", () => {
  test("no two environments get one, nor one something listens on; a lease whose environment is gone is free again", async () => {
    const run = tmp("a6g-run-");
    const busy = createServer();
    await new Promise<void>((done) => busy.listen(0, done));
    const port = (busy.address() as AddressInfo).port;
    if (port > 65_530) return void busy.close();
    // Only one that's still there keeps its ports.
    const lease = async (branch: string, names: string[]) => {
      const ports = await leasePorts(names, [port, port + 5], { run, branch });
      write(run, { [`envs/${(await import("../lib/branch-env.ts")).envId(branch)}/env.json`]: { branch, ports } });
      return Object.values(ports);
    };
    const first = await lease("one", ["A", "B"]);
    const second = await lease("two", ["A", "B"]);
    assert.ok(!first.includes(port) && !second.includes(port));
    assert.equal(new Set([...first, ...second]).size, 4);
    await assert.rejects(lease("three", ["A", "B", "C", "D"]), /no port is free/);
    busy.close();
    const gone = tmp("a6g-run-");
    await leasePorts(["A"], [port, port], { run: gone, branch: "x" });
    assert.deepEqual(await leasePorts(["A"], [port, port], { run, branch: "four" }), { A: port });
  });

  test("the team's own app keeps its ports, down or not", async () => {
    const pages = { appUrl: "http://localhost:42160", list: [{ id: "home", path: "/" }] };
    const { home, run, branch } = repo({ ...SQLITE, range: "42160-42162" }, { pages } as RawTeam);
    const place = { home, run, team: loadTeam(home) };
    assert.deepEqual(appPorts({ ...place.team, environment: { ...place.team.environment, health: ["any:http://127.0.0.1:42161/up"] } }), [42160, 42161]);
    branch("a6g/b1-x", { "a.txt": "a" });
    const env = await bringUp(place, "a6g/b1-x");
    assert.notEqual(env.ports["APP_PORT"], 42160);
    await bringDown(place, "a6g/b1-x");
  });
});

describe("a branch's own environment", () => {
  test("its migrations run on a copy; the snapshot and the checkout stay as they were; the merge queue waits for it, and clears it", async () => {
    const { home, run, branch } = repo(SQLITE);
    const cwd = { cwd: home };
    branch("a6g/b1-age", { "migrations/001.sql": "alter table people add column age int;\n" });
    const approve = () =>
      a6g(["verdict", "review", "a6g/b1-age", "approve", "--sha", git(home, "rev-parse", "a6g/b1-age"), "--risk", "low", "--note", "ok"], cwd);
    assert.equal((await approve()).code, 0);
    assert.match(
      (await a6g(["merge", "a6g/b1-age"], cwd)).out,
      /changes migrations \(migrations\/001\.sql\) that haven't run on a copy at this commit; a6g env up --branch a6g\/b1-age/
    );

    const up = await a6g(["env", "up", "--branch", "a6g/b1-age"], cwd);
    assert.equal(up.code, 0, up.out);
    assert.match(up.out, /env: a6g\/b1-age at \w{9} is up: APP_PORT localhost:421\d\d \(until /);
    const [env] = branchEnvs(run) as [BranchEnv];
    const copy = join(run, "envs", readdirSync(join(run, "envs"))[0] as string, "tree", "data", "app.sqlite");
    assert.equal(query(copy, "select name, age is null from people"), "Made Up|1");
    assert.throws(() => query(join(home, ".a6g/snapshots/dev.sqlite"), "select age from people"));
    assert.equal(git(home, "status", "--porcelain", "--untracked-files=no"), "");
    assert.match((await a6g(["env", "status"], cwd)).out, /^env: a6g\/b1-age at .* is up/m);
    assert.deepEqual(branchPorts(run), Object.values(env.ports));

    const merged = await a6g(["merge", "a6g/b1-age"], cwd);
    assert.equal(merged.code, 0, merged.out);
    assert.match(merged.out, /a6g\/b1-age's environment is down: the branch merged/);
    assert.ok(!existsSync(copy));
    assert.deepEqual(branchEnvs(run), []);
    assert.doesNotMatch(git(home, "worktree", "list"), /envs/);
    assert.ok(!existsSync(join(process.env.A6G_HOME as string, "ports", String(env.ports["APP_PORT"]))), "its port is free");
  });

  test("migrations that fail leave nothing up, and are said when the branch would merge", async () => {
    const { home, run, team, branch } = repo(SQLITE);
    const sha = branch("a6g/b1-bad", { "migrations/001.sql": "alter table nobody add column age int;\n" });
    const up = await a6g(["env", "up", "--branch", "a6g/b1-bad"], { cwd: home });
    assert.equal(up.code, 1);
    assert.match(up.out, /migrations failed on the copy: .*no such table: nobody/);
    assert.deepEqual(branchEnvs(run), []);
    const why = (holds = sha): string | null => migrationProblem(home, team, "a6g/b1-bad", ["migrations/001.sql"], (x) => x === holds);
    assert.match(why() ?? "", /failed on a copy: .*no such table/);
    assert.match(why("other") ?? "", /haven't run on a copy at this commit/);
    assert.equal(
      migrationProblem(home, team, "a6g/b1-bad", ["src/x.ts"], () => true),
      null
    );
    // With the sandbox on, only one the factory signed.
    const file = join(home, ".a6g/run/state/migrations/a6g_b1-bad.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ok: true }));
    assert.equal(why(), null);
    assert.match(migrationProblem(home, { ...team, sandbox: SANDBOX }, "a6g/b1-bad", ["migrations/001.sql"], () => true) ?? "", /haven't run/);
  });

  test("so many at once, each for its time, and none for a branch that isn't there or leads out of the checkout", async () => {
    const { home, run, team, branch } = repo({ ...SQLITE, most: 1 });
    const place = { home, run, team };
    branch("a6g/b1-x", { "a.txt": "a" });
    branch("a6g/b2-y", { "b.txt": "b" });
    await bringUp(place, "a6g/b1-x");
    await assert.rejects(bringUp(place, "a6g/b2-y"), /1 of 1 environments are up \(a6g\/b1-x\)/);
    await bringUp(place, "a6g/b1-x");
    assert.equal(branchEnvs(run).length, 1, "again is instead of the one there");
    assert.deepEqual(await sweepEnvs(place), []);
    assert.match((await sweepEnvs(place, new Date(Date.now() + 25 * 3_600_000))).join(), /its time was up/);
    await bringUp(place, "a6g/b2-y");
    assert.equal(await bringDown(place, "a6g/b2-y"), true);
    assert.equal(await bringDown(place, "a6g/b2-y"), false);
    await assert.rejects(bringUp(place, "a6g/b9-none"), /no branch/);
    git(home, "checkout", "-q", "-b", "a6g/b3-link", "a6g/next");
    symlinkSync("/etc", join(home, "src", "etc"));
    symlinkSync("app.ts", join(home, "src", "fine"));
    git(home, "add", "-A", "src");
    git(home, "commit", "-qm", "links");
    git(home, "checkout", "-q", "a6g/next");
    assert.deepEqual(linksOut(home, "a6g/b3-link"), ["src/etc"]);
    await assert.rejects(bringUp(place, "a6g/b3-link"), /a link that leads out of the checkout \(src\/etc\)/);
  });

  test("with a script: the integration branch's, told its ports, its variables and the snapshot", async () => {
    const { home, run, team, branch } = repo({
      script: "sh .a6g/adapters/branch.sh",
      ports: ["APP_PORT"],
      range: "42120-42139",
      vars: { DATABASE_URL: "postgres://localhost:${APP_PORT}/x" },
      database: { engine: "postgres", snapshot: ".a6g/snapshots/dev.sqlite", data: "scrubbed" },
    });
    const log = join(run, "log");
    write(home, { ".a6g/adapters/branch.sh": `echo "$@ $A6G_ENV $DATABASE_URL $(test -d "$A6G_ENV_TREE" && echo there)" >> ${log}\n` });
    git(home, "add", "-A");
    git(home, "commit", "-qm", "The script");
    write(run, { log: "" });
    branch("a6g/b1-x", { "a.txt": "a" });
    const place = { home, run, team };
    const env = await bringUp(place, "a6g/b1-x");
    await bringDown(place, "a6g/b1-x");
    const rest = ` ${env.project} postgres://localhost:${env.ports["APP_PORT"]}/x there`;
    assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), [`up${rest}`, `load ${join(home, ".a6g/snapshots/dev.sqlite")}${rest}`, `down${rest}`]);
  });

  test("a command that hangs is stopped with all it started, one that won't come down is tried each hour, and the operator hears of both", async () => {
    const { home, run, team, branch } = repo({ script: "sh .a6g/adapters/branch.sh", ports: ["APP_PORT"], range: "42140-42159", hours: 1 });
    write(home, {
      ".a6g/adapters/branch.sh": `echo "$1" >> ${join(run, "log")}\nif [ "$1" = up ]; then sleep 300 & echo $! > ${join(run, "pid")}; echo "waiting for the app"; wait; fi\ntest ! -e ${join(run, "stuck")} || { echo "it won't stop"; exit 3; }\n`,
    });
    git(home, "add", "-A");
    git(home, "commit", "-qm", "The script");
    write(run, { log: "" });
    branch("a6g/b1-x", { "a.txt": "a" });
    // Three seconds, where team.json says minutes.
    const place = {
      home,
      run,
      team: { ...team, environment: { ...team.environment, perBranch: { ...(team.environment.perBranch as object), timeLimitMin: 0.05 } } } as Team,
    };
    const outbox = (): string[] =>
      existsSync(join(run, "outbox")) ? readdirSync(join(run, "outbox")).map((name) => readFileSync(join(run, "outbox", name), "utf8")) : [];
    await assert.rejects(bringUp(place, "a6g/b1-x"), /the script's up failed: it ran past its 3 seconds and was stopped: waiting for the app/);
    assert.throws(() => process.kill(Number(readFileSync(join(run, "pid"), "utf8")), 0), "what it started is stopped too");
    assert.deepEqual(branchEnvs(run), [], "and what was up of it is down");
    assert.match(
      outbox().join(),
      /^# An environment of a branch's own didn't come up in time\n\na6g\/b1-x: .*waiting for the app[^]*environment\.perBranch\.timeLimitMin/
    );

    // One that's up and won't go.
    write(home, {
      ".a6g/adapters/branch.sh": `echo "$1" >> ${join(run, "log")}\ntest "$1" = up || test ! -e ${join(run, "stuck")} || { echo "it won't stop"; exit 3; }\n`,
    });
    const env = await bringUp(place, "a6g/b1-x");
    write(run, { stuck: "" });
    const downs = (): number =>
      readFileSync(join(run, "log"), "utf8")
        .split("\n")
        .filter((line) => line === "down").length;
    const before = downs();
    const later = (hours: number): Date => new Date(Date.now() + hours * 3_600_000);
    assert.match((await sweepEnvs(place, later(1.5))).join(), /didn't come down: it won't stop/);
    assert.deepEqual([await sweepEnvs(place, new Date(Date.now() + 60_000)), downs() - before], [[], 1], "not at each look");
    assert.match((await sweepEnvs(place, later(3))).join(), /it won't stop/);
    assert.equal(outbox().filter((text) => /won't come down/.test(text)).length, 1, "said once");
    assert.match(outbox().join(), /a6g env down --branch a6g\/b1-x --gone/);
    assert.match((await a6g(["env", "status"], { cwd: home })).out, /a6g\/b1-x at \w{9} won't come down/);

    // Taken down by hand: struck off without its command, and by the operator alone.
    const gone = ["env", "down", "--branch", "a6g/b1-x", "--gone"];
    const member = await a6g(gone, { cwd: home, env: { A6G_TEAM: team.name, A6G_ROLE: "planner", A6G_HOME_DIR: home, A6G_RUN: run } });
    assert.match(member.out, /env down --gone is the operator's/);
    const ran = downs();
    assert.match((await a6g(gone, { cwd: home })).out, /a6g\/b1-x's environment is struck off/);
    assert.deepEqual([branchEnvs(run), downs()], [[], ran]);
    assert.doesNotMatch(git(home, "worktree", "list"), /envs/);
    assert.ok(!existsSync(join(process.env.A6G_HOME as string, "ports", String(env.ports["APP_PORT"]))), "its port is free");
  });

  test("one whose time is up goes though the team is paused, or another machine leads it now", async () => {
    const w = await fakeWorld(withEnv({ script: "sh .a6g/adapters/branch.sh", ports: ["APP_PORT"], range: "42140-42159" }));
    try {
      const log = join(w.root, "envs.log");
      write(w.home, { ".a6g/adapters/branch.sh": `echo "$@" >> ${log}\n` });
      git(w.home, "add", "-A");
      git(w.home, "commit", "-qm", "The script");
      git(w.home, "checkout", "-q", "-b", "a6g/b1-x");
      commit(w.home, { "a.txt": "a" });
      git(w.home, "checkout", "-q", "a6g/next");
      const file = join(w.a6gHome, "teams/fixture.json");
      const registered = JSON.parse(readFileSync(file, "utf8"));
      const ends = async (what: string, does: () => void): Promise<void> => {
        writeFileSync(file, JSON.stringify(registered));
        rmSync(join(w.run, "paused"), { force: true });
        does();
        const env = await bringUp({ home: w.home, run: w.run, team: loadTeam(w.home) }, "a6g/b1-x");
        write(w.run, { [`envs/${readdirSync(join(w.run, "envs"))[0]}/env.json`]: { ...env, until: new Date(Date.now() - 1000).toISOString() } });
        const ran = await w.a6g("watchdog", "run", "fixture");
        assert.equal(ran.code, 0, ran.out);
        assert.deepEqual(branchEnvs(w.run), [], what);
        assert.match(readFileSync(join(w.run, "watchdog.log"), "utf8"), /a6g\/b1-x's environment is down: its time was up\n$/, what);
        rmSync(join(w.run, "watchdog.log"));
      };
      const is = (more: Record<string, unknown>) => () => writeFileSync(file, JSON.stringify({ ...registered, ...more }));
      await ends("paused", () => writeFileSync(join(w.run, "paused"), ""));
      await ends("standing by", is({ worker: true, standsBy: "waits" }));
      await ends("building for another's team", is({ worker: true }));
    } finally {
      await w.close();
    }
  });

  test("taking one down on the engine it came up on leaves this process on the team's own", async () => {
    const { home, run, team } = repo({ compose: "compose.yml" });
    // Not Docker: a program of its name that only notes what it's asked, and where.
    const bin = tmp("a6g-docker-");
    write(bin, { docker: `#!/bin/sh\necho "$DOCKER_HOST $*" >> ${join(bin, "log")}\n` });
    chmodSync(join(bin, "docker"), 0o755);
    const was = { ...process.env };
    try {
      Object.assign(process.env, { PATH: `${bin}:${was.PATH}`, DOCKER_HOST: "unix:///now.sock" });
      const now = new Date().toISOString();
      const env: BranchEnv = { branch: "a6g/b1-x", sha: "", project: "a6g-x", ports: {}, at: now, until: now, up: true };
      write(run, { [`envs/${envId(env.branch)}/env.json`]: { ...env, by: { compose: { engine: { host: "unix:///before.sock", context: null } } } } });
      assert.equal(await bringDown({ home, run, team }, env.branch), true);
      assert.match(readFileSync(join(bin, "log"), "utf8"), /^unix:\/\/\/before\.sock compose --project-name a6g-x down /);
      assert.equal(process.env.DOCKER_HOST, "unix:///now.sock");
    } finally {
      process.env.PATH = was.PATH;
      if (was.DOCKER_HOST === undefined) delete process.env.DOCKER_HOST;
      else process.env.DOCKER_HOST = was.DOCKER_HOST;
    }
  });

  test("a team without the setting: --branch goes to its own script, as it always did", async () => {
    const home = makeRepo(baseTeam({ environment: { script: "echo script" } }));
    assert.match((await a6g(["env", "status", "--branch", "x"], { cwd: home })).out, /^script status --branch x$/m);
    assert.equal(envVars({ vars: { A: "${B} ${C}" } } as never, { project: "p", ports: { B: 1 } })["A"], "1 ${C}");
  });
});

const docker =
  "skip" in engine
    ? engine.skip
    : spawnSync("docker", ["image", "inspect", POSTGRES], { env: { ...process.env, DOCKER_HOST: engine.host }, stdio: "ignore" }).status !== 0
      ? `${POSTGRES} isn't on the engine`
      : null;
describe("a branch's own environment, in containers", { skip: docker ?? false }, () => {
  if (docker || "skip" in engine) return;
  process.env.PATH = `${engine.docker}:${process.env.PATH}`;
  process.env.DOCKER_HOST = engine.host;
  const ask = (args: string[]): string => spawnSync("docker", args, { encoding: "utf8" }).stdout.trim();

  test("compose under its own project: a copy in Postgres, migrated, on a leased port, and nothing left after", async () => {
    const { home, run, team, branch } = repo({
      compose: "compose.yml",
      ports: ["DB_PORT"],
      range: "42140-42159",
      vars: { DATABASE_URL: "postgres://app:made-up@localhost:${DB_PORT}/shop" },
      database: { engine: "postgres", snapshot: ".a6g/snapshots/dev.sql", data: "made-up", service: "db" },
      migrate: 'docker compose -p "$A6G_ENV" exec -T db psql -U app -d shop -v ON_ERROR_STOP=1 < migrations/001.sql',
    });
    write(home, {
      "compose.yml": `services:
  db:
    extends: { file: base.yml, service: db }
    volumes: ["./migrations:/theirs:ro"]
    image: ${POSTGRES}
    environment: { POSTGRES_USER: app, POSTGRES_DB: shop, POSTGRES_PASSWORD: made-up, WHERE: "\${WHERE:-nowhere}" }
    ports: ["127.0.0.1:\${DB_PORT}:5432"]
`,
      "base.yml": "services:\n  db:\n    init: true\n",
      ".a6g/snapshots/dev.sql": "create table people (name text);\ninsert into people values ('Made Up');\n",
    });
    git(home, "add", "-A");
    git(home, "commit", "-qm", "compose");
    // The branch's compose file, one the team's extends, and .env are nothing here: the team's are used.
    branch("a6g/b1-x", {
      "migrations/001.sql": "alter table people add column age int;\n",
      "compose.yml": "services: {}\n",
      "base.yml": "services:\n  db:\n    volumes: ['/etc:/host']\n",
      ".env": "WHERE=the-branch\nDB_PORT=1\n",
    });
    const place = { home, run, team };
    const env = await bringUp(place, "a6g/b1-x");
    try {
      const [box = ""] = ask(["ps", "--quiet", "--filter", `label=com.docker.compose.project=${env.project}`]).split("\n");
      assert.equal(ask(["exec", box, "psql", "-U", "app", "-d", "shop", "-tAc", "select name, age is null from people"]), "Made Up|t");
      assert.equal(ask(["exec", box, "sh", "-c", "echo $WHERE"]), "nowhere");
      // Its folders are the branch's, and which ones it has is the team's to say.
      assert.equal(ask(["exec", box, "sh", "-c", "ls /theirs; test -e /host && echo host"]), "000.sql\n001.sql");
      assert.match(ask(["port", box]), new RegExp(`5432/tcp -> 127\\.0\\.0\\.1:${env.ports["DB_PORT"]}`));
    } finally {
      await bringDown(place, "a6g/b1-x");
    }
    for (const kind of [
      ["ps", "--all"],
      ["volume", "ls"],
      ["network", "ls"],
    ])
      assert.equal(ask([...kind, "--quiet", "--filter", `label=com.docker.compose.project=${env.project}`]), "", kind.join(" "));
  });
});
