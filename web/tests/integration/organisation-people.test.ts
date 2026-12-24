// Who's in an organisation, what they may change there and what goes with them when they leave, through the site's own
// server actions and pages (tests/site.ts): each refusal by its words, each change by what's stored after.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { Organisation, Right } from "../../../lib/tasks/organisation.ts";
import { as, closeSite, type Fields, page, send, site, type Site, someone, type Someone, teamAt, viewerOf, wordsOf } from "../site.ts";

let s: Site;
let op: Someone;
let ann: Someone, bob: Someone, cat: Someone, dan: Someone, eve: Someone;
// Ann runs Acme, and Bob is another admin; Cat manages its people and may do little else; Dan is one of its people; Eve has
// a role on its team from before it, and no part in it.
before(async () => {
  s = await site();
  op = await someone("op@host.example", { admin: true });
  [ann, bob, cat, dan, eve] = await Promise.all([
    someone("ann@acme.example"),
    someone("bob@acme.example"),
    someone("cat@acme.example"),
    someone("dan@acme.example"),
    someone("eve@acme.example"),
  ]);
  for (const team of ["shop", "blog", "cafe"]) await teamAt(team);
  await s.createOrganisation("acme", "Acme");
  await s.createOrganisation("beta", "Beta");
  await s.moveTeam("shop", "acme");
});
after(closeSite);

const acme = async (id = "acme"): Promise<Organisation> => (await s.organisationsNow()).find((o) => o.id === id) ?? assert.fail(`no ${id}`);
const rule = (people: string[], groups: string[] = [], two = false) => ({ people, groups, two, since: "" });
// Acme as each test begins.
const fresh = async (rights: Partial<Record<Right, ReturnType<typeof rule>>> = {}): Promise<void> => {
  await s.authDb().collection("memberships").deleteMany({});
  await s.changeOrganisation("acme", (o) => {
    o.roles = { people: { name: "People manager", abilities: ["people:manage", "team:overview", "team:board", "requests:all", "requests:send", "tasks:suggest", "decisions:read", "machines:link"] } }; // prettier-ignore
    o.people = { [ann.id]: "admin", [bob.id]: "admin", [cat.id]: "people", [dan.id]: "member" };
    o.groups = {
      rel: { name: "Releases", people: [bob.id], teams: ["shop"], role: null, budget: null },
      till: { name: "Till", people: [], teams: ["shop"], role: "contributor", budget: null },
    };
    o.rights = rights;
  });
};
const people = (who: Someone, fields: Fields) => send(who, s.organisationActions.personAction, { org: "acme", ...fields });
const group = (who: Someone, fields: Fields) => send(who, s.organisationActions.groupAction, { org: "acme", ...fields });
const roleOf = async (team: string, who: Someone) => (await s.people.memberships({ team, userId: who.id }))[0]?.role ?? null;
const onTeam = (who: Someone, team: string, role: "member" | "contributor" = "member") =>
  s.people.setMembership({ userId: who.id, name: who.email, email: who.email }, team, role);
const NO_CODE = /Enter the 6-digit code/;

describe("someone taken out", () => {
  test("loses the role they had on its teams by themselves, and their groups; one elsewhere stays", async () => {
    await fresh();
    await onTeam(dan, "shop");
    await onTeam(dan, "blog");
    await s.changeOrganisation("acme", (o) => void o.groups["till"]?.people.push(dan.id));
    assert.match((await people(ann, { move: "remove", userId: dan.id })).ok ?? "", /out of Acme, its groups and its teams/);
    const o = await acme();
    assert.deepEqual([o.people[dan.id], o.groups["till"]?.people], [undefined, []]);
    assert.deepEqual([await roleOf("shop", dan), await roleOf("blog", dan)], [null, "member"]);
    const { roleIn } = await import("../../server/access.ts");
    assert.equal(roleIn(await viewerOf(dan), "shop"), null, "and sees nothing of it");
  });

  test("is refused when they're the last to hold a right, or one of the two it takes, with nothing changed", async () => {
    await fresh({ allow: rule([dan.id]) });
    await onTeam(dan, "shop");
    assert.match((await people(ann, { move: "remove", userId: dan.id })).error ?? "", /Nobody holds Allow a commit then: name someone else/);
    assert.deepEqual([(await acme()).people[dan.id], await roleOf("shop", dan)], ["member", "member"]);
    await fresh({ rules: rule([ann.id, dan.id], [], true) });
    assert.match((await people(ann, { move: "remove", userId: dan.id })).error ?? "", /fewer than two hold it/);
  });

  test("someone who may do more than whoever asks isn't theirs to change: by role, by group or by right", async () => {
    const refused = /They may do more here than you/;
    await fresh();
    for (const move of ["remove", "role"]) assert.match((await people(cat, { move, userId: bob.id, role: "member" })).error ?? "", refused);
    assert.equal((await acme()).people[bob.id], "admin");
    assert.ok((await people(cat, { move: "role", userId: dan.id, role: "contributor" })).ok);
    await fresh({ allow: rule([], ["rel"]) });
    await s.changeOrganisation("acme", (o) => void o.groups["rel"]?.people.push(dan.id));
    assert.match((await people(cat, { move: "remove", userId: dan.id })).error ?? "", refused, "Dan's group allows commits");
    await fresh({ secret: rule([dan.id, bob.id]) });
    assert.match((await people(cat, { move: "remove", userId: dan.id })).error ?? "", refused, "Dan holds it by name");
    assert.ok((await people(ann, { move: "remove", userId: dan.id })).ok, "an admin may");
  });
});

describe("its last admin", () => {
  test("neither steps down nor is taken out until there's another who can sign in; whoever runs the installation still may", async () => {
    await fresh();
    assert.ok((await people(ann, { move: "role", userId: bob.id, role: "member" })).ok);
    const none = /Acme would have no admin left who can sign in/;
    assert.match((await people(ann, { move: "role", userId: ann.id, role: "member" })).error ?? "", none);
    // Another admin who's banned is no admin to be left with.
    await fresh();
    await s
      .authDb()
      .collection("user")
      .updateOne({ email: bob.email }, { $set: { banned: true } });
    assert.match((await people(ann, { move: "role", userId: ann.id, role: "member" })).error ?? "", none);
    await s
      .authDb()
      .collection("user")
      .updateOne({ email: bob.email }, { $set: { banned: false } });
    assert.ok((await people(ann, { move: "role", userId: ann.id, role: "member" })).ok);
    await fresh();
    await s.changeOrganisation("acme", (o) => void delete o.people[bob.id]);
    assert.ok((await people(op, { move: "remove", userId: ann.id })).ok);
  });

  test("two who step down at once leave one", async () => {
    await fresh();
    const said = await Promise.all([ann, bob].map((who) => people(who, { move: "role", userId: who.id, role: "member" })));
    assert.equal(said.filter((one) => one.ok).length, 1, JSON.stringify(said));
    assert.equal(Object.values((await acme()).people).filter((role) => role === "admin").length, 1);
  });
});

describe("a code", () => {
  test("is asked for a role that may do more than a member's, given now; not for less, nor to keep one", async () => {
    await fresh();
    assert.match((await people(ann, { move: "role", userId: dan.id, role: "admin" })).error ?? "", NO_CODE);
    assert.match((await people(ann, { move: "add", email: "new@acme.example", name: "New", role: "people" })).error ?? "", NO_CODE);
    assert.equal(await s.authDb().collection("user").countDocuments({ email: "new@acme.example" }), 0);
    assert.equal((await acme()).people[dan.id], "member");
    assert.ok((await people(ann, { move: "role", userId: dan.id, role: "admin", code: ann.code() })).ok);
    assert.ok((await people(ann, { move: "role", userId: dan.id, role: "admin" })).ok);
    assert.ok((await people(ann, { move: "role", userId: dan.id, role: "contributor" })).ok);
  });

  test("is asked for each change to a group that holds a right, and whoever asks must hold as much themselves", async () => {
    await fresh({ allow: rule([], ["rel"]) });
    await s.changeOrganisation("acme", (o) => {
      o.roles["lead"] = { name: "Lead", abilities: ["people:manage", "organisation:manage", "team:overview", "team:board"] };
      o.people[cat.id] = "lead";
    });
    // Cat manages people and the organisation, and may not allow a commit: nor put herself where it's allowed.
    assert.match((await group(cat, { group: "rel", move: "put-in", userId: cat.id, code: cat.code() })).error ?? "", /holds what you may not do here yourself \(Allow a commit\)/); // prettier-ignore
    await s.changeOrganisation("acme", (o) => void (o.people[cat.id] = "people"));
    assert.match((await group(cat, { group: "rel", move: "put-in", userId: cat.id, code: cat.code() })).error ?? "", /You can't do that here/);
    for (const fields of [
      { move: "put-in", userId: dan.id },
      { move: "take-out", userId: bob.id },
      { move: "save", name: "Releases", role: "", team: [] },
      { move: "remove" },
    ] as Fields[])
      assert.match((await group(ann, { group: "rel", ...fields })).error ?? "", NO_CODE, JSON.stringify(fields));
    assert.deepEqual((await acme()).groups["rel"]?.people, [bob.id]);
    assert.ok((await group(ann, { group: "rel", move: "put-in", userId: dan.id, code: ann.code() })).ok);
    // One that holds nothing takes none, unless its role is made to.
    assert.ok((await group(cat, { group: "till", move: "put-in", userId: dan.id })).ok);
    assert.match((await group(ann, { group: "till", move: "save", name: "Till", role: "admin", team: "shop" })).error ?? "", NO_CODE);
  });

  test("a group whose people its directory says isn't filled by hand", async () => {
    await fresh();
    await s.signOn.changeSignOn("acme", (settings) => void (settings.groups = { till: "Tills" }));
    assert.match((await group(ann, { group: "till", move: "put-in", userId: dan.id })).error ?? "", /Acme's directory says who's in Till/);
    await s.signOn.changeSignOn("acme", (settings) => void (settings.groups = {}));
  });
});

test("its name is its admins' to change, and what's no name isn't taken", async () => {
  await fresh();
  const rename = (who: Someone, name: string) => send(who, s.organisationActions.renameAction, { org: "acme", name });
  const overview = await import("../../app/organisation/[org]/page.tsx");
  const read = async (who: Someone) => wordsOf(await page(who, overview, { params: Promise.resolve({ org: "acme" }) }));
  assert.match(await read(ann), /Its short name, acme, is in its address and stays/);
  // Cat manages its people, and nothing more.
  assert.doesNotMatch(await read(cat), /Its short name/);
  for (const who of [cat, dan, eve]) assert.ok((await rename(who, "Ours")).error, who.email);
  for (const name of ["", " ", "x".repeat(81)]) assert.ok((await rename(ann, name)).error, `“${name}”`);
  assert.equal((await acme()).name, "Acme");
  assert.match((await rename(ann, "Acme Stores")).ok ?? "", /called Acme Stores now/);
  assert.deepEqual([(await acme()).name, (await acme()).id], ["Acme Stores", "acme"]);
  assert.ok((await rename(op, "Acme")).ok, "whoever runs the installation may too");
});

describe("a right", () => {
  const save = (fields: Fields) => send(ann, s.accessActions.rightAction, { org: "acme", code: ann.code(), ...fields });
  test("asked of two and named to nobody stays with whoever may, and says so; one emptied is nobody's", async () => {
    await fresh();
    assert.ok((await save({ right: "rules", two: "yes" })).ok);
    assert.equal((await acme()).rights["rules"]?.anyone, true);
    const { holds } = await import("../../server/access.ts");
    assert.ok(holds(await viewerOf(ann), "rules", "shop"));
    const access = await import("../../app/organisation/[org]/access/page.tsx");
    const read = async () => wordsOf(await page(ann, access, { params: Promise.resolve({ org: "acme" }) }));
    assert.match(await read(), /Change the rules Whoever may by their role, two different people/);
    assert.ok((await save({ right: "rules", person: ann.id })).ok);
    assert.equal((await acme()).rights["rules"]?.anyone, undefined);
    // As its directory would leave it.
    await s.changeOrganisation("acme", (o) => void (o.rights["rules"]!.people = []), { byDirectory: true });
    assert.match(await read(), /Change the rules Nobody · .*? Too few people hold it, so nobody can\. Name someone\./);
    assert.ok(!holds(await viewerOf(ann), "rules", "shop") && !holds(await viewerOf(op), "rules", "shop"));
  });
});

describe("a team that moves", () => {
  const organisationPage = async (org = "acme") => {
    const module = await import("../../app/organisation/[org]/page.tsx");
    return page(op, module, { params: Promise.resolve({ org }) });
  };
  const move = (fields: Fields) => send(op, s.organisationActions.teamAction, fields);

  test("takes the role of whoever isn't where it goes, once the form has named them", async () => {
    await fresh();
    await onTeam(eve, "blog");
    await onTeam(dan, "blog", "contributor");
    assert.match(wordsOf(await organisationPage()), /With blog, eve@acme\.example loses the role they have on it: they aren't in Acme\./);
    assert.match((await move({ org: "acme", team: "blog" })).error ?? "", /eve@acme\.example would lose their role on blog/);
    assert.deepEqual((await acme()).teams, ["shop"]);
    const hidden = /name="lose-blog" value="([^"]*)"/.exec(await organisationPage())?.[1] ?? "";
    assert.match((await move({ org: "acme", team: "blog", "lose-blog": hidden })).ok ?? "", /eve@acme\.example has no role on it any more/);
    assert.deepEqual([await roleOf("blog", eve), await roleOf("blog", dan)], [null, "contributor"]);
    // Out again, into none: nobody loses anything by it.
    await onTeam(eve, "blog");
    assert.ok((await move({ org: "acme", team: "blog", move: "out" })).ok);
    assert.equal(await roleOf("blog", eve), "member");
  });

  test("someone from outside with a role on its teams is on its page, to take off", async () => {
    await fresh();
    await onTeam(eve, "shop");
    assert.match(wordsOf(await organisationPage()), /From outside, on its teams .*eve@acme\.example member of shop Take off/);
    assert.match((await people(cat, { move: "off-teams", userId: dan.id })).error ?? "", /no role on its teams from outside/);
    assert.match((await people(cat, { move: "off-teams", userId: eve.id })).ok ?? "", /eve@acme\.example has no role on shop any more/);
    assert.equal(await roleOf("shop", eve), null);
    assert.doesNotMatch(wordsOf(await organisationPage()), /From outside/);
  });

  test("to an organisation that isn't there stays where it is; two moves at once leave it in one", async () => {
    await fresh();
    assert.match((await move({ org: "nowhere", team: "shop" })).error ?? "", /No such organisation/);
    await assert.rejects(s.moveTeam("shop", "nowhere"), /No such organisation/);
    assert.deepEqual((await acme()).teams, ["shop"]);
    for (let round = 0; round < 6; round++) {
      await Promise.all([s.moveTeam("cafe", "acme"), s.moveTeam("cafe", "beta")]);
      const holds = (await s.organisationsNow()).filter((o) => o.teams.includes("cafe")).map((o) => o.id);
      assert.equal(holds.length, 1, `round ${round}: in ${holds.join(" and ")}`);
      await s.moveTeam("cafe", null);
    }
  });

  test("two changes to one organisation at once both hold", async () => {
    await fresh();
    const names = ["g1", "g2", "g3", "g4"];
    await Promise.all(names.map((id) => s.changeOrganisation("acme", (o) => void (o.groups[id] = { name: id, people: [], teams: [], role: null, budget: null })))); // prettier-ignore
    const { groups } = await acme();
    assert.deepEqual(
      names.filter((id) => !groups[id]),
      []
    );
  });
});

describe("an account", () => {
  const copyOf = async (who: Someone, person: Someone): Promise<Record<string, unknown>> => {
    const request = new Request(`http://localhost:3100/organisation/acme/data/export?person=${person.id}`);
    return (await (await as(who, () => s.dataExport.GET(request, { params: Promise.resolve({ org: "acme" }) }))).json()) as Record<string, unknown>;
  };
  const erase = (who: Someone, person: Someone) => send(who, s.dataActions.erasePersonAction, { org: "acme", userId: person.id, code: who.code() });

  test("is the organisation's to read whole and to erase only at an address it has proven, with no part elsewhere", async () => {
    await fresh();
    await s.authDb().collection("audit").insertOne({ action: "request.sent", outcome: "ok", userId: dan.id, email: dan.email, team: "shop", ip: "203.0.113.200", userAgent: "dans-browser", at: new Date() }); // prettier-ignore
    const part = await copyOf(ann, dan);
    assert.deepEqual(
      ["signsInWith", "passkeys", "sessions", "addresses", "machines", "tokens"].filter((key) => key in part),
      []
    );
    assert.match(JSON.stringify(part), /request\.sent/, "what they did there is the organisation's");
    assert.doesNotMatch(JSON.stringify(part), /203\.0\.113\.200|dans-browser/, "where from isn't");
    assert.match((await erase(ann, dan)).error ?? "", /isn't Acme's alone .* only the installation's admin erases the account/);
    assert.ok("sessions" in (await copyOf(op, dan)), "whoever runs the installation answers for all of it");
    const { token } = await s.signOn.addDomain("acme", "acme.example");
    await s.signOn.proveDomain("acme", "acme.example", async () => [[s.signOn.recordOf({ token })]]);
    assert.ok("sessions" in (await copyOf(ann, dan)));
    await onTeam(dan, "blog");
    assert.ok(!("sessions" in (await copyOf(ann, dan))));
    assert.match((await erase(ann, dan)).error ?? "", /isn't Acme's alone/);
    assert.equal(await s.authDb().collection("user").countDocuments({ email: dan.email }), 1);
  });

  test("of someone who may do more isn't erased by someone who may do less", async () => {
    await fresh();
    await s.changeOrganisation("acme", (o) => {
      o.roles["people"] = { name: "People manager", abilities: ["people:manage", "organisation:manage"] };
    });
    assert.match((await erase(cat, bob)).error ?? "", /bob@acme\.example may do more here than you/);
    assert.equal(await s.authDb().collection("user").countDocuments({ email: bob.email }), 1);
  });

  test("erased, it leaves no name of its own making in the audit log; a refused one leaves every organisation as it was", async () => {
    await fresh();
    const zoe = await someone("zoe@acme.example");
    await s.changeOrganisation("acme", (o) => void (o.people[zoe.id] = "member"));
    await s.changeOrganisation("beta", (o) => {
      o.people = { [zoe.id]: "admin" };
      o.rights = { allow: rule([zoe.id]) };
    });
    // Acme would let her go, Beta wouldn't: neither changes.
    assert.match((await erase(op, zoe)).error ?? "", /Nobody holds Allow a commit then/);
    assert.equal((await acme()).people[zoe.id], "member");
    await s.changeOrganisation("beta", (o) => void ((o.people = {}), (o.rights = {})));
    const log = { outcome: "ok", userId: zoe.id, email: zoe.email, at: new Date() };
    await s.authDb().collection("audit").insertMany([
      { ...log, action: "api-token.made", target: "Zoe Zimmer's script" },
      { ...log, action: "request.sent", target: "r1", detail: "with the API token “Zoe Zimmer's script”" },
      { ...log, userId: ann.id, email: ann.email, action: "person.invited", target: null, detail: "zoe@acme.example, by hand" },
    ]); // prettier-ignore
    assert.match((await erase(op, zoe)).ok ?? "", /They're erased/);
    assert.doesNotMatch(JSON.stringify(await s.authDb().collection("audit").find({}).toArray()), /zoe|zimmer/i);
  });
});

test("an organisation whose deletion stopped half way is still there, and a second try finishes; a new one of its name has nothing of it", async (t) => {
  await s.createOrganisation("gone", "Gone");
  await s.moveTeam("cafe", "gone");
  await s.changeOrganisation("gone", (o) => void (o.people = { [eve.id]: "admin" }));
  await s.signOn.changeSignOn("gone", (settings) => {
    settings.joinAs = "admin";
    settings.directory = { digest: "an-old-key", at: new Date(), usedAt: null };
  });
  const remove = () => send(op, s.dataActions.deleteOrganisationAction, { org: "gone", confirm: "gone", code: op.code() });
  const real = Object.getPrototypeOf(s.authDb().collection("sign_on")) as {
    deleteMany: (this: { collectionName: string }, ...rest: unknown[]) => unknown;
  };
  const { deleteMany } = real;
  const broken = t.mock.method(real, "deleteMany", function (this: { collectionName: string }, ...rest: unknown[]) {
    if (this.collectionName === "sign_on") throw new Error("the network went");
    return deleteMany.apply(this, rest);
  });
  assert.match(
    (await remove()).error ?? "",
    /Not finished: its own sign-in \(sign_on\) couldn't be deleted\. Gone is still here: delete it again to finish/
  );
  assert.ok((await s.organisationsNow()).some((o) => o.id === "gone"));
  broken.mock.restore();
  assert.match((await remove()).redirected ?? "", /Gone\+is\+deleted/);
  assert.ok(!(await s.organisationsNow()).some((o) => o.id === "gone"));

  // What an older version, or a stop at the worst moment, left behind isn't the next one's.
  await s.authDb().collection<{ _id: string }>("sign_on").insertOne({ _id: "gone", joinAs: "admin", domains: [], groups: {}, provider: null, required: false, directory: { digest: "an-old-key" } } as never); // prettier-ignore
  await s.authDb().collection("ssoProvider").insertOne({ providerId: "org-gone" });
  assert.ok((await send(op, s.organisationActions.createAction, { org: "gone", name: "Gone again" })).ok);
  assert.deepEqual(await s.signOn.signOnOf("gone"), s.signOn.NONE("gone"));
  assert.equal(await s.authDb().collection("ssoProvider").countDocuments({ providerId: "org-gone" }), 0);
  assert.match((await send(op, s.organisationActions.createAction, { org: "gone", name: "Gone" })).error ?? "", /There's an organisation gone already/);
});
