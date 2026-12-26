// A secret the operator sets here (server/secrets.ts), over the real code and a throwaway MongoDB replica set of one on
// this machine, as machines.test.ts runs: the Mac it's sealed to (the one lead, an admin's, with a key in its report),
// what the database keeps (the ask and the ciphertext, never the value, for an hour), and what's refused: an ask the
// page made for a destination, key or time that isn't the one now, a second one while the first waits.
import { signedBy } from "../../../lib/tasks/signed.ts";
import { controlPublicKey } from "../../server/control-key.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import { Collection } from "mongodb";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import type { MachineReport, MachineTeam } from "../../../lib/fleet.ts";
import { machineSealKey, sealPrivateKey, type Vault } from "../../../lib/seal-key.ts";
import { actedControl } from "../../../lib/tasks/controls.ts";
import { newTask, nowIso, type Task } from "../../../lib/tasks/model.ts";
import { keyId, type SealKey, SEALED_MINUTES, seal, unseal } from "../../../lib/tasks/sealed.ts";
import { auth } from "../../server/auth.ts";
import { createAdmin } from "../../server/bootstrap.ts";
import { authDb, closeMongo, graphDb } from "../../server/db.ts";
import { Refused, storeFor } from "../../server/factory.ts";
import { decideLink, machineByToken, recordReport, redeemLink, startLink } from "../../server/machines.ts";
import { setMembership } from "../../server/people.ts";
import { secretLeadOf, secretViewsOf, setSecretFromWeb } from "../../server/secrets.ts";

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
  delete process.env.RESEND_API_KEY;
  mock.method(console, "info", () => {});
});

after(async () => {
  mock.restoreAll();
  await closeMongo();
  await database.stop();
});

// A made-up secret, built here (the leak check refuses a real key's shape in a commit).
const VALUE = ["donor", "-", "payments", "-", "8c1f", "e9a2", "77b0"].join("");
const DESTINATION = "sst secret set StripeKey --stage production";
// An address may ask for only a few codes: each machine links from its own.
let addresses = 30;

const memoryVault = (): Vault => {
  let text: string | null = null;
  return {
    read: () => text,
    store: (next) => {
      text = next;
      return true;
    },
  };
};

// A person's account: an admin, or a member of `team`.
async function person(email: string, role: "admin" | "member", team: string): Promise<string> {
  if (role === "admin") await createAdmin({ email });
  else {
    const { user } = await auth().api.createUser({ body: { email, name: email, role: "user" } });
    await setMembership({ userId: user.id, name: user.name, email: user.email }, team, "member", "builder");
  }
  const userId = (await (await auth().$context).internalAdapter.findUserByEmail(email))?.user.id;
  assert.ok(userId);
  return userId;
}

// A machine linked to `userId`, as a6g connect app links one, and its report.
async function linked(userId: string, report: MachineReport): Promise<void> {
  const IP = `198.51.100.${addresses++}`;
  const started = await startLink({ name: report.name, ip: IP, userAgent: "a6g", replacing: null });
  assert.ok(started);
  assert.ok(await decideLink({ userId, ip: IP }, started.userCode, true, null));
  const redeemed = await redeemLink(started.deviceCode, { ip: IP, userAgent: "a6g" });
  assert.ok("token" in redeemed);
  const bearing = await machineByToken(redeemed.token, IP);
  assert.ok(bearing && (await recordReport(bearing, report, IP)));
}

const leads = (team: string): MachineTeam => ({
  name: team,
  title: team,
  part: "lead",
  store: "mongo",
  home: `~/code/${team}`,
  factory: "0.8.35",
  state: "active",
  planner: "running",
  members: {},
});

// A team with one task blocked on its secret.
async function blockedTeam(team: string, destination = DESTINATION): Promise<Task> {
  return storeFor(team).tasks.create({
    ...newTask({ team, title: "Take donations", kind: "feature", status: "approved", by: "planner" }),
    status: "blocked",
    ask: {
      reason: "Payments need the live key, which only the operator holds.",
      recommendation: "Approve: you set it, a builder does the rest",
      headline: "Add the payment key so donors can pay?",
      secret: destination,
      by: "planner",
      at: nowIso(),
    },
  });
}

// What the page does in the browser: seals the value to the lead's key, for this task and destination, now.
async function sealedForm(team: string, task: Task, key: SealKey, overrides: { at?: string; destination?: string; kid?: string } = {}) {
  const at = overrides.at ?? new Date().toISOString();
  const kid = overrides.kid ?? (await keyId(key));
  const destination = overrides.destination ?? DESTINATION;
  const sealed = await seal(key, VALUE, { team, task: task.id, destination, at, kid: await keyId(key) });
  return { task: task.id, destination, kid, at, sealed: JSON.stringify(sealed), from: "s1" };
}

// Every document in both databases, as text.
async function everything(): Promise<string> {
  const out: unknown[] = [];
  for (const db of [graphDb(), authDb()])
    for (const { name } of await db.listCollections().toArray()) out.push(await db.collection(name).find({}).toArray());
  return JSON.stringify(out);
}

test("a secret is sealed to the team's one lead, an admin's Mac with a key: the database keeps the ask and the ciphertext, never the value", async () => {
  const vault = memoryVault();
  const key = machineSealKey(vault);
  assert.ok(key);
  await linked(await person("olive@example.com", "admin", "shop"), { name: "studio", factory: "0.8.35", teams: [leads("shop")], sealKey: key });
  const task = await blockedTeam("shop");
  const lead = await secretLeadOf("shop");
  assert.equal(lead.problem, null);
  assert.equal(lead.machine, "studio");
  assert.equal(lead.kid, await keyId(key));
  assert.match(lead.shown ?? "", /^[0-9a-f]{4}( [0-9a-f]{4}){4}$/);

  const before = Date.now();
  const { control } = await setSecretFromWeb("shop", await sealedForm("shop", task, key));
  assert.deepEqual(control.secret, {
    task: task.id,
    destination: DESTINATION,
    machine: "studio",
    kid: lead.kid,
    at: control.secret?.at,
    sealed: control.secret?.sealed,
  });
  // Signed by the app over all of it, the sealed value's digest too, so only it can ask the lead to store this value.
  assert.ok(signedBy(control, controlPublicKey()));
  assert.ok(!(await everything()).includes(VALUE), "the value is in neither database");
  const kept = await graphDb()
    .collection<{ _id: string; expiresAt: Date }>("sealed")
    .findOne({ _id: `shop:${control.id}` });
  assert.ok(kept);
  const expires = kept.expiresAt.getTime();
  assert.ok(expires >= before + SEALED_MINUTES * 60_000 && expires <= Date.now() + SEALED_MINUTES * 60_000, "kept for an hour");
  // What the server keeps opens on the Mac, with its key, bound as the page bound it.
  const stored = await storeFor("shop").sealed?.get(control.id);
  assert.ok(stored);
  const secret = sealPrivateKey(vault);
  assert.ok(secret);
  assert.equal(
    await unseal(secret, stored.sealed, { team: "shop", task: task.id, destination: DESTINATION, at: stored.at, kid: stored.sealed.kid }),
    VALUE
  );

  // The page shows it set and waiting; a second while it waits is refused; the Mac's word moves it on.
  const view = async () => (await secretViewsOf("shop", [task], await storeFor("shop").controls.all())).get(task.id);
  assert.equal((await view())?.state?.outcome, "asked");
  await assert.rejects(setSecretFromWeb("shop", await sealedForm("shop", task, key)), /set already and waits for studio/);
  await storeFor("shop").controls.create(actedControl("shop", "studio", { of: control.id, outcome: "done", said: "Stored." }));
  assert.equal((await view())?.state?.outcome, "done");
});

test("an ask for a destination, key or time other than the one now is refused, as is one that isn't sealed as the page seals", async () => {
  const key = machineSealKey(memoryVault());
  assert.ok(key);
  await linked(await person("ada@example.com", "admin", "blog"), { name: "desk", factory: "0.8.35", teams: [leads("blog")], sealKey: key });
  const task = await blockedTeam("blog");
  const refusal = async (form: Parameters<typeof setSecretFromWeb>[1]): Promise<string> => {
    try {
      await setSecretFromWeb("blog", form);
      return "";
    } catch (error) {
      assert.ok(error instanceof Refused);
      return error.message;
    }
  };
  assert.match(await refusal(await sealedForm("blog", task, key, { destination: "sst secret set OtherKey" })), /changed where #1's secret goes/);
  assert.match(await refusal(await sealedForm("blog", task, key, { kid: await keyId(machineSealKey(memoryVault()) as SealKey) })), /key changed/);
  assert.match(await refusal(await sealedForm("blog", task, key, { at: new Date(Date.now() - 40 * 60_000).toISOString() })), /clock/);
  assert.match(await refusal({ ...(await sealedForm("blog", task, key)), sealed: JSON.stringify({ v: 1, value: VALUE }) }), /didn't come sealed/);
  assert.match(await refusal({ ...(await sealedForm("blog", task, key)), sealed: "x".repeat(40_000) }), /didn't come sealed/);
  // A task the team moved on.
  const moved = await storeFor("blog").tasks.create(newTask({ team: "blog", title: "Done already", kind: "feature", status: "approved", by: "planner" }));
  assert.match(await refusal(await sealedForm("blog", moved, key)), /doesn't wait on a secret/);
  assert.equal(await graphDb().collection("sealed").countDocuments({ team: "blog" }), 0, "nothing kept for any of them");
});

test("a sealed value the database won't keep leaves no ask behind: it's said why, and the secret can be set again", async () => {
  const key = machineSealKey(memoryVault());
  assert.ok(key);
  await linked(await person("lin@example.com", "admin", "zine"), { name: "bench", factory: "0.8.35", teams: [leads("zine")], sealKey: key });
  const task = await blockedTeam("zine");
  const view = async () => (await secretViewsOf("zine", [task], await storeFor("zine").controls.all())).get(task.id)?.state;
  const insertOne = Collection.prototype.insertOne;
  const failing = (error: Error) =>
    mock.method(Collection.prototype, "insertOne", function (this: Collection, ...args: Parameters<typeof insertOne>) {
      return this.collectionName === "sealed" ? Promise.reject(error) : insertOne.apply(this, args);
    });
  const said = mock.method(console, "error", () => {});
  for (const [error, why] of [
    // A site updated over an older one, whose database user hasn't been given the collection.
    [Object.assign(new Error("not authorized on a6g to execute command"), { code: 13 }), /database user may not keep it.*insert on sealed.*README/s],
    [new Error("connection 3 to 127.0.0.1:27017 timed out"), /couldn't be kept/],
  ] as const) {
    const refused = failing(error);
    await assert.rejects(setSecretFromWeb("zine", await sealedForm("zine", task, key)), (e) => e instanceof Refused && why.test(e.message));
    refused.mock.restore();
    const state = await view();
    assert.equal(state?.outcome, "failed", "nothing waits for a value that never came");
    assert.match(state?.said ?? "", why);
  }
  assert.equal(said.mock.callCount(), 2, "what the database said is in the site's log");
  said.mock.restore();
  await setSecretFromWeb("zine", await sealedForm("zine", task, key));
  assert.equal((await view())?.outcome, "asked");
});

test("no key to seal to: no lead, two leads, a member's Mac, or a factory too old to have one; each says what to do", async () => {
  const key = machineSealKey(memoryVault());
  assert.ok(key);
  const admin = await person("grace@example.com", "admin", "notes");
  assert.match((await secretLeadOf("notes")).problem ?? "", /No Mac linked to this site says it leads the team/);
  // An older factory: a report with no key.
  await linked(admin, { name: "attic", factory: "0.8.34", teams: [leads("notes")] });
  assert.match((await secretLeadOf("notes")).problem ?? "", /attic runs factory 0\.8\.34, which can't take a secret from here.*a6g self-install/);
  // A member's Mac that says it leads the team too: two leads, so neither.
  const member = await person("morgan@example.com", "member", "notes");
  await linked(member, { name: "laptop", factory: "0.8.35", teams: [leads("notes")], sealKey: key });
  assert.match((await secretLeadOf("notes")).problem ?? "", /both say they lead the team/);
  // A team whose only lead is a member's Mac: sealed to nobody's.
  await linked(member, { name: "kiosk", factory: "0.8.35", teams: [leads("wiki")], sealKey: key });
  await setMembership({ userId: member, name: "Morgan", email: "morgan@example.com" }, "wiki", "member", "builder");
  const wiki = await secretLeadOf("wiki");
  assert.match(wiki.problem ?? "", /linked to a member's account, not an admin's/);
  assert.equal(wiki.key, null, "no key is offered to seal to");
  const task = await blockedTeam("wiki");
  await assert.rejects(setSecretFromWeb("wiki", await sealedForm("wiki", task, key)), /member's account/);
});
