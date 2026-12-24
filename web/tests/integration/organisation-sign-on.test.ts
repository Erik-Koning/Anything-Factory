// What an organisation's own sign-in, and its directory, may do and may not: who sets them up, whom they speak for, and
// how long, through the site's own actions and pages (tests/site.ts) and its HTTP (tests/browser.ts), with a provider the
// tests run. None of it has met a real provider or directory.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Organisation } from "../../../lib/tasks/organisation.ts";
import { BASE, Browser, errorOf, scim, SCIM, scimPerson, through as goThrough } from "../browser.ts";
import { CLIENT, openidProvider, type Provider } from "../identity-provider.ts";
import { closeSite, type Fields, mail, page, send, sendOver, sessionFor, site, type Site, someone, type Someone, teamAt, viewerOf, wordsOf } from "../site.ts"; // prettier-ignore

const PORT = 3392;
let s: Site;
let provider: Provider;
let op: Someone, ann: Someone, bob: Someone, cat: Someone, kay: Someone;
// Ann and Bob are Acme's admins, Cat may change its roles and rules, and Kay only works there.
before(async () => {
  s = await site({ SIGN_ON_ORIGINS: `http://localhost:${PORT}` });
  provider = await openidProvider(PORT, {});
  op = await someone("op@host.example", { admin: true });
  [ann, bob, cat, kay] = await Promise.all([
    someone("ann@acme.example"),
    someone("bob@acme.example"),
    someone("cat@acme.example"),
    someone("kay@acme.example"),
  ]);
  await teamAt("shop");
  await teamAt("cafe");
  await s.createOrganisation("acme", "Acme");
  await s.createOrganisation("beta", "Beta");
  await s.moveTeam("shop", "acme");
  await s.moveTeam("cafe", "beta");
  await s.changeOrganisation("acme", (o) => {
    o.roles = { rules: { name: "Rules manager", abilities: ["organisation:manage", "people:manage", "team:overview", "team:board"] } };
    o.people = { [ann.id]: "admin", [bob.id]: "admin", [cat.id]: "rules", [kay.id]: "member" };
  });
  const { token } = await s.signOn.addDomain("acme", "acme.example");
  await s.signOn.proveDomain("acme", "acme.example", says(token));
  await setUp();
});
after(async () => {
  await provider?.close();
  await closeSite();
});

const says = (token: string) => async () => [[s.signOn.recordOf({ token })]];
const setUp = () =>
  s.provider.setProvider("acme", { kind: "oidc", issuer: provider.issuer, clientId: CLIENT.id, clientSecret: CLIENT.secret }, op.headers);
const through = (browser: Browser, email: string) => goThrough(browser, provider, email);
const acme = async (): Promise<Organisation> => (await s.organisationsNow()).find((o) => o.id === "acme") ?? assert.fail("no acme");
const account = async (email: string) =>
  (await (await s.auth().$context).internalAdapter.findUserByEmail(email))?.user as unknown as { id: string; banned?: boolean; emailVerified: boolean };
// A Mac someone linked: its token.
async function machineOf(who: Someone): Promise<string> {
  const { startLink, decideLink, redeemLink } = await import("../../server/machines.ts");
  const ip = "198.51.100.201";
  const link = (await startLink({ name: "Kay's Mac", ip, userAgent: null, replacing: null })) ?? assert.fail("no code");
  await decideLink({ userId: who.id, ip }, link.userCode, true, null);
  const made = await redeemLink(link.deviceCode, { ip, userAgent: null });
  return "token" in made ? made.token : assert.fail(made.error);
}
// The authenticator's code they were asked for after it: given.
const settled = () =>
  s
    .authDb()
    .collection("session")
    .updateMany({ expiresAt: { $exists: true } }, { $set: { secondFactor: true } });
const signOnPage = async (who: Someone) =>
  page(who, await import("../../app/organisation/[org]/sign-on/page.tsx"), { params: Promise.resolve({ org: "acme" }) });

test("only an admin of the organisation changes how its people sign in, with a code, and every admin is told what and by whom", async () => {
  const { domainAction, providerAction, requireAction, groupsAction, directoryAction } = s.signOnActions;
  const key = (form: FormData) => directoryAction({ key: null, error: null }, form).then(({ error, key }) => (error ? { error } : { ok: key ?? "off" }));
  const oidc = { move: "oidc", issuer: provider.issuer, clientId: CLIENT.id, clientSecret: CLIENT.secret };
  const all: [string, (form: FormData) => Promise<{ ok?: string; error?: string }>, Fields, RegExp][] = [
    ["a provider", providerAction, oidc, /they sign in with OpenID Connect through http:\/\/localhost:3392 from now on/],
    ["a domain", domainAction, { move: "add", domain: "acme.test" }, /the domain acme\.test was added, and isn't proven yet/],
    ["a domain removed", domainAction, { move: "remove", domain: "acme.test" }, /the domain acme\.test was removed/],
    ["who must", requireAction, { required: "no", joinAs: "contributor" }, /nobody has to use its own sign-in, and whoever comes in that way joins as contributor/],
    ["the groups", groupsAction, {}, /its directory fills none of the groups/],
    ["a key", key, { move: "key" }, /a new key was made for its directory/],
    ["the directory off", key, { move: "off" }, /its directory was turned off/],
  ]; // prettier-ignore
  const before = JSON.stringify(await s.signOn.signOnOf("acme"));
  for (const [what, action, fields] of all) {
    assert.match((await send(cat, action, { org: "acme", ...fields, code: cat.code() })).error ?? "", /Only an admin of Acme changes how its people sign in/, what); // prettier-ignore
    assert.match((await send(ann, action, { org: "acme", ...fields })).error ?? "", /Enter the 6-digit code/, what);
  }
  assert.equal(JSON.stringify(await s.signOn.signOnOf("acme")), before);
  for (const [what, action, fields, told] of all) {
    mail.length = 0;
    const said = await send(ann, action, { org: "acme", ...fields, code: ann.code() });
    assert.ok(said.ok, `${what}: ${said.error}`);
    assert.deepEqual(mail.map((one) => one.to).sort(), [ann.email, bob.email], `${what}: each admin is told, and nobody else`);
    for (const { text } of mail) {
      assert.match(text, /ann \(ann@acme\.example\) changed how Acme's people sign in to Anything Factory: /);
      assert.match(text, told);
    }
  }
  assert.doesNotMatch(await signOnPage(cat), /<form/, "whoever isn't one sees it, and has nothing to press");
  assert.match(wordsOf(await signOnPage(cat)), /Only an admin of Acme changes anything here/);
  assert.match(await signOnPage(ann), /<form/);
});

test("an organisation's provider opens its own organisation alone, until someone with a part elsewhere says it may", async () => {
  await setUp();
  const lou = await someone("lou@acme.example");
  await s.changeOrganisation("beta", (o) => void (o.people = { [lou.id]: "admin" }));
  const browser = new Browser();
  assert.equal(errorOf(await through(browser, lou.email)), "link_first");
  assert.equal(await browser.session(), null);
  // A role on a team outside it is a part elsewhere too.
  const mia = await someone("mia@acme.example");
  await s.people.setMembership({ userId: mia.id, name: "Mia", email: mia.email }, "cafe", "member");
  assert.equal(errorOf(await through(new Browser(), mia.email)), "link_first");

  // Lou says it may, from a session opened another way, with a code.
  const { letSignInAction } = await import("../../app/sign-on/actions.ts");
  const link = (who: Someone, more: Fields = {}) => send(who, letSignInAction, { org: "acme", may: "yes", code: who.code(), ...more });
  assert.match((await link(lou, { code: "" })).error ?? "", /Enter the 6-digit code/);
  const itsOwn = { ...lou, headers: await sessionFor(lou.id, { signOn: "acme" }) };
  assert.match(JSON.stringify(await link(itsOwn)), /sign-in/, "not from one the provider opened");
  assert.equal(errorOf(await through(new Browser(), lou.email)), "link_first");
  assert.ok((await link(lou)).ok);
  assert.equal(errorOf(await through(browser, lou.email)), "");
  assert.equal((await browser.session())?.user.id, lou.id);
  // For the provider it had then: another one asks again. And they can take it back.
  await setUp();
  assert.equal(errorOf(await through(new Browser(), lou.email)), "link_first");
  assert.ok((await link(lou)).ok);
  assert.ok((await link(lou, { may: "no" })).ok);
  assert.equal(errorOf(await through(new Browser(), lou.email)), "link_first");
});

test("a session the provider opened ends once its person has a part elsewhere, on the site and over its HTTP", async () => {
  const nan = await someone("nan@acme.example");
  const browser = new Browser();
  assert.equal(errorOf(await through(browser, nan.email)), "");
  await settled();
  assert.equal((await browser.fetch(`${BASE}/api/auth/list-sessions`)).status, 200);
  const its = await sessionFor(nan.id, { signOn: "acme" });
  assert.ok(await viewerOf(its));
  await s.changeOrganisation("beta", (o) => void (o.people[nan.id] = "member"));
  const refused = await browser.fetch(`${BASE}/api/auth/list-sessions`);
  assert.deepEqual([refused.status, /part elsewhere/.test(await refused.text())], [403, true]);
  await assert.rejects(viewerOf(its), /nobody is signed in/);
});

test("a session from it lasts a day, on the site and over its HTTP; one opened another way goes on", async () => {
  const browser = new Browser();
  assert.equal(errorOf(await through(browser, kay.email)), "");
  await settled();
  const its = await sessionFor(kay.id, { signOn: "acme" });
  const own = await sessionFor(kay.id);
  const sessions = s.authDb().collection("session");
  const aged = (hours: number) =>
    sessions.updateMany({ expiresAt: { $exists: true } }, { $set: { createdAt: new Date(Date.now() - hours * 3_600_000), updatedAt: new Date() } });
  await aged(23);
  assert.ok(await viewerOf(its));
  assert.equal((await browser.fetch(`${BASE}/api/auth/list-sessions`)).status, 200);
  await aged(25);
  // Better Auth asks for a fresh session there too, a day old at most: these words are the organisation's.
  assert.match(await (await browser.fetch(`${BASE}/api/auth/list-sessions`)).text(), /Sign in through your organisation again/);
  await assert.rejects(viewerOf(its), /nobody is signed in/);
  assert.ok(await viewerOf(own));
});

test("required, a token stops when its person's sign-in is due, and works again once they've come through; their Mac goes on", async () => {
  const { makeApiToken } = await import("../../server/api-tokens.ts");
  const { handleApi } = await import("../../server/api-v1.ts");
  const token = (await makeApiToken(kay.id, { name: "script", scopes: ["read"], teams: ["shop"], days: 30 })) ?? assert.fail("no token");
  const read = async () => {
    const url = new URL(`${BASE}/api/v1/teams/shop/tasks`);
    const response = await handleApi(new Request(url, { headers: { authorization: `Bearer ${token}`, "x-forwarded-for": "198.51.100.200" } }), url.pathname.split("/").slice(3)); // prettier-ignore
    return { status: response.status, text: await response.text() };
  };
  const machines = await import("../../server/machines.ts");
  const mac = await machineOf(kay);
  await s.authDb().collection("sign_on_people").deleteMany({});
  assert.equal((await read()).status, 200, "until it's required, as ever");
  await s.signOn.changeSignOn("acme", (settings) => void (settings.required = true));
  const refused = await read();
  assert.equal(refused.status, 403);
  assert.match(refused.text, /Acme has its people sign in through it, and whoever this token is for hasn't for a day/);
  assert.ok(await machines.machineByToken(mac, null), "a Mac isn't a person who has gone home");
  assert.equal(errorOf(await through(new Browser(), kay.email)), "");
  assert.equal((await read()).status, 200);
  await s.authDb().collection("sign_on_people").updateMany({}, { $set: { at: new Date(Date.now() - 25 * 3_600_000) } }); // prettier-ignore
  assert.equal((await read()).status, 403, "a day later it's due again");
  await s.signOn.changeSignOn("acme", (settings) => void (settings.required = false));

  // Turned off, or taken out, both stop.
  await s
    .authDb()
    .collection("user")
    .updateOne({ email: kay.email }, { $set: { banned: true } });
  assert.deepEqual([(await read()).status, await machines.machineByToken(mac, null)], [401, null]);
  await s
    .authDb()
    .collection("user")
    .updateOne({ email: kay.email }, { $set: { banned: false } });
  const again = await machineOf(kay);
  assert.ok(await machines.machineByToken(again, null));
  assert.ok((await send(ann, s.organisationActions.personAction, { org: "acme", userId: kay.id, move: "remove" })).ok);
  assert.equal(await machines.machineByToken(again, null), null);
  assert.notEqual((await read()).status, 200);
  await s.changeOrganisation("acme", (o) => void (o.people[kay.id] = "member"));
});

test("one domain is one organisation's, though both prove it at once; and a new key isn't lost to another save", async () => {
  const [mine, theirs] = [await s.signOn.addDomain("acme", "both.example"), await s.signOn.addDomain("beta", "both.example")];
  const both = async () => [[s.signOn.recordOf(mine)], [s.signOn.recordOf(theirs)]];
  const said = await Promise.allSettled([s.signOn.proveDomain("acme", "both.example", both), s.signOn.proveDomain("beta", "both.example", both)]);
  assert.deepEqual(said.map((one) => one.status).sort(), ["fulfilled", "rejected"]);
  assert.match(String((said.find((one) => one.status === "rejected") as PromiseRejectedResult).reason), /another organisation's already/);
  await s.signOn.changeSignOn("acme", (settings) => void (settings.domains = settings.domains.filter((d) => d.domain !== "both.example")));

  for (let round = 0; round < 5; round++) {
    const [key] = await Promise.all([
      s.signOn.newDirectoryKey("acme"),
      ...[1, 2, 3].map((n) => s.signOn.changeSignOn("acme", (settings) => void (settings.groups = { ...settings.groups, [`g${n}`]: `Round ${round}` }))),
    ]);
    const now = await s.signOn.signOnOf("acme");
    assert.equal(now.directory?.digest, s.signOn.directoryDigest(key), `round ${round}`);
    assert.deepEqual(Object.values(now.groups), Array(3).fill(`Round ${round}`));
  }
  await s.signOn.changeSignOn("acme", (settings) => void ((settings.groups = {}), (settings.directory = null)));
});

test("an account a stranger made with someone's address has no password of the stranger's once its owner is let in", async () => {
  const password = "the-strangers-password-1";
  const context = await s.auth().$context;
  const made = async (email: string) => {
    await s.auth().api.createUser({ body: { email, password, name: "Vic?", role: "user" } });
    assert.ok(await context.internalAdapter.findCredentialAccount((await account(email)).id));
  };
  const gone = async (email: string) => {
    const { id, emailVerified } = await account(email);
    assert.equal(await context.internalAdapter.findCredentialAccount(id), null, email);
    await assert.rejects(s.auth().api.signInEmail({ body: { email, password } }), email);
    return emailVerified;
  };
  // Through the organisation's sign-in; by its directory; and by an admin who adds them by their address.
  await made("vic@acme.example");
  assert.equal(errorOf(await through(new Browser(), "vic@acme.example")), "");
  assert.equal(await gone("vic@acme.example"), true);
  await made("wes@acme.example");
  const key = await s.signOn.newDirectoryKey("acme");
  assert.equal((await scim(key, "POST", "/Users", scimPerson("wes@acme.example", "Wes"))).status, 201);
  assert.equal(await gone("wes@acme.example"), true);
  await made("xia@acme.example");
  assert.ok(
    (await send(ann, s.organisationActions.personAction, { org: "acme", move: "add", email: "xia@acme.example", name: "Xia", role: "member" })).ok
  );
  assert.equal(await gone("xia@acme.example"), false, "an admin's word doesn't confirm an address");
  // One whose owner confirmed it keeps its own.
  assert.equal(errorOf(await through(new Browser(), kay.email)), "");
  assert.ok(await context.internalAdapter.findCredentialAccount(kay.id));
});

test("someone its directory turned off comes in no way; one whose domain it lost since isn't its to turn off", async () => {
  const key = await s.signOn.newDirectoryKey("acme");
  const off = { schemas: [SCIM.patch], Operations: [{ op: "replace", path: "active", value: false }] };
  const zed = await scim(key, "POST", "/Users", scimPerson("zed@acme.example", "Zed"));
  await scim(key, "PATCH", `/Users/${String(zed.body["id"])}`, off);
  assert.equal((await account("zed@acme.example")).banned, true);
  const browser = new Browser();
  assert.equal(errorOf(await through(browser, "zed@acme.example")), "left_the_directory");
  assert.equal(await browser.session(), null);

  const yan = await scim(key, "POST", "/Users", scimPerson("yan@acme.example", "Yan"));
  const { id } = await account("yan@acme.example");
  await s.people.setMembership({ userId: id, name: "Yan", email: "yan@acme.example" }, "shop", "member");
  const domains = (await s.signOn.signOnOf("acme")).domains;
  await s.signOn.changeSignOn("acme", (settings) => void ((settings.domains = []), (settings.provider = null)));
  for (const [method, body] of [["PATCH", off], ["DELETE", undefined]] as const) await scim(key, method, `/Users/${String(yan.body["id"])}`, body); // prettier-ignore
  assert.notEqual((await account("yan@acme.example")).banned, true, "their account goes on");
  assert.equal((await acme()).people[id], undefined, "but they're out of it, which is its to say");
  assert.deepEqual(await s.people.memberships({ team: "shop", userId: id }), [], "and off its teams");
  await s.signOn.changeSignOn("acme", (settings) => void (settings.domains = domains));
  await setUp();
});

test("a directory changes the address of an account that's the organisation's alone, never of one with a part elsewhere", async () => {
  const key = await s.signOn.newDirectoryKey("acme");
  const made = await scim(key, "POST", "/Users", scimPerson("sue@acme.example", "Sue"));
  const { id } = await account("sue@acme.example");
  const to = (email: string) => scim(key, "PUT", `/Users/${String(made.body["id"])}`, { ...scimPerson(email, "Sue"), active: true });
  assert.equal((await to("susan@acme.example")).status, 200);
  assert.equal((await account("susan@acme.example")).id, id);

  // Whoever has the mail of the new address could open all of it.
  await s.changeOrganisation("beta", (o) => void (o.people[id] = "admin"));
  const refused = await to("mallory@acme.example");
  assert.equal(refused.status, 409);
  assert.match(JSON.stringify(refused.body), /susan@acme\.example has a part elsewhere here/);
  assert.equal(await account("mallory@acme.example"), undefined);
  assert.equal((await account("susan@acme.example")).id, id);
  // Anything else of theirs goes on as it did.
  assert.equal((await scim(key, "PUT", `/Users/${String(made.body["id"])}`, { ...scimPerson("susan@acme.example", "Susan"), active: true })).status, 200);
  // Nor of whoever has come to run the installation.
  await s.changeOrganisation("beta", (o) => void delete o.people[id]);
  await (await s.auth().$context).internalAdapter.updateUser(id, { role: "admin" });
  assert.equal((await to("mallory@acme.example")).status, 409);
  await (await s.auth().$context).internalAdapter.updateUser(id, { role: "user" });
  assert.equal((await to("sue@acme.example")).status, 200);
});

test("a directory that takes away the last to hold a right leaves it nobody's, and the admins are told", async () => {
  const key = await s.signOn.newDirectoryKey("acme");
  const uma = await scim(key, "POST", "/Users", scimPerson("uma@acme.example", "Uma"));
  const { id } = await account("uma@acme.example");
  await s.changeOrganisation("acme", (o) => {
    o.people[id] = "member";
    o.rights = { allow: { people: [id], groups: [], two: false, since: "" } };
  });
  mail.length = 0;
  assert.equal((await scim(key, "DELETE", `/Users/${String(uma.body["id"])}`)).status, 204);
  const { holds } = await import("../../server/access.ts");
  const { shut } = await import("../../../lib/tasks/organisation.ts");
  const o = await acme();
  assert.deepEqual([o.rights["allow"]?.people, shut(o, "allow")], [[], true]);
  for (const who of [ann, bob, op]) assert.ok(!holds(await viewerOf(who), "allow", "shop"), who.email);
  assert.deepEqual(
    mail.map((one) => [one.to, one.subject]).sort(),
    [ann, bob].map((who) => [who.email, "Acme has too few people left to allow a commit"])
  );
  await s.changeOrganisation("acme", (draft) => void (draft.rights = {}));
});

test("a role whoever joins gets isn't removed under them; one that's gone gives nobody another, and the page says so", async () => {
  const { roleAction } = s.accessActions;
  const role = (fields: Fields) => send(ann, roleAction, { org: "acme", role: "guests", code: ann.code(), ...fields });
  assert.ok((await role({ move: "make", name: "Guests", ability: ["team:overview"] })).ok);
  await s.signOn.changeSignOn("acme", (settings) => void (settings.joinAs = "guests"));
  assert.match((await role({ move: "remove" })).error ?? "", /gets the role Guests: choose another on the Sign-on page first/);
  assert.ok((await acme()).roles["guests"]);
  assert.doesNotMatch(await signOnPage(ann), /Nobody new joins/);
  const key = await s.signOn.newDirectoryKey("acme");
  assert.equal((await scim(key, "POST", "/Users", scimPerson("gil@acme.example", "Gil"))).status, 201);
  assert.equal((await acme()).people[(await account("gil@acme.example")).id], "guests");

  // Removed before that was refused.
  await s.changeOrganisation("acme", (o) => {
    delete o.people[Object.keys(o.people).find((id) => o.people[id] === "guests") ?? ""];
    delete o.roles["guests"];
  });
  assert.match(
    wordsOf(await signOnPage(ann)),
    /Nobody new joins Acme now: whoever came in was to get the role guests, which isn't there any more\. Choose another below/
  );
  assert.match(wordsOf(await signOnPage(cat)), /Its admin has to choose another/);
  assert.equal((await scim(key, "POST", "/Users", scimPerson("hal@acme.example", "Hal"))).status, 201, "the directory goes on");
  assert.equal(errorOf(await through(new Browser(), "ida@acme.example")), "");
  for (const email of ["hal@acme.example", "ida@acme.example"]) assert.equal((await acme()).people[(await account(email)).id], undefined, email);
  await s.signOn.changeSignOn("acme", (settings) => void (settings.joinAs = "contributor"));
  assert.doesNotMatch(await signOnPage(ann), /Nobody new joins/);
  assert.equal(errorOf(await through(new Browser(), "ida@acme.example")), "");
  assert.equal((await acme()).people[(await account("ida@acme.example")).id], "contributor");
});

test("the client's secret is sealed where it's stored, read as it was where it's used, and one from before is still read", async () => {
  await setUp();
  const providers = s.authDb().collection("ssoProvider");
  const stored = JSON.stringify(await providers.find({}).toArray());
  assert.ok(!stored.includes(CLIENT.secret));
  assert.match(stored, /"oidcConfig":"sealed:/);
  assert.equal(errorOf(await through(new Browser(), kay.email)), "");
  const adapter = (await s.auth().$context).adapter;
  const read = await adapter.findOne<{ oidcConfig: string }>({ model: "ssoProvider", where: [{ field: "providerId", value: "org-acme" }] });
  assert.equal((JSON.parse(read?.oidcConfig ?? "{}") as { clientSecret?: string }).clientSecret, CLIENT.secret);
  await providers.updateOne({ providerId: "org-acme" }, { $set: { oidcConfig: read?.oidcConfig } });
  assert.equal(errorOf(await through(new Browser(), kay.email)), "");
});
