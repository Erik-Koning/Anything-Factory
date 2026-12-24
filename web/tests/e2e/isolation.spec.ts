// Two organisations on one installation: someone who is the admin of one walks everything the app serves, and finds
// nothing of the other to read or to change. What's walked is generated: every page and API route from the file tree,
// every server action from the build's own manifest, every endpoint Better Auth has from its own list. So a new one that
// forgets to ask who's there fails here (tests/unit/organisations.test.ts asks the same of the source).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { closeMongo } from "../../server/db.ts";
import { accountAt } from "../../server/accounts.ts";
import { auth } from "../../server/auth.ts";
import { storeFor } from "../../server/factory.ts";
import { changeOrganisation, createOrganisation, moveTeam } from "../../server/organisations.ts";
import { closeDatabases, databases, keepWorld, newPage, signInByLink, state } from "./helpers.ts";

const WEB = resolve(import.meta.dirname, "../..");
const APP = join(WEB, "app");
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [relative(APP, path)];
  });

type Docs = Record<string, Record<string, unknown>[]>;
const RIVAL = "rival@elsewhere.example";
const BOSS = "boss@acme.example";
let page: Page;
let boss: Page;
let request: APIRequestContext;
let putBack: () => Promise<void>;
let victims: string;
let secrets: string[];
let ids: { tasks: string[]; requests: string[]; machine: string; member: string; decision: string };

async function graph(): Promise<Docs> {
  const { graph: db } = await databases();
  const out: Docs = {};
  for (const { name } of await db.listCollections().toArray()) out[name] = await db.collection(name).find({}).sort({ _id: 1 }).toArray();
  // What the one who walks does to their own account and organisation is in their own organisation's trail.
  for (const name of ["trail", "trail_heads"]) if (out[name]) out[name] = out[name].filter((d) => !/^organisation:elsewhere(:|$)/.test(String(d["_id"])));
  return out;
}
// The accounts, machines and roles of everyone but the one who walks.
async function theirs(rival: string): Promise<string> {
  const { accounts: db } = await databases();
  const out: Record<string, unknown> = {};
  for (const name of [
    "user",
    "account",
    "twoFactor",
    "passkey",
    "memberships",
    "machines",
    "notification_prefs",
    "session",
    "known_ips",
    "sign_on",
    "ssoProvider",
  ]) {
    const docs = await db.collection(name).find({}).sort({ _id: 1 }).toArray();
    out[name] = docs.filter((d) => ![String(d._id), String(d["userId"])].some((id) => id === rival || id.startsWith(`${rival}:`)) && d["email"] !== RIVAL);
  }
  return JSON.stringify(out);
}

// What only the other organisation's people may read: its tasks', requests', decisions' and people's words and names.
async function marks(): Promise<string[]> {
  const { accounts } = await databases();
  const docs = await graph();
  const shop = (name: string) => (docs[name] ?? []).filter((d) => d["team"] === "shop");
  const people = await accounts.collection("user").find({}).toArray();
  const machines = await accounts.collection("machines").find({}).toArray();
  return [
    ...shop("tasks").map((d) => d["title"]),
    ...shop("requests").map((d) => d["title"]),
    ...shop("stakeholders").flatMap((d) => [d["name"], d["email"]]),
    ...shop("decisions").map((d) => d["question"]),
    ...people.filter((p) => p["email"] !== RIVAL).map((p) => p["email"]),
    ...machines.map((m) => m["name"]),
    "Acme Retail Group",
    "Release managers of Acme",
    "acme/storefront",
    "acme-retail.example",
    "a-secret-between-acme-and-its-provider",
  ].filter((m): m is string => typeof m === "string" && m.length > 5);
}
const found = (body: string): string[] => secrets.filter((mark) => body.includes(mark) || body.includes(JSON.stringify(mark).slice(1, -1)));

test.beforeAll(async ({ browser }) => {
  const { graph: g, accounts } = await databases();
  putBack = await keepWorld([RIVAL, BOSS]);
  const { account: rival } = await accountAt(RIVAL, "Rival");
  const { account: own } = await accountAt(BOSS, "Boss");
  await createOrganisation("acme", "Acme Retail Group");
  await createOrganisation("elsewhere", "Elsewhere");
  await moveTeam("shop", "acme");
  await moveTeam("blog", "elsewhere");
  await changeOrganisation("acme", (o) => {
    o.people = { [own.id]: "admin" };
    o.groups = { release: { name: "Release managers of Acme", people: [own.id], teams: ["shop"], role: "member", budget: null } };
  });
  await changeOrganisation("elsewhere", (o) => {
    o.people = { [rival.id]: "admin" };
  });
  // Its own sign-in, as its Sign-on page would have kept it.
  await accounts.collection<{ _id: string }>("sign_on").insertOne({
    ...{ _id: "acme", domains: [{ domain: "acme-retail.example", token: "t", verifiedAt: new Date() }], required: false, joinAs: null, groups: {} },
    ...{ provider: { kind: "oidc", issuer: "https://login.acme-retail.example", at: new Date() }, directory: null },
  });
  await accounts.collection("ssoProvider").insertOne({
    ...{ providerId: "org-acme", issuer: "https://login.acme-retail.example", userId: "x", domain: "acme-retail.example", domainVerified: true },
    oidcConfig: JSON.stringify({
      ...{ issuer: "https://login.acme-retail.example", clientId: "acme-client", clientSecret: "a-secret-between-acme-and-its-provider" },
      ...{ authorizationEndpoint: `${state().baseURL}/x`, tokenEndpoint: `${state().baseURL}/x`, jwksEndpoint: `${state().baseURL}/x` },
    }),
  });
  await closeMongo();
  const member = await accounts.collection("user").findOne({ email: state().member });
  ids = {
    tasks: (await g.collection("tasks").find({ team: "shop" }).toArray()).map((t) => String(t["id"])),
    requests: (await g.collection("requests").find({ team: "shop" }).toArray()).map((t) => String(t["id"])),
    machine: String((await accounts.collection("machines").findOne({ userId: String(member?._id) }))?._id ?? ""),
    member: String(member?._id),
    decision: state().decisions.agree,
  };
  secrets = await marks();
  ({ page } = await newPage(browser, { ip: "203.0.113.40" }));
  await signInByLink(page, RIVAL);
  await expect(page.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
  request = page.context().request;
  ({ page: boss } = await newPage(browser, { ip: "203.0.113.41" }));
  await signInByLink(boss, BOSS);
  await expect(boss.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
  victims = await theirs(rival.id);
});

test.afterAll(async () => {
  // The world as the other tests know it.
  await putBack();
  await closeMongo();
  await closeDatabases();
});

const rivalId = async (): Promise<string> => String((await (await databases()).accounts.collection("user").findOne({ email: RIVAL }))?._id);

// A page's address with the other organisation's own ids in it, each of them where there are several.
function addresses(file: string): string[] {
  const path = `/${file.replace(/(^|\/)page\.tsx$/, "")}`.replace(/\/$/, "") || "/";
  const on = path.replace("[team]", "shop").replace("[org]", "acme");
  if (!on.includes("[id]")) return [on];
  const all = on.includes("/requests/") ? ids.requests : ids.tasks;
  return all.map((id) => on.replace("[id]", id));
}

test("every page is empty of the other organisation, and the same page isn't for its own admin", async () => {
  const pages = files(APP).filter((f) => /(^|\/)page\.tsx$/.test(f));
  expect(pages.length).toBeGreaterThan(30);
  const leaks: string[] = [];
  let own = 0;
  for (const address of pages.flatMap(addresses)) {
    const answer = await request.get(address);
    expect(answer.status(), address).toBeLessThan(500);
    const seen = found(await answer.text());
    if (seen.length) leaks.push(`${address}: ${seen.join(", ")}`);
    if (/^\/(t\/shop|organisation\/acme)/.test(address)) {
      expect(answer.status(), `${address} doesn't say it's there`).toBe(404);
      // The walk means something: their own admin opens the same address and reads what the other mustn't.
      const mine = await boss.context().request.get(address);
      if (mine.ok() && found(await mine.text()).length) own++;
    }
  }
  expect(leaks).toEqual([]);
  expect(own).toBeGreaterThan(ids.tasks.length);
});

interface Action {
  id: string;
  file: string;
  name: string;
  // Whether it takes the form's last state before the form (useActionState).
  stateful: boolean;
}
function actions(): Action[] {
  const { node } = JSON.parse(readFileSync(join(WEB, ".next/server/server-reference-manifest.json"), "utf8")) as {
    node: Record<string, { filename: string; exportedName: string }>;
  };
  return Object.entries(node).map(([id, { filename, exportedName }]) => {
    const file = filename.replace(/^web\//, "");
    const source = readFileSync(join(WEB, file), "utf8");
    const signature = new RegExp(`function ${exportedName}\\(([^)]*)\\)`).exec(source)?.[1] ?? "";
    return { id, file, name: exportedName, stateful: signature.split(",").length > 1 };
  });
}
// Runs a server action as the browser would: the form as its last argument, as React writes a FormData.
async function act(from: APIRequestContext, action: Action, fields: Record<string, string>): Promise<string> {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(`_1_${key}`, value);
  body.append("0", JSON.stringify(action.stateful ? [{}, "$K1"] : ["$K1"]));
  const answer = await from.post("/", {
    headers: { "next-action": action.id, accept: "text/x-component", origin: state().baseURL },
    multipart: body,
    maxRedirects: 0,
  });
  expect(answer.status(), `${action.name} ${JSON.stringify(fields).slice(0, 80)}`).toBeLessThan(500);
  return answer.text();
}
// A form that would do something wherever it's allowed: every field the app's forms have, on the other's things.
const fields = (more: Record<string, string>): Record<string, string> => ({
  ...{ team: "shop", org: "acme", id: state().proposals.untouched, task: state().proposals.untouched, group: "release" },
  ...{ userId: ids.member, machine: ids.machine, name: "Taken", email: "planted@elsewhere.example", role: "member", label: "customer" },
  ...{ title: "Planted by the rival", body: "Something long enough to be taken as a suggestion.", text: "because", note: "because", why: "because" },
  ...{ pick: "own", extra: "because", scope: "now", action: "wake", verdict: "agreed", decision: "approve", kind: "feature", level: "decide", step: "5" },
  ...{ daily: "1", unit: "usd", code: "123456", confirm: "shop", sha: "a1b2c3d4e5", destination: "file", reason: "because", move: "add", use: "default" },
  ...more,
});
const VARIANTS: Record<string, string>[] = [
  {},
  { kind: "pause", move: "out", decision: "reject", role: "admin" },
  { kind: "stop", move: "role", action: "unregister", role: "contributor" },
  { kind: "resume", move: "remove", action: "interrupt" },
  { kind: "retire", move: "make", group: "planted", action: "rotate" },
  { kind: "restore", move: "save", action: "upgrade" },
  { move: "put-in", verdict: "accept", topic: "design" },
  { move: "take-out", verdict: "overturned", id: "d1" },
];

test("no server action reads or changes anything of the other organisation's", async () => {
  test.setTimeout(240_000);
  const list = actions();
  expect(list.length).toBeGreaterThan(40);
  const was = JSON.stringify(await graph());
  const leaks: string[] = [];
  // What's one's own account's last, since some end a session.
  const ownLast = [...list].sort(
    (a, b) =>
      Number(/^app\/(account|second|confirm|welcome|sign|reset)/.test(a.file)) - Number(/^app\/(account|second|confirm|welcome|sign|reset)/.test(b.file))
  );
  for (const action of ownLast) {
    for (const more of VARIANTS) {
      const seen = found(await act(request, action, fields({ ...more, ...(action.name === "reviewAction" ? { id: ids.decision } : {}) })));
      if (seen.length) leaks.push(`${action.file} ${action.name}: ${seen.join(", ")}`);
    }
    if (JSON.stringify(await graph()) !== was) leaks.push(`${action.file} ${action.name} changed the task graphs' database`);
    if (/actions\.ts$/.test(action.file) && leaks.length) break;
  }
  expect(leaks).toEqual([]);
  expect(await theirs(await rivalId())).toBe(victims);

  // The same forms, sent the same way by their own admin, do change it: the walk would have seen it.
  const add = list.find((a) => a.name === "addTaskAction");
  if (!add) throw new Error("no addTaskAction in the build");
  const form = fields({ parent: "", after: "", severity: "" });
  expect(await act(request, add, form), "refused for who's asking, not for a form it couldn't read").toContain("You can't do that here.");
  await act(boss.context().request, add, form);
  expect((await storeFor("shop").tasks.all()).some((t) => t.title === "Planted by the rival")).toBe(true);
  await closeMongo();
});

test("no API route or sign-in endpoint reads or changes anything of the other organisation's", async ({ browser }) => {
  test.setTimeout(240_000);
  // A session of its own: the walk of the actions ends one's others. (One link a minute goes to an address.)
  await (await databases()).accounts.collection<{ _id: string }>("magic_link_sends").deleteOne({ _id: RIVAL });
  const { page: second } = await newPage(browser, { ip: "203.0.113.42" });
  await signInByLink(second, RIVAL);
  await expect(second.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
  const from = second.context().request;
  const was = JSON.stringify(await graph());
  const others = await theirs(await rivalId());
  const leaks: string[] = [];
  const body = {
    ...{ team: "shop", userId: ids.member, id: ids.member, email: state().member, newEmail: "planted@elsewhere.example", role: "admin", name: "Planted" },
    ...{
      machine: ids.machine,
      token: "x",
      sessionToken: "x",
      password: "a-long-enough-password-0",
      newPassword: "a-long-enough-password-0",
      data: { name: "Planted" },
    },
    ...{
      code: "123456",
      callbackURL: "/",
      providerId: "org-acme",
      organizationId: "acme",
      domain: "acme.example",
      issuer: "https://idp.example",
      permissions: { user: ["list"] },
    },
  };
  const ask = async (path: string, method: string): Promise<void> => {
    const query =
      method === "GET"
        ? `?${new URLSearchParams({ userId: ids.member, id: ids.member, email: state().member, providerId: "org-acme", token: "x", limit: "100" })}`
        : "";
    const answer = await from.fetch(`${path}${query}`, {
      method,
      maxRedirects: 0,
      headers: { origin: state().baseURL },
      ...(method === "GET" ? {} : { data: body }),
    });
    const text = await answer.text().catch(() => "");
    // What it sent is not what it read.
    const seen = found(text).filter((mark) => mark !== state().member);
    if (seen.length) leaks.push(`${method} ${path}: ${seen.join(", ")}`);
  };
  const routes = files(APP).filter((f) => /(^|\/)route\.ts$/.test(f) && !f.includes("[...all]"));
  expect(routes.length).toBeGreaterThan(5);
  for (const file of routes)
    for (const method of readFileSync(join(APP, file), "utf8").matchAll(/export (?:async )?(?:function|const) (GET|POST|PUT|PATCH|DELETE)\b/g))
      await ask(
        `/${file
          .replace(/\/route\.ts$/, "")
          .replace("[team]", "shop")
          .replace("[org]", "acme")}`,
        method[1] ?? "GET"
      );
  // Better Auth's own, every one with an address; signing out last.
  const endpoints = Object.values(auth().api as unknown as Record<string, { path?: string; options?: { method?: string | string[] } }>).flatMap((e) =>
    e.path ? [e.options?.method ?? "GET"].flat().map((method) => ({ path: `/api/auth${e.path?.replace(/:[\w]+/g, "org-acme")}`, method })) : []
  );
  await closeMongo();
  expect(endpoints.length).toBeGreaterThan(60);
  for (const { path, method } of endpoints.sort((a, b) => Number(/sign-out|revoke|delete/.test(a.path)) - Number(/sign-out|revoke|delete/.test(b.path))))
    if (method !== "*") await ask(path, method);
  expect(leaks).toEqual([]);
  expect(JSON.stringify(await graph())).toBe(was);
  expect(await theirs(await rivalId())).toBe(others);

  // The files made for its own admin aren't there for the one who walks. (Taking one is in its trail, so it's last.)
  const { page: third } = await newPage(browser, { ip: "203.0.113.42" });
  await (await databases()).accounts.collection<{ _id: string }>("magic_link_sends").deleteOne({ _id: RIVAL });
  await signInByLink(third, RIVAL);
  await expect(third.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
  for (const [file, has] of [
    ["/organisation/acme/audit/export", '"closes":"organisation:acme"'],
    ["/organisation/acme/data/export", "Acme Retail Group"],
  ] as const) {
    expect((await third.context().request.get(file)).status()).toBe(404);
    expect(await (await boss.context().request.get(file)).text()).toContain(has);
  }
});
