// An organisation's own sign-in and its directory, over the real Better Auth (server/auth.ts with its SSO and SCIM
// add-ons), the real Mongo adapter and a throwaway MongoDB, with an identity provider the tests run themselves
// (tests/identity-provider.ts): who it can sign in, whom it never can, and what a directory's word does.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import { auth } from "../../server/auth.ts";
import { createAdmin, type NewAdmin } from "../../server/bootstrap.ts";
import { authDb, closeMongo } from "../../server/db.ts";
import { changeOrganisation, createOrganisation, organisationsNow } from "../../server/organisations.ts";
import {
  addDomain,
  changeSignOn,
  newDirectoryKey,
  proveDomain,
  provenDomains,
  RECORD,
  recordOf,
  requiringNow,
  signOnDue,
  signOnOf,
} from "../../server/sign-on.ts";
import { ourAddresses, setProvider, syncProvider } from "../../server/sign-on-provider.ts";
import { totpCode } from "../../server/totp.ts";
import { BASE, Browser, errorOf, scim, SCIM, scimPerson, start, startUrl, through as goThrough } from "../browser.ts";
import { CLIENT, openidProvider, type Provider, samlAnswer, samlAsk, samlKeys, type SamlKeys } from "../identity-provider.ts";

const PORT = 3391;
let database: MongoMemoryReplSet;
let provider: Provider;
let keys: SamlKeys;
let operator: NewAdmin;
let operatorHeaders: Headers;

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
    BETTER_AUTH_URL: BASE,
    BETTER_AUTH_TELEMETRY: "0",
    MAIL_LOG: "1",
    SIGN_ON_ORIGINS: `http://localhost:${PORT}`,
  });
  mock.method(console, "info", () => {});
  mock.method(console, "error", () => {});
  mock.method(console, "warn", () => {});
  provider = await openidProvider(PORT, { "ann@acme.example": "Ann Acme" });
  keys = samlKeys();
  operator = await createAdmin({ email: "operator@acme.example", name: "Olive Operator" });
  operatorHeaders = await signedIn(operator);
  await createOrganisation("acme", "Acme");
  await createOrganisation("rival", "Rival");
});
after(async () => {
  mock.restoreAll();
  await provider?.close();
  await closeMongo();
  await database.stop();
});

const through = (browser: Browser, email: string, as = email): Promise<Response> => goThrough(browser, provider, email, as);

// The admin's session, as the page's server action passes it on.
async function signedIn(admin: NewAdmin): Promise<Headers> {
  const cookies = (headers: Headers): string =>
    headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
  const first = await auth().api.signInEmail({ body: { email: admin.email, password: admin.password }, returnHeaders: true });
  const second = await auth().api.verifyTOTP({
    body: { code: totpCode(admin.totpURI, Date.now() + 30_000) },
    headers: new Headers({ cookie: cookies(first.headers) }),
    returnHeaders: true,
  });
  return new Headers({ cookie: cookies(second.headers) });
}

test("a domain is an organisation's once its DNS says so, and no other organisation's after", async () => {
  await assert.rejects(addDomain("acme", "not a domain"), /A domain, as in the addresses/);
  const { token } = await addDomain("acme", "@Acme.example");
  assert.deepEqual(provenDomains(await signOnOf("acme")), []);
  const asked: string[] = [];
  const says = (record: string) => async (name: string) => (asked.push(name), [[record.slice(0, 9), record.slice(9)]]);
  await assert.rejects(proveDomain("acme", "acme.example", says("something else")), /no such record at _anything-factory\.acme\.example/);
  await assert.rejects(
    proveDomain("acme", "acme.example", () => Promise.reject(new Error("ENOTFOUND"))),
    /no such record/
  );
  await proveDomain("acme", "acme.example", says(recordOf({ token })));
  assert.deepEqual([...new Set(asked)], [`${RECORD}.acme.example`]);
  assert.deepEqual(provenDomains(await signOnOf("acme")), ["acme.example"]);
  await addDomain("rival", "acme.example");
  const theirs = (await signOnOf("rival")).domains[0]!;
  await assert.rejects(proveDomain("rival", "acme.example", says(recordOf(theirs))), /another organisation's already/);
});

test("OpenID Connect: it's read from the provider, and signs in the people of its domains alone", async () => {
  await assert.rejects(
    setProvider("acme", { kind: "oidc", issuer: "http://127.0.0.1:1", clientId: "x", clientSecret: "y" }, operatorHeaders),
    /starts with https/
  );
  await assert.rejects(
    setProvider("acme", { kind: "oidc", issuer: "https://127.0.0.1:1", clientId: "x", clientSecret: "y" }, operatorHeaders),
    /didn't say how to sign in/,
    "an address on this network isn't reached unless the server is told it may be"
  );
  await changeSignOn("acme", (s) => (s.joinAs = "contributor"));
  await setProvider("acme", { kind: "oidc", issuer: provider.issuer, clientId: CLIENT.id, clientSecret: CLIENT.secret }, operatorHeaders);

  const ann = new Browser();
  const back = await through(ann, "ann@acme.example");
  assert.equal(back.status, 302);
  assert.equal(errorOf(back), "");
  const session = await ann.session();
  assert.deepEqual([session?.user.email, session?.session.signOn, session?.session.secondFactor], ["ann@acme.example", "acme", false]);
  const [acme] = await organisationsNow();
  assert.equal(acme?.people[session!.user.id], "contributor", "and they join it with the role it says");

  // Nobody of another domain, whatever the provider says; and never the operator, whose address is in this one.
  const outside = new Browser();
  assert.equal(errorOf(await through(outside, "ann@acme.example", "boss@rival.example")), "not_this_domain");
  assert.equal(await outside.session(), null);
  assert.equal(await authDb().collection("user").countDocuments({ email: "boss@rival.example" }), 0);
  assert.equal(errorOf(await through(outside, "operator@acme.example")), "operator_account");
  assert.equal(await outside.session(), null);
  assert.equal((await start(outside, "someone@elsewhere.example")).status, 404);
});

test("an account someone had already is the one they come in to, and a code is asked for as ever", async () => {
  const { user } = await auth().api.createUser({ body: { email: "bea@acme.example", name: "Bea Before", role: "user" } });
  const bea = new Browser();
  assert.equal(errorOf(await through(bea, "bea@acme.example")), "");
  const session = await bea.session();
  assert.equal(session?.user.id, user.id);
  assert.equal(session?.session.secondFactor, false);
});

test("required, it's the only way in for its domains, and the operator's stays as it was", async () => {
  await assert.rejects(
    changeSignOn("rival", (s) => (s.required = true)),
    /stop requiring that first/
  );
  await changeSignOn("acme", (s) => (s.required = true));
  const among = await requiringNow();
  const due = (email: string, via: string | null, admin = false) => signOnDue({ email, admin }, via, among)?.id ?? null;
  assert.equal(due("cy@acme.example", null), "acme");
  assert.equal(due("cy@acme.example", "rival"), "acme", "another's sign-in isn't this one's");
  assert.equal(due("cy@acme.example", "acme"), null);
  assert.equal(due("cy@elsewhere.example", null), null);
  assert.equal(due("operator@acme.example", null, true), null, "the break-glass account");
  await assert.rejects(
    changeSignOn("acme", (s) => (s.provider = null)),
    /stop requiring that first/
  );
  // Over HTTP too: a session that began another way does nothing but go through it.
  const { internalAdapter } = await auth().$context;
  const cy = await internalAdapter.createUser({ email: "cy@acme.example", name: "Cy", emailVerified: true, ipCheck: false }, { method: "admin" });
  const plain = await internalAdapter.createSession(cy.id);
  const browser = new Browser();
  const cookie = (await auth().$context).authCookies.sessionToken.name;
  const { makeSignature } = await import("better-auth/crypto");
  browser.cookies.set(cookie, encodeURIComponent(`${plain.token}.${await makeSignature(plain.token, process.env.BETTER_AUTH_SECRET ?? "")}`));
  const refused = await browser.fetch(`${BASE}/api/auth/list-sessions`);
  assert.equal(refused.status, 403);
  assert.match(await refused.text(), /Sign in through your organisation first/);
  assert.equal(errorOf(await through(browser, "cy@acme.example")), "");
  assert.equal((await browser.fetch(`${BASE}/api/auth/list-sessions`)).status, 200);
  await changeSignOn("acme", (s) => (s.required = false));
});

test("SAML: an assertion the provider signed signs its person in, once; altered, old, for another, or unsigned, nobody", async () => {
  const at = ourAddresses("acme");
  const issuer = "https://idp.acme.example/saml";
  const other = samlKeys();
  await assert.rejects(
    setProvider("acme", { kind: "saml", issuer, entryPoint: "https://idp.acme.example/sign-in", certificate: "nonsense" }, operatorHeaders),
    /isn't a certificate/
  );
  await setProvider("acme", { kind: "saml", issuer, entryPoint: "https://idp.acme.example/sign-in", certificate: keys.certificate }, operatorHeaders);
  const answer = async (
    change: Partial<Parameters<typeof samlAnswer>[1]> & { by?: SamlKeys; alter?: (xml: string) => string } = {},
    browser = new Browser()
  ): Promise<{ browser: Browser; back: Response; sent: Record<string, string> }> => {
    const ask = samlAsk(await startUrl(browser, "sam@acme.example"));
    const { by = keys, alter, ...rest } = change;
    let made = samlAnswer(by, { issuer, audience: at.entity, recipient: at.saml, inResponseTo: ask.id, email: "sam@acme.example", ...rest });
    if (alter) made = Buffer.from(alter(Buffer.from(made, "base64").toString())).toString("base64");
    const sent = { SAMLResponse: made, RelayState: ask.relayState };
    // As a provider's page posts it: from its own origin, across sites.
    return { browser, sent, back: await browser.fetch(at.saml, { form: sent, origin: "https://idp.acme.example" }) };
  };
  const good = await answer();
  assert.equal(good.back.status, 302, await good.back.clone().text());
  assert.equal(errorOf(good.back), "");
  const session = await good.browser.session();
  assert.deepEqual([session?.user.email, session?.session.signOn], ["sam@acme.example", "acme"]);

  const nobody = async (what: string, made: { browser: Browser; back: Response }): Promise<void> => {
    assert.ok(errorOf(made.back) || made.back.status >= 400, `${what}: ${made.back.status} ${made.back.headers.get("location")}`);
    assert.equal(await made.browser.session(), null, what);
  };
  const again = new Browser();
  await nobody("the same answer again", { browser: again, back: await again.fetch(at.saml, { form: good.sent, origin: "https://idp.acme.example" }) });
  await nobody("another's key", await answer({ by: other }));
  await nobody("the address changed after signing", await answer({ alter: (xml) => xml.replaceAll("sam@acme.example", "ann@acme.example") }));
  await nobody("no signature", await answer({ alter: (xml) => xml.replace(/<ds:Signature[\s\S]*<\/ds:Signature>/, "") }));
  // The signed assertion kept whole, and one of the attacker's beside it for the site to read instead (either way round).
  const forged = (xml: string): { signed: string; own: string } => {
    const signed = /<saml:Assertion[\s\S]*<\/saml:Assertion>/.exec(xml)?.[0] ?? "";
    const own = signed
      .replace(/<ds:Signature[\s\S]*<\/ds:Signature>/, "")
      .replace(/ ID="[^"]+"/, ' ID="_forged"')
      .replaceAll("sam@acme.example", "ann@acme.example");
    return { signed, own };
  };
  const wrap = (put: (parts: { signed: string; own: string }) => string) => (xml: string) => xml.replace(forged(xml).signed, put(forged(xml)));
  await nobody("a forged assertion before the signed one", await answer({ alter: wrap(({ signed, own }) => own + signed) }));
  await nobody("a forged assertion after the signed one", await answer({ alter: wrap(({ signed, own }) => signed + own) }));
  await nobody(
    "the signed one tucked inside a forged one",
    await answer({ alter: wrap(({ signed, own }) => own.replace("</saml:Assertion>", `<saml:Advice>${signed}</saml:Advice></saml:Assertion>`)) })
  );
  await nobody(
    "the signed one tucked away in an extension",
    await answer({ alter: wrap(({ signed, own }) => `<samlp:Extensions>${signed}</samlp:Extensions>${own}`) })
  );
  await nobody("an hour old", await answer({ at: new Date(Date.now() - 3_600_000) }));
  await nobody("for another site", await answer({ audience: "https://elsewhere.example" }));
  await nobody("sent elsewhere", await answer({ recipient: "https://elsewhere.example/acs" }));
  await nobody("signed with SHA-1", await answer({ algorithm: "sha1" }));
  await nobody("answering nothing we asked", await answer({ inResponseTo: "_nothing" }));
  await nobody("the operator's address", await answer({ email: "operator@acme.example" }));
  await nobody("an address of another domain", await answer({ email: "boss@rival.example" }));
});

test("its setting-up endpoints aren't served, and what's left says nothing", async () => {
  const browser = new Browser();
  for (const path of ["register", "update-provider", "delete-provider", "request-domain-verification", "verify-domain"])
    assert.equal(
      (await browser.fetch(`${BASE}/api/auth/sso/${path}`, { json: { providerId: "org-acme", issuer: "https://x.example", domain: "x.example" } })).status,
      403,
      path
    );
  for (const path of ["providers", "get-provider?providerId=org-acme"])
    assert.equal((await browser.fetch(`${BASE}/api/auth/sso/${path}`)).status, 403, path);
  const metadata = await (await browser.fetch(ourAddresses("acme").entity)).text();
  assert.match(metadata, /AssertionConsumerService/);
  assert.doesNotMatch(metadata, /idp\.acme\.example/);
});

// --- The directory ----------------------------------------------------------------------------------------------------

const person = scimPerson;
const PATCH = SCIM.patch;
const GROUP = SCIM.group;
test("a directory says who the people are: someone it turns off is out everywhere at once, and back when it says so", async () => {
  const key = await newDirectoryKey("acme");
  assert.equal((await scim(null, "GET", "/Users")).status, 401);
  assert.equal((await scim("a6gd_wrong", "GET", "/Users")).status, 401);
  assert.ok(!JSON.stringify(await authDb().collection("sign_on").find({}).toArray()).includes(key), "only its digest is kept");

  const made = await scim(key, "POST", "/Users", person("dee@acme.example", "Dee Directory"));
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const { internalAdapter } = await auth().$context;
  const dee = (await internalAdapter.findUserByEmail("dee@acme.example"))!.user as unknown as { id: string; banned?: boolean };
  const acme = async () => (await organisationsNow()).find((o) => o.id === "acme")!;
  assert.equal((await acme()).people[dee.id], "contributor");

  // Signed in two ways, on two machines.
  await internalAdapter.createSession(dee.id);
  await internalAdapter.createSession(dee.id);
  const sessions = () =>
    authDb()
      .collection("session")
      .countDocuments({ token: { $exists: true } });
  const before = await sessions();
  const off = await scim(key, "PATCH", `/Users/${String(made.body["id"])}`, {
    schemas: [PATCH],
    Operations: [{ op: "replace", path: "active", value: false }],
  });
  assert.ok(off.status === 200 || off.status === 204, JSON.stringify(off.body));
  assert.equal(await sessions(), before - 2, "both of theirs ended as the directory said it");
  assert.equal((await acme()).people[dee.id], undefined);
  const banned = (await internalAdapter.findUserByEmail("dee@acme.example"))!.user as unknown as { banned?: boolean; banReason?: string };
  assert.deepEqual([banned.banned, banned.banReason], [true, "directory"]);
  await assert.rejects(async () => {
    const made = await internalAdapter.createSession(dee.id);
    if (!made) throw new Error("no session");
  }, "no way in makes them a session");
  const event = await authDb().collection("audit").findOne({ action: "person.banned" });
  assert.deepEqual([event?.["target"], event?.["organisation"]], ["dee@acme.example", "acme"]);

  await scim(key, "PATCH", `/Users/${String(made.body["id"])}`, { schemas: [PATCH], Operations: [{ op: "replace", path: "active", value: true }] });
  assert.equal(((await internalAdapter.findUserByEmail("dee@acme.example"))!.user as { banned?: boolean }).banned, false);
  assert.equal((await acme()).people[dee.id], "contributor");
  // An admin's own ban isn't the directory's to lift.
  await internalAdapter.updateUser(dee.id, { banned: true, banReason: "asked to leave" });
  for (const value of [false, true])
    await scim(key, "PATCH", `/Users/${String(made.body["id"])}`, { schemas: [PATCH], Operations: [{ op: "replace", path: "active", value }] });
  assert.equal(((await internalAdapter.findUserByEmail("dee@acme.example"))!.user as { banned?: boolean }).banned, true);
  await internalAdapter.updateUser(dee.id, { banned: false, banReason: null });

  assert.equal((await scim(key, "DELETE", `/Users/${String(made.body["id"])}`)).status, 204);
  assert.equal(
    ((await internalAdapter.findUserByEmail("dee@acme.example"))!.user as { banned?: boolean }).banned,
    true,
    "deleted there, they're out here"
  );
});

test("a directory reaches its own domains alone, and never the operator", async () => {
  const key = await newDirectoryKey("acme");
  const outside = await scim(key, "POST", "/Users", person("someone@rival.example", "Someone Else"));
  assert.equal(outside.status, 400);
  assert.match(JSON.stringify(outside.body), /isn't in a domain this organisation has proven/);
  assert.equal(await authDb().collection("user").countDocuments({ email: "someone@rival.example" }), 0);
  const theirs = await scim(key, "POST", "/Users", person("operator@acme.example", "Olive"));
  assert.equal(theirs.status, 409);
  assert.match(JSON.stringify(theirs.body), /no directory manages it/);
  // Nor can it move someone of its own to an address that isn't.
  const eve = await scim(key, "POST", "/Users", person("eve@acme.example", "Eve"));
  assert.equal(eve.status, 201);
  const moved = await scim(key, "PUT", `/Users/${String(eve.body["id"])}`, person("ceo@rival.example", "Eve"));
  assert.equal(moved.status, 400, JSON.stringify(moved.body));
  assert.equal(await authDb().collection("user").countDocuments({ email: "ceo@rival.example" }), 0);
  assert.equal(await authDb().collection("user").countDocuments({ email: "eve@acme.example" }), 1);
  // The key made before this one stopped with it; a rival's key sees none of these.
  const newer = await newDirectoryKey("acme");
  assert.equal((await scim(key, "GET", "/Users")).status, 401);
  assert.equal(((await scim(newer, "GET", "/Users")).body["Resources"] as unknown[]).length, 1);
  const rival = await newDirectoryKey("rival");
  assert.equal(((await scim(rival, "GET", "/Users")).body["Resources"] as unknown[]).length, 0);
  assert.equal((await scim(rival, "GET", `/Users/${String(eve.body["id"])}`)).status, 404);
});

test("the directory's groups fill the organisation's own that are named for them, and no others", async () => {
  const key = await newDirectoryKey("acme");
  await changeOrganisation("acme", (o) => {
    for (const id of ["release", "design"]) o.groups[id] = { name: id, people: [], teams: [], role: null, budget: null };
  });
  await changeSignOn("acme", (s) => (s.groups = { release: "Release Managers" }));
  const flo = await scim(key, "POST", "/Users", person("flo@acme.example", "Flo"));
  const { internalAdapter } = await auth().$context;
  const id = (await internalAdapter.findUserByEmail("flo@acme.example"))!.user.id;
  const members = [{ value: String(flo.body["id"]) }];
  const release = await scim(key, "POST", "/Groups", { schemas: [GROUP], displayName: "release managers", externalId: "g1", members });
  assert.equal(release.status, 201, JSON.stringify(release.body));
  await scim(key, "POST", "/Groups", { schemas: [GROUP], displayName: "design", externalId: "g2", members });
  const groups = async () => (await organisationsNow()).find((o) => o.id === "acme")!.groups;
  assert.deepEqual([(await groups())["release"]?.people, (await groups())["design"]?.people], [[id], []]);
  await scim(key, "PATCH", `/Groups/${String(release.body["id"])}`, {
    schemas: [PATCH],
    Operations: [{ op: "remove", path: `members[value eq "${String(flo.body["id"])}"]` }],
  });
  assert.deepEqual((await groups())["release"]?.people, []);
  // Someone who was the last to hold a right by name still leaves.
  await changeOrganisation("acme", (o) => {
    o.rights = { allow: { people: [id], groups: [], two: false, since: "" } };
  });
  assert.equal((await scim(key, "DELETE", `/Users/${String(flo.body["id"])}`)).status, 204);
  assert.equal(((await internalAdapter.findUserByEmail("flo@acme.example"))!.user as { banned?: boolean }).banned, true);
  await syncProvider("acme");
});
