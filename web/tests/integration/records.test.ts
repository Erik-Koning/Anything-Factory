// Taking a copy of what's kept of a person and an organisation, and deleting it, over the real code and a throwaway
// MongoDB replica set of one on this machine: nothing that names someone erased is left in either database, the audit
// trail still checks out, and what's another organisation's is never touched.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import { organisationChain } from "../../../lib/tasks/trail.ts";
import { type Account, accountAt, accountsOf } from "../../server/accounts.ts";
import { audit } from "../../server/audit.ts";
import { authDb, closeMongo, graphDb } from "../../server/db.ts";
import { sendRequest, storeFor } from "../../server/factory.ts";
import { changeOrganisation, createOrganisation, moveTeam, organisationsNow, peopleOf } from "../../server/organisations.ts";
import { memberships, setMembership } from "../../server/people.ts";
import { partElsewhere } from "../../server/places.ts";
import { answersFor, deleteOrganisation, erasePerson, eraseProblem, organisationRecords, personRecords } from "../../server/records.ts";
import { addDomain, proveDomain, recordOf } from "../../server/sign-on.ts";
import { accessOf, type Viewer } from "../../server/access.ts";
import { checkSiteTrail, trailOf, trailWritten } from "../../server/trail.ts";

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

const ANN = "ann@acme.example";
const BOB = "bob@acme.example";
const EVE = "eve@elsewhere.example";
const everything = async (): Promise<string> => {
  const out: Record<string, unknown> = {};
  for (const db of [authDb(), graphDb()])
    for (const { name } of await db.listCollections().toArray()) out[`${db.databaseName}.${name}`] = await db.collection(name).find({}).toArray();
  return JSON.stringify(out);
};
const organisationNow = async (id: string) => {
  const found = (await organisationsNow()).find((o) => o.id === id);
  assert.ok(found);
  return found;
};
let ann: Account;
let bob: Account;
let eve: Account;

test("a copy of a person has what's theirs, and no secret", async () => {
  ann = (await accountAt(ANN, "Ann Acme")).account;
  bob = (await accountAt(BOB, "Bob Acme")).account;
  eve = (await accountAt(EVE, "Eve Elsewhere")).account;
  for (const [team, title] of [
    ["shop", "Shop"],
    ["blog", "Blog"],
  ] as const)
    await graphDb()
      .collection<{ _id: string }>("teams")
      .insertOne({ _id: team, name: team, title, publishedAt: "2026-01-01T00:00:00.000Z", status: { at: "2026-01-02T00:00:00.000Z" } } as never);
  await createOrganisation("acme", "Acme");
  await createOrganisation("elsewhere", "Elsewhere");
  await moveTeam("shop", "acme");
  await moveTeam("blog", "elsewhere");
  await changeOrganisation("acme", (o) => {
    o.people = { [ann.id]: "admin", [bob.id]: "member" };
    o.groups = { till: { name: "Till", people: [bob.id], teams: ["shop"], role: null, budget: null } };
  });
  await changeOrganisation("elsewhere", (o) => void (o.people = { [eve.id]: "admin" }));
  await setMembership({ userId: bob.id, name: bob.name, email: bob.email }, "shop", "member", "customer");
  await setMembership({ userId: eve.id, name: eve.name, email: eve.email }, "blog", "member", "customer");
  const [record] = await storeFor("shop").stakeholders.all();
  await sendRequest("shop", { title: "Gift cards", body: "Let people pay with a gift card.", from: record?.id ?? "", admin: false });
  const { internalAdapter } = await (await import("../../server/auth.ts")).auth().$context;
  await internalAdapter.createSession(bob.id);
  await internalAdapter.createSession(eve.id);
  await authDb()
    .collection("known_ips")
    .insertOne({ _id: `${bob.id}:203.0.113.9`, userId: bob.id, ip: "203.0.113.9" } as never);
  await authDb()
    .collection("machines")
    .insertOne({ _id: "m1", userId: bob.id, name: "bobs-mac", tokenHash: "the-hash-of-a-token" } as never);
  await authDb()
    .collection("api_tokens")
    .insertOne({ _id: "t1", userId: bob.id, name: "bobs-script", hash: "the-hash-of-a-token", scopes: ["read"], teams: ["shop"] } as never);
  await authDb()
    .collection("notification_queue")
    .insertOne({ _id: `${bob.id}|1`, userId: bob.id, team: "shop" } as never);
  const seen = { ip: "203.0.113.9", userAgent: "a browser", detail: null };
  await audit({ ...seen, action: "sign-in", outcome: "ok", userId: bob.id, email: BOB });
  await audit({ ...seen, ip: "203.0.113.8", action: "organisation.person", outcome: "ok", userId: ann.id, email: ANN, organisation: "acme", target: BOB });

  const copy = JSON.stringify(await personRecords(bob, await organisationNow("acme"), true));
  for (const words of [BOB, "Bob Acme", "Gift cards", "203.0.113.9", "bobs-mac", "bobs-script", "Till", "sign-in"]) assert.ok(copy.includes(words), words);
  assert.doesNotMatch(copy, /the-hash-of-a-token|"token"|password/);
  // For one organisation's admin, about someone with a part elsewhere: only what's theirs.
  const part = JSON.stringify(await personRecords(eve, await organisationNow("acme"), false));
  assert.doesNotMatch(part, /blog|elsewhere"|sessions/);
  const lines: string[] = [];
  const acme = await organisationNow("acme");
  for await (const line of organisationRecords(acme, await accountsOf(peopleOf(acme)))) lines.push(line);
  assert.ok(lines.every((line) => typeof (JSON.parse(line) as { collection: unknown }).collection === "string"));
  assert.match(lines.join("\n"), /Gift cards/);
  assert.doesNotMatch(lines.join("\n"), /blog|eve@/);
});

test("who may be erased, and by whom", async () => {
  const acme = await organisationNow("acme");
  const all = await organisationsNow();
  assert.equal(await partElsewhere(bob.id, acme, all), false);
  assert.equal(await partElsewhere(eve.id, acme, all), true);
  const settled = { secondFactor: true, twoFactor: true, ipConfirmed: true, ipCheck: true, authenticatorDue: false };
  const as = (id: string, admin = false): Viewer => ({ userId: id, admin, ...settled, ...accessOf(id, [], all) });
  assert.equal(eraseProblem(as(ann.id), bob, acme, true), null);
  assert.match(eraseProblem(as(ann.id), ann, acme, true) ?? "", /yourself/);
  assert.match(eraseProblem(as(ann.id), eve, acme, false) ?? "", /only the installation's admin/);
  assert.equal(eraseProblem(as("op", true), eve, acme, true), null);
  assert.match(eraseProblem(as("op", true), { ...bob, admin: true }, acme, true) ?? "", /runs this installation/);
  assert.match(eraseProblem(as(bob.id), ann, acme, true) ?? "", /may do more here than you/);
  // An organisation answers for the whole of an account only at an address it has proven is its own.
  assert.equal(await answersFor(as(ann.id), bob, acme, all), false);
  const { token } = await addDomain("acme", "acme.example");
  await proveDomain("acme", "acme.example", async () => [[recordOf({ token })]]);
  assert.equal(await answersFor(as(ann.id), bob, acme, all), true);
  assert.equal(await answersFor(as(ann.id), { ...bob, email: "bob@elsewhere.example" }, acme, all), false);
  assert.equal(await answersFor(as(ann.id), { ...bob, admin: true }, acme, all), false);
  assert.equal(await answersFor(as(ann.id), eve, acme, all), false);
  assert.equal(await answersFor(as("op", true), eve, acme, all), true);
});

test("someone a right that takes two can't do without isn't erased until another holds it, and nothing of theirs has gone by then", async () => {
  await changeOrganisation(
    "acme",
    (o) => void (o.rights = { rules: { people: [ann.id, bob.id], groups: [], two: true, since: new Date().toISOString() } })
  );
  await assert.rejects(erasePerson(bob), /takes two people, and fewer than two hold it/);
  assert.ok((await accountsOf([bob.id])).has(bob.id));
  assert.equal((await memberships({ userId: bob.id })).length, 1);
  await changeOrganisation("acme", (o) => void (o.rights = {}));
});

test("erased, nothing in either database names them; what they wrote stays, and the trail checks out", async () => {
  const { left } = await erasePerson(bob);
  assert.deepEqual(left, []);
  await trailWritten();
  const all = await everything();
  for (const words of [BOB, "Bob Acme", "203.0.113.9", "bobs-mac"]) assert.ok(!all.includes(words), `${words} is still there`);
  assert.match(all, /Gift cards/);
  assert.equal((await storeFor("shop").stakeholders.all())[0]?.name, "Someone since erased");
  const chain = organisationChain("acme");
  assert.ok((await trailOf(chain).read(1, 100)).some((e) => e.who === `person:${bob.id}` && e.does === "sign-in"));
  assert.deepEqual((await checkSiteTrail(chain)).problems, []);
  // Everyone else is as they were.
  assert.match(all, /ann@acme\.example/);
  assert.equal((await memberships({ userId: eve.id })).length, 1);
  assert.equal(await authDb().collection("session").countDocuments({}), 1);
});

test("where the audit log can't be changed, it says what's left and until when", async (t) => {
  const { account } = await accountAt("cat@acme.example", "Cat");
  const refused = authDb().collection("audit");
  t.mock.method(Object.getPrototypeOf(refused) as { updateMany: () => unknown }, "updateMany", function (this: { collectionName: string }) {
    if (this.collectionName === "audit") throw Object.assign(new Error("not authorized"), { code: 13 });
    return Promise.resolve({ matchedCount: 0 });
  });
  const { left } = await erasePerson(account);
  assert.deepEqual(left, ["their address in the installation's audit log, whose events go after 400 days"]);
  assert.equal((await accountsOf([account.id])).size, 0);
});

test("an organisation whose team a Mac runs keeps its records; without them it goes and its teams stay", async () => {
  await graphDb()
    .collection<{ _id: string }>("teams")
    .updateOne({ _id: "shop" }, { $set: { "status.at": new Date().toISOString() } });
  await assert.rejects(deleteOrganisation(await organisationNow("acme"), true), /A Mac still runs shop/);
  const before = await graphDb().collection("requests").countDocuments({ team: "shop" });
  const chain = organisationChain("acme");
  const end = await trailOf(chain).head();
  const { left, trail } = await deleteOrganisation(await organisationNow("acme"), false);
  assert.deepEqual(left, []);
  assert.equal(trail, `its trail ended at entry ${end?.seq}, ${end?.hash}`);
  assert.equal(await graphDb().collection("requests").countDocuments({ team: "shop" }), before);
  assert.equal(await trailOf(chain).head(), null);
  assert.deepEqual(
    (await organisationsNow()).map((o) => o.id),
    ["elsewhere"]
  );
});

test("with its records, everything of its teams and of its people goes, and nothing of anyone else's", async () => {
  const elsewhere = await organisationNow("elsewhere");
  for (const name of ["leads", "data"])
    await graphDb()
      .collection<{ _id: string }>(name)
      .insertMany([{ _id: "blog" }, { _id: "shop" }]);
  // Which machines ran each team (lib/tasks/on-team.ts).
  await graphDb()
    .collection<{ _id: string; team: string }>("machines")
    .insertMany(["blog", "shop"].map((team) => ({ _id: `${team}:m1`, team, name: "studio" })));
  const { left } = await deleteOrganisation(elsewhere, true);
  assert.deepEqual(left, []);
  await trailWritten();
  const all = await everything();
  assert.doesNotMatch(all, /eve@|"team":"blog"|"blog:|"_id":"blog"|elsewhere/);
  for (const name of ["leads", "data", "machines"]) assert.equal(await graphDb().collection(name).countDocuments({}), 1, `another team's ${name}`);
  assert.match(all, /Gift cards/);
  assert.match(all, /ann@acme\.example/);
});
