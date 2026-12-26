// Claude by another route than a subscription's login (lib/routes.ts): adding one, where its key goes, what T3 Code and
// a container start for a role on it, and the models each team may run there. Against stand-ins: nothing here has met
// Anthropic's API, Amazon, Google or Microsoft.
import { a6g, fakeKeychain, guard, makeRepo, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fakeWorld } from "./fake-t3.ts";
import { A6G_HOME } from "../lib/paths.ts";
import { startOn } from "../lib/route-launch.ts";
import { platform } from "../lib/platform/index.ts";
import { forgetRouteKey, hasRouteKey, keepRouteKey, keyProblem, modelBarred, modelIn, type Route, routeEnv, routeKey, withModels } from "../lib/routes.ts";
import { loginFor, missingLogins } from "../lib/sandbox/login.ts";
import { type Account, accounts, barredOn, chooseFor, observeSubscriptions } from "../lib/subscriptions.ts";
import { instance } from "../lib/t3.ts";

// These change the list of subscriptions, so never the person's own: the folder is one of the tests'.
if (A6G_HOME !== process.env.A6G_HOME || !A6G_HOME.startsWith(realpathSync(tmpdir()))) throw new Error(`the tests would run on ${A6G_HOME}`);
const list = (entries: Account[]): void => write(A6G_HOME, { "subscriptions.json": entries });

const vault = fakeKeychain();
const KEY = "sk-ant-api03-MADE-UP-made-up-made-up";
const ROLES = { planner: "claude-opus-5-6", builder: "claude-opus-5-6", reviewer: "claude-sonnet-5" };
async function world() {
  const w = await fakeWorld();
  const teams = join(w.a6gHome, "teams");
  const entry = JSON.parse(readFileSync(join(teams, "fixture.json"), "utf8")) as object;
  write(teams, { "fixture.json": { ...entry, tasks: { store: "files", database: "a6g", lead: null }, models: ROLES } });
  const instances = Object.keys(ROLES).map((role) => [
    `a6g-fixture-${role}`,
    instance({ displayName: role, launchArgs: "", environment: { A6G_TEAM: "fixture", A6G_ROLE: role } }),
  ]);
  write(join(w.t3Home, "userdata"), { "settings.json": { providerInstances: Object.fromEntries(instances) } });
  // A claude that says what it was started with, and the vault, ahead of the world's own.
  const bin = tmp("a6g-claude-");
  write(bin, { claude: '#!/bin/sh\nenv\necho "args: $*"\n' });
  chmodSync(join(bin, "claude"), 0o755);
  const env = { ...w.env, PATH: `${vault}:${bin}:${w.env["PATH"]}` };
  const settings = (): string => readFileSync(join(w.t3Home, "userdata", "settings.json"), "utf8");
  return {
    w,
    env,
    settings,
    run: (args: string[], input?: string) => a6g(args, { env, ...(input === undefined ? {} : { input }) }),
    config: (role: string) =>
      (JSON.parse(settings()) as { providerInstances: Record<string, { config: Record<string, string> }> }).providerInstances[`a6g-fixture-${role}`]
        ?.config ?? {},
  };
}

describe("another route in the subscriptions list", () => {
  test("a role on one starts Claude Code with its key, which no file holds; and it moves off it again", async () => {
    const { w, env, settings, run, config } = await world();
    try {
      const added = await run(["subscriptions", "add", "acme", "--route", "api"], `${KEY}\n`);
      assert.equal(added.code, 0, added.out);
      assert.match(added.out, /added acme, a Claude API key, its key in .*budget in dollars/);
      // A share of a week, while it runs on a subscription; there's none to share once everything it runs on is paid by use.
      assert.equal((await run(["budget", "fixture", "--weekly", "40%"])).code, 0);
      const used = await run(["subscriptions", "use", "fixture", "acme"]);
      assert.equal(used.code, 0, used.out);
      assert.match((await run(["budget", "fixture", "--weekly", "30%"])).out, /everything fixture runs on is paid by use, .*give its budget in dollars/);
      await run(["watchdog", "run", "fixture"]);
      assert.match(readFileSync(join(w.run, "watchdog.log"), "utf8"), /everything it runs on is paid by use.*nothing holds its spending until you give/);
      assert.equal((await run(["budget", "fixture", "--weekly", "300"])).code, 0);
      const folder = join(w.a6gHome, "logins", "acme");
      const launcher = join(w.run, "claude-by-route");
      assert.equal(config("builder")["homePath"], folder);
      assert.equal(config("builder")["binaryPath"], launcher);

      const start = (home: string | null, ...args: string[]) =>
        spawnSync(launcher, args, {
          encoding: "utf8",
          env: { ...process.env, ...env, A6G_TEAM: "fixture", ANTHROPIC_AUTH_TOKEN: "another way", ...(home ? { CLAUDE_CONFIG_DIR: home } : {}) },
        });
      const member = start(folder, "--model", "claude-opus-5-6", "--settings", '{"a":1}');
      assert.match(member.stdout, new RegExp(`^ANTHROPIC_API_KEY=${KEY}$`, "m"));
      assert.doesNotMatch(member.stdout, /another way/);
      assert.match(member.stdout, /args: --model claude-opus-5-6 --settings \{"a":1\}\n/);
      // On a subscription since: Claude Code as it is.
      const other = start(null, "x");
      assert.doesNotMatch(other.stdout, /ANTHROPIC_API_KEY/);
      assert.match(other.stdout, /ANTHROPIC_AUTH_TOKEN=another way/);

      assert.equal(spawnSync("grep", ["-rl", KEY, w.root], { encoding: "utf8" }).stdout, "", "the key is in no file");
      assert.ok(!settings().includes(KEY) && !`${added.out}${used.out}`.includes(KEY));

      // The models the team may run on it: the builders' isn't one, so they wait, and move when there's another.
      const models = await run(["subscriptions", "models", "acme", "fixture", "sonnet"]);
      assert.equal(models.code, 0, models.out);
      assert.match(models.out, /the builders wait for a subscription: fixture runs only sonnet on acme, not claude-opus-5-6/);
      const refused = start(folder, "--model", "claude-opus-5-6");
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /fixture runs only sonnet on acme, not claude-opus-5-6/);
      assert.match(start(folder, "--model=claude-sonnet-5").stdout, /--settings \{"availableModels":\["sonnet"\]\}/);
      const moved = await run(["subscriptions", "use", "fixture", "acme,default"]);
      assert.match(moved.out, /moved the builders from acme to default \(fixture runs only sonnet on acme/);
      assert.deepEqual([config("builder")["binaryPath"], config("builder")["homePath"]], [undefined, undefined]);
      assert.equal(config("reviewer")["binaryPath"], launcher);

      assert.match(
        (await run(["subscriptions"])).out,
        /acme \(a Claude API key\): paid by use.*\n {6}runs: fixture \(.*reviewer.*\)\n {6}fixture may run sonnet on it/
      );
      assert.match((await run(["doctor"])).out, /acme: a Claude API key, paid by use/);
    } finally {
      await w.close();
    }
  });

  test("what isn't a route's, or nothing would act on, is refused and keeps nothing", async () => {
    const { w, run } = await world();
    try {
      const add = (args: readonly string[], key = KEY) => run(["subscriptions", "add", "acme", "--route", ...args], `${key}\n`);
      for (const [args, said] of [
        [["other"], /--route: api, bedrock, google, foundry/],
        [["bedrock"], /Amazon Bedrock needs --region/],
        [["bedrock", "--region", "a.example.com/"], /isn't one/],
        [["foundry", "--resource", "a.b"], /isn't one/],
        [["google"], /needs --project/],
        [["api", "--region", "us-east-1"], /isn't a Claude API key's/],
        [["api", "--config-dir", "/tmp"], /--config-dir is a subscription's/],
      ] as const) {
        const { code, out } = await add(args);
        assert.notEqual(code, 0, args.join(" "));
        assert.match(out, said);
      }
      assert.match((await add(["api"], "sk-ant-oat01-made-up-made-up-made-up")).out, /that's a subscription's token, not a key; nothing was kept/);
      assert.ok(!existsSync(join(w.a6gHome, "subscriptions.json")));
      assert.equal((await add(["api"])).code, 0);
      for (const [args, said] of [
        [["limit", "acme", "--weekly", "50%"], /no week to take a share of/],
        [["signin", "acme"], /no sign-in of Claude's/],
        [["models", "default", "fixture", "sonnet"], /one added with --route/],
        [["models", "acme", "nobody", "sonnet"], /no team named nobody/],
        [["models", "acme", "fixture", "other"], /not other/],
      ] as const)
        assert.match((await run(["subscriptions", ...args])).out, said);
      assert.match((await run(["budget", "fixture", "--account", "acme", "--weekly", "40%"])).out, /give fixture's budget in dollars/);
      const removed = await run(["subscriptions", "remove", "acme"]);
      assert.equal(removed.code, 0, removed.out);
      assert.ok(!readdirSync(vault).includes("a6g-route-key"), "its key is forgotten with it");
    } finally {
      await w.close();
    }
  });
});

test("no role adds a route, changes its models or reads its key", () => {
  const home = makeRepo();
  for (const role of ["planner", "builder"])
    for (const command of [
      "a6g subscriptions add x --route api",
      "a6g subscriptions models acme fixture opus",
      "security find-generic-password -s a6g-route-key -w",
      "secret-tool lookup service a6g-route-key",
    ])
      assert.equal(guard(home, role, "Bash", { command }, { env: { A6G_PLATFORM: "linux" } }).outcome, "refuse", `${role}: ${command}`);
});

describe("what each route is, in Claude Code's own variables", () => {
  const on = (route: Route, name = "r"): Account & { route: Route } => ({ name, configDir: `/logins/${name}`, route });

  test("the variables and hosts its documentation names", () => {
    assert.deepEqual(routeEnv({ kind: "bedrock", region: "us-east-1" }), {
      env: { CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "us-east-1" },
      hosts: ["bedrock-runtime.us-east-1.amazonaws.com", "bedrock.us-east-1.amazonaws.com"],
    });
    assert.deepEqual(routeEnv({ kind: "google", region: "global", project: "my-project" }).env, {
      CLAUDE_CODE_USE_VERTEX: "1",
      CLOUD_ML_REGION: "global",
      ANTHROPIC_VERTEX_PROJECT_ID: "my-project",
    });
    const before = { PATH: "/bin", CLAUDE_CODE_USE_BEDROCK: "1", ANTHROPIC_API_KEY: "x" };
    assert.deepEqual(startOn(on({ kind: "foundry", resource: "mine" }), [], before, "the-key"), {
      argv: [],
      env: { PATH: "/bin", CLAUDE_CODE_USE_FOUNDRY: "1", ANTHROPIC_FOUNDRY_RESOURCE: "mine", ANTHROPIC_FOUNDRY_API_KEY: "the-key" },
    });
    assert.match(JSON.stringify(startOn(on({ kind: "api" }), [], {}, null)), /r's key isn't in/);
    assert.ok("env" in startOn(on({ kind: "google", region: "global", project: "my-project" }), [], {}, null), "Google's needs none");
  });

  test("models: a family, a version and what extends it", () => {
    const route: Route = { kind: "api", models: { app: ["sonnet", "claude-opus-5"] } };
    for (const model of ["claude-sonnet-5", "claude-opus-5", "claude-opus-5-6", "claude-opus-5[1m]"])
      assert.equal(modelBarred("r", route, "app", model), null, model);
    for (const model of ["claude-haiku-4-5", "claude-opus-50", "claude-fable-5-2"]) assert.ok(modelBarred("r", route, "app", model), model);
    assert.equal(modelBarred("r", route, "another", "claude-haiku-4-5"), null);
    assert.equal(modelIn(["--model=x"]), "x");
    assert.deepEqual(withModels(["--settings", '{"env":{}}', "-p"], ["opus"]), ["--settings", '{"env":{},"availableModels":["opus"]}', "-p"]);
    assert.deepEqual(withModels(["--settings=/a/file"], ["opus"]), ["--settings=/a/file"]);
    assert.match(keyProblem({ kind: "bedrock" }, "two words that are long") ?? "", /one line, with no spaces/);
  });

  test("a start that names no model isn't one the team may run; asking Claude Code what it can do is", () => {
    const account = on({ kind: "api", models: { app: ["sonnet"] } });
    const env = { A6G_TEAM: "app" };
    const talk = ["--output-format", "stream-json", "--input-format", "stream-json"];
    for (const argv of [[], talk, ["-p", "hello"], ["--resume=abc"], ["--session-id", "abc"]])
      assert.deepEqual(
        startOn(account, argv, env, "the-key"),
        { problem: "app runs only sonnet on r, and this start names no model (a6g subscriptions models)" },
        argv.join(" ")
      );
    assert.match(
      JSON.stringify(startOn(account, ["--model", "claude-sonnet-5", "--model", "claude-opus-5"], env, "k")),
      /not claude-opus-5/,
      "the last counts"
    );
    for (const argv of [["--version"], ["auth", "status"], [...talk, "--no-session-persistence"], [...talk, "--model", "claude-sonnet-5"]])
      assert.ok("argv" in startOn(account, argv, env, "the-key"), argv.join(" "));
    assert.ok("argv" in startOn(account, talk, { A6G_TEAM: "another" }, "the-key"), "a team with no list may run any");
  });

  test("a key with what Amazon's hold in it is kept, and is the same when it's read", () => {
    const key = `ABSK${Buffer.from("BedrockAPIKey-made-up-at-123456789012:made+up/made==").toString("base64")}+/=`;
    assert.match(key, /\+\/=$/);
    assert.equal(keyProblem({ kind: "bedrock" }, key), null);
    assert.ok(keepRouteKey("aws", key));
    assert.equal(routeKey("aws"), key);
    assert.ok(hasRouteKey("aws"));
    // One kept before they were encoded.
    platform.secrets.store("a6g-route-key", "aws", "x", KEY);
    assert.equal(routeKey("aws"), KEY);
    forgetRouteKey("aws");
  });

  test("one role may run on it and another not; its usage is never asked for", () => {
    const calls = tmp("a6g-calls-");
    write(calls, { claude: `#!/bin/sh\necho called >> "${calls}/said"\n` });
    chmodSync(join(calls, "claude"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${calls}:${path}`;
    const its = [on({ kind: "api", models: { app: ["sonnet"] } })];
    list(its);
    try {
      assert.deepEqual(observeSubscriptions(), []);
      assert.ok(!existsSync(join(calls, "said")));
    } finally {
      process.env.PATH = path;
    }
    const barred = barredOn("app", { builder: "claude-opus-5-6", reviewer: "claude-sonnet-5" }, its);
    const state = { readings: {}, estimates: [], week: null };
    const choice = chooseFor(["builder", "reviewer"], {}, { use: { "*": ["r"] }, accounts: its, state, limits: {}, barred });
    assert.deepEqual([choice.roles, Object.keys(choice.waiting)], [{ builder: null, reviewer: "r" }, ["builder"]]);
  });

  test("a container gets the key and only that route's hosts; Google's sign-in can't go in one", async () => {
    const bedrock = on({ kind: "bedrock", region: "eu-west-1" });
    list([bedrock, on({ kind: "google", region: "global", project: "my-project" }, "g")]);
    write(A6G_HOME, { "subscriptions/use.json": { app: { "*": ["r", "g"] } } });
    assert.match(missingLogins("app").join("\n"), /r has no key: a6g subscriptions token r\ng runs on this machine's Google sign-in/);
    const kept = await a6g(["subscriptions", "token", "r"], { input: "bedrock-key-made-up\n" });
    assert.equal(kept.code, 0, kept.out);
    assert.deepEqual(loginFor(accounts()[0] as Account), {
      secret: { name: "AWS_BEARER_TOKEN_BEDROCK", value: "bedrock-key-made-up" },
      ...routeEnv(bedrock.route),
    });
    assert.match(JSON.stringify(loginFor(accounts()[1] as Account)), /members in containers can't have/);
  });
});
