// The audit trail as the site writes and checks it, over the real code and a throwaway MongoDB replica set of one on this
// machine: what people do to a team in an organisation is in the team's trail, what's the organisation's own in its own,
// nobody waits for it, and nothing is kept where no organisation is set up.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import { organisationChain } from "../../../lib/tasks/trail.ts";
import { audit } from "../../server/audit.ts";
import { authDb, closeMongo, graphDb } from "../../server/db.ts";
import { pauseFromWeb, storeFor } from "../../server/factory.ts";
import { changeOrganisation, createOrganisation, moveTeam } from "../../server/organisations.ts";
import { checkSiteTrail, trailOf, trailWritten } from "../../server/trail.ts";

let database: MongoMemoryReplSet;
const errors: string[] = [];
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
  mock.method(console, "error", (...words: unknown[]) => void errors.push(words.join(" ")));
});
after(async () => {
  mock.restoreAll();
  await closeMongo();
  await database.stop();
});

const asked = { ip: null, userAgent: null, detail: null, email: null };
const entries = async (chain: string) => {
  await trailWritten();
  return trailOf(chain).read(1, 1000);
};

test("with no organisation, nothing is kept", async () => {
  await pauseFromWeb("cafe", { scope: "now", journeys: [], note: "", from: "s1" });
  await audit({ ...asked, action: "team.paused", outcome: "ok", userId: "u1", team: "cafe" });
  await audit({ ...asked, action: "sign-in", outcome: "ok", userId: "u1", email: "ann@acme.example" });
  await trailWritten();
  const names = (await graphDb().listCollections().toArray()).map((c) => c.name);
  assert.ok(!names.includes("trail"), names.join(", "));
  assert.ok(!(await authDb().listCollections().toArray()).some((c) => c.name === "trail_seen"));
});

test("what a person does to a team is in the team's trail, by their account and never their address", async () => {
  await createOrganisation("acme", "Acme");
  await moveTeam("shop", "acme");
  await authDb()
    .collection("user")
    .insertOne({ _id: "u2" as never, email: "bob@acme.example" });
  await storeFor("shop").stakeholders.create({ name: "Ann", email: "ann@acme.example", role: "customer", userId: "u1" } as never);
  const [stakeholder] = await storeFor("shop").stakeholders.all();
  await pauseFromWeb("shop", { scope: "now", journeys: [], note: "ring me on 555", from: stakeholder?.id ?? "" });
  await audit({ ...asked, action: "team.paused", outcome: "ok", userId: "u1", email: "ann@acme.example", team: "shop", detail: "ring me on 555" });
  await audit({ ...asked, action: "team.paused", outcome: "refused", userId: "u9", email: "eve@acme.example", team: "shop" });
  const mine = await entries("shop");
  assert.deepEqual(
    mine.map((e) => [e.who, e.where, e.does]),
    [
      ["person:u1", "site", "control.pause"],
      ["person:u1", "site", "team.paused"],
    ]
  );
  assert.doesNotMatch(JSON.stringify(mine), /@|on 555|Ann/);
});

test("what's the organisation's own is in its trail: its people by their ids, and each change's hashes", async () => {
  const chain = organisationChain("acme");
  await audit({ ...asked, action: "organisation.person", outcome: "ok", userId: "u1", organisation: "acme", target: "bob@acme.example" });
  await audit({ ...asked, action: "organisation.person", outcome: "ok", userId: "u1", organisation: "acme", target: "gone@acme.example" });
  const before = (await entries(chain)).length;
  await changeOrganisation("acme", (o) => void (o.people = { u1: "admin" }));
  // Signing in is one's own: it's in the trail of the organisations they're in.
  await audit({ ...asked, action: "sign-in", outcome: "ok", userId: "u1", email: "ann@acme.example" });
  await audit({ ...asked, action: "sign-in", outcome: "ok", userId: "stranger", email: "x@y.example" });
  const all = await entries(chain);
  assert.equal(all[0]?.does, "organisation.kept");
  assert.deepEqual(
    all.filter((e) => e.does === "organisation.person").map((e) => e.target),
    ["person:u2", "person:unknown"]
  );
  assert.deepEqual(
    all.slice(before).map((e) => [e.who, e.does]),
    [
      ["code:site", "organisation.changed"],
      ["person:u1", "sign-in"],
    ]
  );
  const changed = all.filter((e) => e.does === "organisation.changed");
  for (const e of changed) assert.ok(e.before && e.after && e.before !== e.after);
  for (const [i, e] of changed.entries()) if (i) assert.equal(e.before, changed[i - 1]?.after, "each change starts where the one before ended");
  assert.doesNotMatch(JSON.stringify(all), /@/);
});

test("the check passes, and finds an entry changed, one taken out, and the end cut off", async () => {
  const chain = organisationChain("acme");
  assert.deepEqual((await checkSiteTrail(chain)).problems, []);
  const trail = graphDb().collection<{ _id: string; seq: number; who: string }>("trail");
  const second = await trail.findOne({ _id: `${chain}:2` });
  assert.ok(second);
  await trail.updateOne({ _id: second._id }, { $set: { who: "person:u7" } });
  assert.equal((await checkSiteTrail(chain)).problems.length > 0, true, "changed");
  await trail.updateOne({ _id: second._id }, { $set: { who: second.who } });
  assert.deepEqual((await checkSiteTrail(chain)).problems, []);
  await trail.deleteOne({ _id: second._id });
  assert.equal((await checkSiteTrail(chain)).problems.length > 0, true, "taken out");
  await trail.insertOne(second);
  // Its end cut off, and the graph's own note of where it ends set to match: the accounts' note still knows.
  const [last] = await trail
    .find({ _id: { $regex: `^${chain}:` } })
    .sort({ seq: -1 })
    .limit(1)
    .toArray();
  assert.ok(last);
  await trail.deleteOne({ _id: last._id });
  const heads = graphDb().collection<{ _id: string; seq: number; hash: string }>("trail_heads");
  const now = (await trailOf(chain).read(last.seq - 1, last.seq - 1))[0];
  await heads.updateOne({ _id: chain }, { $set: { seq: now?.seq ?? 0, hash: now?.hash ?? "" } });
  assert.equal((await checkSiteTrail(chain)).problems.length > 0, true, "cut off");
  await trail.insertOne(last);
  assert.deepEqual((await checkSiteTrail(chain)).problems, []);
});

test("an entry that can't be put in holds nobody up, is said, and is counted in the trail", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const trail = graphDb().collection("trail");
  await graphDb().command({ collMod: "trail", validator: { does: { $ne: "team.resumed" } }, validationLevel: "strict" });
  errors.length = 0;
  const started = Date.now();
  await audit({ ...asked, action: "team.resumed", outcome: "ok", userId: "u1", team: "shop" });
  assert.ok(Date.now() - started < 1000, "nobody waited");
  let done = false;
  const written = trailWritten().then(() => (done = true));
  for (let i = 0; !done && i < 500; i++) {
    t.mock.timers.tick(15_000);
    await new Promise((next) => setImmediate(next));
    await graphDb().command({ ping: 1 });
  }
  await written;
  assert.ok(
    errors.some((e) => /not recorded: shop team\.resumed/.test(e)),
    errors.join("\n")
  );
  await graphDb().command({ collMod: "trail", validator: {} });
  t.mock.timers.reset();
  await audit({ ...asked, action: "team.paused", outcome: "ok", userId: "u1", team: "shop" });
  const all = await entries("shop");
  assert.deepEqual(
    all.slice(-2).map((e) => [e.does, e.detail]),
    [
      ["trail.missed", "1"],
      ["team.paused", null],
    ]
  );
  assert.deepEqual((await checkSiteTrail("shop")).problems, []);
  assert.equal(await trail.countDocuments({ does: "team.resumed" }), 0);
});
