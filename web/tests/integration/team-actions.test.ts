// What an admin asks of a team's Mac from the app, over the real code and a throwaway MongoDB replica set of one on this
// machine, as starts.test.ts runs: a stop that interrupts the team's work stops it first, and an ask to allow a
// commit says which and isn't asked twice for the same task while its Mac is on it.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import { actedControl, holdOf } from "../../../lib/tasks/controls.ts";
import { provenBy, signedBy } from "../../../lib/tasks/signed.ts";
import { controlPublicKey } from "../../server/control-key.ts";
import { closeMongo } from "../../server/db.ts";
import { actionFromWeb, actionsOf, budgetFromWeb, pauseFromWeb, resumeFromWeb, storeFor, usageOfTeams } from "../../server/factory.ts";
import { changeOrganisation, createOrganisation, moveTeam, organisationsNow } from "../../server/organisations.ts";

let database: MongoMemoryReplSet;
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
  mock.method(console, "info", () => {});
});

after(async () => {
  mock.restoreAll();
  await closeMongo();
  await database.stop();
});

test("a stop that interrupts the team's work stops it now first, unless it's stopped already, and isn't asked twice", async () => {
  const interrupt = await actionFromWeb("shop", { action: "interrupt", note: "", from: "s1" });
  let controls = await storeFor("shop").controls.all();
  assert.deepEqual(
    controls.map((c) => [c.kind, c.by, c.scope ?? c.action, c.note]),
    [
      ["pause", "web:s1", "now", "Stopped and interrupted from the web app"],
      ["action", "web:s1", "interrupt", ""],
    ]
  );
  assert.equal(holdOf(controls)?.scope, "now");
  await assert.rejects(actionFromWeb("shop", { action: "interrupt", note: "", from: "s1" }), /That was asked already, and its Mac is on it/);
  // Once its Mac has said how it went, it can be asked again; stopped already, it asks for no second pause.
  await storeFor("shop").controls.create(actedControl("shop", "mac", { of: interrupt.id, outcome: "done", said: "Interrupted 1 member." }));
  await actionFromWeb("shop", { action: "interrupt", note: "again", from: "s1" });
  controls = await storeFor("shop").controls.all();
  assert.equal(controls.filter((c) => c.kind === "pause").length, 1);
  // A graceful pause in force is stopped now first: what it lets finish would start the interrupted work again.
  await pauseFromWeb("cafe", { scope: "tasks", journeys: [], note: "", from: "s1" });
  await actionFromWeb("cafe", { action: "interrupt", note: "", from: "s1" });
  assert.equal(holdOf(await storeFor("cafe").controls.all())?.scope, "now");
});

test("an ask to allow a commit says which, and one for the same task isn't asked again while its Mac is on it", async () => {
  const allow = (task: string) => ({ task, branch: `a6g/b${task}-drop`, sha: "3f9c2e1d0aa1b2c3d4e5f60718293a4b5c6d7e8f", why: "covered by the new test" });
  await assert.rejects(actionFromWeb("deli", { action: "allow", note: "", from: "s1" }), /Say which commit to allow/);
  await actionFromWeb("deli", { action: "allow", note: "covered by the new test", from: "s1", allow: allow("12") });
  await actionFromWeb("deli", { action: "allow", note: "covered by the new test", from: "s1", allow: allow("14") });
  await assert.rejects(actionFromWeb("deli", { action: "allow", note: "x", from: "s1", allow: allow("12") }), /That was asked already/);
  const states = actionsOf(await storeFor("deli").controls.all());
  assert.deepEqual(
    states.map((s) => [s.action, s.control.allow?.task, s.control.allow?.branch, s.outcome]),
    [
      ["allow", "14", "a6g/b14-drop", "asked"],
      ["allow", "12", "a6g/b12-drop", "asked"],
    ]
  );
  // Each is signed by this app, with the key its report answers give each Mac (lib/tasks/signed.ts).
  for (const state of states) assert.ok(signedBy(state.control, controlPublicKey()), state.control.id);
  // Allowing a commit doesn't pause anything.
  assert.equal(holdOf(await storeFor("deli").controls.all()), null);
});

test("every ask of whatever kind is signed whole, and reads the same once it's been in the database", async () => {
  await pauseFromWeb("bank", { scope: "tasks", journeys: [], note: "", from: "s1" });
  await resumeFromWeb("bank", { note: "carry on", from: "s1" });
  await budgetFromWeb("bank", { daily: 5, weekly: null, total: null, unit: "usd", autoResume: false, restart: false, from: "s1" });
  await actionFromWeb("bank", { action: "wake", note: "", from: "s1" });
  await actionFromWeb("bank", { action: "unregister", note: "", from: "s1" });
  const controls = await storeFor("bank").controls.all();
  assert.deepEqual(
    controls.map((c) => c.action ?? c.kind),
    ["pause", "resume", "budget", "wake", "pause", "unregister"]
  );
  for (const control of controls) assert.ok(provenBy(control, controlPublicKey()), control.id);
  const [budget] = controls.filter((c) => c.kind === "budget");
  assert.ok(budget?.limits && !provenBy({ ...budget, limits: { ...budget.limits, daily: 5000 } }, controlPublicKey()));
});

test("a department's teams' use is read together from the database, and its budget goes with its last team", async () => {
  const usage = (team: string, day: string, cost: number) => ({
    ...{ team, day, machine: "studio", updatedAt: "" },
    rows: [{ role: "builder", model: "opus", task: null, requests: 1, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost, unpriced: 0 }],
  });
  await storeFor("bank").usage.publish([usage("bank", "2026-12-20", 3), usage("bank", "2026-12-01", 50)]);
  await storeFor("till").usage.publish([usage("till", "2026-12-21", 4)]);
  await storeFor("other").usage.publish([usage("other", "2026-12-21", 900)]);
  const read = await usageOfTeams(["bank", "till"], "2026-12-20");
  assert.deepEqual(read.map((d) => `${d.team} ${d.day} ${d.rows[0]?.cost}`).sort(), ["bank 2026-12-20 3", "till 2026-12-21 4"]);
  assert.deepEqual(await usageOfTeams([], "2026-12-20"), []);

  await createOrganisation("acme", "Acme");
  await moveTeam("bank", "acme");
  await changeOrganisation("acme", (o) => {
    o.groups["money"] = { name: "Money", people: [], teams: ["bank"], role: null, budget: { daily: 10, weekly: null, autoResume: true } };
  });
  await moveTeam("bank", null);
  const [acme] = await organisationsNow();
  assert.deepEqual(acme?.groups["money"], { name: "Money", people: [], teams: [], role: null, budget: null });
});

test("a change to a team's map carries what changes, is signed whole, and isn't asked twice while its Mac is on it", async () => {
  const map = { base: "0123abcd", mode: "on" as const, rules: { merge: { risks: ["high" as const] } } };
  await assert.rejects(actionFromWeb("mapped", { action: "map", note: "", from: "s1" }), /Say what to change in the map/);
  const asked = await actionFromWeb("mapped", { action: "map", note: "", from: "s1", map });
  const [control] = await storeFor("mapped").controls.all();
  assert.deepEqual([control?.kind, control?.action, control?.by, control?.map], ["action", "map", "web:s1", map]);
  // One rule more, or another risk, and it isn't what the app signed.
  assert.ok(control && signedBy(control, controlPublicKey()));
  assert.ok(control && !signedBy({ ...control, map: { ...map, rules: { merge: { risks: [] } } } }, controlPublicKey()));
  await assert.rejects(actionFromWeb("mapped", { action: "map", note: "", from: "s1", map }), /That was asked already, and its Mac is on it/);
  await storeFor("mapped").controls.create(actedControl("mapped", "mac", { of: asked.id, outcome: "done", said: "The map is changed." }));
  await actionFromWeb("mapped", { action: "map", note: "", from: "s1", map: { base: "0123abcd", back: true } });
});
