// What an organisation is and who holds which right (lib/tasks/organisation.ts), and the organisation a team on this Mac
// is in (lib/organisation.ts).
import "./helpers.ts";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { test } from "node:test";
import { budgetCheck, capsNow } from "../lib/budget.ts";
import { keepOrganisation, keptOrganisation, OWN_ORGANISATION, ownOrganisation } from "../lib/organisation.ts";
import { changed, holdersOf, newOrganisation, organisationFrom, organisationProblem, rightRefusal } from "../lib/tasks/organisation.ts";
import { defaultRunDir, registryFile } from "../lib/paths.ts";
import { storeOver } from "../lib/tasks/mongo.ts";
import { dayOf, spendOf } from "../lib/tasks/spend.ts";
import { openStore } from "../lib/tasks/store.ts";
import { writeJson } from "../lib/util.ts";
import { fakeMongo } from "./fake-mongo.ts";
import { tmp } from "./helpers.ts";

const T0 = "2026-12-01T00:00:00.000Z";
const T1 = "2026-12-02T00:00:00.000Z";
const T2 = "2026-12-03T00:00:00.000Z";
const acme = () =>
  changed(
    newOrganisation("acme", "Acme", T0),
    (o) => {
      o.teams = ["shop", "blog"];
      o.people = { ann: "admin", bob: "member", cy: "member" };
      o.groups = { release: { name: "Release", people: ["ann", "bob"], teams: [], role: null, budget: null } };
    },
    T0
  );
const yes = (...people: string[]) => people.map((person) => ({ person, at: T2 }));

test("with no organisation, or none of its rules on it, every right is the operator's as ever", () => {
  assert.equal(rightRefusal(null, "allow", undefined, T2), null);
  assert.equal(rightRefusal(acme(), "allow", undefined, T2), null);
  assert.equal(holdersOf(acme(), "allow"), null);
});

test("a right given to a group is only its people's, and two means two different ones of them", () => {
  const o = changed(acme(), (d) => (d.rights.allow = { people: [], groups: ["release"], two: true, since: "" }), T1);
  assert.match(rightRefusal(o, "allow", undefined, T2) ?? "", /Acme gives allowing a commit that checks less to Release/);
  assert.match(rightRefusal(o, "allow", yes("cy"), T2) ?? "", /to Release/, "cy isn't one of them");
  assert.match(rightRefusal(o, "allow", yes("ann"), T2) ?? "", /two different people/);
  assert.match(rightRefusal(o, "allow", yes("ann", "ann"), T2) ?? "", /two different people/, "the same person twice is one");
  assert.match(rightRefusal(o, "allow", yes("ann", "cy"), T2) ?? "", /two different people/, "the second must hold it too");
  assert.equal(rightRefusal(o, "allow", yes("ann", "bob"), T2), null);
  assert.equal(rightRefusal(o, "secret", undefined, T2), null, "the other rights are still the operator's");
});

test("what was asked before a rule changed was held to the rule of its day, and a change to a group starts it afresh", () => {
  const o = changed(acme(), (d) => (d.rights.rules = { people: [], groups: ["release"], two: false, since: "" }), T1);
  assert.equal(o.rights.rules?.since, T1);
  assert.equal(rightRefusal(o, "rules", undefined, T0), null);
  const renamed = changed(o, (d) => (d.name = "Acme Ltd"), T2);
  assert.equal(renamed.rights.rules?.since, T1, "what doesn't change who holds it doesn't move it");
  const without = changed(o, (d) => (d.groups["release"]!.people = ["ann"]), T2);
  assert.equal(without.rights.rules?.since, T2);
  assert.equal(rightRefusal(without, "rules", [{ person: "bob", at: T1 }], T1), null, "bob's yes from when he was in it stands");
  assert.notEqual(rightRefusal(without, "rules", yes("bob"), T2), null);
});

test("an organisation nobody could use is refused in words", () => {
  const no = (change: Parameters<typeof changed>[1], why: RegExp) => assert.throws(() => changed(acme(), change), why);
  no((d) => (d.groups["release"]!.teams = ["other"]), /other isn't one of Acme's teams/);
  no((d) => (d.people["cy"] = "boss"), /role boss/);
  no((d) => (d.rights.allow = { people: ["ann"], groups: [], two: true, since: "" }), /fewer than two/);
  no((d) => (d.rights.run = { people: ["ann", "bob"], groups: [], two: true, since: "" }), /never waits for a second person/);
  no((d) => (d.rights.allow = { people: [], groups: ["gone"], two: false, since: "" }), /group that's gone/);
  no((d) => (d.locks["policies.deploy"] = { value: "deny", why: " " }), /Say why/);
  no((d) => (d.retention.trailDays = 3), /from 30 to 3650 days/);
  no((d) => (d.roles["member"] = { name: "Member", abilities: [] }), /can't be a role's short name/);
  no((d) => (d.rights["production"] = { people: ["ann"], groups: [], two: false, since: "" }), /Release to production is the operator's alone/);
  assert.equal(organisationProblem(acme()), null);
});

test("a stored document reads with what it lacks filled in, and what isn't a right left out", () => {
  const read = organisationFrom({ id: "acme", rights: { allow: { people: "ann", two: true }, nonsense: {} } });
  assert.deepEqual(read?.rights.allow?.people, []);
  assert.equal(read?.rights.allow?.two, true);
  assert.equal(Object.keys(read?.rights ?? {}).length, 1);
  assert.equal(organisationFrom({ id: "NOT ok" }), null);
});

test("a team's store reads the organisation it's in, and none where the database holds none or may not be read", async () => {
  const client = fakeMongo();
  const store = (name: string) => storeOver(client, { name, tasks: { store: "mongo", database: "a6g", lead: null } });
  assert.equal(await store("shop").organisation(), null);
  await client
    .db("a6g")
    .collection("organisations")
    .insertOne({ _id: "acme", ...acme() });
  assert.equal((await store("shop").organisation())?.name, "Acme");
  assert.equal(await store("elsewhere").organisation(), null);
  const refused = Object.assign(new Error("not authorized"), { code: 13 });
  const shut = {
    ...client,
    db: (name: string) => ({
      collection: (c: string) => ({ ...client.db(name).collection(c), find: () => ({ toArray: () => Promise.reject(refused) }) }),
    }),
  };
  assert.equal(await storeOver(shut, { name: "shop", tasks: { store: "mongo", database: "a6g", lead: null } }).organisation(), null);
});

test("a group's budget in a Mac's own file counts what each of its teams there spent, and is refused where it can't", async () => {
  const registered = (name: string, tasks: unknown): void => writeJson(registryFile(name), { name, home: "/x", run: defaultRunDir(name), tasks });
  const files = { store: "files", database: "a6g", lead: null };
  const now = new Date();
  try {
    for (const name of ["shop", "till", "blog"]) registered(name, files);
    const budget = { daily: 10, weekly: null, autoResume: true };
    const own = (teams: string[]) => writeJson(OWN_ORGANISATION, { id: "acme", name: "Acme", teams: ["shop", "till", "blog", "cafe"], groups: { web: { name: "Web", people: [], teams, role: null, budget } } }); // prettier-ignore
    own(["shop", "till", "gone"]);
    assert.throws(() => ownOrganisation("shop"), /gone isn't one of Acme's teams/);
    own(["shop", "till"]);
    const storeOf = (name: string) => openStore({ name, tasks: files as never }, defaultRunDir(name));
    for (const [team, cost] of [["shop", 4], ["till", 7], ["blog", 100]] as const) // prettier-ignore
      await (await storeOf(team)).usage.publish([{ team, day: dayOf(now), machine: "m1", updatedAt: "", rows: [{ role: "builder", model: "m", task: null, account: null, requests: 1, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost }] } as never]); // prettier-ignore
    const caps = async (team: string) => capsNow(await storeOf(team), keptOrganisation(team), team, { today: 0, week: 0 }, now);
    const [cap] = await caps("shop");
    assert.deepEqual([cap?.whose, cap?.daily, cap?.spent.today], ["Web's teams may spend", 10, 11]);
    const { control, why } = budgetCheck("shop", null, spendOf([], now), [], [], false, await caps("shop"));
    assert.equal(control?.kind, "pause", "more than the group's day is spent, though neither spent it alone");
    assert.match(why ?? "", /Web's teams may spend/);
    assert.deepEqual(await caps("blog"), [], "a team outside the group is held to nothing");
    // What it can't count is said, not left out.
    registered("cafe", { ...files, store: "mongo" });
    own(["shop", "cafe"]);
    assert.throws(() => ownOrganisation("shop"), /the group "web" has a budget, and cafe's tasks are in MongoDB, so what it spends can't be counted here/);
  } finally {
    rmSync(OWN_ORGANISATION, { force: true });
    for (const name of ["shop", "till", "blog", "cafe"]) rmSync(registryFile(name), { force: true });
  }
});

test("a Mac's own organisation locks rules for its teams, and gives no right to people it can't know", () => {
  const run = tmp();
  assert.equal(ownOrganisation("shop"), null);
  try {
    writeJson(OWN_ORGANISATION, { id: "acme", name: "Acme", teams: ["shop"], locks: { "policies.deploy": { value: "deny", why: "audited" } } });
    assert.equal(keptOrganisation("shop", run)?.locks["policies.deploy"]?.why, "audited");
    assert.equal(keptOrganisation("blog", run), null);
    writeJson(OWN_ORGANISATION, { id: "acme", teams: ["shop"], rights: { allow: { people: ["ann"], groups: [], two: false } } });
    assert.throws(() => ownOrganisation("shop"), /need the web app/);
  } finally {
    rmSync(OWN_ORGANISATION, { force: true });
  }
  keepOrganisation(run, acme());
  assert.equal(keptOrganisation("shop", run)?.id, "acme", "the run folder's copy, kept from the store");
  keepOrganisation(run, null);
  assert.equal(keptOrganisation("shop", run), null);
});
