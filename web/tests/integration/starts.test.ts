// Running the factory from the app (docs/plans/run-from-the-site.md), over the real code and a throwaway MongoDB
// replica set of one on this machine, as machines.test.ts runs: what a machine offers to start goes with its report,
// an ask to start a team stands where its machine last said, and a team's subscriptions are chosen only from what its
// lead reports.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import type { MachineReport, ReadyCheck } from "../../../lib/fleet.ts";
import { startControl, startingControl } from "../../../lib/tasks/controls.ts";
import type { StartAsk } from "../../../lib/tasks/start.ts";
import { auth } from "../../server/auth.ts";
import { createAdmin } from "../../server/bootstrap.ts";
import { closeMongo } from "../../server/db.ts";
import { controlsOf, Refused, startFromWeb, storeFor, subscriptionsFromWeb } from "../../server/factory.ts";
import { decideLink, linkedMachines, machineByToken, recordReport, redeemLink, startLink, unlinkMachine } from "../../server/machines.ts";
import { startFor, startingMachines, startOpen, starts } from "../../server/starts.ts";

let database: MongoMemoryReplSet;
const realFetch = globalThis.fetch;
before(async () => {
  const binary = process.env.MONGOMS_SYSTEM_BINARY ?? join(homedir(), ".cache/mongodb-binaries/mongod-arm64-darwin-8.2.6");
  if (!existsSync(binary)) throw new Error(`no mongod at ${binary}: set MONGOMS_SYSTEM_BINARY to a cached mongod binary`);
  database = await MongoMemoryReplSet.create({ binary: { systemBinary: binary, version: "8.2.6" }, replSet: { count: 1, storageEngine: "wiredTiger" } });
  const uri = database.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\//, "these tests only ever run against the throwaway MongoDB on this machine");
  Object.assign(process.env, {
    MONGODB_URI: uri,
    A6G_DATABASE: "a6g",
    AUTH_DATABASE: "a6g_web",
    BETTER_AUTH_SECRET: "a-secret-for-these-tests-alone-0123456789",
    BETTER_AUTH_URL: "http://localhost:3100",
    BETTER_AUTH_TELEMETRY: "0",
    MAIL_LOG: "1",
  });
  delete process.env.RESEND_API_KEY;
  delete process.env.VERCEL_ENV;
  globalThis.fetch = (async () => {
    throw new Error("no network in these tests");
  }) as typeof fetch;
  mock.method(console, "info", () => {});
});

after(async () => {
  globalThis.fetch = realFetch;
  mock.restoreAll();
  await closeMongo();
  await database.stop();
});

const IP = "198.51.100.20";
const projects = { dir: "~/code", repos: ["blog", "shop"], subscriptions: [{ name: "default", percent: 41 }] };

// A machine linked to a new admin's account, as a6g connect app links one: the person, its token and its id.
let addresses = 0;
async function linked(name: string): Promise<{ userId: string; token: string; id: string }> {
  // An address may ask for only a few codes: each time from another.
  const IP = `203.0.113.${++addresses}`;
  const { email } = await createAdmin({ email: `${name}@example.com` });
  const userId = (await (await auth().$context).internalAdapter.findUserByEmail(email))?.user.id;
  assert.ok(userId);
  const started = await startLink({ name, ip: IP, userAgent: "a6g", replacing: null });
  assert.ok(started);
  assert.equal(typeof (await decideLink({ userId, ip: IP }, started.userCode, true, null)), "object");
  const redeemed = await redeemLink(started.deviceCode, { ip: IP, userAgent: "a6g" });
  assert.ok("token" in redeemed);
  return { userId, token: redeemed.token, id: redeemed.machine.id };
}
const report = async (token: string, body: MachineReport, at = new Date()): Promise<void> => {
  const bearing = await machineByToken(token, IP, at);
  assert.ok(bearing);
  assert.ok(await recordReport(bearing, body, IP, at));
};
const ask = (machine: string, fields: Partial<StartAsk> = {}): StartAsk => ({
  machine,
  machineName: "studio",
  title: "Shop two",
  repo: { create: "shop-two" },
  goal: "A shop that takes orders.",
  technical: true,
  limits: null,
  use: ["default"],
  ...fields,
});

test("what a machine offers to start goes with each report: only its own person's, and only while it says so", async () => {
  const mine = await linked("studio");
  const theirs = await linked("attic");
  const now = new Date();
  await report(mine.token, { name: "studio", factory: "0.8.0", teams: [], projects }, now);
  await report(theirs.token, { name: "attic", factory: "0.8.0", teams: [], projects }, now);
  const machines = await linkedMachines();
  assert.deepEqual(machines.find((m) => m.id === mine.id)?.projects, projects);
  assert.deepEqual(
    startingMachines(machines, mine.userId).map((m) => m.name),
    ["studio"]
  );
  // It says it would see no ask: it can't be asked, by the form or past it.
  const cutOff: ReadyCheck = { id: "database", state: "stop", said: "It isn't connected.", command: "a6g connect mongo" };
  const health = {
    t3: { version: "0.1.9", range: ">=0.1.4 <0.2.0", down: null },
    claude: { version: "2.1.400", range: ">=2.1.300" },
    watchdog: { installed: true, lastRun: null },
    docker: [],
    doctor: null,
  };
  await report(
    mine.token,
    { name: "studio", factory: "0.9.1", teams: [], projects, health: { ...health, ready: [cutOff] } },
    new Date(now.getTime() + 30_000)
  );
  assert.deepEqual(startingMachines(await linkedMachines(), mine.userId), []);
  // Its operator took it back at the terminal: the next report says nothing of it, and the form has no machine.
  await report(mine.token, { name: "studio", factory: "0.8.0", teams: [] }, new Date(now.getTime() + 60_000));
  const after = await linkedMachines();
  assert.equal(after.find((m) => m.id === mine.id)?.projects, null);
  assert.deepEqual(startingMachines(after, mine.userId), []);
});

test("an ask to start a team stands where its machine last said, until the team has its own row", async () => {
  const machine = (await linked("bench")).id;
  const none = new Set<string>();
  assert.deepEqual(await starts(none), []);
  const asked = await startFromWeb("shop-two", ask(machine), "s1");
  assert.deepEqual([asked.id, asked.kind, asked.by], ["k1", "start", "web:s1"]);
  await startFromWeb("site", ask(machine, { title: "Site", repo: { existing: "site" } }), "s1");

  const waiting = await starts(none);
  assert.deepEqual(waiting.map((s) => [s.team, s.step, startOpen(s)]).sort(), [
    ["shop-two", "waiting", true],
    ["site", "waiting", true],
  ]);
  const say = (team: string, progress: Parameters<typeof startingControl>[2]) => storeFor(team).controls.create(startingControl(team, "studio", progress));
  await say("shop-two", { of: "k1", step: "setup", problem: null });
  await say("site", { of: "k1", step: "failed", stoppedAt: "check", problem: "the gate failed" });
  const one = await startFor("shop-two");
  assert.deepEqual([one?.step, one?.ask.title], ["setup", "Shop two"]);
  const stopped = await startFor("site");
  assert.deepEqual([stopped?.step, stopped?.stoppedAt, stopped?.problem, stopped && startOpen(stopped)], ["failed", "check", "the gate failed", false]);

  // Started, and published: its own row takes over. Started, and not yet published: still said here.
  await say("shop-two", { of: "k1", step: "started", problem: null });
  assert.deepEqual((await starts(none)).map((s) => [s.team, s.step]).sort(), [
    ["shop-two", "started"],
    ["site", "failed"],
  ]);
  assert.deepEqual(
    (await starts(new Set(["shop-two"]))).map((s) => s.team),
    ["site"]
  );
  // Stopped, then registered by hand at its machine: why it stopped and what carries it on stay here until its machine
  // says it started.
  assert.deepEqual(
    (await starts(new Set(["shop-two", "site"]))).map((s) => [s.team, s.step]),
    [["site", "failed"]]
  );
  // Cleared from the page: a start control with nothing in it.
  await startFromWeb("site", null, "s1");
  assert.equal(await startFor("site"), null);
  assert.deepEqual(await starts(new Set(["shop-two"])), []);
  // One that ended a fortnight ago is no longer shown; one nobody picked up in a day is said to have been dropped.
  const later = Date.now() + 15 * 86_400_000;
  assert.deepEqual(await starts(none, later), []);
  await startFromWeb("late", ask(machine, { title: "Late", repo: { create: "late" } }), "s1");
  assert.equal((await startFor("late", Date.now() + 25 * 3_600_000))?.step, "expired");
  assert.equal(await startFor("Not A Team"), null);
});

test("unlinking a machine withdraws what it hadn't picked up, on either side; one it was at is over, and can be asked again", async () => {
  const mac = await linked("cellar");
  const other = await linked("loft");
  await startFromWeb("waits", ask(mac.id, { title: "Waits", repo: { create: "waits" } }), "s1");
  await startFromWeb("going", ask(mac.id, { title: "Going", repo: { create: "going" } }), "s1");
  await startFromWeb("elsewhere", ask(other.id, { title: "Elsewhere", repo: { create: "elsewhere" } }), "s1");
  await storeFor("going").controls.create(startingControl("going", "cellar", { of: "k1", step: "setup", problem: null }));
  const going = await startFor("going");
  assert.deepEqual([going?.lost, going && startOpen(going)], [null, true]);

  assert.deepEqual((await unlinkMachine(mac.id, mac.userId))?.withdrawn, ["Waits"]);
  assert.equal(await startFor("waits"), null);
  const withdrawn = (await controlsOf("waits")).at(-1);
  assert.deepEqual([withdrawn?.kind, withdrawn?.start, withdrawn?.by], ["start", null, "web:s1"], "as whoever asked, and signed as they would");
  assert.ok(withdrawn?.proof, "a Mac that takes only signed asks takes this too");
  // One under way can't be taken back, but its machine can say no more of it: it holds no place and no name.
  const over = await startFor("going");
  assert.deepEqual([over?.step, over?.lost, over && startOpen(over)], ["setup", "unlinked", false]);
  assert.deepEqual([(await startFor("elsewhere"))?.lost, (await starts(new Set())).find((s) => s.team === "going")?.lost], [null, "unlinked"]);
});

test("a start its machine has said nothing of for longer than a step can take is over, until it says something again", async () => {
  const mac = await linked("porch");
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  await storeFor("quiet").controls.create(startControl("quiet", "web:s1", ask(mac.id, { title: "Quiet", repo: { create: "quiet" } }), at(200)));
  const say = (step: "setup" | "check", minutes: number) =>
    storeFor("quiet").controls.create(startingControl("quiet", "porch", { of: "k1", step, problem: null }, at(minutes)));
  // The setup agent has three quarters of an hour, and a check forty minutes: that long is only slow.
  await say("setup", 60);
  assert.equal((await startFor("quiet"))?.lost, null);
  const later = Date.now() + 40 * 60_000;
  const over = await startFor("quiet", later);
  assert.deepEqual([over?.step, over?.lost, over && startOpen(over)], ["setup", "silent", false]);
  // Its Mac was only asleep: the next step it says, it's under way again.
  await say("check", 0);
  const back = await startFor("quiet", later);
  assert.deepEqual([back?.step, back?.lost, back && startOpen(back)], ["check", null, true]);
});

test("a team's subscriptions are chosen from what its lead reports, by a team whose lead reads the choice", async () => {
  const store = storeFor("shop");
  await store.publish({
    name: "shop",
    title: "Shop",
    mode: "finish",
    approval: { mode: "operator", maxSize: "M", findings: "planner" },
    roles: ["planner", "builder"],
    branch: "main",
    factory: "0.7.0",
    publishedAt: new Date().toISOString(),
  });
  await store.report({ state: "active", planner: "running", members: {}, at: new Date().toISOString() });
  await assert.rejects(
    subscriptionsFromWeb("shop", { role: null, use: ["default"], from: "s1" }),
    (error) => error instanceof Refused && /newer factory version/.test(error.message)
  );
  await store.report({
    state: "active",
    planner: "running",
    members: {},
    at: new Date().toISOString(),
    subscriptions: {
      available: [
        { name: "default", percent: 41, resetsAt: null, closed: null },
        { name: "work", percent: 12, resetsAt: null, closed: null },
      ],
      use: { "*": ["default"] },
      roles: { planner: "default", builder: "default" },
      moving: {},
      waiting: {},
    },
  });
  const refused = (ask: { role: string | null; use: string[] }, why: RegExp) =>
    assert.rejects(subscriptionsFromWeb("shop", { ...ask, from: "s1" }), (error) => error instanceof Refused && why.test(error.message));
  await refused({ role: null, use: ["elsewhere"] }, /no subscription named elsewhere/);
  await refused({ role: "tester", use: ["work"] }, /no tester/);
  await refused({ role: null, use: ["default"] }, /Nothing changed/);
  await refused({ role: "builder", use: [] }, /no list to clear/);
  assert.deepEqual(await controlsOf("shop"), []);

  const set = await subscriptionsFromWeb("shop", { role: null, use: ["work", "work", "default"], from: "s1" });
  assert.deepEqual([set.kind, set.by, set.subscriptions], ["subscriptions", "web:s1", { role: null, use: ["work", "default"] }]);
  const own = await subscriptionsFromWeb("shop", { role: "builder", use: ["work"], from: "s1" });
  assert.deepEqual(own.subscriptions, { role: "builder", use: ["work"] });
  const cleared = await subscriptionsFromWeb("shop", { role: null, use: [], from: "s1" });
  assert.deepEqual(cleared.subscriptions, { role: null, use: [] });
  assert.equal((await controlsOf("shop")).length, 3);
});
