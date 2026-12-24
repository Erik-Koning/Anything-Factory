// The HTTP API (server/api-v1.ts), over the real code and a throwaway MongoDB replica set of one on this machine: a
// token does what it says, on its teams, while its person still may, and nothing else.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import { newTask, OPERATOR } from "../../../lib/tasks/model.ts";
import type { Scope } from "../../../lib/connect/tokens.ts";
import { makeApiToken, revokeApiToken, tokensOf } from "../../server/api-tokens.ts";
import { LIMITS } from "../../server/access.ts";
import { CALLS, handleApi } from "../../server/api-v1.ts";
import { listAudit } from "../../server/audit.ts";
import { auth } from "../../server/auth.ts";
import { createAdmin } from "../../server/bootstrap.ts";
import { authDb, closeMongo } from "../../server/db.ts";
import { storeFor } from "../../server/factory.ts";
import { changeOrganisation, createOrganisation, moveTeam } from "../../server/organisations.ts";
import { setMembership } from "../../server/people.ts";
import { trailOf, trailWritten } from "../../server/trail.ts";
import { trailEvent } from "../../../lib/tasks/trail.ts";

let database: MongoMemoryReplSet;
let admin = "";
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
  const approval = { mode: "operator", maxSize: "M", findings: "planner" } as const;
  for (const name of ["shop", "cafe"])
    await storeFor(name).publish({ name, title: name === "shop" ? "Shop" : "Cafe", mode: "finish", approval, roles: ["planner"], branch: "main", factory: "0.9.0", publishedAt: "2026-12-01T00:00:00.000Z" }); // prettier-ignore
  const { email } = await createAdmin({ email: "admin@example.com" });
  admin = (await (await auth().$context).internalAdapter.findUserByEmail(email))?.user.id ?? "";
  assert.ok(admin);
});
after(async () => {
  mock.restoreAll();
  await closeMongo();
  await database.stop();
});

const tokenFor = async (scopes: Scope[], { userId = admin, teams = ["shop"], days = 30, now = new Date() } = {}): Promise<string> => {
  const token = await makeApiToken(userId, { name: `${scopes.join("+")} ${teams.join("+")}`, scopes, teams, days }, now);
  assert.ok(token);
  return token;
};
async function api(token: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const url = new URL(`http://localhost:3100/api/v1${path}`);
  const request = new Request(url, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), "x-forwarded-for": "198.51.100.7", ...headers }, // prettier-ignore
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  const response = await handleApi(request, url.pathname.split("/").slice(3).map(decodeURIComponent));
  return { status: response.status, headers: response.headers, json: (await response.json()) as Record<string, any> };
}

test("a token reads how its teams are, and says when the database is what's down", async () => {
  const token = await tokenFor(["read"], { teams: ["shop"] });
  const now = new Date().toISOString();
  await storeFor("shop").report({ state: "active", planner: "running", members: {}, at: now });
  const well = await api(token, "GET", "/status");
  assert.equal(well.status, 200);
  assert.deepEqual([well.json["status"], well.json["parts"].map((p: { name: string }) => p.name)], ["ok", ["The site's database", "shop"]]);
  await storeFor("shop").report({ state: "active", planner: "running", members: {}, at: "2026-12-01T00:00:00.000Z" });
  const quiet = await api(token, "GET", "/status");
  assert.equal(quiet.status, 503);
  assert.deepEqual(quiet.json["parts"][1], { kind: "team", name: "shop", state: "down", says: "No machine runs it: its lead stopped reporting.", since: "2026-12-01T00:00:00.000Z" }); // prettier-ignore
  assert.equal((await api(null, "GET", "/status")).status, 401);
  assert.equal((await api(token, "POST", "/status", {})).status, 405);
  assert.ok((await api(null, "GET", "/openapi.json")).json["paths"]["/status"]);
});

test("a token reads its own teams, and no other", async () => {
  const token = await tokenFor(["read"]);
  await storeFor("shop").tasks.create(newTask({ team: "shop", title: "Add export", kind: "feature", status: "approved", by: "planner" }));
  assert.deepEqual((await api(token, "GET", "/teams")).json, { teams: [{ name: "shop", title: "Shop" }] });
  const state = await api(token, "GET", "/teams/shop");
  assert.deepEqual([state.status, state.json["title"], state.json["tasks"], state.json["pause"]], [200, "Shop", { approved: 1 }, null]);
  assert.equal(state.headers.get("cache-control"), "no-store");
  assert.equal(state.headers.get("set-cookie"), null);
  const listed = await api(token, "GET", "/teams/shop/tasks?status=approved&limit=5");
  assert.deepEqual([listed.json["total"], listed.json["tasks"][0].title], [1, "Add export"]);
  assert.equal((await api(token, "GET", "/teams/shop/tasks?status=lost")).json["error"], `"status" is one of ${["triage", "proposed", "researching", "approved", "building", "review", "done", "blocked", "question", "rejected"].join(", ")}.`); // prettier-ignore
  assert.deepEqual((await api(token, "GET", "/teams/cafe")).json, { error: "This token reaches no such team." });
  assert.equal((await api(token, "GET", "/teams/cafe")).status, 404);
  assert.deepEqual((await api(token, "GET", "/teams/shop/tasks/99")).json, { error: "There's no task #99." });
  assert.equal((await api(token, "DELETE", "/teams/shop")).status, 405);
  assert.equal((await api(token, "GET", "/teams/shop/budget")).status, 404);
});

test("a token without the scope is refused, and nothing is written", async () => {
  const token = await tokenFor(["read"]);
  for (const [path, body, scope] of [
    ["/teams/shop/requests", { title: "x" }, "requests"],
    ["/teams/shop/pause", {}, "control"],
    ["/teams/shop/resume", {}, "control"],
    ["/teams/shop/questions/1/answer", { seen: "x", text: "yes" }, "answers"],
  ] as const) {
    const refused = await api(token, "POST", path, body);
    assert.deepEqual([refused.status, refused.json], [403, { error: `This token has no "${scope}" scope.` }], path);
    assert.match(refused.headers.get("www-authenticate") ?? "", /insufficient_scope/);
  }
  assert.equal((await storeFor("shop").requests.all()).length, 0);
  assert.equal((await storeFor("shop").controls.all()).length, 0);
});

test("no token, a made-up one, a revoked one and an expired one are refused, and a session's cookie counts for nothing", async () => {
  for (const [token, headers] of [
    [null, {}],
    [null, { cookie: "better-auth.session_token=anything" }],
    [`a6gt_${"A".repeat(43)}`, {}],
  ] as const)
    assert.equal((await api(token, "GET", "/teams/shop", undefined, headers)).status, 401);
  const token = await tokenFor(["read"]);
  const { id } = (await tokensOf(admin))[0] ?? { id: "" };
  assert.equal(await revokeApiToken("somebody-else", id), null, "only one's own");
  assert.equal((await api(token, "GET", "/teams/shop")).status, 200);
  assert.ok(await revokeApiToken(admin, id));
  const gone = await api(token, "GET", "/teams/shop");
  assert.deepEqual([gone.status, gone.json], [401, { error: "This token isn't one of ours, or it was revoked or has expired." }]);
  const old = await tokenFor(["read"], { days: 1, now: new Date(Date.now() - 86_400_001) });
  assert.equal((await api(old, "GET", "/teams/shop")).status, 401);
  const stored = JSON.stringify(await authDb().collection("api_tokens").find({}).toArray());
  assert.ok(!stored.includes("a6gt_"), "only hashes are kept");
  assert.equal((await listAudit({ action: "api-token.refused" })).length, 1, "recorded once for the address");
});

test("it adds a request, answers what was read, pauses and resumes, as its person, each in the audit log", async () => {
  const token = await tokenFor(["read", "requests", "answers", "control"]);
  const added = await api(token, "POST", "/teams/shop/requests", { title: "A dark theme", body: "For evenings." });
  assert.deepEqual([added.status, added.json["title"], added.json["status"]], [201, "A dark theme", "new"]);
  const store = storeFor("shop");
  const from = (await store.stakeholders.all()).find((s) => s.id === added.json["from"]);
  assert.equal(from?.userId, admin);
  assert.equal((await api(token, "POST", "/teams/shop/requests", { title: "x", status: "accepted" })).json["error"], 'There\'s no "status" here.');
  assert.equal((await api(token, "POST", "/teams/shop/requests", "{")).status, 400);
  assert.equal((await api(token, "POST", "/teams/shop/requests", { title: "x", body: "y".repeat(70_000) })).status, 413);

  const { id } = await store.tasks.create(
    newTask({ team: "shop", title: "Currency?", kind: "feature", status: "question", by: "planner", ask: { reason: "Prices need one.", recommendation: "Dollars", options: ["Dollars", "Euros"], by: "planner", at: "" } }) // prettier-ignore
  );
  const asked = (await api(token, "GET", "/teams/shop/questions")).json["questions"][0];
  assert.equal((await api(token, "POST", `/teams/shop/questions/${id}/answer`, { option: "b" })).json["error"], '"seen" is needed.');
  const stale = await api(token, "POST", `/teams/shop/questions/${id}/answer`, { seen: "0", option: "b" });
  assert.equal(stale.status, 409);
  assert.match(stale.json["error"], /changed #\d+ since you read it/);
  const answered = await api(token, "POST", `/teams/shop/questions/${id}/answer`, { seen: asked.seen, option: "recommended" });
  assert.deepEqual([answered.status, answered.json["answer"]], [201, "Go with your recommendation: Dollars"]);
  assert.equal((await store.tasks.get(id))?.notes.at(-1)?.by, OPERATOR);

  const paused = await api(token, "POST", "/teams/shop/pause", { note: "Weekend" });
  assert.deepEqual([paused.status, paused.json["scope"]], [201, "now"]);
  assert.equal((await api(token, "POST", "/teams/shop/resume")).status, 201);
  const controls = await store.controls.all();
  assert.deepEqual(controls.map((c) => [c.kind, c.by]), [["pause", `web:${from?.id}`], ["resume", `web:${from?.id}`]]); // prettier-ignore
  assert.ok(
    controls.every((c) => !c.sig),
    "nothing a token asks for carries the app's signature, which an allowed commit and a secret need"
  );
  const log = (await listAudit({ userId: admin })).filter((e) => e.detail?.includes("API token"));
  assert.deepEqual(log.map((e) => [e.action, e.outcome]).reverse().slice(0, 2), [["request.sent", "ok"], ["task.answered", "refused"]]); // prettier-ignore
  assert.deepEqual([...new Set(log.map((e) => e.action))].sort(), ["request.sent", "task.answered", "team.paused", "team.resumed"]);
});

test("a token does no more than its person may at that moment", async () => {
  const { email } = await createAdmin({ email: "second@example.com" });
  const context = await auth().$context;
  const user = (await context.internalAdapter.findUserByEmail(email))?.user;
  assert.ok(user);
  const token = await tokenFor(["read", "requests", "answers", "control"], { userId: user.id, teams: ["shop", "cafe"] });
  assert.equal((await api(token, "POST", "/teams/shop/pause")).status, 201);
  // No longer an admin: on no team at first, then a contributor to one.
  await context.internalAdapter.updateUser(user.id, { role: "user" });
  assert.deepEqual((await api(token, "GET", "/teams")).json, { teams: [] });
  assert.equal((await api(token, "GET", "/teams/shop")).status, 404);
  await setMembership({ userId: user.id, name: "Second", email }, "shop", "contributor");
  assert.equal((await api(token, "GET", "/teams/shop")).status, 200);
  for (const [method, path] of [["GET", "/teams/shop/tasks"], ["GET", "/teams/shop/questions"], ["POST", "/teams/shop/pause"]] as const) // prettier-ignore
    assert.deepEqual([(await api(token, method, path)).status, (await api(token, method, path)).json], [403, { error: "The person this token is for can't do that on this team." }], path); // prettier-ignore
  assert.equal((await api(token, "GET", "/teams/shop/requests")).json["total"], 0, "only their own");
  assert.equal((await api(token, "GET", "/teams/shop/requests/r1")).status, 404);
  await context.internalAdapter.updateUser(user.id, { banned: true });
  assert.equal((await api(token, "GET", "/teams/shop")).status, 401);
});

test("a token reaches the teams its person's organisation gives them, none of another's, and no right given to others", async () => {
  const { email } = await createAdmin({ email: "third@example.com" });
  const context = await auth().$context;
  const user = (await context.internalAdapter.findUserByEmail(email))?.user;
  assert.ok(user);
  const token = await tokenFor(["read", "requests", "answers", "control"], { userId: user.id, teams: ["shop", "cafe"] });
  await context.internalAdapter.updateUser(user.id, { role: "user" });
  await createOrganisation("acme", "Acme");
  await createOrganisation("elsewhere", "Elsewhere");
  await moveTeam("shop", "acme");
  await moveTeam("cafe", "elsewhere");
  await changeOrganisation("acme", (o) => void (o.people[user.id] = "admin"));
  assert.deepEqual((await api(token, "GET", "/teams")).json, { teams: [{ name: "shop", title: "Shop" }] });
  assert.equal((await api(token, "GET", "/teams/shop/tasks")).status, 200);
  for (const path of ["/teams/cafe", "/teams/cafe/tasks", "/teams/cafe/requests"]) assert.equal((await api(token, "GET", path)).status, 404, path);
  assert.equal((await api(token, "POST", "/teams/cafe/pause")).status, 404);
  assert.equal((await storeFor("cafe").controls.all()).length, 0);

  // Answering is Bob's by name now, on the site and with a code: a token, whoever's, doesn't stand for him.
  const { id } = await storeFor("shop").tasks.create(
    newTask({ team: "shop", title: "Tax?", kind: "feature", status: "question", by: "planner", ask: { reason: "It matters.", recommendation: "Yes", options: ["Yes", "No"], by: "planner", at: "" } }) // prettier-ignore
  );
  await changeOrganisation("acme", (o) => {
    o.people["bob"] = "member";
    o.rights.proposals = { people: ["bob"], groups: [], two: false, since: "" };
  });
  const admins = await tokenFor(["read", "answers"]);
  const seen = String((await storeFor("shop").tasks.get(id))?.version);
  for (const one of [token, admins]) {
    const refused = await api(one, "POST", `/teams/shop/questions/${id}/answer`, { seen, option: "recommended" });
    assert.ok([403, 409].includes(refused.status), JSON.stringify(refused.json));
  }
  assert.equal((await storeFor("shop").tasks.get(id))?.status, "question");
  // The same of starting the team again; stopping it is never held back.
  await changeOrganisation("acme", (o) => void (o.rights.run = { people: ["bob"], groups: [], two: false, since: "" }));
  assert.equal((await api(token, "POST", "/teams/shop/pause")).status, 201);
  const before = (await storeFor("shop").controls.all()).length;
  assert.equal((await api(token, "POST", "/teams/shop/resume")).status, 409);
  assert.equal((await storeFor("shop").controls.all()).length, before);
  await changeOrganisation("acme", (o) => {
    o.rights = {};
    delete o.people[user.id];
  });
  assert.deepEqual((await api(token, "GET", "/teams")).json, { teams: [] });
});

test("the audit trail is read a part at a time, with a scope of its own, by whoever may read it where the team is now", async () => {
  await storeFor("bakery").publish({ ...(await storeFor("shop").team()), name: "bakery", title: "Bakery" } as never);
  const { email } = await createAdmin({ email: "fourth@example.com" });
  const context = await auth().$context;
  const user = (await context.internalAdapter.findUserByEmail(email))?.user;
  assert.ok(user);
  const keeper = await tokenFor(["trail"], { teams: ["bakery"] });
  const theirs = await tokenFor(["trail"], { userId: user.id, teams: ["bakery"] });
  await context.internalAdapter.updateUser(user.id, { role: "user" });
  const wrote = (...does: string[]) =>
    trailOf("bakery").append(does.map((one) => trailEvent({ who: "code:watchdog", where: "machine:studio", does: one, target: "task 1" })));
  const read = async (token: string, query = "") => {
    const { status, json } = await api(token, "GET", `/teams/bakery/trail${query}`);
    return {
      status,
      error: json["error"],
      more: json["more"],
      does: (json["entries"] ?? []).map((e: { seq: number; does: string }) => `${e.seq} ${e.does}`),
    };
  };
  // A scope of its own: a token that reads, or does everything else, has no part in it.
  const others = await tokenFor(["read", "requests", "answers", "control"], { teams: ["bakery"] });
  assert.deepEqual(await read(others), { status: 403, error: 'This token has no "trail" scope.', more: undefined, does: [] });
  assert.equal((await api(keeper, "GET", "/teams/bakery/tasks")).status, 403, "and it reads nothing else");
  assert.deepEqual(await read(keeper), { status: 404, error: "There's no audit trail of bakery to read here.", more: undefined, does: [] });

  await moveTeam("bakery", "acme");
  await changeOrganisation("acme", (o) => {
    o.roles["auditor"] = { name: "Auditor", abilities: ["team:overview", "audit:read"] };
    o.people[user.id] = "member";
  });
  await wrote("task.added", "task.moved", "branch.merged");
  assert.deepEqual(await read(keeper, "?limit=2"), { status: 200, error: undefined, more: true, does: ["1 task.added", "2 task.moved"] });
  assert.deepEqual(await read(keeper, "?after=2"), { status: 200, error: undefined, more: false, does: ["3 branch.merged"] });
  assert.deepEqual(await read(keeper, "?after=3"), { status: 200, error: undefined, more: false, does: [] });
  assert.equal((await read(keeper, "?after=-1")).status, 400);
  assert.equal((await read(theirs)).status, 403, "a member there doesn't read it on the site either");
  await changeOrganisation("acme", (o) => void (o.people[user.id] = "auditor"));
  assert.equal((await read(theirs)).does.length, 3);
  // In the organisation's own trail and the audit log, once a day for each token, and never in the team's, which would
  // then have something new at every look.
  await trailWritten();
  const logged = (await listAudit({ action: "trail.exported" })).filter((row) => row.target === "bakery");
  assert.deepEqual(logged.map((row) => [row.organisation, row.userId === admin]).sort(), [["acme", false], ["acme", true]]); // prettier-ignore
  assert.deepEqual((await read(keeper)).does.length, 3);

  // Moved on, what was written there stays that organisation's: neither a token of the next one's reads it, nor one
  // of the one it left what comes after.
  await moveTeam("bakery", "elsewhere");
  await wrote("task.added", "release.live");
  assert.deepEqual((await read(keeper)).does, ["4 task.added", "5 release.live"]);
  assert.deepEqual((await read(keeper, "?after=1")).does, ["4 task.added", "5 release.live"]);
  assert.equal((await read(theirs)).status, 404);
  // What's let go of is a step in the numbers.
  await trailOf("bakery").drop(4);
  assert.deepEqual((await read(keeper, "?after=1&limit=1")).does, ["5 release.live"]);
});

test("a token's calls are counted, and it waits once it has made too many", async () => {
  const token = await tokenFor(["read"]);
  const id = (await tokensOf(admin))[0]?.id;
  assert.equal((await api(token, "GET", "/teams")).status, 200);
  await authDb()
    .collection<{ _id: string }>("code_attempts")
    .updateOne({ _id: `api:${id}` }, { $set: { n: CALLS } });
  const slowed = await api(token, "GET", "/teams");
  assert.deepEqual([slowed.status, slowed.headers.get("retry-after")], [429, "900"]);
});

test("its person's requests are counted by the day, whichever of their tokens sent them", async () => {
  const tokens = [await tokenFor(["requests"]), await tokenFor(["requests"], { teams: ["cafe"] })];
  const count = async () => (await storeFor("shop").requests.all()).length + (await storeFor("cafe").requests.all()).length;
  await authDb().collection("request_counts").deleteMany({});
  const before = await count();
  const send = (n: number) => api(tokens[n % 2] ?? "", "POST", `/teams/${n % 2 ? "cafe" : "shop"}/requests`, { title: `Wish ${n}` });
  for (let n = 0; n < LIMITS.requestsPerDay; n++) assert.equal((await send(n)).status, 201);
  for (const n of [0, 1]) {
    const refused = await send(n);
    assert.deepEqual([refused.status, refused.headers.get("retry-after")], [429, "3600"]);
    assert.match(refused.json["error"], /^You've sent 20 requests and suggestions today, the most a day/);
  }
  assert.equal(await count(), before + LIMITS.requestsPerDay);
});

test("its description needs no token, and lists every address there is and what each needs", async () => {
  const { status, json } = await api(null, "GET", "/openapi.json");
  assert.equal(status, 200);
  assert.equal(json["openapi"], "3.1.0");
  assert.deepEqual(Object.entries(json["paths"] as Record<string, object>).flatMap(([path, methods]) => Object.keys(methods).map((m) => `${m} ${path}`)).sort(), [
    "get /status", "get /teams", "get /teams/{team}", "get /teams/{team}/questions", "get /teams/{team}/requests", "get /teams/{team}/requests/{id}", "get /teams/{team}/tasks",
    "get /teams/{team}/tasks/{id}", "get /teams/{team}/trail", "post /teams/{team}/pause", "post /teams/{team}/questions/{id}/answer", "post /teams/{team}/requests", "post /teams/{team}/resume",
  ]); // prettier-ignore
  const add = json["paths"]["/teams/{team}/requests"].post;
  assert.deepEqual(add.requestBody.content["application/json"].schema.required, ["title"]);
  assert.match(add.description, /`requests` scope/);
  const proxy = readFileSync(join(import.meta.dirname, "../../proxy.ts"), "utf8");
  assert.match(proxy, /\/\^\\\/api\\\/v1\\\/\//, "the proxy lets a program without a session through to it");
});
