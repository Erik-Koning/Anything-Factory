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
import { signedBy } from "../../../lib/tasks/signed.ts";
import { controlPublicKey } from "../../server/control-key.ts";
import { closeMongo } from "../../server/db.ts";
import { actionFromWeb, actionsOf, pauseFromWeb, storeFor } from "../../server/factory.ts";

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
  // Each is signed by this app, with the key its report answers give each Mac (lib/tasks/signed.ts); a wake isn't.
  for (const state of states) assert.ok(signedBy(state.control, controlPublicKey()), state.control.id);
  // Allowing a commit doesn't pause anything.
  assert.equal(holdOf(await storeFor("deli").controls.all()), null);
});
