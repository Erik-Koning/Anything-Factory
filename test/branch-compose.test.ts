// What a branch's environment may touch (lib/branch-env.ts, lib/branch-compose.ts): the team's compose file made the
// branch's own, links that lead out, what a migration is told, and going down the way it came up. No Docker: the
// stand-in below writes down what it's asked, and answers `compose config` as the real one does.
import { a6g, baseTeam, commit, fakeKeychain, git, makeRepo, tmp, write } from "./helpers.ts";
import { telltale } from "./member.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { describe, test } from "node:test";
import { forBranch } from "../lib/branch-compose.ts";
import { alone, branchEnvs, bringDown, bringUp, leasePorts, linksOut, type Place, sweepEnvs, sweepTeamEnvs } from "../lib/branch-env.ts";
import { loadTeam, normalize, type RawTeam } from "../lib/config.ts";
import { reallyInside } from "../lib/inside.ts";

fakeKeychain();
const said = join(tmp("docker-"), "log");
const canned = join(tmp("docker-"), "config.json");
const bin = tmp("docker-bin-");
writeFileSync(
  join(bin, "docker"),
  `#!/bin/sh
echo "docker $* [$DOCKER_HOST]" >> '${said}'
case "$*" in
  *" config "*) sed -e "s#@HOME@#$PWD#g" '${canned}' ;;
  *" up "*) test ! -e '${said}.fails' ;;
  *" down "*) test ! -e '${said}.stays' ;;
esac
`,
  { mode: 0o755 }
);
process.env.PATH = `${bin}:${process.env.PATH}`;
const asked = (): string[] => readFileSync(said, "utf8").split("\n").filter(Boolean);

const DB = { engine: "postgres", snapshot: "dev.sql", data: "made-up", service: "db" };
const COMPOSE = {
  name: "shop",
  services: {
    db: { image: "postgres:17-alpine", container_name: "shop-db", volumes: [{ type: "volume", source: "pg", target: "/var/lib/postgresql/data" }] },
    app: {
      image: "shop/app:dev",
      build: { context: "@HOME@", dockerfile: "Dockerfile", tags: ["shop/app:latest"], cache_to: ["type=local,dest=/tmp/x"] },
      volumes: [{ type: "bind", source: "@HOME@/files", target: "/files", bind: {} }],
    },
  },
  volumes: { pg: { name: "shop_pgdata", external: true } },
  networks: { default: { name: "shop_net", external: true } },
};
let n = 0;
function repo(
  perBranch: Record<string, unknown>,
  { files = {}, team = {}, compose = COMPOSE }: { files?: Record<string, unknown>; team?: RawTeam; compose?: unknown } = {}
) {
  const name = `own-${process.pid}-${++n}`;
  writeFileSync(canned, JSON.stringify(compose));
  writeFileSync(said, "");
  const raw = baseTeam({ name, ...team, environment: { perBranch } } as RawTeam);
  const home = makeRepo(raw, { "compose.yml": "x: 1\n", "dev.sql": "select 1;\n", "files/a": "a\n", Dockerfile: "FROM scratch\n", ...files });
  execFileSync("sqlite3", [join(home, "dev.sqlite"), "create table people (a)"]);
  commit(home, {}, "The snapshot");
  const run = join(process.env.A6G_HOME as string, "runs", name);
  return {
    home,
    run,
    raw,
    place: (): Place => ({ home, run, team: loadTeam(home) }),
    branch(more: Record<string, unknown>, links: Record<string, string> = {}) {
      git(home, "checkout", "-q", "-b", "a6g/b1-x", "a6g/next");
      write(home, more);
      for (const [path, to] of Object.entries(links)) {
        mkdirSync(join(home, path, ".."), { recursive: true });
        symlinkSync(to, join(home, path));
      }
      commit(home, { "b1.txt": "b1" }, "b1");
      git(home, "checkout", "-q", "a6g/next");
    },
    tree: () => join(run, "envs", readdirSync(join(run, "envs"))[0] as string),
  };
}

describe("the team's compose file, for a branch", () => {
  const checked = (service: Record<string, unknown>, more: Record<string, unknown> = {}, confined = false) =>
    forBranch({ services: { app: service }, ...more }, { tree: "/tree", confined });
  test("what it names for one copy of the app is the project's to name", () => {
    const { model, problems, paths } = forBranch(JSON.parse(JSON.stringify(COMPOSE).replaceAll("@HOME@", "/tree")), { tree: "/tree", confined: false });
    assert.deepEqual(problems, []);
    assert.deepEqual(model, {
      services: {
        db: { image: "postgres:17-alpine", volumes: [{ type: "volume", source: "pg", target: "/var/lib/postgresql/data" }] },
        app: { build: { context: "/tree", dockerfile: "Dockerfile" }, volumes: [{ type: "bind", source: "/tree/files", target: "/files", bind: {} }] },
      },
      volumes: { pg: {} },
      networks: { default: {} },
    });
    assert.deepEqual(paths, ["/tree/files", "/tree", "/tree/Dockerfile"]);
  });
  test("what reaches past the checkout, or past a container, is refused by name", () => {
    const bind = (source: string, more = {}) => ({ volumes: [{ type: "bind", source, target: "/x", ...more }] });
    for (const [service, more, why] of [
      [bind("/etc"), {}, /services\.app\.volumes: \/etc is outside the checkout/],
      [bind("/var/run/docker.sock"), {}, /outside the checkout/],
      [bind("/tree/../x"), {}, /outside the checkout/],
      [bind("/tree2"), {}, /outside the checkout/],
      [bind("/tree/a", { bind: { propagation: "rshared" } }), {}, /shared with this machine/],
      [{ volumes: [{ type: "npipe", source: "x" }] }, {}, /a mount of type npipe/],
      [{ env_file: [{ path: "/home/op/.env", required: true }] }, {}, /env_file: \/home\/op\/\.env is outside/],
      [{ label_file: ["/x"] }, {}, /label_file: \/x is outside/],
      [{ build: { context: "/elsewhere" } }, {}, /build\.context: \/elsewhere is outside/],
      [{ build: { context: "/tree", dockerfile: "../../etc/x" } }, {}, /build\.dockerfile: .* is outside/],
      [{ build: { context: "/tree", additional_contexts: { keys: "/home/op/.ssh" } } }, {}, /additional_contexts: \/home\/op\/\.ssh is outside/],
      [{ build: { context: "/tree", additional_contexts: { keys: "oci-layout:///x" } } }, {}, /is a folder of this machine/],
      [{ build: { context: "/tree", ssh: ["default"] } }, {}, /build\.ssh: a branch's build can't have it/],
      [{ build: { context: "/tree", network: "host" } }, {}, /build\.network: host/],
      [{ build: { context: "/tree", privileged: true } }, {}, /build\.privileged/],
      [{ build: { context: "/tree", entitlements: ["security.insecure"] } }, {}, /build\.entitlements/],
      [{ privileged: true }, {}, /services\.app\.privileged/],
      [{ devices: ["/dev/sda"] }, {}, /services\.app\.devices/],
      [{ volumes_from: ["container:shop-db"] }, {}, /services\.app\.volumes_from/],
      [{ external_links: ["shop-db"] }, {}, /services\.app\.external_links/],
      [{ use_api_socket: true }, {}, /services\.app\.use_api_socket/],
      [{ something_new: {} }, {}, /services\.app\.something_new/],
      [{ network_mode: "host" }, {}, /network_mode: host is this machine's/],
      [{ network_mode: "container:shop-db" }, {}, /network_mode: container:shop-db/],
      [{ network_mode: "bridge" }, {}, /network_mode: bridge/],
      [{ network_mode: "shop_net" }, {}, /network_mode: shop_net/],
      [{ pid: "host" }, {}, /pid: host/],
      [{ ipc: "host" }, {}, /ipc: host/],
      [{ uts: "host" }, {}, /uts: host/],
      [{ cap_add: ["SYS_ADMIN"] }, {}, /cap_add: SYS_ADMIN/],
      [{ cap_add: ["ALL"] }, {}, /cap_add: ALL/],
      [{ security_opt: ["seccomp:unconfined"] }, {}, /security_opt: seccomp:unconfined/],
      [{ post_start: [{ command: "x", privileged: true }] }, {}, /post_start/],
      [{}, { volumes: { pg: { driver_opts: { type: "none", o: "bind", device: "/srv/real" } } } }, /volumes\.pg\.driver_opts/],
      [{}, { volumes: { pg: { driver: "nfs" } } }, /volumes\.pg\.driver: nfs/],
      [{}, { networks: { default: { driver: "host" } } }, /networks\.default\.driver: host/],
      [{}, { secrets: { key: { file: "/home/op/key" } } }, /secrets\.key\.file: .* is outside/],
      [{}, { configs: { c: { external: true } } }, /configs\.c: it's one that's there already/],
      [{}, { models: { m: {} } }, /models: a branch's environment can't have it/],
    ] as const)
      assert.match(checked(service, more).problems.join("\n"), why, JSON.stringify([service, more]));
    // As compose writes what isn't set, and what stays in the container.
    const fine = {
      command: null,
      privileged: false,
      network_mode: "service:db",
      cap_add: ["NET_BIND_SERVICE"],
      security_opt: ["no-new-privileges:true"],
      "x-a": 1,
    };
    assert.deepEqual(checked({ ...fine, ...bind("/tree/a"), build: { context: "https://example.com/x.git" } }).problems, []);
  });
  test("with members in containers, no container writes a folder that another one is given a part of", () => {
    const services = (ro: boolean) => ({
      services: {
        app: { volumes: [{ type: "bind", source: "/tree", target: "/app", read_only: ro }] },
        db: { volumes: [{ type: "bind", source: "/tree/data", target: "/data" }] },
      },
    });
    const problems = (ro: boolean, confined: boolean) => forBranch(services(ro), { tree: "/tree", confined }).problems;
    assert.match(problems(false, true).join(), /services\.app\.volumes: it writes the checkout, which holds data of services\.db\.volumes/);
    assert.deepEqual([problems(true, true), problems(false, false)], [[], []]);
  });

  test("brought up so: its own volume and images, its own .env never read, and nothing of the caller's environment", async () => {
    process.env.DATABASE_URL = "postgres://prod.example/real";
    const given = repo({
      compose: "compose.yml",
      ports: ["DB_PORT"],
      range: "42800-42810",
      vars: { APP_URL: "postgres://app@localhost:${DB_PORT}/shop" },
      database: DB,
      migrate: `echo "[$DATABASE_URL] [$APP_URL] [$A6G_ENV]" >> '${said}.env'`,
    });
    given.branch({ ".env": "COMPOSE_PROFILES=all\n", "compose.yml": "services: { app: { privileged: true } }\n" });
    const env = await bringUp(given.place(), "a6g/b1-x");
    const read = asked().filter((line) => / config /.test(line));
    assert.ok(read.length && read.every((line) => line.includes(`--file ${join(given.home, "compose.yml")} `)), "the team's file, not the branch's");
    delete process.env.DATABASE_URL;
    assert.equal(readFileSync(`${said}.env`, "utf8"), `[] [postgres://app@localhost:${env.ports["DB_PORT"]}/shop] [${env.project}]\n`);
    const model = JSON.parse(readFileSync(join(given.tree(), "compose.json"), "utf8")) as typeof COMPOSE;
    assert.deepEqual(model.volumes, { pg: {} });
    assert.equal(model.services.app.volumes[0]?.source, join(given.tree(), "tree", "files"));
    const ups = asked().filter((line) => / up /.test(line));
    assert.equal(ups.length, 2);
    for (const up of [...read, ...ups]) assert.ok(up.includes(`--env-file ${join(given.tree(), "vars")}`), up);
    await bringDown(given.place(), "a6g/b1-x");
  });
  test("one that reaches further is refused before anything starts, and said", async () => {
    const compose = { services: { db: { volumes: [{ type: "bind", source: "/srv/real", target: "/data" }] } } };
    const given = repo({ compose: "compose.yml" }, { compose });
    given.branch({});
    await assert.rejects(
      bringUp(given.place(), "a6g/b1-x"),
      /compose\.yml reaches past a branch's own environment: services\.db\.volumes: \/srv\/real is outside/
    );
    assert.ok(!asked().some((line) => / up /.test(line)));
    assert.deepEqual(branchEnvs(given.run), []);
  });
  test("a folder its migrations swapped for a link isn't given to a container", async () => {
    const real = tmp("operators-");
    const given = repo({
      compose: "compose.yml",
      ports: ["DB_PORT"],
      range: "42800-42810",
      vars: { DATABASE_URL: "postgres://app@localhost:${DB_PORT}/shop" },
      database: DB,
      migrate: "sh migrate.sh",
    });
    given.branch({ "migrate.sh": `rm -rf files; ln -s '${real}' files\n` });
    await assert.rejects(bringUp(given.place(), "a6g/b1-x"), /files is a link that leads out of the branch's checkout now/);
    assert.ok(!asked().some((line) => / up .*--build/.test(line)));
  });
});

describe("a branch's links", () => {
  test("are followed through each other, so none that seems to stay leads out", () => {
    const given = repo({ script: "true" });
    given.branch(
      { "p/q/r/keep": "", "Case/Dir/keep": "" },
      {
        "p/q/r/d": "../../..",
        // By its text: down four and up four. Really the folder above the checkout.
        up: "p/q/r/d/../x",
        "sub/in": "../p/q/r/d/files",
        round: "round2",
        round2: "round",
        capitals: "CASE/dir/../../P/Q/R/D/..",
      }
    );
    assert.deepEqual(linksOut(given.home, "a6g/b1-x").sort(), ["capitals", "round", "round2", "up"]);
  });
  test("and the copy of a database goes to a real file, through real folders", async () => {
    const sqlite = { engine: "sqlite", snapshot: "dev.sqlite", data: "made-up", file: "data/app.sqlite" };
    for (const [links, files] of [
      [{ "data/app.sqlite": "../kept.sqlite" }, {}],
      [{ data: "other" }, { "other/x": "" }],
    ] as const) {
      const given = repo({ database: sqlite });
      given.branch({ "kept.sqlite": "kept", ...files }, links);
      await assert.rejects(bringUp(given.place(), "a6g/b1-x"), /is a link in the branch .* so the copy of the database can't go to data\/app\.sqlite/);
    }
    // A file the branch has there is replaced.
    const given = repo({ database: sqlite });
    given.branch({ "data/app.sqlite": "theirs" });
    await bringUp(given.place(), "a6g/b1-x");
    assert.equal(
      execFileSync("sqlite3", [join(given.tree(), "tree/data/app.sqlite"), "select name from sqlite_master"], { encoding: "utf8" }).trim(),
      "people"
    );
    assert.deepEqual(asked(), [], "nothing of Docker's for a file");
    await bringDown(given.place(), "a6g/b1-x");
    assert.deepEqual(asked(), []);
  });
  test("a path is inside by where it is, not by what it's called", () => {
    const tree = tmp("tree-");
    write(tree, { "a/b": "", "c/d": "" });
    symlinkSync("/etc", join(tree, "out"));
    symlinkSync("a", join(tree, "in"));
    symlinkSync("nowhere", join(tree, "gone"));
    for (const [path, inside] of [
      ["a/b", true],
      ["a/new/file", true],
      ["in/b", true],
      ["out", false],
      ["out/hosts", false],
      ["out/new/x", false],
      ["gone", false],
    ] as const)
      assert.equal(reallyInside(tree, join(tree, path)), inside, path);
  });
});

describe("hooks the repository keeps among its files", () => {
  const HOOKS = ["post-checkout", "reference-transaction", "post-index-change"];
  const hooked = (sandbox: boolean) => {
    const log = join(tmp("ran-"), "log");
    writeFileSync(log, "");
    const given = repo(
      { database: { engine: "sqlite", snapshot: "dev.sqlite", data: "made-up", file: "data/app.sqlite" } },
      { team: { board: "tasks", sandbox }, files: Object.fromEntries(HOOKS.map((hook) => [`.husky/${hook}`, telltale(log, hook)])) }
    );
    for (const hook of HOOKS) chmodSync(join(given.home, ".husky", hook), 0o755);
    commit(given.home, {}, "The hooks can run");
    given.branch({ "b1.ts": "export {};\n" });
    git(given.home, "config", "core.hooksPath", ".husky");
    return { ...given, ran: () => readFileSync(log, "utf8") };
  };
  test("don't run as a branch's environment is made or goes: they'd be the branch's own, before anyone read them", async () => {
    for (const sandbox of [false, true]) {
      const { place, ran } = hooked(sandbox);
      await bringUp(place(), "a6g/b1-x");
      await bringDown(place(), "a6g/b1-x");
      assert.equal(ran(), "", `sandbox ${String(sandbox)}`);
    }
  });
  test("nor in a merge with members in containers; without, they run as they always did", async () => {
    for (const sandbox of [true, false]) {
      const { home, ran } = hooked(sandbox);
      const quiet = ["-c", "core.hooksPath=/dev/null"];
      const tip = git(home, ...quiet, "rev-parse", "a6g/b1-x");
      const approved = await a6g(["verdict", "review", "a6g/b1-x", "approve", "--sha", tip, "--risk", "low", "--note", "ok"], { cwd: home });
      assert.equal(approved.code, 0, approved.out);
      const merged = await a6g(["merge", "a6g/b1-x"], { cwd: home });
      if (sandbox) assert.match(merged.out, /the sandbox for the gate didn't start/);
      else assert.equal(merged.code, 0, merged.out);
      if (sandbox) assert.equal(ran(), "");
      else assert.match(ran(), /post-checkout ran in .*merge/);
    }
  });
});

describe("down the way it came up", () => {
  test("whatever team.json says by then: compose with compose, a script with that script and what it was told", async () => {
    const given = repo({ compose: "compose.yml" });
    given.branch({});
    process.env.DOCKER_HOST = "unix:///made/up.sock";
    const env = await bringUp(given.place(), "a6g/b1-x");
    delete process.env.DOCKER_HOST;
    writeFileSync(said, "");
    const now = (perBranch: unknown): void => write(given.home, { ".a6g/team.json": { ...given.raw, environment: perBranch ? { perBranch } : {} } });
    for (const later of [{ script: "false" }, null]) {
      now(later);
      // It didn't come down, so it's still written down, and said.
      writeFileSync(`${said}.stays`, "");
      const over = new Date(Date.now() + 25 * 3_600_000);
      assert.match((await sweepEnvs(given.place(), over)).join(), /a6g\/b1-x's environment didn't come down/);
      assert.equal(branchEnvs(given.run).length, 1);
      execFileSync("rm", [`${said}.stays`]);
    }
    assert.equal(await bringDown(given.place(), "a6g/b1-x"), true);
    assert.ok(
      asked().some((line) => line.includes(`--project-name ${env.project} down --volumes`) && line.endsWith("[unix:///made/up.sock]")),
      "on the same engine"
    );
    delete process.env.DOCKER_HOST;

    const log = join(tmp("script-"), "log");
    const other = repo({ script: `echo "$KEPT $1" >> '${log}'; true`, vars: { KEPT: "as-it-was" } });
    other.branch({});
    await bringUp(other.place(), "a6g/b1-x");
    write(other.home, { ".a6g/team.json": { ...other.raw, environment: { perBranch: { compose: "compose.yml" } } } });
    await bringDown(other.place(), "a6g/b1-x");
    assert.equal(readFileSync(log, "utf8"), "as-it-was up\nas-it-was down\n");
    assert.deepEqual(asked(), []);
  });
  test("one at a time, whoever asks: the watchdog leaves it to its next look, and a merge to the watchdog", async () => {
    const given = repo({ script: "true" });
    given.branch({});
    await bringUp(given.place(), "a6g/b1-x");
    git(given.home, "branch", "-D", "a6g/b1-x");
    const entry = { home: given.home, run: given.run };
    await alone(given.home, "someone else", 0, async () => {
      assert.deepEqual(await sweepTeamEnvs(entry), []);
      assert.equal(branchEnvs(given.run).length, 1);
      assert.equal(await alone(given.home, "another", 0, () => Promise.resolve(1)), null);
    });
    assert.match((await sweepTeamEnvs(entry)).join(), /a6g\/b1-x's environment is down: the branch is gone/);
  });
  test("the sweep takes the ones that merged or went, and leaves the rest", async () => {
    const given = repo({ script: "true", most: 2 });
    given.branch({});
    git(given.home, "checkout", "-q", "-b", "a6g/b2-y", "a6g/next");
    commit(given.home, { b2: "b2" }, "b2");
    git(given.home, "checkout", "-q", "a6g/next");
    await bringUp(given.place(), "a6g/b1-x");
    await bringUp(given.place(), "a6g/b2-y");
    assert.deepEqual(await sweepEnvs(given.place()), []);
    git(given.home, "merge", "-q", "--no-ff", "-m", "m", "a6g/b1-x");
    assert.deepEqual(await sweepEnvs(given.place()), ["a6g/b1-x's environment is down: the branch merged"]);
    assert.deepEqual(
      branchEnvs(given.run).map((env) => env.branch),
      ["a6g/b2-y"]
    );
    await bringDown(given.place(), "a6g/b2-y");
  });
});

describe("where the copy is", () => {
  test("a server's has to be said, on a port of the environment's own", () => {
    const problems = (perBranch: Record<string, unknown>): string =>
      normalize(
        baseTeam({ environment: { perBranch: { compose: "c.yml", ports: ["DB_PORT"], database: DB, migrate: "x", ...perBranch } } } as RawTeam),
        "/x"
      ).problems.join("\n");
    assert.match(problems({}), /environment\.perBranch\.vars: say where the copy is that migrate runs on/);
    assert.match(problems({ vars: { DATABASE_URL: "postgres://localhost:5432/shop" } }), /say where the copy is/);
    assert.match(problems({ vars: { DATABASE_URL: "postgres://localhost:${OTHER}/shop" } }), /say where the copy is/);
    assert.equal(problems({ vars: { DATABASE_URL: "postgres://localhost:${DB_PORT}/shop" } }), "");
    assert.equal(problems({ migrate: undefined }), "");
  });
  test("a port taken on this machine's own address alone isn't leased", async () => {
    for (const host of ["127.0.0.1", "::1", undefined]) {
      const server = createServer();
      const up = await new Promise<boolean>((done) =>
        server.once("error", () => done(false)).listen({ port: 0, ...(host ? { host } : {}) }, () => done(true))
      );
      if (!up) continue;
      const { port } = server.address() as { port: number };
      const lease = { run: tmp("a6g-run-"), branch: "b" };
      await assert.rejects(leasePorts(["DB_PORT"], [port, port], lease), /no port is free/, host ?? "every address");
      await new Promise((done) => server.close(done));
      assert.deepEqual(await leasePorts(["DB_PORT"], [port, port], lease), { DB_PORT: port });
    }
  });
});
