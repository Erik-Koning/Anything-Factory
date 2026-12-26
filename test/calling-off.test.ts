// Calling off a start that's under way (lib/calling-off.ts): the ask, what the watchdog makes of it, everything the start
// began ended (real processes here), its environment taken down, and what's said of it. A team that's being registered
// is past it.
import { a6g, fakeKeychain, gitRepo, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { takeSignedOnly } from "../lib/app.ts";
import { callOff, endOrder } from "../lib/calling-off.ts";
import { type Sh, tail } from "../lib/carrying-out.ts";
import { carryOut } from "../lib/commands/projects.ts";
import { nameTaken } from "../lib/commands/init.ts";
import { keepOrderMade, keepOrderPid, keepStopPid, orderRunning, settleOrder, START_MARK, startMark, takeOrders } from "../lib/orders.ts";
import { type Control, startControl, startingControl, startOf, type StartState, startUnderWay, stopStartControl } from "../lib/tasks/controls.ts";
import { storeOver } from "../lib/tasks/mongo.ts";
import { storeUri } from "../lib/tasks/mongoUri.ts";
import type { StartAsk, StartStep } from "../lib/tasks/start.ts";
import { fakeMongo } from "./fake-mongo.ts";
import { sharedMongo } from "./shared-mongo.ts";

const A6G_HOME = process.env.A6G_HOME ?? "";
const MACHINE = "m0123456789abcdef01234567";
const ask = (fields: Partial<StartAsk> = {}): StartAsk => ({
  machine: MACHINE,
  machineName: "studio",
  title: "Shop two",
  repo: { create: "shop-two" },
  goal: "A shop that takes orders.",
  technical: true,
  limits: null,
  use: [],
  ...fields,
});
const storeOf = (client: ReturnType<typeof fakeMongo>, name: string) =>
  storeOver(client, { name, tasks: { store: "mongo" as const, database: "a6g", lead: null } });
function setting() {
  const dir = tmp("a6g-projects-");
  write(A6G_HOME, {
    "app.json": { url: "https://app.example.test", machine: { id: MACHINE, name: "studio" }, linkedAt: new Date().toISOString(), projects: { dir } },
    "machine.json": { name: "studio" },
  });
  return { dir, machine: { id: MACHINE, name: "studio" } };
}
const GONE = 2 ** 22 - 3;
const stateIn = async (store: ReturnType<typeof storeOf>): Promise<StartState> => {
  const state = startOf(await store.controls.all());
  assert.ok(state);
  return state;
};
const step = (team: string, name: StartStep, fields: object = {}) => startingControl(team, "studio", { of: "k1", step: name, problem: null, ...fields });

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const ours: number[] = [];
after(() => {
  for (const pid of ours)
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
});

// A start as the watchdog launches one, in a process group of its own: at work on a child that won't stop when it's asked
// to, beside one that let go of it (a group of its own, its parent gone), as a server an agent leaves running does.
async function underWay(team: string): Promise<{ pids: number[]; other: number }> {
  const dir = tmp("a6g-order-");
  const file = (name: string) => join(dir, name);
  writeFileSync(
    file("sleeper.mjs"),
    `import { writeFileSync } from "node:fs"; writeFileSync(process.argv[2], String(process.pid)); setInterval(() => {}, 1000);`
  );
  writeFileSync(
    file("stubborn.mjs"),
    `process.on("SIGTERM", () => {}); process.argv[2] = ${JSON.stringify(file("stubborn"))}; await import("./sleeper.mjs");`
  );
  writeFileSync(
    file("lets-go.mjs"),
    `import { spawn } from "node:child_process"; spawn(process.execPath, [${JSON.stringify(file("sleeper.mjs"))}, ${JSON.stringify(file("stray"))}], { detached: true, stdio: "ignore" }).unref();`
  );
  writeFileSync(
    file("order.mjs"),
    `import { spawn, spawnSync } from "node:child_process"; spawnSync(process.execPath, [${JSON.stringify(file("lets-go.mjs"))}]); spawnSync(process.execPath, [${JSON.stringify(file("stubborn.mjs"))}]);`
  );
  const order = spawn(process.execPath, [file("order.mjs")], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, [START_MARK]: startMark(team, "k1") },
  });
  // Somebody else's: the same in every way but whose start it says it came from.
  const other = spawn(process.execPath, [file("sleeper.mjs"), file("other")], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, [START_MARK]: startMark(team, "k11") },
  });
  assert.ok(order.pid && other.pid);
  ours.push(order.pid, other.pid);
  for (const until = Date.now() + 30_000; !["stubborn", "stray", "other"].every((name) => existsSync(file(name)) && readFileSync(file(name), "utf8"));) {
    assert.ok(Date.now() < until, "they never started");
    await wait(50);
  }
  const pids = [order.pid, ...["stubborn", "stray"].map((name) => Number(readFileSync(file(name), "utf8")))];
  ours.push(...pids);
  keepOrderPid(team, order.pid, "k1");
  return { pids, other: other.pid };
}

test("a start says that it's asked to stop until its machine answers, and one carried on since can be stopped again", () => {
  const at = (minutes: number) => new Date(Date.parse("2026-12-20T12:00:00Z") + minutes * 60_000).toISOString();
  const now = Date.parse(at(10));
  const controls: Control[] = [];
  const add = (control: Omit<Control, "id" | "version">) => controls.push({ ...control, id: `k${controls.length + 1}`, version: 1 });
  add(startControl("shop-two", "web:s1", ask(), at(0)));
  add({ ...step("shop-two", "setup"), at: at(1) });
  assert.equal(startOf(controls, now)?.stopping, null);
  add(stopStartControl("shop-two", "web:s1", "k9", at(2)));
  assert.equal(startOf(controls, now)?.stopping, null, "another ask's");
  add(stopStartControl("shop-two", "web:s1", "k1", at(2)));
  assert.equal(startOf(controls, now)?.stopping?.id, "k4");
  assert.equal(startOf(controls, now)?.step, "setup");
  add({ ...step("shop-two", "failed", { stoppedAt: "setup", problem: "Stopped, as asked.", calledOff: true }), at: at(3) });
  const over = startOf(controls, now);
  assert.deepEqual([over?.stopping, over?.calledOff, over?.stoppedAt], [null, "web:s1", "setup"]);
  add({ ...step("shop-two", "setup"), at: at(4) });
  assert.deepEqual([startOf(controls, now)?.stopping, startOf(controls, now)?.calledOff], [null, null], "carried on");
  add(stopStartControl("shop-two", "web:s1", "k1", at(5)));
  assert.equal(startOf(controls, now)?.stopping?.id, "k7");
});

test("the name of a start that was called off, and cleared, is free to a team made by hand", async () => {
  const store = storeOf(fakeMongo(), "shop-two");
  await store.controls.create(startControl("shop-two", "web:s1", ask()));
  await store.controls.create(stopStartControl("shop-two", "web:s1", "k1"));
  await store.controls.create(startControl("shop-two", "web:s1", null));
  assert.equal(await nameTaken(store), null);
});

test("the watchdog calls one off that's under way, once; one being registered goes on; an ask nobody proves is left", async () => {
  setting();
  const client = fakeMongo();
  const stops: string[] = [];
  const log: string[] = [];
  const run = () =>
    takeOrders({
      client,
      log: (text) => log.push(text),
      launch: (team) => keepOrderPid(team, process.pid),
      stop: (team) => {
        stops.push(team);
        keepStopPid(team, process.pid);
      },
    });
  const shop = storeOf(client, "shop-two");
  await shop.controls.create(startControl("shop-two", "web:s1", ask()));
  await run();
  await shop.controls.create(step("shop-two", "setup"));
  await shop.controls.create(stopStartControl("shop-two", "web:s1", "k1"));

  // This Mac takes only what the web app signed, and nothing proves this one.
  takeSignedOnly(true);
  await run();
  assert.deepEqual(stops, []);
  assert.match(log.join("\n"), /left the start of shop-two to go on, though it was asked to stop: This Mac takes only signed asks/);
  takeSignedOnly(false);
  const next = storeOf(client, "wiki");
  await next.controls.create(startControl("wiki", "web:s1", ask({ title: "Wiki", repo: { create: "wiki" } })));

  await run();
  await run();
  assert.deepEqual(stops, ["shop-two"], "one at it is enough");
  // Its start's process has ended by now, and that isn't taken for a fault of its own; nor does the next one begin yet.
  keepOrderPid("shop-two", GONE);
  await run();
  assert.equal((await stateIn(shop)).step, "setup");
  assert.equal((await stateIn(next)).step, "waiting");
  // One that was interrupted at it is taken up again.
  keepStopPid("shop-two", GONE);
  await run();
  assert.deepEqual(stops, ["shop-two", "shop-two"]);
  keepStopPid("shop-two", GONE);
  await shop.controls.create(step("shop-two", "failed", { stoppedAt: "setup", problem: "Stopped, as asked.", calledOff: true }));
  await run();
  assert.equal((await stateIn(next)).step, "picked-up", "then the one that waited starts");

  // Being registered: it's past that.
  await next.controls.create(step("wiki", "register"));
  await next.controls.create(stopStartControl("wiki", "web:s1", "k1"));
  await run();
  assert.deepEqual(stops, ["shop-two", "shop-two"]);
  assert.equal((await stateIn(next)).step, "register");
  keepOrderPid("wiki", GONE);
});

test("one that was cleared, or asked again, keeps its place while its process lives, and is ended", async () => {
  setting();
  const client = fakeMongo();
  const [launched, stops]: [string[], string[]] = [[], []];
  const run = () => takeOrders({ client, log: () => {}, launch: (team) => void launched.push(team), stop: (team) => void stops.push(team) });
  const first = storeOf(client, "first");
  await first.controls.create(startControl("first", "web:s1", ask({ repo: { create: "first" } })));
  await first.controls.create(step("first", "setup"));
  keepOrderPid("first", process.pid, "k1");
  const second = storeOf(client, "second");
  await second.controls.create(startControl("second", "web:s1", ask({ repo: { create: "second" } })));
  await run();
  assert.deepEqual([launched, stops], [[], []]);
  // Cleared on the web app, as one that was thought lost: nothing of it is listed there any more, and it's still at it.
  await first.controls.create(startControl("first", "web:s1", null));
  await run();
  assert.deepEqual([launched, stops], [[], ["first"]]);
  // Asked again: the new one waits for the old one to end too.
  await first.controls.create(startControl("first", "web:s1", ask({ repo: { create: "first" } })));
  await run();
  assert.deepEqual([launched, stops], [[], ["first", "first"]]);
  // One that an earlier version began doesn't say whose it is: it isn't ended, and keeps its place all the same.
  keepOrderPid("first", process.pid);
  await run();
  assert.deepEqual([launched, stops], [[], ["first", "first"]]);
  keepOrderPid("first", GONE);
  await run();
  assert.equal(launched.length, 1, "then one of those that wait");
  keepOrderPid("second", GONE);
});

test("everything the start began ends with it, what let go of it too, and nobody else's", { timeout: 60_000 }, async () => {
  const { pids, other } = await underWay("ends");
  assert.deepEqual(pids.map(alive), [true, true, true]);
  assert.equal(await endOrder("ends", "k1", 600), 0);
  for (const until = Date.now() + 5000; pids.some(alive) && Date.now() < until;) await wait(50);
  assert.deepEqual(pids.map(alive), [false, false, false]);
  assert.equal(orderRunning("ends"), false);
  assert.equal(alive(other), true, "another start's program is let be");

  // Its number is another program's by now: that one isn't touched, nor anything of its group.
  keepOrderPid("ends", other);
  const kept = join(A6G_HOME, "orders", "ends.pid");
  writeFileSync(kept, `${other}\nMon Jan  1 00:00:00 2024\n`);
  assert.equal(await endOrder("ends", "k1", 200), 0);
  assert.equal(alive(other), true);
});

test("called off: its environment down, what it made named and left where it is, and nothing registered", { timeout: 60_000 }, async () => {
  const s = setting();
  const store = storeOf(fakeMongo(), "shop-two");
  await store.controls.create(startControl("shop-two", "web:s1", ask()));
  await store.controls.create(step("shop-two", "check"));
  const repo = gitRepo(join(s.dir, "shop-two"), { "README.md": "shop" });
  const checkout = join(s.dir, "shop-two-a6g");
  spawnSync("git", ["worktree", "add", "-q", "-b", "a6g/next", checkout], { cwd: repo });
  const copy = join(tmp("a6g-gate-"), "a6g-gate-shop-two-x");
  spawnSync("git", ["worktree", "add", "-q", "--detach", copy], { cwd: checkout });
  write(checkout, {
    ".a6g/team.json": { name: "shop-two", title: "Shop two", branch: "a6g/next", base: "main", environment: { script: "sh .a6g/env.sh" } },
    ".a6g/env.sh": 'echo "$1" >> env-was\n',
  });
  keepOrderMade("shop-two", { control: "k1", repo, checkout, drafted: true });
  const { pids } = await underWay("shop-two");
  assert.equal(await callOff("shop-two", await stateIn(store), { store, setting: s, engine: () => null, tail, endMs: 300 }), true);
  for (const until = Date.now() + 5000; pids.some(alive) && Date.now() < until;) await wait(50);
  assert.deepEqual(pids.map(alive), [false, false, false]);
  assert.equal(readFileSync(join(checkout, "env-was"), "utf8"), "down\n");
  assert.equal(existsSync(copy), false, "the check's own copy of the branch goes");
  assert.ok(existsSync(join(repo, "README.md")) && existsSync(join(checkout, ".a6g", "team.json")));
  const over = await stateIn(store);
  assert.deepEqual([over.step, over.stoppedAt, over.calledOff, over.said], ["failed", "check", "operator", null]);
  assert.equal(
    over.problem,
    `Stopped, as asked, and nothing is registered. What it had made is still on studio: the repository, ${repo}, and the team's checkout, ${checkout}.`
  );
  assert.deepEqual([over.fix, over.command], ["To carry on from where it stopped, on studio:", "a6g projects start shop-two"]);

  // Again, with an environment that won't come down: that's said, with what it said.
  await store.controls.create(step("shop-two", "check"));
  write(checkout, { ".a6g/env.sh": "echo 'the volume is in use' >&2\nexit 1\n" });
  keepOrderPid("shop-two", GONE);
  assert.equal(await callOff("shop-two", await stateIn(store), { store, setting: s, engine: () => null, tail, endMs: 100 }), true);
  const half = await stateIn(store);
  assert.match(half.problem ?? "", /Its environment didn't come down, so some of it may still be up\./);
  assert.equal(half.said, "the volume is in use");

  // Stopped at its first step, there's nothing to name.
  const early = storeOf(fakeMongo(), "early");
  await early.controls.create(startControl("early", "web:s1", ask({ repo: { create: "early" } })));
  await early.controls.create(step("early", "picked-up"));
  assert.equal(await callOff("early", await stateIn(early), { store: early, setting: s, engine: () => null, tail, endMs: 100 }), true);
  assert.equal((await stateIn(early)).problem, "Stopped, as asked, and nothing is registered. It had made nothing on studio yet.");
});

test("of calling it off and registering its team, whichever is first has it", async () => {
  const s = setting();
  Object.assign(process.env, {
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "t@example.com",
  });
  const ran: string[] = [];
  let during: (command: string) => void = () => {};
  const sh: Sh = (command, args, { cwd }) => {
    if (command === "git") {
      const done = spawnSync("git", args, { cwd, encoding: "utf8" });
      return { code: done.status ?? 1, out: `${done.stdout}${done.stderr}` };
    }
    ran.push(args[1] ?? "");
    during(args[1] ?? "");
    return { code: 0, out: "" };
  };
  const deps = { setting: s, sh, engine: () => null, needs: async () => [], setup: () => ({ code: 0, out: "" }) };
  // Called off while the check ran: it registers nothing, and says no more, since whatever called it off does.
  const store = storeOf(fakeMongo(), "race");
  await store.controls.create(startControl("race", "web:s1", ask({ repo: { create: "race" } })));
  during = (command) => void (command === "check" && assert.equal(settleOrder("race", "k1", "stop"), true));
  assert.equal(await carryOut("race", await stateIn(store), { ...deps, store }), false);
  assert.deepEqual(ran, ["init", "check"]);
  assert.equal((await stateIn(store)).step, "check");
  // A new try starts with that forgotten; and once it's registering, it can't be called off.
  keepOrderPid("race", GONE);
  let refused: boolean | null = null;
  during = (command) => void (command === "register" && (refused = !settleOrder("race", "k1", "stop")));
  assert.equal(await carryOut("race", await stateIn(store), { ...deps, store }), true);
  assert.equal(refused, true);
  assert.equal(await callOff("race", { ...(await stateIn(store)), step: "check" }, { store, setting: s, engine: () => null, tail, endMs: 100 }), false);
  assert.equal((await stateIn(store)).step, "started");
});

test("a6g projects stop, from the watchdog and at the terminal, in a process of its own", { timeout: 120_000 }, async () => {
  setting();
  fakeKeychain();
  assert.ok(storeUri("mongodb://127.0.0.1/a6g"));
  const db = await sharedMongo();
  const before = { ...process.env };
  try {
    Object.assign(process.env, db.env("studio"));
    const store = storeOf(db.client, "shop-two");
    const over = async () => {
      for (const until = Date.now() + 60_000; startUnderWay(await stateIn(store)) && Date.now() < until;) await wait(100);
      return stateIn(store);
    };
    assert.match((await a6g(["projects", "stop", "shop-two"])).out, /hasn't asked this machine to start a team named shop-two/);
    await store.controls.create(startControl("shop-two", "web:s1", ask()));
    assert.match((await a6g(["projects", "stop", "shop-two"])).out, /nothing has begun on shop-two yet: withdraw it/);
    await store.controls.create(step("shop-two", "draft"));
    const asked = await underWay("shop-two");
    await store.controls.create(stopStartControl("shop-two", "web:s1", "k1"));
    await takeOrders({ client: db.client, log: () => {} });
    const first = await over();
    assert.deepEqual([first.step, first.stoppedAt, first.calledOff], ["failed", "draft", "web:s1"]);
    assert.deepEqual(asked.pids.map(alive), [false, false, false]);
    assert.match((await a6g(["projects"])).out, /shop-two {2}Shop two, .*: called off while drafting the team's rules: Stopped, as asked/);
    assert.match((await a6g(["projects", "stop", "shop-two"])).out, /isn't under way: it was called off/);

    // Carried on, and stopped at the terminal this time: the web app hears that it was asked for.
    await store.controls.create(step("shop-two", "draft"));
    const { pids } = await underWay("shop-two");
    const said = await a6g(["projects", "stop", "shop-two"]);
    assert.equal(said.code, 0, said.out);
    assert.match(said.out, /Stopped, as asked, and nothing is registered/);
    assert.deepEqual(pids.map(alive), [false, false, false]);
    assert.equal((await store.controls.all()).findLast((c) => c.kind === "stop-start")?.by, "operator");
    // Cleared while it was at it, as one that was thought lost: the watchdog ends that too, and there's nobody to tell.
    await store.controls.create(step("shop-two", "draft"));
    const cleared = await underWay("shop-two");
    await store.controls.create(startControl("shop-two", "web:s1", null));
    const count = (await store.controls.all()).length;
    await takeOrders({ client: db.client, log: () => {} });
    for (const until = Date.now() + 60_000; cleared.pids.some(alive) && Date.now() < until;) await wait(100);
    assert.deepEqual(cleared.pids.map(alive), [false, false, false]);
    assert.equal((await store.controls.all()).length, count);

    // Being registered, it's a team by now, or nearly.
    await store.controls.create(startControl("shop-two", "web:s1", ask()));
    const { id } = (await stateIn(store)).control;
    await store.controls.create(step("shop-two", "register", { of: id }));
    const late = await a6g(["projects", "stop", "shop-two"]);
    assert.notEqual(late.code, 0);
    assert.match(late.out, /isn't a start any more: a6g pause shop-two stops the team/);
  } finally {
    for (const name of Object.keys(db.env("studio"))) if (before[name] === undefined) delete process.env[name];
    await db.close();
  }
});
