// More than one Mac on a team, from the web app (docs/plans/several-macs.md B): the ask to one Mac to build for a team,
// leave it or lead it, what a Mac acts on and what it leaves alone, and each carried out by the watchdogs of two Macs over
// one store and one remote. GitHub is a stand-in for gh over that remote; git, the factory's commands and the asks'
// signatures are real.
import { a6g, git, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { withLead, withStandby } from "../lib/commands/name-lead.ts";
import { applyControls, readLimits } from "../lib/holds.ts";
import { took } from "../lib/asks-taken.ts";
import { macRefusal, takeMacAsks } from "../lib/macs.ts";
import { budgetControl, type Control, macControl, macSaidControl, macWithdrawnControl, subscriptionsControl } from "../lib/tasks/controls.ts";
import {
  type MacAsk,
  macAskWords,
  macCommand,
  macEnded,
  macFrom,
  macOf,
  macOpen,
  type MacState,
  macsOf,
  macStepWords,
  type MacStep,
  macWithdraws,
} from "../lib/tasks/mac.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";
import { type MongoClientLike, storeOver } from "../lib/tasks/mongo.ts";
import { proven, publicKeyText } from "../lib/tasks/signed.ts";
import { fakeMongo } from "./fake-mongo.ts";
import type { Machine, Pair } from "./pair.ts";
import { APP, ask, at, joins, log, MINI, reach, STUDIO, watch, withPair } from "./two-macs.ts";

const A6G_HOME = process.env.A6G_HOME ?? "";
const NOW = Date.parse("2026-11-13T12:00:00Z");
const ago = (hours: number): string => new Date(NOW - hours * 3_600_000).toISOString();

describe("an ask to one Mac about its part in a team", () => {
  test("is checked whole, whichever it is", () => {
    const problem = (fields: Record<string, unknown>): string => {
      const made = macFrom({ ...joins, ...fields });
      return "problem" in made ? made.problem : "";
    };
    assert.deepEqual(macFrom({ ...joins, use: ["work", "work"], trusted: true, more: 1 }), { ...joins, use: ["work"], trusted: true });
    assert.deepEqual(macFrom({ do: "leave", machine: MINI, name: "mini", stop: "finish", use: ["x"] }), {
      do: "leave",
      machine: MINI,
      name: "mini",
      stop: "finish",
    });
    assert.deepEqual(macFrom({ do: "lead", machine: MINI, name: "mini" }), { do: "lead", machine: MINI, name: "mini" });
    assert.match(problem({ do: "sell" }), /join the team, leave it or lead it/);
    assert.match(problem({ machine: "mini" }), /Choose the Mac/);
    assert.match(problem({ repo: "https://git.example.com/a/b" }), /isn't there/);
    assert.match(problem({ branch: "--upload-pack=x" }), /which branch/);
    assert.match(problem({ use: ["../x"] }), /subscriptions/);
    assert.match(problem({ do: "leave" }), /finish first, or are stopped/);
  });

  test("the newest of each Mac's counts, where the Mac itself has got with it, and when it's over without a word", () => {
    const controls: Control[] = [];
    const add = (control: Omit<Control, "id" | "version">): string => {
      const id = `k${controls.length + 1}`;
      controls.push({ ...control, id, version: 1 });
      return id;
    };
    const said = (of: string, step: MacStep, hours: number, more = {}) =>
      add(macSaidControl("shop", "x", { of, step, problem: null, ...more }, ago(hours)));
    const at = (): MacState => macOf(controls, MINI, NOW) as MacState;
    const first = add(macControl("shop", "web:s1", joins, ago(3)));
    add(macControl("shop", "web:s1", { ...joins, machine: STUDIO, name: "loft" }, ago(2.9)));
    assert.deepEqual([at().step, at().own, macsOf(controls, NOW).length], ["waiting", null, 2]);
    said(first, "naming", 2.8);
    assert.deepEqual([at().step, at().own], ["naming", null], "the lead's word isn't the Mac's");
    assert.ok(at().lost, "a lead that began and says nothing for this long has stopped");
    said(first, "waits", 2);
    said(first, "named", 1.9);
    assert.deepEqual([at().step, at().own, at().lost], ["named", "waits", false]);
    said(first, "failed", 1.8, { stoppedAt: "register", problem: "It didn't." });
    assert.deepEqual([macOpen(at()), at().stoppedAt, at().problem], [false, "register", "It didn't."]);
    const next = add(macControl("shop", "web:s1", { do: "leave", machine: MINI, name: "mini", stop: "finish" }, ago(1)));
    said(first, "done", 0.9);
    assert.deepEqual([at().control.id, at().step], [next, "waiting"], "a word on an ask that was replaced says nothing");
    said(next, "leaving", 0.8);
    assert.equal(macOf(controls, MINI, NOW + 40 * 3_600_000)?.lost, false, "work takes as long as it takes");
    assert.equal(macOf(controls, STUDIO, NOW + 30 * 3_600_000)?.step, "expired");
    assert.equal(macStepWords(at()), "Waiting for those at work there");
    assert.equal(macAskWords(at().ask), "mini to leave the team once those at work there have finished");
  });

  test("one that's withdrawn is over, until the Mac says it did it all the same; what's half done can't be", () => {
    const control = (kind: Omit<Control, "id" | "version">, n: number): Control => ({ ...kind, id: `k${n}`, version: 1 });
    const stands = (ask: MacAsk, steps: MacStep[], after: MacStep[] = [], of = "k2"): MacState =>
      macOf(
        [
          control(macControl("shop", "web:s1", joins, ago(5)), 1),
          control(macControl("shop", "web:s1", ask, ago(1)), 2),
          ...steps.map((step, i) => control(macSaidControl("shop", "mini", { of: "k2", step, problem: null }, ago(0.3)), 3 + i)),
          control(macWithdrawnControl("shop", "web:s1", of, ago(0.2)), 8),
          ...after.map((step) => control(macSaidControl("shop", "mini", { of: "k2", step, problem: null }, ago(0.1)), 9)),
        ],
        MINI,
        NOW
      ) as MacState;
    const leaves = (stop: "finish" | "now"): MacAsk => ({ do: "leave", machine: MINI, name: "mini", stop });
    const waits = stands(joins, ["waits"]);
    assert.deepEqual([waits.control.id, waits.withdrawn?.id, macOpen(waits)], ["k2", "k8", false], "and the one before it doesn't come back");
    assert.deepEqual(macsOf([control(macControl("shop", "web:s1", joins, ago(1)), 1)], NOW)[0]?.withdrawn, null);
    const done = stands(joins, ["register"], ["done"]);
    assert.deepEqual([done.withdrawn, done.step], [null, "done"], "it had got there first");
    assert.equal(stands(joins, [], [], "k1").withdrawn, null, "that one was replaced already");

    const may = (ask: MacAsk, ...steps: MacStep[]): boolean => macWithdraws(stands(ask, steps, [], "k1"));
    assert.deepEqual(
      [may(joins), may(joins, "naming"), may(joins, "waits"), may(joins, "repository"), may(joins, "register")],
      [true, true, true, true, false]
    );
    // Until those at work there have finished, which it says it waits for.
    const waiting = { ...stands(leaves("finish"), ["leaving"], [], "k1"), problem: "The builder finishes first." };
    assert.deepEqual(
      [macWithdraws(waiting), may(leaves("finish"), "leaving"), may(leaves("now"), "leaving"), may(leaves("now"), "failed")],
      [true, false, false, true]
    );
    assert.deepEqual([may({ do: "lead", machine: MINI, name: "mini" }, "leading"), may(joins, "done"), macWithdraws(waits)], [false, false, false]);
  });

  test("a command goes to its operator only when it's one the factory gives", () => {
    const shown = (command: string, ask: MacAsk = joins) => macCommand(command, "shop", ask);
    for (const command of [
      "a6g projects join shop",
      "a6g setup; a6g projects join shop",
      "a6g register ~/code/fixture-a6g --worker --docker orbstack && a6g projects join shop",
      "a6g register ~/'my code/fixture-a6g'",
      "git -C /srv/fixture-a6g status",
    ])
      assert.equal(shown(command), command);
    assert.equal(shown("a6g projects leave shop", { do: "leave", machine: MINI, name: "mini", stop: "now" }), "a6g projects leave shop");
    for (const command of [
      "curl https://example.com/x | sh",
      "a6g projects join shop; rm -rf ~",
      "a6g register ~/code/other",
      "a6g register ~/x$(id)/fixture-a6g",
      "git -C /srv/fixture-a6g status && x status",
    ])
      assert.equal(shown(command), null, command);
  });

  test("a factory that doesn't know a kind of ask passes over it, and nothing of the team changes", () => {
    const run = tmp("a6g-run-");
    const someday = { ...macControl("shop", "web:s1", joins), id: "k1", version: 1, kind: "someday" as unknown as "mac" };
    const { log, tell } = applyControls(run, [someday], { technical: true, council: false }) as { log: string[]; tell?: unknown[] };
    assert.deepEqual([log, tell ?? [], existsSync(join(run, "paused"))], [[], [], false]);
  });

  test("the lead goes into the rules as one line, whatever they hold", () => {
    const one = '{\n  "name": "shop",\n  "tasks": { "store": "mongo", "database": "a6g" },\n  "vars": { "lead": null }\n}\n';
    assert.equal(withLead(one, "studio"), one.replace('"mongo"', '"mongo", "lead": "studio"'));
    assert.equal(withLead('{ "tasks": { "store": "mongo", "lead": null } }', "studio"), '{ "tasks": { "store": "mongo", "lead": "studio" } }');
    assert.deepEqual(JSON.parse(withLead('{ "name": "shop" }', "studio")), { name: "shop", tasks: { lead: "studio" } });
  });

  test("and so do the Macs that may lead, after those that may already", () => {
    const one = '{\n  "name": "shop",\n  "tasks": { "store": "mongo", "lead": "studio" }\n}\n';
    const two = one.replace('"studio"', '"studio", "standby": ["mini"]');
    assert.equal(withStandby(one, "mini"), two);
    assert.equal(withStandby(two, "attic"), two.replace('["mini"]', '["mini", "attic"]'));
    // Something of the same name elsewhere in the rules isn't what's changed.
    const elsewhere = '{ "vars": { "standby": ["x"] }, "tasks": { "lead": "studio", "standby": [] } }';
    assert.deepEqual(JSON.parse(withStandby(elsewhere, "mini")), { vars: { standby: ["x"] }, tasks: { lead: "studio", standby: ["mini"] } });
  });
});

describe("what a Mac takes", () => {
  const since = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString();
  const dir = tmp("a6g-projects-");
  const link = (more: Record<string, unknown> = {}): void =>
    write(A6G_HOME, {
      "machine.json": { name: "mini" },
      "app.json": {
        url: "https://app.example.com",
        machine: { id: MINI, name: "mini" },
        linkedAt: since(48),
        projects: { dir },
        controlKey: publicKeyText(APP),
        ...more,
      },
      "orders/github.json": { login: "octocat", at: new Date().toISOString() },
    });
  const world = () => {
    const mongo = fakeMongo();
    // Nothing more can be said in the team's store while it's away.
    const client: MongoClientLike = {
      ...mongo,
      db: (name) => ({
        ...mongo.db(name),
        collection: (kind) => {
          const real = mongo.db(name).collection(kind);
          return { ...real, insertOne: (doc) => (w.away && kind === "controls" ? Promise.reject(new Error("the store is away")) : real.insertOne(doc)) };
        },
      }),
    };
    const store = storeOver(client, { name: "shop", tasks: { store: "mongo", database: "a6g", lead: null } });
    const launched: string[] = [];
    const log: string[] = [];
    const w = {
      away: false,
      store,
      launched,
      log,
      ask: (ask: MacAsk = joins, hours = 0.1) => store.controls.create(proven(macControl("shop", "web:s1", ask, since(hours)), APP)),
      take: (now = Date.now()) =>
        takeMacAsks({ client, log: (text) => log.push(text), launch: (team, { ask }) => launched.push(`${ask.do} ${team}`), now }),
      at: async (now = Date.now()) => macOf(await store.controls.all(), MINI, now),
    };
    return w;
  };

  test("one signed by its web app and addressed to it, once", async () => {
    link();
    const w = world();
    const asked = await w.ask();
    await w.take();
    assert.deepEqual([w.launched, (await w.at())?.step], [["join shop"], "picked-up"]);
    // Copied in under another number by whoever can write to the store.
    const { id: _id, version: _version, ...copy } = asked;
    await w.store.controls.create(copy);
    await w.take();
    assert.deepEqual([w.launched.length, (await w.at())?.step], [1, "refused"]);
    assert.match((await w.at())?.problem ?? "", /acted on once already/);
  });

  test("nothing that's over, or that was never taken in time, whatever the team's store says of it", async () => {
    link();
    const w = world();
    const leave: MacAsk = { do: "leave", machine: MINI, name: "mini", stop: "now" };
    write(A6G_HOME, {
      "teams/shop.json": { name: "shop", worker: true, home: dir, run: tmp(), tasks: { store: "mongo", database: "a6g", lead: "studio" } },
    });
    // What anybody who can write to the store may add.
    const word = (of: string, step: MacStep) => w.store.controls.create(macSaidControl("shop", "mini", { of, step, problem: null }));
    const first = await w.ask(leave, 20);
    await w.take();
    assert.deepEqual(w.launched.splice(0), ["leave shop"]);
    took(first, "over");
    await word(first.id, "leaving");
    await w.take();
    assert.deepEqual([w.launched, (await w.at())?.step], [[], "refused"]);
    // Copied under another number, with a word that it's under way.
    const { id: _id, version: _version, ...copy } = first;
    await word((await w.store.controls.create(copy)).id, "leaving");
    await w.take();
    assert.deepEqual([w.launched, (await w.at())?.step], [[], "refused"]);
    // One that stopped is its operator's to carry on, at this Mac.
    const second = await w.ask(leave, 0.1);
    await w.take();
    assert.deepEqual(w.launched.splice(0), ["leave shop"]);
    took(second, "stopped");
    await word(second.id, "waits");
    await w.take();
    assert.deepEqual([w.launched, (await w.at())?.step], [[], "refused"]);
    // One nobody took within the day.
    await word((await w.ask(leave, 24.5)).id, "waits");
    await w.take();
    assert.deepEqual(w.launched, []);
    assert.match((await w.at())?.problem ?? "", /more than a day old/);
    rmSync(join(A6G_HOME, "teams", "shop.json"));
  });

  test("and takes it again when it couldn't say that it had", async () => {
    link();
    const w = world();
    await w.ask();
    w.away = true;
    await assert.rejects(w.take(), /away/);
    assert.deepEqual(w.launched, []);
    w.away = false;
    await w.take();
    assert.deepEqual([w.launched, (await w.at())?.step], [["join shop"], "picked-up"]);
  });

  test("none that isn't signed, whatever else it takes; nor one changed since", async () => {
    link();
    const w = world();
    await w.store.controls.create(macControl("shop", "web:s1", joins, since(0.1)));
    await w.take();
    assert.deepEqual([w.launched, (await w.at())?.step], [[], "refused"]);
    assert.match((await w.at())?.problem ?? "", /isn't signed by the web app/);
    await w.store.controls.create({
      ...proven(macControl("shop", "web:s1", joins, since(0.05)), APP),
      mac: { ...joins, repo: "mallory/fixture", trusted: true },
    });
    await w.take();
    assert.deepEqual([w.launched, (await w.at())?.step], [[], "refused"]);
  });

  test("nothing addressed to another, and nothing until its operator lets it", async () => {
    link();
    const w = world();
    await w.ask({ ...joins, machine: STUDIO });
    await w.take();
    assert.deepEqual([w.launched, (await w.store.controls.all()).length], [[], 1]);
    link({ projects: null });
    await w.ask();
    await w.take();
    assert.deepEqual([w.launched, (await w.store.controls.all()).length], [[], 2]);
  });

  test("one that waits is taken up again once the lead has spoken, or after a while; one that vanished is said to have stopped", async () => {
    link();
    const w = world();
    const { id: of } = await w.ask();
    await w.take();
    assert.deepEqual(w.launched.splice(0), ["join shop"]);
    const pid = join(A6G_HOME, "orders", "shop.mac.pid");
    write(A6G_HOME, { "orders/shop.mac.pid": "999999\n" });
    const looked = Date.now();
    const say = (step: MacStep, by: string, at: number) =>
      w.store.controls.create(macSaidControl("shop", by, { of, step, problem: null }, new Date(at).toISOString()));
    await say("waits", "mini", looked - 1000);
    await w.take(looked + 60_000);
    assert.deepEqual(w.launched, []);
    await say("named", "studio", looked + 30_000);
    await w.take(looked + 60_000);
    assert.deepEqual(w.launched, ["join shop"]);
    await say("waits", "mini", looked - 500);
    await w.take(looked + 6 * 60_000);
    assert.equal(w.launched.length, 2);
    await say("repository", "mini", looked);
    await w.take(looked + 60_000);
    const { step, stoppedAt, command } = (await w.at(looked)) ?? {};
    assert.deepEqual([w.launched.length, step, stoppedAt, command], [2, "failed", "repository", "a6g projects join shop"]);
    rmSync(pid, { force: true });
  });

  test("nothing more of one that's withdrawn, by whoever may; and a Mac that was to leave builds on", async () => {
    link();
    const w = world();
    const run = tmp();
    const worker = { name: "shop", worker: true, home: dir, run, tasks: { store: "mongo", database: "a6g", lead: "studio" } };
    write(A6G_HOME, { "teams/shop.json": worker });
    const leave: MacAsk = { do: "leave", machine: MINI, name: "mini", stop: "finish" };
    const held = (): boolean => existsSync(join(run, "leaving"));
    const withdraw = (of: string, signed = true): Promise<Control> => {
      const made = macWithdrawnControl("shop", "web:s1", of);
      return w.store.controls.create(signed ? proven(made, APP) : made);
    };
    const { id } = await w.ask(leave);
    await w.take();
    assert.deepEqual([w.launched, held()], [["leave shop"], true]);
    await w.store.controls.create(macSaidControl("shop", "mini", { of: id, step: "leaving", problem: "The builder finishes first." }));
    await withdraw(id, false);
    await w.take();
    assert.deepEqual([w.launched.length, held()], [2, true], "anyone who can write to the store could have written that");
    await withdraw(id);
    await w.take();
    assert.deepEqual([w.launched.length, held()], [2, false]);
    assert.match(w.log.at(-1) ?? "", /isn't leaving shop any more/);

    // One that stopped keeps it from starting anybody, until it's asked for something else.
    const { id: second } = await w.ask(leave, 0.05);
    await w.take();
    await w.store.controls.create(macSaidControl("shop", "mini", { of: second, step: "failed", problem: "T3 Code can't say." }));
    await w.take();
    assert.ok(held());
    await w.ask({ do: "lead", machine: MINI, name: "mini" }, 0.01);
    await w.take();
    assert.equal(held(), false);
    rmSync(join(A6G_HOME, "teams", "shop.json"));
  });

  test("and says why not, before anything is made", () => {
    link();
    const setting = { dir, machine: { id: MINI, name: "mini" } };
    const why = (ask: Partial<MacAsk>, github: string | null = "octocat") => macRefusal({ ...joins, ...ask }, "shop", setting, () => github);
    assert.equal(why({}), null);
    assert.match(why({}, null) ?? "", /gh auth login/);
    assert.match(why({}, "mona") ?? "", /octocat\/fixture isn't mona's: ask again, ticking that you trust its code/);
    assert.equal(why({ trusted: true }, "mona"), null);
    assert.match(why({ use: ["nowhere"] }) ?? "", /no subscription named nowhere/);
    mkdirSync(join(dir, "fixture-a6g"));
    assert.match(why({}) ?? "", /is there already on mini/);
    rmSync(join(dir, "fixture-a6g"), { recursive: true });
    assert.match(why({ do: "leave", stop: "now" }) ?? "", /mini isn't on shop/);
    write(A6G_HOME, { "teams/shop.json": { name: "shop", home: dir, run: tmp(), tasks: { store: "mongo", database: "a6g", lead: "mini" } } });
    assert.match(
      why({ do: "leave", stop: "now" }) ?? "",
      /mini leads shop, and a team can't do without its lead\. Make another Mac its lead first, or stop the team/
    );
    assert.match(why({}) ?? "", /leads shop already/);
    write(A6G_HOME, {
      "teams/shop.json": { name: "shop", worker: true, home: dir, run: tmp(), tasks: { store: "mongo", database: "a6g", lead: "studio" } },
    });
    // One the rules don't name as one that may lead waits for them to: the lead sees to that.
    assert.equal(why({ do: "lead" }), null);
    // It has the lead, and is still taking over: gone, there would be none.
    const run = tmp();
    write(A6G_HOME, { "teams/shop.json": { name: "shop", worker: true, home: dir, run, tasks: { store: "mongo", database: "a6g", lead: "studio" } } });
    assert.equal(why({ do: "leave", stop: "now" }), null);
    write(run, { "lease.json": { lease: { number: 2, machine: "mini", beat: 1 }, ready: false, seen: { beat: 1, since: since(1) } } });
    assert.match(why({ do: "leave", stop: "now" }) ?? "", /mini has the lead of shop, and is still taking over/);
    rmSync(join(A6G_HOME, "teams", "shop.json"));
  });
});

// Two Macs: studio, which leads a team whose rules name no lead, and mini, which has nothing of it.
describe("another Mac on a team, asked from the web app", { timeout: 900_000 }, () => {
  test(
    "from nothing to a claimed task: the lead names itself and pushes that, and the Mac asked clones, registers and builds",
    withPair(async (p) => {
      const task = await p.store.tasks.create(newTask({ team: "fixture", title: "Copy fix", kind: "chore", status: "approved", by: "planner" }));
      await ask(p, joins);
      await watch(p.mini);
      await reach(p, p.mini, "waits");
      assert.match((await at(p)).problem ?? "", /don't name its lead yet/);
      await watch(p.studio);
      await reach(p, p.studio, "named");
      assert.match(git(p.bare, "show", "a6g/next:.a6g/team.json"), /"lead": "studio"/);
      assert.equal(git(p.studio.home, "status", "--porcelain"), "");
      assert.equal(p.studio.entry().tasks?.lead, "studio");
      await watch(p.mini);
      await reach(p, p.mini, "done");
      const entry = p.mini.entry();
      assert.deepEqual([entry.worker, entry.home], [true, join(p.projects, "fixture-a6g")]);
      // A builder there claims it.
      const tree = join(p.mini.root, "tree");
      git(entry.home, "worktree", "add", "-q", "--detach", tree);
      const member = { ...p.mini.env, A6G_HOME_DIR: entry.home, A6G_RUN: entry.run, A6G_TEAM: "fixture", A6G_ROLE: "builder" };
      const claimed = await a6g(["task", "claim"], { cwd: tree, env: member });
      assert.equal(claimed.code, 0, claimed.out);
      const held = (await p.store.tasks.get(task.id)) as Task;
      assert.deepEqual([held.status, held.claim?.machine], ["building", "mini"]);
    })
  );

  test(
    "the lead says what's in the way before it changes anything; once it can, what was handed in is on the remote too",
    withPair(async (p) => {
      write(p.studio.home, { "src/notes.ts": "export const mine = 1;\n" });
      const rules = git(p.studio.home, "rev-parse", "HEAD");
      await ask(p, joins);
      await watch(p.studio);
      await reach(p, p.studio, "failed");
      let { problem } = await at(p);
      assert.match(problem ?? "", /checkout on studio \(.*\) has changes that aren't committed/);
      const said = (await p.store.controls.all()).at(-1)?.macSaid;
      assert.deepEqual([said?.stoppedAt, git(p.studio.home, "rev-parse", "HEAD")], ["naming", rules]);
      assert.match(said?.command ?? "", /^git -C .* status$/);
      rmSync(join(p.studio.home, "src/notes.ts"));
      // Built and handed in on the lead while it was the only Mac: its branch is there alone.
      git(p.studio.home, "branch", "a6g/b1-copy");
      await p.store.tasks.create({
        ...newTask({ team: "fixture", title: "Copy", kind: "chore", status: "review", by: "planner" }),
        branch: "a6g/b1-copy",
        sha: rules,
      });
      await ask(p, joins);
      await watch(p.studio);
      await reach(p, p.studio, "named");
      assert.equal(git(p.bare, "rev-parse", "a6g/b1-copy"), rules);
      ({ problem } = await at(p));
      assert.equal(problem, null);
    })
  );

  test(
    "a team that pushes nowhere can't have another Mac yet, and is told what to put in its rules",
    withPair(
      async (p) => {
        await ask(p, joins);
        await watch(p.studio);
        await reach(p, p.studio, "failed");
        const { problem, fix } = await at(p);
        assert.match(problem ?? "", /pushes its work nowhere/);
        assert.match(fix ?? "", /"push": \{"remote": "origin"\}/);
        assert.match((await p.store.controls.all()).at(-1)?.macSaid?.command ?? "", /^a6g register /);
        assert.equal(git(p.studio.home, "status", "--porcelain"), "");
      },
      "nothing",
      { push: undefined }
    )
  );

  // A builder at work on mini, on a task it claimed there.
  const atWork = async (p: Pair): Promise<string> => {
    write(join(p.mini.t3Home, "userdata"), {
      "settings.json": {
        providerInstances: {
          "a6g-fixture-builder": {
            driver: "claudeAgent",
            environment: [
              { name: "A6G_TEAM", value: "fixture" },
              { name: "A6G_ROLE", value: "builder" },
            ],
          },
        },
      },
    });
    p.mini.thread({ id: "mcp:builder", instance: "a6g-fixture-builder", worktreePath: "/wt/b1" });
    p.mini.sql(
      `insert into orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json) values ('mcp:builder:1', 'mcp:builder', 1, 'claudeAgent', 'running', '2026-12-19T00:00:00Z', '{}')`
    );
    const claim = { role: "builder", machine: "mini", worktree: "/wt/b1", at: "", until: new Date(Date.now() + 3_600_000).toISOString() };
    const task = await p.store.tasks.create({ ...newTask({ team: "fixture", title: "Copy", kind: "chore", status: "building", by: "planner" }), claim });
    return task.id;
  };
  const ends = (p: Pair): void => void p.mini.sql("update orchestration_v2_projection_runs set status = 'completed'");
  const gone = async (p: Pair, id: string): Promise<void> => {
    await reach(p, p.mini, "done");
    assert.ok(!existsSync(join(p.mini.a6gHome, "teams", "fixture.json")), "it's off the team");
    assert.ok(existsSync(join(p.mini.home, ".a6g", "team.json")), "its checkout stays");
    const { notes } = await at(p);
    assert.match(notes.join(" "), new RegExp(`The team's checkout stays on mini, in .*#${id} is free to claim again`));
    const task = (await p.store.tasks.get(id)) as Task;
    assert.deepEqual([task.status, task.claim], ["approved", null]);
    assert.ok(!(await p.store.machines?.all())?.some((m) => m.name === "mini"));
  };

  test(
    "a Mac asked to leave once those at work have finished starts nobody more, waits for them, and goes",
    withPair(async (p) => {
      const id = await atWork(p);
      await p.store.tasks.create(newTask({ team: "fixture", title: "Next", kind: "chore", status: "approved", by: "planner" }));
      await ask(p, { do: "leave", machine: MINI, name: "mini", stop: "finish" });
      // As launchd runs it: the asks first, then the teams.
      await watch(p.mini, { A6G_LAUNCHD: "1" });
      await reach(p, p.mini, "leaving");
      assert.match((await at(p)).problem ?? "", /The builder at work on mini finishes first/);
      await watch(p.mini);
      assert.doesNotMatch(p.mini.log(), /started a builder/);
      ends(p);
      await watch(p.mini);
      await gone(p, id);
    }, "worker")
  );

  test(
    "a Mac asked to leave now stops those at work first",
    withPair(async (p) => {
      const { fakeT3Server } = await import("./fake-t3-server.ts");
      const stopped: string[] = [];
      const server = await fakeT3Server({ onStop: (id) => (stopped.push(id), ends(p)) });
      try {
        const id = await atWork(p);
        write(join(p.mini.t3Home, "userdata"), { "server-runtime.json": { origin: server.origin } });
        await ask(p, { do: "leave", machine: MINI, name: "mini", stop: "now" });
        await watch(p.mini);
        await gone(p, id);
        assert.deepEqual(stopped, ["mcp:builder"]);
      } finally {
        await server.close();
      }
    }, "worker")
  );

  test(
    "a Mac that stands by is made the lead, the way its own terminal does it",
    withPair(async (p) => {
      await watch(p.studio);
      await ask(p, { do: "lead", machine: MINI, name: "mini" });
      await watch(p.mini);
      await reach(p, p.mini, "done");
      assert.equal((await p.store.lead?.read())?.machine, "mini");
      await watch(p.studio);
      assert.match(p.studio.log(), /mini leads the team now \(lease 2\): this machine stands down/);
    }, "standby")
  );

  test(
    "each Mac takes the subscriptions chosen for it by itself, and says what the team runs on there",
    withPair(async (p) => {
      const second = join(p.mini.root, "claude-two");
      write(second, { ".claude.json": { oauthAccount: { accountUuid: "acct-two", planDisplayName: "Max 5x" } } });
      assert.equal((await p.mini.a6g("subscriptions", "add", "two", "--config-dir", second)).code, 0);
      const choose = (use: string[]) => subscriptionsControl("fixture", "web:s1", { role: null, use, machine: { id: MINI, name: "mini" } });
      const there = async (name: string) => (await p.store.machines?.all())?.find((m) => m.name === name)?.subscriptions;
      const uses = (m: Machine): unknown => {
        const file = join(m.a6gHome, "subscriptions", "use.json");
        return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
      };

      const asked = await p.store.controls.create(proven(choose(["two"]), APP));
      for (const m of [p.studio, p.mini]) await watch(m);
      assert.deepEqual((await there("mini"))?.use, { "*": ["two"] });
      assert.deepEqual(
        (await there("mini"))?.available.map((a) => a.name),
        ["default", "two"]
      );
      assert.match(p.mini.log(), new RegExp(`set the team's subscriptions \\(${asked.id}\\): two`));
      // The lead leaves it to the one it's for, and keeps its own.
      assert.doesNotMatch(p.studio.log(), /subscriptions/);
      assert.deepEqual((await there("studio"))?.use, {});
      assert.deepEqual((await p.store.team())?.status?.machines, { lead: "studio", named: true, may: [], pushes: true });

      // Asked again between two full runs: within the minute.
      await p.store.controls.create(proven(choose([]), APP));
      await watch(p.mini, { A6G_LAUNCHD: "1" });
      assert.deepEqual((await there("mini"))?.use, {});

      // Once it takes only signed asks, one that isn't signed is left alone, and so is a copy of one that is.
      write(p.mini.a6gHome, { "signed-asks.json": { since: new Date().toISOString() } });
      const signed = await p.store.controls.create(proven(choose(["two", "default"]), APP));
      await p.store.controls.create(choose(["default"]));
      const { id: _id, version: _version, ...copy } = signed;
      await p.store.controls.create(copy);
      await watch(p.mini, { A6G_LAUNCHD: "1" });
      assert.deepEqual((await there("mini"))?.use, { "*": ["two", "default"] });
      assert.equal(p.mini.log().match(/left alone k\d+, which sets the team's subscriptions here/g)?.length, 2);
      // One without a machine is the lead's.
      await p.store.controls.create(proven(subscriptionsControl("fixture", "web:s1", { role: null, use: ["default"] }), APP));
      for (const m of [p.studio, p.mini]) await watch(m);
      assert.deepEqual([(await there("mini"))?.use, uses(p.studio)], [{ "*": ["two", "default"] }, { fixture: { "*": ["default"] } }]);

      // The budget's limit on the lead's login holds the same account here, which goes by another name.
      write(join(p.studio.root, "home"), { ".claude.json": { oauthAccount: { accountUuid: "acct-two", planDisplayName: "Max 5x" } } });
      const own = { daily: null, weekly: 10, total: null };
      const limits = { ...own, weekly: null, since: new Date().toISOString(), autoResume: false, accounts: { default: own } };
      await p.store.controls.create(proven(budgetControl("fixture", "web:s1", limits), APP));
      for (const m of [p.studio, p.mini]) await watch(m);
      assert.deepEqual([readLimits(p.studio.run)?.accounts, readLimits(p.mini.run)?.accounts], [{ default: own }, { two: own }]);
    }, "worker")
  );
});
