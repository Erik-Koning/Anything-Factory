// Starting a project from a GitHub repository, and the settings an ask may carry (docs/plans/start-from-github.md):
// the ask's checks, the machine's GitHub account, what it refuses, each way the repository step goes, and init's rules
// from the form; and a start that stopped, carried on with a6g projects start, whoever finished what. gh and the
// factory's own commands are stand-ins; git runs for real.
import { a6g, gitRepo, machine, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type Sh } from "../lib/carrying-out.ts";
import { carryOut } from "../lib/commands/projects.ts";
import { type MachineNeed, parseReport } from "../lib/fleet.ts";
import { githubAccount, keepOrderPid, refusalOf, takeOrders } from "../lib/orders.ts";
import { teamUses } from "../lib/subscriptions.ts";
import { agreementOf, budgetControl, holdOf, limitsOf, startControl, startOf } from "../lib/tasks/controls.ts";
import { storeOver } from "../lib/tasks/mongo.ts";
import { githubRepoOf, newerAsk, type StartAsk, startFrom } from "../lib/tasks/start.ts";
import { fakeMongo } from "./fake-mongo.ts";

const A6G_HOME = process.env.A6G_HOME ?? "";
const MACHINE = "m0123456789abcdef01234567";
const ask = (fields: Partial<StartAsk> = {}): StartAsk => ({
  machine: MACHINE,
  machineName: "studio",
  title: "Hello",
  repo: { github: "octocat/hello" },
  goal: "Make it say hello in French too.",
  technical: true,
  limits: null,
  use: [],
  ...fields,
});
for (const [key, value] of Object.entries({
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "t@example.com",
}))
  process.env[key] = value;
const git = (cwd: string, ...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" });

describe("an ask from GitHub, and the settings it may carry", () => {
  test("names a GitHub repository by owner/name or its address, and checks each setting", () => {
    const made = startFrom({
      ...ask(),
      repo: { github: "https://github.com/octocat/Hello.git" },
      trusted: true,
      base: "develop",
      mode: "cycles",
      approval: "thresholds",
      push: "pull-request",
      level: "hands-off",
      hold: true,
    });
    assert.ok(!("problem" in made), JSON.stringify(made));
    assert.deepEqual(made.repo, { github: "octocat/Hello" });
    assert.deepEqual(
      [made.trusted, made.base, made.mode, made.approval, made.push, made.level, made.hold],
      [true, "develop", "cycles", "thresholds", "pull-request", "hands-off", true]
    );
    assert.ok(newerAsk(made));
    const before = startFrom({ ...ask(), repo: { create: "hello" } });
    assert.ok(!("problem" in before) && !newerAsk(before), "an ask with none of them reads as one did before");
    const problem = (fields: Record<string, unknown>) => {
      const m = startFrom({ ...ask(), ...fields });
      return "problem" in m ? m.problem : "";
    };
    assert.match(problem({ repo: { github: "gitlab.com/a/b" } }), /owner\/name/);
    assert.match(problem({ repo: { github: "a/b", create: "b" } }), /Choose a repository/);
    assert.match(problem({ repo: { existing: "hello", publish: "private" } }), /private or public/);
    assert.match(problem({ repo: { create: "hello", publish: "secret" } }), /private or public/);
    assert.match(problem({ base: "-x" }), /branch's name/);
    assert.match(problem({ base: "a..b" }), /branch's name/);
    assert.match(problem({ mode: "forever" }), /finish line/);
    assert.match(problem({ approval: "nobody" }), /approves/);
    assert.match(problem({ push: "force" }), /on GitHub/);
    assert.match(problem({ level: "loud" }), /readily/);
    assert.match(problem({ hold: "yes" }), /starts/);
    assert.equal(githubRepoOf("git@github.com:octocat/hello.git")?.full, "octocat/hello");
    assert.equal(githubRepoOf("https://github.com/octocat/hello/")?.full, "octocat/hello");
    assert.equal(githubRepoOf("https://example.com/octocat/hello"), null);
  });

  test("the machine's GitHub account goes with its report, asked of GitHub at most hourly", () => {
    rmSync(join(A6G_HOME, "orders", "github.json"), { force: true });
    let asked = 0;
    const now = Date.parse("2026-11-13T12:00:00Z");
    const min = 60_000;
    assert.equal(
      githubAccount(now, () => (asked++, "octocat")),
      "octocat"
    );
    assert.equal(
      githubAccount(now + 30 * min, () => (asked++, "other")),
      "octocat"
    );
    assert.equal(asked, 1);
    // An hour on GitHub doesn't answer: the account it had stands, and it's asked again only after ten minutes.
    assert.equal(
      githubAccount(now + 61 * min, () => (asked++, undefined)),
      "octocat"
    );
    assert.equal(
      githubAccount(now + 65 * min, () => (asked++, "x")),
      "octocat"
    );
    assert.equal(asked, 2);
    // Signed out: none.
    assert.equal(
      githubAccount(now + 72 * min, () => (asked++, null)),
      null
    );
    const projects = { dir: "~/code", repos: [], subscriptions: [] };
    assert.equal(parseReport({ name: "studio", factory: "0.8.2", teams: [], projects: { ...projects, github: "octocat" } })?.projects?.github, "octocat");
    assert.equal(parseReport({ name: "studio", factory: "0.8.2", teams: [], projects: { ...projects, github: null } })?.projects?.github, null);
    assert.equal(parseReport({ name: "studio", factory: "0.8.2", teams: [], projects: { ...projects, github: "not a login!" } }), null);
    assert.equal(
      parseReport({ name: "studio", factory: "0.8.1", teams: [], projects })?.projects?.github,
      undefined,
      "an older machine's report has no such key"
    );
  });
});

describe("a machine takes an ask from GitHub", () => {
  function setting() {
    const dir = tmp("a6g-projects-");
    write(A6G_HOME, {
      "app.json": { url: "https://app.example.test", machine: { id: MACHINE, name: "studio" }, linkedAt: new Date().toISOString(), projects: { dir } },
      "machine.json": { name: "studio" },
    });
    return { dir, machine: { id: MACHINE, name: "studio" } };
  }
  const me = () => "octocat";

  test("refuses one without a GitHub account here, and someone else's code without the tick", () => {
    const s = setting();
    assert.match(refusalOf(ask(), "hello", s, () => null) ?? "", /isn't signed in to GitHub: run gh auth login there, then ask again/);
    assert.equal(refusalOf(ask(), "hello", s, me), null, "its own");
    assert.match(
      refusalOf(ask({ repo: { github: "someone/hello" } }), "hello", s, me) ?? "",
      /someone\/hello isn't octocat's: ask again, ticking that you trust its code to run on studio/
    );
    assert.equal(refusalOf(ask({ repo: { github: "someone/hello" }, trusted: true }), "hello", s, me), null);
    assert.match(refusalOf(ask({ repo: { create: "hello", publish: "private" } }), "hello", s, () => null) ?? "", /signed in to GitHub/);
  });

  // gh as GitHub would answer it for octocat: `repos` the repositories it sees, with whether it can push (and, for one
  // that moved, the name GitHub answers with); a clone made as a real repository (with origin), failing its first
  // `cloneFails` tries; and a6g register failing its first `registerFails`, saying `registerSays`. No Docker engine is
  // chosen unless a test says which.
  function world(
    repos: Record<string, { push: boolean; now?: string }>,
    {
      cloneFails = 0,
      registerFails = 0,
      registerSays = "T3 Code isn't answering",
      factory = () => null,
    }: {
      cloneFails?: number;
      registerFails?: number;
      registerSays?: string;
      // What one of the factory's own commands does and says, when a test cares; null leaves it to the rest.
      factory?: (command: string, cwd: string) => { code: number; out: string } | null;
    } = {}
  ) {
    const s = setting();
    const ran: string[] = [];
    // The DOCKER_HOST each of the factory's commands ran with.
    const hostOf: Record<string, string | undefined> = {};
    const gh: string[] = [];
    let fails = cloneFails;
    let registers = registerFails;
    let waited = 0;
    const client = fakeMongo();
    const store = storeOver(client, { name: "hello", tasks: { store: "mongo", database: "a6g", lead: null } });
    // When each of the factory's commands ran.
    const ranAt: Record<string, string> = {};
    const sh: Sh = (command, args, { cwd }) => {
      if (command === "git") {
        const done = git(cwd, ...args);
        return { code: done.status ?? 1, out: `${done.stdout}${done.stderr}` };
      }
      if (command === "gh") {
        gh.push(args.join(" "));
        const [verb, ...rest] = args;
        if (verb === "api" && rest[0] === "-X") {
          const parent = rest[2]?.replace(/^repos\//, "").replace(/\/forks$/, "") ?? "";
          return { code: 0, out: JSON.stringify({ full_name: `octocat/${parent.split("/")[1]}` }) };
        }
        if (verb === "api") {
          const full = rest[0]?.replace(/^repos\//, "") ?? "";
          const seen = repos[full];
          return seen
            ? { code: 0, out: JSON.stringify({ full_name: seen.now ?? full, archived: false, permissions: { push: seen.push } }) }
            : { code: 1, out: "gh: Not Found (HTTP 404)" };
        }
        if (verb === "repo" && rest[0] === "clone") {
          if (fails-- > 0) return { code: 1, out: "remote: Repository not found." };
          const [, source = "", target = ""] = rest;
          gitRepo(target, { "README.md": `# ${source}\n` });
          git(target, "branch", "develop");
          git(target, "remote", "add", "origin", `https://github.com/${source}.git`);
          return { code: 0, out: "" };
        }
        if (verb === "repo" && rest[0] === "create") {
          git(cwd, "remote", "add", "origin", `https://github.com/octocat/${rest[1]}.git`);
          return { code: 0, out: "" };
        }
        return { code: 0, out: "" };
      }
      // The factory's own commands, recorded, with when each ran.
      const line = args.slice(1).join(" ");
      ran.push(line);
      ranAt[line.split(" ")[0] ?? ""] = new Date().toISOString();
      hostOf[line.split(" ")[0] ?? ""] = process.env.DOCKER_HOST;
      const done = factory(line.split(" ")[0] ?? "", cwd);
      if (done) return done;
      if (line.startsWith("register") && registers-- > 0) return { code: 1, out: registerSays };
      return { code: 0, out: "" };
    };
    return {
      s,
      client,
      store,
      ran,
      gh,
      ranAt,
      hostOf,
      waited: () => waited,
      deps: {
        store,
        setting: s,
        sh,
        setup: () => {
          hostOf["setup"] = process.env.DOCKER_HOST;
          return { code: 0, out: "done" };
        },
        github: me,
        wait: () => void waited++,
        engine: () => null,
        // This machine has all it needs, unless a test says otherwise; and no test starts a Docker here.
        needs: async (): Promise<MachineNeed[]> => [],
        docker: { answers: () => true, start: () => assert.fail("no Docker is started") },
      },
    };
  }
  const state = async (store: ReturnType<typeof storeOver>) => startOf(await store.controls.all()) as NonNullable<ReturnType<typeof startOf>>;
  const steps = async (store: ReturnType<typeof storeOver>) =>
    (await store.controls.all()).filter((c) => c.kind === "starting").map((c) => c.starting?.step);

  test("clones one its account can push to, drafts with the rules chosen, records the agreement, and waits as asked", async () => {
    const w = world({ "octocat/hello": { push: true } });
    const asked = ask({ base: "develop", mode: "cycles", approval: "thresholds", push: "pull-request", level: "hands-off", hold: true });
    await w.store.controls.create(startControl("hello", "web:s1", asked));
    assert.equal(await carryOut("hello", await state(w.store), w.deps), true);
    assert.deepEqual(await steps(w.store), ["repository", "draft", "setup", "check", "register", "started"]);
    const done = await state(w.store);
    assert.deepEqual(done.notes, [
      "Cloned octocat/hello: octocat can push to it.",
      "Set up, and waiting for you: resume it from its overview when you're ready.",
    ]);
    assert.deepEqual(w.gh.slice(0, 2), ["api repos/octocat/hello", `repo clone octocat/hello ${join(w.s.dir, ".hello.cloning-a6g")} -- --quiet`]);
    assert.ok(!w.gh.some((line) => line.includes("forks")), "nothing forked");
    assert.match(w.ran[0] ?? "", / --base develop --mode cycles --approval thresholds --push pull-request$/);
    const all = await w.store.controls.all();
    const hold = holdOf(all);
    assert.deepEqual([hold?.scope, hold?.by], ["now", "web:s1"]);
    assert.equal(agreementOf(all).agreement.level, "hands-off");
    assert.equal(agreementOf(all).control?.by, "web:s1");
    // The pause was there before the team was registered.
    const paused = all.find((c) => c.kind === "pause")?.at ?? "";
    assert.ok(paused && paused <= (w.ranAt["register"] ?? ""), `${paused} before ${w.ranAt["register"]}`);
  });

  test("forks one its account can only read, clones the fork once GitHub has made it, and keeps gh on the fork", async () => {
    const w = world({ "someone/hello": { push: false } }, { cloneFails: 2 });
    await w.store.controls.create(startControl("hello", "web:s1", ask({ repo: { github: "someone/hello" }, trusted: true })));
    assert.equal(await carryOut("hello", await state(w.store), w.deps), true);
    assert.deepEqual((await state(w.store)).notes, [
      "Forked someone/hello to octocat/hello: octocat can't push to the original. Its pull requests go to the fork.",
    ]);
    assert.equal(w.waited(), 2, "waited for GitHub between tries");
    assert.ok(w.gh.includes("api -X POST repos/someone/hello/forks -F default_branch_only=true"));
    assert.ok(w.gh.includes("repo set-default octocat/hello"));
    assert.match(git(join(w.s.dir, "hello"), "remote", "get-url", "origin").stdout, /github\.com\/octocat\/hello\.git/);
  });

  test("says what stopped it: a repository its account can't see, and a base the repository doesn't have", async () => {
    const hidden = world({});
    await hidden.store.controls.create(startControl("hello", "web:s1", ask({ repo: { github: "someone/secret" }, trusted: true })));
    assert.equal(await carryOut("hello", await state(hidden.store), hidden.deps), false);
    const stopped = await state(hidden.store);
    assert.deepEqual([stopped.step, stopped.stoppedAt], ["failed", "repository"]);
    assert.equal(stopped.problem, "GitHub says octocat can't see someone/secret.");
    assert.match(stopped.said ?? "", /Not Found/);
    assert.match(stopped.fix ?? "", /ask its owner to give octocat access/);

    const nobase = world({ "octocat/hello": { push: true } });
    await nobase.store.controls.create(startControl("hello", "web:s1", ask({ base: "release" })));
    assert.equal(await carryOut("hello", await state(nobase.store), nobase.deps), false);
    const missing = await state(nobase.store);
    assert.equal(missing.stoppedAt, "repository");
    assert.match(missing.problem ?? "", /has no branch release\.$/);
  });

  test("makes a new repository on GitHub too, and won't promise pull requests where origin isn't GitHub", async () => {
    const made = world({});
    await made.store.controls.create(
      startControl("hello", "web:s1", ask({ title: "Hello two", repo: { create: "hello-two", publish: "private" }, push: "pull-request" }))
    );
    assert.equal(await carryOut("hello", await state(made.store), made.deps), true);
    const repo = join(made.s.dir, "hello-two");
    assert.ok(made.gh.includes(`repo create hello-two --private --source ${repo} --remote origin --push`));
    assert.deepEqual((await state(made.store)).notes, ["Made octocat/hello-two on GitHub (private), and pushed it."]);
    assert.match(readFileSync(join(repo, "README.md"), "utf8"), /^# Hello two/);

    const elsewhere = world({});
    gitRepo(join(elsewhere.s.dir, "shop"), { "README.md": "shop" });
    git(join(elsewhere.s.dir, "shop"), "remote", "add", "origin", "https://gitlab.example/team/shop.git");
    await elsewhere.store.controls.create(startControl("hello", "web:s1", ask({ repo: { existing: "shop" }, push: "pull-request" })));
    assert.equal(await carryOut("hello", await state(elsewhere.store), elsewhere.deps), false);
    const refused = await state(elsewhere.store);
    assert.match(refused.problem ?? "", /origin isn't on GitHub, where the team opens its pull requests/);
    assert.doesNotMatch(JSON.stringify(refused), /gitlab\.example/, "origin's address isn't shown: it may hold a token");
  });

  test("an ask made again runs on its own rules, not the first try's", async () => {
    const w = world({ "octocat/hello": { push: true } });
    await w.store.controls.create(startControl("hello", "web:s1", ask({ push: "pull-request", mode: "cycles", approval: "thresholds" })));
    const stops = { ...w.deps, setup: () => ({ code: 1, out: "stopped" }) };
    assert.equal(await carryOut("hello", await state(w.store), stops), false);
    // The first try's draft, as init would have left it.
    const checkout = join(w.s.dir, "hello-a6g");
    write(join(checkout, ".a6g"), {
      "team.json": {
        name: "hello",
        branch: "a6g/next",
        mode: "cycles",
        approval: { mode: "thresholds", maxSize: "M" },
        roles: { approver: {} },
        push: { remote: "origin", branch: "a6g/next", every: "6h", pullRequest: true },
      },
      "brief.md": "# Hello\n\n## What should exist when the team is done\n\nOld.\n",
    });
    await w.store.controls.create(startControl("hello", "web:s1", ask({ push: "none", mode: "finish", approval: "operator", goal: "New." })));
    assert.equal(await carryOut("hello", await state(w.store), w.deps), true);
    const team = JSON.parse(readFileSync(join(checkout, ".a6g", "team.json"), "utf8")) as Record<string, unknown>;
    assert.deepEqual([team["push"], team["mode"], (team["approval"] as { mode: string }).mode], [null, "finish", "operator"]);
    assert.match(readFileSync(join(checkout, ".a6g", "brief.md"), "utf8"), /done\n\nNew\.\n/);
  });

  test("a fork for an ask with a base has every branch; and a wait from a try that failed doesn't outlast an ask to start", async () => {
    const forking = world({ "someone/hello": { push: false } });
    await forking.store.controls.create(startControl("hello", "web:s1", ask({ repo: { github: "someone/hello" }, trusted: true, base: "develop" })));
    assert.equal(await carryOut("hello", await state(forking.store), forking.deps), true);
    assert.ok(forking.gh.includes("api -X POST repos/someone/hello/forks"), forking.gh.join("\n"));

    const w = world({ "octocat/hello": { push: true } }, { registerFails: 1 });
    await w.store.controls.create(startControl("hello", "web:s1", ask({ hold: true })));
    assert.equal(await carryOut("hello", await state(w.store), w.deps), false);
    assert.equal(holdOf(await w.store.controls.all())?.scope, "now", "waiting, as the first ask said");
    await w.store.controls.create(startControl("hello", "web:s1", ask()));
    assert.equal(await carryOut("hello", await state(w.store), w.deps), true);
    assert.equal(holdOf(await w.store.controls.all()), null, "lifted: this ask starts it");
  });

  test("a clone a try left is used again only for the same repository; a moved one asks for the tick again", async () => {
    const w = world({ "octocat/hello": { push: true }, "someone/hello": { push: true } });
    await w.store.controls.create(startControl("hello", "web:s1", ask()));
    assert.equal(await carryOut("hello", await state(w.store), { ...w.deps, setup: () => ({ code: 1, out: "stopped" }) }), false);
    await w.store.controls.create(startControl("hello", "web:s1", ask({ repo: { github: "someone/hello" }, trusted: true })));
    assert.equal(await carryOut("hello", await state(w.store), w.deps), false);
    assert.match((await state(w.store)).problem ?? "", /holds another repository than someone\/hello\.$/);

    const moved = world({ "octocat/app": { push: true, now: "acme/app" } });
    await moved.store.controls.create(startControl("hello", "web:s1", ask({ repo: { github: "octocat/app" } })));
    assert.equal(await carryOut("hello", await state(moved.store), moved.deps), false);
    assert.equal((await state(moved.store)).problem, "GitHub says that's acme/app now, which isn't octocat's.");
  });

  test("a setup that asks for something optional, and whose check passes, starts, and the ask reaches the operator as a note", async () => {
    const w = world({ "octocat/hello": { push: true } });
    await w.store.controls.create(startControl("hello", "web:s1", ask()));
    const optional = {
      ...w.deps,
      setup: () => ({ code: 0, out: "Set up.\n\nNeeds the operator: nothing blocks the team, but a real model key widens its tests\n" }),
    };
    assert.equal(await carryOut("hello", await state(w.store), optional), true);
    assert.deepEqual(await steps(w.store), ["repository", "draft", "setup", "check", "register", "started"]);
    assert.deepEqual((await state(w.store)).notes.slice(-1), [
      "The setup agent left you a note: nothing blocks the team, but a real model key widens its tests",
    ]);
  });

  test("the setup agent runs on the subscription the ask chose, not this Mac's own login", async () => {
    const two = tmp("a6g-login-");
    write(A6G_HOME, {
      "subscriptions.json": [
        { name: "default", configDir: null },
        { name: "two", configDir: two },
      ],
    });
    try {
      const ran: (string | null)[] = [];
      for (const use of [["two", "default"], ["default"]]) {
        const w = world({ "octocat/hello": { push: true } });
        await w.store.controls.create(startControl("hello", "web:s1", ask({ use })));
        const setup = (_repo: string, _checkout: string, { configDir }: { configDir: string | null }) => {
          ran.push(configDir);
          return { code: 0, out: "done" };
        };
        assert.equal(await carryOut("hello", await state(w.store), { ...w.deps, setup }), true);
      }
      assert.deepEqual(ran, [two, null]);

      // Its first choice has used its week: the setup runs on the next one that's open, as the team's roles will.
      const resetsAt = new Date(Date.now() + 86_400_000).toISOString();
      const used = (name: string) => ({ account: name, at: new Date().toISOString(), percent: 100, resetsAt, scoped: [], spent: 0 });
      const readings = (...names: string[]) =>
        write(join(A6G_HOME, "subscriptions"), {
          "state.json": { readings: Object.fromEntries(names.map((name) => [name, used(name)])), estimates: [], week: null },
        });
      readings("two");
      const next = world({ "octocat/hello": { push: true } });
      await next.store.controls.create(startControl("hello", "web:s1", ask({ use: ["two", "default"] })));
      let on: string | null | undefined;
      const setup = (_repo: string, _checkout: string, { configDir }: { configDir: string | null }) => ((on = configDir), { code: 0, out: "done" });
      assert.equal(await carryOut("hello", await state(next.store), { ...next.deps, setup }), true);
      assert.equal(on, null, "the default one's own folder");

      // None is: it says why and until when, rather than starting an agent that can't work.
      readings("two", "default");
      const none = world({ "octocat/hello": { push: true } });
      await none.store.controls.create(startControl("hello", "web:s1", ask({ use: ["two", "default"] })));
      assert.equal(await carryOut("hello", await state(none.store), { ...none.deps, setup: () => assert.fail("nothing to run the setup on") }), false);
      const stopped = await state(none.store);
      assert.equal(stopped.problem, "No subscription it may use is open.");
      assert.match(stopped.said ?? "", /two has used its week \(until .* UTC\); default has used its week/);
      assert.deepEqual([stopped.stoppedAt, stopped.command], ["picked-up", "a6g projects start hello"]);
      assert.deepEqual([none.ran, none.gh], [[], []], "before anything is spent");
    } finally {
      rmSync(join(A6G_HOME, "subscriptions.json"), { force: true });
      rmSync(join(A6G_HOME, "subscriptions", "state.json"), { force: true });
    }
  });

  test("everything in the way is said at once, before anything is spent; put right, the start goes on", async () => {
    const need = (id: MachineNeed["id"], level: MachineNeed["level"], says: string): MachineNeed => ({ id, level, says });
    const w = world({ "octocat/hello": { push: true } });
    await w.store.controls.create(startControl("hello", "web:s1", ask({ push: "pull-request" })));
    let needs = [
      need("t3", "stop", "T3 Code 0.1.9 is installed, but its server doesn't answer"),
      need("git", "stop", "git has no email address to commit with"),
      need("github", "look", "GitHub isn't signed in"),
      // Nothing this start needs: it was asked already, and nothing runs on Docker as far as is known.
      need("watchdog", "stop", "Its watchdog isn't installed"),
      need("docker", "look", "Docker isn't running"),
    ];
    const deps = { ...w.deps, needs: async () => needs };
    assert.equal(await carryOut("hello", await state(w.store), deps), false);
    let stopped = await state(w.store);
    assert.deepEqual([stopped.step, stopped.stoppedAt], ["failed", "picked-up"]);
    assert.equal(stopped.problem, "3 things are in the way on studio.");
    assert.equal(
      stopped.said,
      "T3 Code 0.1.9 is installed, but its server doesn't answer; git has no email address to commit with; GitHub isn't signed in, where the team is to open its pull requests"
    );
    assert.equal(stopped.command, "a6g setup; a6g projects start hello");
    assert.deepEqual([w.ran, w.gh], [[], []], "nothing was cloned or run");
    // One left: it's the problem itself.
    needs = needs.slice(0, 1);
    assert.equal(await carryOut("hello", await state(w.store), deps), false);
    stopped = await state(w.store);
    assert.deepEqual([stopped.problem, stopped.said], ["T3 Code 0.1.9 is installed, but its server doesn't answer.", null]);
    // A machine that can't tell how it stands holds nothing up.
    assert.equal(await carryOut("hello", await state(w.store), { ...w.deps, needs: async () => undefined }), true);
  });

  test("a project whose rules say it runs on Docker has it started, and stops before its setup when it won't come up", async () => {
    // What a6g init drafts: a team that runs on Docker.
    const factory = (command: string, cwd: string) => {
      if (command === "init") write(`${cwd}-a6g`, { ".a6g/team.json": JSON.stringify({ name: "hello", environment: { needsDocker: true } }) });
      return null;
    };
    for (const comesUp of [true, false]) {
      const w = world({ "octocat/hello": { push: true } }, { factory });
      await w.store.controls.create(startControl("hello", "web:s1", ask()));
      let asked = 0;
      const docker = { answers: () => comesUp && w.waited() >= 2, start: () => (asked++, "Docker isn't running; starting Docker") };
      const setup = comesUp ? w.deps.setup : () => assert.fail("no setup without it");
      assert.equal(await carryOut("hello", await state(w.store), { ...w.deps, docker, setup }), comesUp);
      assert.equal(asked, 1);
      if (comesUp) continue;
      const stopped = await state(w.store);
      assert.deepEqual([stopped.stoppedAt, stopped.problem], ["draft", "The project needs Docker, which isn't running on studio."]);
      assert.equal(stopped.command, "a6g projects start hello");
    }
  });

  test("one Docker engine from the setup on, so its check and register agree; register refusing between engines says which to name", async () => {
    const colima = "unix:///Users/op/.colima/default/docker.sock";
    const before = process.env.DOCKER_HOST;
    delete process.env.DOCKER_HOST;
    try {
      const w = world({ "octocat/hello": { push: true } });
      await w.store.controls.create(startControl("hello", "web:s1", ask()));
      assert.equal(await carryOut("hello", await state(w.store), { ...w.deps, engine: () => ({ host: colima, context: "colima" }) }), true);
      assert.deepEqual([w.hostOf["init"], w.hostOf["setup"], w.hostOf["check"], w.hostOf["register"]], [undefined, colima, colima, colima]);

      // Nothing chosen (several running and none of them the docker CLI's current one): register's own refusal, and
      // the command that names an engine.
      delete process.env.DOCKER_HOST;
      const several = world(
        { "octocat/hello": { push: true } },
        {
          registerFails: 1,
          registerSays:
            "a6g: 2 Docker engines are running here (colima, rancher-desktop), each with its own containers: say which one is this team's with --docker <name>",
        }
      );
      await several.store.controls.create(startControl("hello", "web:s1", ask()));
      assert.equal(await carryOut("hello", await state(several.store), several.deps), false);
      const stopped = await state(several.store);
      assert.equal(stopped.stoppedAt, "register");
      assert.equal(stopped.fix, "Say which Docker engine is the team's (colima or rancher-desktop). To carry on with it on colima, on studio:");
      assert.match(stopped.command ?? "", /^a6g register \S*hello-a6g --docker colima && a6g projects start hello$/);
    } finally {
      if (before === undefined) delete process.env.DOCKER_HOST;
      else process.env.DOCKER_HOST = before;
    }
  });

  // A draft as init leaves it, in the checkout the ask names.
  const draft = (dir: string) =>
    write(join(dir, "hello-a6g", ".a6g"), {
      "team.json": { name: "hello", branch: "a6g/next" },
      "brief.md": "# Hello\n\n## What should exist when the team is done\n\nMake it say hello in French too.\n",
    });
  // The team registered on this machine, as a6g register leaves it.
  const registerHere = (dir: string) =>
    write(join(A6G_HOME, "teams"), {
      "hello.json": { name: "hello", title: "Hello", home: join(dir, "hello-a6g"), run: join(A6G_HOME, "runs", "hello") },
    });
  const forget = () => {
    rmSync(join(A6G_HOME, "teams", "hello.json"), { force: true });
    rmSync(join(A6G_HOME, "runs", "hello"), { recursive: true, force: true });
  };
  const limits = { daily: 20, weekly: null, total: 100, unit: "usd" as const, since: "2026-01-01T00:00:00.000Z", autoResume: false };

  test("what the ask chose is recorded before the setup, so a team finished by hand has it too, and once only", async () => {
    const roles = { planner: ["default"], tester: ["default"] };
    let passes = false;
    const w = world(
      { "octocat/hello": { push: true } },
      {
        factory: (command) => {
          if (command === "init") draft(w.s.dir);
          return command === "check" ? { code: passes ? 0 : 1, out: "" } : null;
        },
      }
    );
    await w.store.controls.create(startControl("hello", "web:s1", ask({ limits, use: ["default"], roles, level: "hands-off", hold: true })));
    assert.equal(await carryOut("hello", await state(w.store), { ...w.deps, setup: () => ({ code: 1, out: "stopped" }) }), false);
    const recorded = await w.store.controls.all();
    assert.deepEqual([limitsOf(recorded)?.daily, limitsOf(recorded)?.total], [20, 100]);
    assert.notEqual(limitsOf(recorded)?.since, limits.since, "the total counts from the start, not from the form");
    assert.equal(agreementOf(recorded).agreement.level, "hands-off");
    assert.equal(holdOf(recorded)?.scope, "now", "it waits for the operator, whoever starts it");
    assert.deepEqual(teamUses()["hello"], { "*": ["default"], ...roles }, "before the setup, which may yet give it a tester");

    // The operator changes the budget meanwhile: carrying on leaves it as they have it, and records nothing twice.
    await w.store.controls.create(budgetControl("hello", "web:s1", { ...limits, daily: 5 }));
    passes = true;
    assert.equal(await carryOut("hello", await state(w.store), w.deps), true);
    assert.deepEqual(teamUses()["hello"], { "*": ["default"], planner: ["default"] }, "the setup left it without a tester");
    const after = await w.store.controls.all();
    assert.equal(limitsOf(after)?.daily, 5);
    assert.deepEqual(
      ["budget", "agreement", "pause"].map((kind) => after.filter((c) => c.kind === kind).length),
      [2, 1, 1]
    );
  });

  test("an ask made again records its own choices in place of the first one's", async () => {
    const w = world({ "octocat/hello": { push: true } });
    await w.store.controls.create(startControl("hello", "web:s1", ask({ limits, use: ["default"], level: "hands-off", hold: true })));
    assert.equal(await carryOut("hello", await state(w.store), { ...w.deps, setup: () => ({ code: 1, out: "stopped" }) }), false);
    await w.store.controls.create(startControl("hello", "web:s1", ask()));
    assert.equal(await carryOut("hello", await state(w.store), w.deps), true);
    const all = await w.store.controls.all();
    assert.equal(limitsOf(all), null, "no budget, as this ask says");
    assert.equal(agreementOf(all).agreement.level, "balanced");
    assert.equal(holdOf(all), null);
    assert.equal(teamUses()["hello"], undefined, "this Mac's own login, as this ask says");
  });

  test("every stop is carried on by a6g projects start: what was finished by hand is checked, kept as it is, and started", async () => {
    let passes = false;
    const w = world(
      { "octocat/hello": { push: true } },
      {
        factory: (command) => {
          if (command === "init") draft(w.s.dir);
          return command === "check" ? { code: passes ? 0 : 1, out: "the gate has no key" } : null;
        },
      }
    );
    await w.store.controls.create(startControl("hello", "web:s1", ask()));
    const asking = { ...w.deps, setup: () => ({ code: 0, out: "Needs the operator: a key scoped for the team" }) };
    assert.equal(await carryOut("hello", await state(w.store), asking), false);
    const stopped = await state(w.store);
    assert.deepEqual([stopped.stoppedAt, stopped.said], ["setup", "a key scoped for the team"]);
    // The interview, then the rest of the start, in one line to paste.
    assert.match(stopped.command ?? "", /^a6g init \S*hello --name hello && a6g projects start hello$/);

    // The operator finishes it in the interview, with words of their own.
    const brief = join(w.s.dir, "hello-a6g", ".a6g", "brief.md");
    const theirs = "# Hello\n\n## What should exist when the team is done\n\nHello in French, and in Dutch.\n";
    write(join(w.s.dir, "hello-a6g", ".a6g"), { "brief.md": theirs });
    passes = true;
    w.ran.length = 0;
    let setups = 0;
    assert.equal(await carryOut("hello", await state(w.store), { ...w.deps, setup: () => (setups++, { code: 0, out: "" }) }), true);
    assert.equal(setups, 0, "the setup agent isn't run over what they finished");
    assert.deepEqual(
      w.ran.map((line) => line.split(" ")[0]),
      ["check", "register", "start"]
    );
    assert.equal(readFileSync(brief, "utf8"), theirs);
    assert.equal((await state(w.store)).step, "started");
  });

  test("carried on with the setup still unfinished, the setup agent goes on with it", async () => {
    let checks = 0;
    const w = world(
      { "octocat/hello": { push: true } },
      {
        factory: (command) => {
          if (command === "init") draft(w.s.dir);
          return command === "check" ? { code: ++checks === 1 ? 1 : 0, out: "nothing is committed" } : null;
        },
      }
    );
    await w.store.controls.create(startControl("hello", "web:s1", ask()));
    assert.equal(await carryOut("hello", await state(w.store), { ...w.deps, setup: () => ({ code: 1, out: "it ran out of time" }) }), false);
    assert.equal((await state(w.store)).command, "a6g projects start hello", "the same agent goes on: nothing needs a person");
    let setups = 0;
    assert.equal(await carryOut("hello", await state(w.store), { ...w.deps, setup: () => (setups++, { code: 0, out: "" }) }), true);
    assert.equal(setups, 1);
    assert.deepEqual((await steps(w.store)).slice(-6), ["draft", "check", "setup", "check", "register", "started"]);
  });

  test("a team registered by hand is finished by the same ask from the same Mac; any other ask for its name is refused", async () => {
    try {
      const w = world(
        { "octocat/hello": { push: true } },
        { registerFails: 1, factory: (command) => (command === "init" ? (draft(w.s.dir), null) : null) }
      );
      await w.store.controls.create(startControl("hello", "web:s1", ask({ limits })));
      assert.equal(await carryOut("hello", await state(w.store), w.deps), false);
      const stopped = await state(w.store);
      assert.deepEqual([stopped.stoppedAt, stopped.command], ["register", "a6g projects start hello"]);
      registerHere(w.s.dir);
      w.ran.length = 0;
      // All that's left is to start it: what only a setup needs is no matter now, and T3 Code is.
      const need = (id: MachineNeed["id"]) => async (): Promise<MachineNeed[]> => [{ id, level: "stop", says: `${id} is in the way` }];
      assert.equal(await carryOut("hello", await state(w.store), { ...w.deps, needs: need("t3") }), false);
      assert.deepEqual([(await state(w.store)).problem, w.ran], ["t3 is in the way.", []]);
      assert.equal(
        await carryOut("hello", await state(w.store), { ...w.deps, needs: need("git") }),
        true,
        "carried on, though the name is registered: it's its own"
      );
      assert.deepEqual(
        w.ran.map((line) => line.split(" ")[0]),
        ["register", "start"]
      );
      assert.equal(limitsOf(await w.store.controls.all())?.daily, 20);

      await w.store.controls.create(startControl("hello", "web:s1", ask()));
      assert.equal(await carryOut("hello", await state(w.store), w.deps), false);
      assert.match((await state(w.store)).problem ?? "", /already runs a team named hello/);
    } finally {
      forget();
    }
  });

  test("a start whose ask was cleared, or asked again, stops at its next step, and says no more of it", async () => {
    for (const next of [null, ask({ title: "Hello again" })]) {
      const w = world({ "octocat/hello": { push: true } });
      await w.store.controls.create(startControl("hello", "web:s1", ask()));
      const first = await state(w.store);
      // Cleared, or asked again, while the setup agent works: the app lets it be once this machine has been quiet for long.
      const { controls } = w.store;
      const create: typeof controls.create = async (control) => {
        const made = await controls.create(control);
        if (control.starting?.step === "setup") await controls.create(startControl("hello", "web:s1", next));
        return made;
      };
      const store = { ...w.store, controls: { ...controls, create } };
      assert.equal(await carryOut("hello", first, { ...w.deps, store }), false);
      assert.deepEqual(
        w.ran.map((line) => line.split(" ")[0]),
        ["init"],
        "nothing registered or started"
      );
      assert.deepEqual(await steps(w.store), ["repository", "draft", "setup"]);
      assert.equal(startOf(await w.store.controls.all())?.step, next ? "waiting" : undefined);
    }
  });

  test("an ask made again waits for the try before it to stop", async () => {
    const w = world({ "octocat/hello": { push: true } });
    await w.store.controls.create(startControl("hello", "web:s1", ask({ repo: { create: "hello" } })));
    const launched: string[] = [];
    const look = () => takeOrders({ client: w.client, log: () => {}, launch: (team) => void launched.push(team) });
    keepOrderPid("hello", process.pid);
    await look();
    assert.deepEqual(launched, [], "another try is still at it");
    rmSync(join(A6G_HOME, "orders", "hello.pid"));
    await look();
    assert.deepEqual(launched, ["hello"]);
  });

  test("a start that stopped, and whose team its operator then started by hand, is said to have started", async () => {
    try {
      const w = world({ "octocat/hello": { push: true } }, { factory: (command) => (command === "init" ? (draft(w.s.dir), null) : null) });
      await w.store.controls.create(startControl("hello", "web:s1", ask()));
      assert.equal(await carryOut("hello", await state(w.store), { ...w.deps, setup: () => ({ code: 1, out: "stopped" }) }), false);
      const client = w.client;
      const look = () => takeOrders({ client, log: () => {}, launch: () => assert.fail("nothing to launch") });
      await look();
      assert.equal((await state(w.store)).step, "failed");
      // Registered, and not started: it hasn't ended yet.
      registerHere(w.s.dir);
      await look();
      assert.equal((await state(w.store)).step, "failed");
      write(join(A6G_HOME, "runs", "hello"), { "planner-thread": "thread-1\n" });
      await look();
      assert.equal((await state(w.store)).step, "started");
      const said = (await steps(w.store)).length;
      await look();
      assert.equal((await steps(w.store)).length, said, "said once");
    } finally {
      forget();
    }
  });
});

describe("what the review found, fixed", () => {
  test("a token in what a command said never reaches the site", async () => {
    const { tail } = await import("../lib/carrying-out.ts");
    assert.equal(tail("fatal: https://x-access-token:ghs_secret@github.com/o/r.git not found"), "fatal: https://github.com/o/r.git not found");
  });

  test("an account that isn't there is asked about again after five minutes, not an hour", () => {
    rmSync(join(A6G_HOME, "orders", "github.json"), { force: true });
    const now = Date.parse("2026-11-14T12:00:00Z");
    let asked = 0;
    assert.equal(
      githubAccount(now, () => (asked++, null)),
      null
    );
    assert.equal(
      githubAccount(now + 4 * 60_000, () => (asked++, "octocat")),
      null
    );
    assert.equal(
      githubAccount(now + 6 * 60_000, () => (asked++, "octocat")),
      "octocat"
    );
    assert.equal(asked, 2);
  });
});

describe("a6g init's rules from the form", () => {
  test("its aim, who approves (with the approver thresholds need), and what it pushes, kept in team.json", async () => {
    const m = machine();
    const repo = gitRepo(join(tmp("a6g-init-"), "shop"), {
      "package.json": { name: "shop", scripts: { test: "node --test" } },
      "package-lock.json": "{}\n",
    });
    const refused = await a6g(["init", repo, "--no-interview", "--push", "branch"], { cwd: repo, env: m.env });
    assert.equal(refused.code, 2);
    assert.match(refused.out, /has no origin remote for the team to push to/);
    git(repo, "remote", "add", "origin", "https://github.com/octocat/shop.git");
    const made = await a6g(["init", repo, "--no-interview", "--mode", "cycles", "--approval", "thresholds", "--push", "pull-request"], {
      cwd: repo,
      env: m.env,
    });
    assert.equal(made.code, 0, made.out);
    const team = JSON.parse(readFileSync(join(`${repo}-a6g`, ".a6g", "team.json"), "utf8")) as Record<string, unknown> & {
      roles: Record<string, unknown>;
    };
    assert.equal(team["mode"], "cycles");
    assert.deepEqual(team["approval"], { mode: "thresholds", maxSize: "M" });
    assert.ok("approver" in team.roles);
    assert.deepEqual(team["push"], { remote: "origin", branch: "a6g/next", every: "6h", pullRequest: true });
    const wrong = await a6g(["init", repo, "--no-interview", "--mode", "forever"], { cwd: repo, env: m.env });
    assert.match(wrong.out, /--mode forever: finish \(to a finish line\) or cycles/);
  });
});
